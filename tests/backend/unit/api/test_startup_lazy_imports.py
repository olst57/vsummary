from __future__ import annotations

import json
import os
import subprocess
import sys
from pathlib import Path
from unittest.mock import MagicMock, patch

from backend.video_summary.infrastructure.rag.agent_memory.index_metadata import (
    EMBEDDING_TEXT_FORMAT,
    INDEX_TABLE_NAME,
)

REPO_ROOT = Path(__file__).resolve().parents[4]
SRC_ROOT = REPO_ROOT / "src"

_FORBIDDEN_STARTUP_MODULES = (
    "lancedb",
    "llama_index",
    "langgraph",
    "langchain_core",
    "pandas",
    "pyarrow",
    "alembic",
)


def _run_python_probe(code: str) -> dict[str, object]:
    env = os.environ.copy()
    existing_pythonpath = env.get("PYTHONPATH", "")
    env["PYTHONPATH"] = str(SRC_ROOT) if not existing_pythonpath else f"{SRC_ROOT}{os.pathsep}{existing_pythonpath}"
    completed = subprocess.run(
        [sys.executable, "-c", code],
        cwd=str(REPO_ROOT),
        env=env,
        capture_output=True,
        text=True,
        check=False,
    )
    assert completed.returncode == 0, f"Probe failed:\nSTDOUT:\n{completed.stdout}\nSTDERR:\n{completed.stderr}"
    return json.loads(completed.stdout.strip().splitlines()[-1])


def test_importing_local_server_keeps_heavy_and_web_modules_lazy() -> None:
    result = _run_python_probe(
        "import json, sys; "
        "import backend.local.http.server; "
        f"forbidden = {list(_FORBIDDEN_STARTUP_MODULES) + ['fastapi', 'uvicorn']!r}; "
        "print(json.dumps({'loaded': [m for m in forbidden if m in sys.modules]}))"
    )
    assert result["loaded"] == []


def test_importing_local_app_does_not_pull_rag_agent_or_alembic() -> None:
    result = _run_python_probe(
        "import json, sys; "
        "import backend.local.http.app; "
        f"forbidden = {list(_FORBIDDEN_STARTUP_MODULES)!r}; "
        "print(json.dumps({'loaded': [m for m in forbidden if m in sys.modules]}))"
    )
    assert result["loaded"] == []


def test_importing_managed_mysql_does_not_pull_alembic() -> None:
    result = _run_python_probe(
        "import json, sys; "
        "import backend.local.persistence.managed_mysql; "
        "print(json.dumps({'loaded': [m for m in ('alembic', 'lancedb', 'llama_index', 'langgraph') if m in sys.modules]}))"
    )
    assert result["loaded"] == []


def test_workspace_services_from_import_does_not_leak_path_or_load_usecases() -> None:
    result = _run_python_probe(
        "import json, sys; "
        "from backend.api.di.workspace_services import WorkspaceServices; "
        "import backend.api.di.workspace_services as ws; "
        "unknown_err = False\n"
        "try:\n"
        "    getattr(ws, '__nonexistent_dunder__')\n"
        "except AttributeError:\n"
        "    unknown_err = True\n"
        "print(json.dumps({"
        "'usecases_loaded': 'backend.video_summary.library.usecases' in sys.modules, "
        "'has_path': '__path__' in ws.__dict__, "
        "'unknown_err': unknown_err, "
        "'in_all': 'WorkspaceServices' in ws.__all__"
        "}))"
    )
    assert result == {
        "usecases_loaded": False,
        "has_path": False,
        "unknown_err": True,
        "in_all": True,
    }


def test_agent_graph_state_and_index_metadata_remain_lightweight() -> None:
    result = _run_python_probe(
        "import json, sys; "
        "from backend.agent_graph import AgentGraphState; "
        "import backend.video_summary.infrastructure.rag.agent_memory.index_metadata; "
        "print(json.dumps({'loaded': [m for m in ('langgraph', 'langchain_core', 'lancedb', 'llama_index', 'pydantic', 'backend.video_summary.infrastructure.config.settings') if m in sys.modules]}))"
    )
    assert result["loaded"] == []


def test_inspect_index_health_avoids_lancedb_when_unindexed_or_workspace_level(tmp_path: Path) -> None:
    # Prepare a valid local LanceDB table directory skeleton (_versions/*.manifest) without importing lancedb
    gen_dir = tmp_path / "rag-index" / "gen-1"
    versions_dir = gen_dir / f"{INDEX_TABLE_NAME}.lance" / "_versions"
    versions_dir.mkdir(parents=True)
    (versions_dir / "1.manifest").write_bytes(b"manifest")
    (gen_dir / "index-content.json").write_text(
        json.dumps({"table": INDEX_TABLE_NAME, "series": {"s-indexed": ["s-indexed:v1:hash"]}}),
        encoding="utf-8",
    )
    (gen_dir / "embedding-profile.json").write_text(
        json.dumps(
            {
                "provider": "fastembed",
                "model": "m",
                "endpoint": "",
                "dimensions": None,
                "text_format": EMBEDDING_TEXT_FORMAT,
            }
        ),
        encoding="utf-8",
    )
    probe = f"""
import json, sys
from pathlib import Path
from types import SimpleNamespace
from backend.video_summary.infrastructure.persistence.job_repository import IndexRefreshPlan
from backend.video_summary.infrastructure.rag.agent_memory.index_health import inspect_index_health

profile = {{"provider": "fastembed", "model": "m", "endpoint": "", "dimensions": None, "text_format": {EMBEDDING_TEXT_FORMAT}}}
workspace = SimpleNamespace(
    cache_root=Path({str(tmp_path)!r}),
    list_series=lambda: [
        SimpleNamespace(id="s-empty", videos=[SimpleNamespace(id="v0", processed=False, has_transcript=False)]),
        SimpleNamespace(id="s-unindexed", videos=[SimpleNamespace(id="v2", processed=True, has_transcript=True)]),
    ],
)

r1 = inspect_index_health(workspace=workspace, plan=IndexRefreshPlan(0, None, (), 0), embedding_profile=profile, series_id="s-unindexed")
r2 = inspect_index_health(workspace=workspace, plan=IndexRefreshPlan(1, "gen-1", (), 1), embedding_profile=profile, series_id=None)
r3 = inspect_index_health(workspace=workspace, plan=IndexRefreshPlan(1, "gen-1", (), 1), embedding_profile=profile, series_id="s-empty")
r4 = inspect_index_health(workspace=workspace, plan=IndexRefreshPlan(1, "gen-1", (), 1), embedding_profile=profile, series_id="s-unindexed")

loaded = [m for m in ("lancedb", "llama_index", "pyarrow", "pandas") if m in sys.modules]
print(json.dumps({{
    "loaded": loaded,
    "r1": r1["index_state"],
    "r2": r2["index_state"],
    "r3": r3["video_states"],
    "r4_index": r4["index_state"],
    "r4_videos": r4["video_states"],
}}))
"""
    result = _run_python_probe(probe)
    assert result["loaded"] == []
    assert result["r1"] == "missing"
    assert result["r2"] == "ready"
    assert result["r3"] == {"v0": "not_required"}
    assert result["r4_index"] == "stale"
    assert result["r4_videos"] == {"v2": "missing"}


def test_local_server_reuses_single_session_factory_wires_preload_and_disposes_in_order(tmp_path: Path) -> None:
    from dataclasses import replace
    from backend.local.http import server as local_server_mod
    from backend.video_summary.infrastructure.persistence.database import DatabaseOptions

    events: list[str] = []
    fake_bind = MagicMock()
    fake_bind.dispose.side_effect = lambda: events.append("dispose")
    fake_sessions = MagicMock()
    fake_sessions.kw = {"bind": fake_bind}
    db_options = DatabaseOptions(url="mysql+pymysql://vsummary_app:secret@127.0.0.1:25331/vsummary")

    class _FakeManagedMySql:
        def __init__(self, *, mysql_home: Path, data_root: Path | None = None) -> None:
            self.paths = MagicMock(root=data_root or tmp_path)

        def start_and_migrate(self, *, before_migrate=None, on_server_started=None):
            assert on_server_started is local_server_mod._preload_http_runtime
            events.append("preload")
            on_server_started()
            assert before_migrate is not None
            before_migrate(db_options)
            return db_options

        def stop(self) -> None:
            events.append("stop")

    fake_uvicorn = object()
    from backend.core.workspace_events import WORKSPACE_EVENTS

    try:
        with (
            patch("backend.local.http.server.bootstrap_runtime_addons"),
            patch("backend.local.persistence.managed_mysql.ManagedLocalMySql", _FakeManagedMySql),
            patch(
                "backend.video_summary.infrastructure.persistence.database.create_session_factory",
                return_value=fake_sessions,
            ) as create_sessions,
            patch("backend.local.persistence.local_workspace_bootstrap.ensure_local_workspace_before_migration") as ensure_ws,
            patch(
                "backend.video_summary.infrastructure.persistence.sql_video_workspace.SqlVideoWorkspace.get_local_workspace_id",
                return_value="ws-1",
            ),
            patch("backend.video_summary.infrastructure.persistence.sql_video_workspace.SqlVideoWorkspace"),
            patch("backend.local.composition.build_local_container", return_value=MagicMock()),
            patch("backend.local.http.app.create_app", return_value=MagicMock()),
            patch.object(local_server_mod, "_build_local_uvicorn_server", return_value=fake_uvicorn),
        ):
            with local_server_mod.local_server(mysql_home=tmp_path / "mysql", data_root=tmp_path / "data") as srv:
                assert srv is fake_uvicorn
                events.append("running")
    finally:
        WORKSPACE_EVENTS.reset_shutdown()

    create_sessions.assert_called_once_with(
        replace(db_options, pool_size=db_options.pool_size + db_options.max_overflow, max_overflow=0)
    )
    ensure_ws.assert_called_once_with(fake_sessions)
    assert events == ["preload", "running", "dispose", "stop"]
