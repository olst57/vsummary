"""Local server entry point and managed-MySQL composition."""

from __future__ import annotations

import argparse
import asyncio
import os
import sys
from contextlib import contextmanager
from dataclasses import replace
from pathlib import Path

# Prevent OpenBLAS (pulled in transitively by numpy/lancedb/llama-index) from
# spawning (CPU_COUNT - 1) background threads and reserving 32 MB per thread.
# Keep OMP/MKL untouched so optional local ONNX/CTranslate2 plugins stay fast.
os.environ.setdefault("OPENBLAS_NUM_THREADS", "1")

from backend.local.runtime_addons_loader import bootstrap_runtime_addons

#: Bound how long Uvicorn waits for open HTTP/SSE connections on exit so the
#: Go desktop shell's 10s grace budget always leaves plenty of time for
#: ``managed_mysql.stop()`` to flush and stop MySQL cleanly.
GRACEFUL_SHUTDOWN_TIMEOUT_SECONDS = 3


def _build_local_uvicorn_server(app, *, host: str, port: int):
    import uvicorn
    from backend.core.workspace_events import WORKSPACE_EVENTS

    class _LocalUvicornServer(uvicorn.Server):
        """Uvicorn server that immediately wakes SSE streams when exit begins."""

        def handle_exit(self, sig, frame) -> None:
            WORKSPACE_EVENTS.begin_shutdown()
            super().handle_exit(sig, frame)

    return _LocalUvicornServer(
        uvicorn.Config(
            app,
            host=host,
            port=port,
            timeout_graceful_shutdown=GRACEFUL_SHUTDOWN_TIMEOUT_SECONDS,
        )
    )


def _preload_http_runtime() -> None:
    """Overlap FastAPI/router/uvicorn imports with mysqld startup."""
    import uvicorn  # noqa: F401
    from backend.core.workspace_events import WORKSPACE_EVENTS  # noqa: F401
    from backend.local.composition import build_local_container  # noqa: F401
    from backend.local.http.app import create_app  # noqa: F401


def configure_event_loop_policy() -> None:
    if sys.platform != "win32":
        return
    selector_policy = getattr(asyncio, "WindowsSelectorEventLoopPolicy", None)
    if selector_policy is not None:
        asyncio.set_event_loop_policy(selector_policy())


def _exit_for_mysql_path_error(error: Exception) -> None:
    raise SystemExit(f"启动失败：{error}") from None


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=8001)
    parser.add_argument("--managed-mysql-home", type=Path, default=None)
    parser.add_argument("--managed-data-root", type=Path, default=None)
    parser.add_argument("--runtime-root", type=Path, help="Directory containing .env, config/settings.toml and runtime caches.")
    args = parser.parse_args()

    configure_event_loop_policy()
    bootstrap_runtime_addons(
        data_root=args.managed_data_root,
        runtime_root=args.runtime_root,
        app_root=_repository_root(),
    )
    if args.managed_mysql_home is None:
        raise RuntimeError("Local server requires --managed-mysql-home.")

    from backend.local.persistence.managed_mysql import ManagedLocalMySqlPathError

    try:
        with local_server(
            mysql_home=args.managed_mysql_home,
            data_root=args.managed_data_root,
            runtime_root=args.runtime_root,
            host=args.host,
            port=args.port,
        ) as server:
            # Desktop shell only: stdin EOF / "shutdown" ends the server so the
            # managed MySQL stops cleanly. No-op unless the shell set the flag.
            from backend.core.workspace_events import WORKSPACE_EVENTS
            from backend.local.application_update import register_graceful_shutdown_callback
            from backend.local.http.stdin_shutdown import install_stdin_shutdown_watcher

            def _request_graceful_shutdown() -> None:
                WORKSPACE_EVENTS.begin_shutdown()
                server.should_exit = True

            register_graceful_shutdown_callback(_request_graceful_shutdown)
            install_stdin_shutdown_watcher(server, on_shutdown=WORKSPACE_EVENTS.begin_shutdown)
            try:
                server.run()
            finally:
                register_graceful_shutdown_callback(None)
    except ManagedLocalMySqlPathError as error:
        _exit_for_mysql_path_error(error)


@contextmanager
def local_server(*, mysql_home: Path, data_root: Path | None = None,
                 runtime_root: Path | None = None, host: str = "127.0.0.1", port: int = 8001):
    """Own the Local runtime lifecycle shared by the CLI and E2E runners."""
    repository_root = _repository_root()
    root_dir = repository_root
    if runtime_root is not None:
        root_dir = runtime_root.resolve(strict=True)
        if not (root_dir / "config/settings.toml").is_file():
            raise FileNotFoundError(f"Runtime settings are missing: {root_dir / 'config/settings.toml'}")
        if data_root is None:
            data_root = root_dir / "data/local"

    bootstrap_runtime_addons(data_root=data_root, runtime_root=runtime_root, app_root=root_dir)

    from backend.local.persistence.local_workspace_bootstrap import ensure_local_workspace_before_migration
    from backend.local.persistence.managed_mysql import ManagedLocalMySql
    from backend.video_summary.infrastructure.persistence.database import create_session_factory

    managed_mysql = ManagedLocalMySql(mysql_home=mysql_home, data_root=data_root)
    sessions = None
    workspace_events = None
    try:
        def _pooled_database_options(options):
            # 并发转写和进度订阅会反复用到峰值连接。按需建立并保留它们，避免每轮轮询重新握手。
            return replace(
                options,
                pool_size=options.pool_size + options.max_overflow,
                max_overflow=0,
            )

        def _prepare_workspace_before_migrate(options) -> None:
            nonlocal sessions
            sessions = create_session_factory(_pooled_database_options(options))
            ensure_local_workspace_before_migration(sessions)

        database_options = managed_mysql.start_and_migrate(
            before_migrate=_prepare_workspace_before_migrate,
            on_server_started=_preload_http_runtime,
        )
        data_root = managed_mysql.paths.root
        if sessions is None:
            sessions = create_session_factory(_pooled_database_options(database_options))

        from backend.core.workspace_events import WORKSPACE_EVENTS
        from backend.local.composition import build_local_container
        from backend.local.http.app import create_app
        from backend.video_summary.infrastructure.persistence.control_plane_repository import SqlControlPlaneRepository
        from backend.video_summary.infrastructure.persistence.file_blob_store import FileBlobStore
        from backend.video_summary.infrastructure.persistence.sql_video_workspace import SqlVideoWorkspace

        workspace_events = WORKSPACE_EVENTS
        workspace_id = SqlVideoWorkspace.get_local_workspace_id(sessions)
        if workspace_id is None:
            workspace_id = SqlControlPlaneRepository(sessions).create_workspace(
                owner_scope_id="local-installation",
                title="VSummary",
            )
        blob_store = FileBlobStore(data_root / "blobs")
        workspace = SqlVideoWorkspace(
            session_factory=sessions,
            blob_store=blob_store,
            cache_root=data_root / "cache",
            workspace_id=workspace_id,
        )
        container = build_local_container(root_dir, workspace=workspace)
        WORKSPACE_EVENTS.reset_shutdown()
        yield _build_local_uvicorn_server(
            create_app(container, frontend_root=repository_root, data_root=data_root),
            host=host,
            port=port,
        )
    finally:
        if workspace_events is not None:
            workspace_events.begin_shutdown()
        if sessions is not None:
            sessions.kw["bind"].dispose()
        managed_mysql.stop()


def _repository_root() -> Path:
    return Path(__file__).resolve().parents[4]


if __name__ == "__main__":
    main()
