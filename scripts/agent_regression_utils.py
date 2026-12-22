from __future__ import annotations

from collections.abc import Iterator
from contextlib import contextmanager
from dataclasses import dataclass
import json
import os
from pathlib import Path
import sys
from time import perf_counter

ROOT = next(
    parent
    for parent in Path(__file__).resolve().parents
    if (parent / "src").exists() and (parent / "scripts").exists()
)
SRC = ROOT / "src"
if str(SRC) not in sys.path:
    sys.path.insert(0, str(SRC))

from backend.api.di.bootstrap import ApiContainer
from backend.api.di.workspace_services import WorkspaceServices
from backend.local.composition import build_local_container
from backend.local.persistence.local_workspace_bootstrap import ensure_local_workspace_before_migration
from backend.local.persistence.managed_mysql import ManagedLocalMySql
from backend.video_summary.infrastructure.persistence.control_plane_repository import SqlControlPlaneRepository
from backend.video_summary.infrastructure.persistence.database import DatabaseOptions, create_session_factory
from backend.video_summary.infrastructure.persistence.file_blob_store import FileBlobStore
from backend.video_summary.infrastructure.persistence.sql_video_workspace import SqlVideoWorkspace


@dataclass(frozen=True)
class AgentRunResult:
    session_id: str
    message: str
    thinking_summaries: list[str]
    tool_rows: list[str]
    final_answer: str
    raw_events: list[dict[str, object]]
    debug_trace: dict[str, object]


def should_skip_manual_only_run(manual: bool, script_label: str) -> bool:
    if manual:
        return False
    print(f"[skip] {script_label} 属于低优先级的真实模型对话回归，默认不执行。")
    print("如需手动运行，请显式追加 --manual。")
    return True


def get_workspace_services(container: ApiContainer, *, request_id: str = "agent-regression") -> WorkspaceServices:
    if container.context_provider is None:
        raise RuntimeError("Local ApiContainer is missing context_provider.")
    context = container.context_provider.get_context(request_id=request_id)
    return container.workspace_services_provider.get_services(context)


def build_container(*, workspace: SqlVideoWorkspace, root_dir: Path = ROOT) -> ApiContainer:
    return build_local_container(root_dir, workspace=workspace)


@contextmanager
def open_local_workspace_services(
    *,
    root_dir: Path = ROOT,
    database_url: str | None = None,
    mysql_home: Path | None = None,
    data_root: Path | None = None,
) -> Iterator[tuple[ApiContainer, WorkspaceServices]]:
    """Bootstrap a Local ApiContainer and its WorkspaceServices for CLI scripts."""
    resolved_db_url = (database_url or os.environ.get("VSUMMARY_DATABASE_URL") or "").strip()
    resolved_mysql_home = mysql_home or (
        Path(os.environ["VSUMMARY_MYSQL_HOME"]) if os.environ.get("VSUMMARY_MYSQL_HOME") else None
    )
    resolved_data_root = data_root or (
        Path(os.environ["VSUMMARY_DATA"]) if os.environ.get("VSUMMARY_DATA") else root_dir / "data" / "local"
    )

    managed_mysql: ManagedLocalMySql | None = None
    sessions = None
    try:
        if resolved_db_url:
            sessions = create_session_factory(DatabaseOptions(url=resolved_db_url))
            active_data_root = resolved_data_root.resolve()
        elif resolved_mysql_home is not None:
            managed_mysql = ManagedLocalMySql(mysql_home=resolved_mysql_home, data_root=data_root)

            def _prepare_workspace_before_migrate(options: DatabaseOptions) -> None:
                nonlocal sessions
                sessions = create_session_factory(options)
                ensure_local_workspace_before_migration(sessions)

            db_options = managed_mysql.start_and_migrate(before_migrate=_prepare_workspace_before_migrate)
            active_data_root = managed_mysql.paths.root
            if sessions is None:
                sessions = create_session_factory(db_options)
        else:
            raise RuntimeError(
                "Local workspace bootstrap requires database_url (or VSUMMARY_DATABASE_URL) "
                "or mysql_home (or VSUMMARY_MYSQL_HOME)."
            )

        workspace_id = SqlVideoWorkspace.get_local_workspace_id(sessions)
        if workspace_id is None:
            workspace_id = SqlControlPlaneRepository(sessions).create_workspace(
                owner_scope_id="local-installation",
                title="VSummary",
            )
        workspace = SqlVideoWorkspace(
            session_factory=sessions,
            blob_store=FileBlobStore(active_data_root / "blobs"),
            cache_root=active_data_root / "cache",
            workspace_id=workspace_id,
        )
        container = build_local_container(root_dir, workspace=workspace)
        services = get_workspace_services(container)
        yield container, services
    finally:
        if sessions is not None:
            sessions.kw["bind"].dispose()
        if managed_mysql is not None:
            managed_mysql.stop()


def run_agent_case(
    *,
    services: WorkspaceServices | None = None,
    container: ApiContainer | None = None,
    session_id: str,
    message: str,
    clear_session: bool = True,
    debug_trace: bool = True,
) -> AgentRunResult:
    if services is None:
        if container is None:
            raise ValueError("Either services or container must be provided.")
        services = get_workspace_services(container)
    service = services.get_agent_graph_service()
    if clear_session:
        service.clear_session(session_id=session_id)

    thinking_summaries: list[str] = []
    tool_rows: list[str] = []
    final_answer = ""
    raw_events: list[dict[str, object]] = []
    trace_payload: dict[str, object] = {}
    started_at = perf_counter()

    for event in service.stream_with_context(
        session_id=session_id,
        user_message=message,
        context_override=None,
        debug_trace=trace_payload if debug_trace else None,
    ):
        raw_events.append(
            {
                "type": event.type,
                "payload": event.payload,
                "elapsed_ms": int((perf_counter() - started_at) * 1000),
            }
        )
        if event.type == "thinking_completed":
            summary = str(event.payload.get("summary", "")).strip()
            if summary:
                thinking_summaries.append(summary)
        elif event.type == "tool_completed":
            tool_rows.append(format_tool_row(event.payload))
        elif event.type == "answer_completed":
            final_answer = str(event.payload.get("message", "")).strip()

    return AgentRunResult(
        session_id=session_id,
        message=message,
        thinking_summaries=thinking_summaries,
        tool_rows=tool_rows,
        final_answer=final_answer,
        raw_events=raw_events,
        debug_trace=trace_payload,
    )


def format_tool_row(payload: dict[str, object]) -> str:
    tool_name = str(payload.get("tool_name", ""))
    status = str(payload.get("status", ""))
    detail = summarize_payload(tool_name, payload.get("payload"))
    return f"- {tool_name} [{status}] {detail}".rstrip()


def summarize_payload(tool_name: str, payload: object) -> str:
    if not isinstance(payload, dict):
        return ""

    if tool_name == "list_series_videos":
        videos = payload.get("videos")
        if isinstance(videos, list):
            titles = [
                str(item.get("title", "")).strip()
                for item in videos
                if isinstance(item, dict) and str(item.get("title", "")).strip()
            ]
            return f"视频数={len(titles)}; titles={titles}"
        return ""

    if tool_name == "get_video_summary":
        title = str(payload.get("title", "")).strip()
        chapters = payload.get("chapters")
        key_takeaways = payload.get("key_takeaways")
        chapter_count = len(chapters) if isinstance(chapters, list) else 0
        takeaway_count = len(key_takeaways) if isinstance(key_takeaways, list) else 0
        return f"title={title}; chapters={chapter_count}; key_takeaways={takeaway_count}"

    if tool_name == "get_video_tools":
        return f"video_id={payload.get('video_id', '')}"

    if tool_name == "get_video_transcript":
        segments = payload.get("segments")
        segment_count = len(segments) if isinstance(segments, list) else 0
        duration_seconds = payload.get("duration_seconds")
        return f"video_id={payload.get('video_id', '')}; segments={segment_count}; duration_seconds={duration_seconds}"

    if tool_name == "video_seek":
        return f"seek_seconds={payload.get('seek_seconds', '')}"

    return json.dumps(payload, ensure_ascii=False)
def summarize_event_order(raw_events: list[dict[str, object]]) -> list[str]:
    order: list[str] = []
    for item in raw_events:
        event_type = str(item.get("type", "")).strip()
        if event_type in {"thinking_delta", "answer_delta"}:
            continue
        payload = item.get("payload")
        if event_type in {"tool_started", "tool_completed"} and isinstance(payload, dict):
            tool_name = str(payload.get("tool_name", "")).strip()
            order.append(f"{event_type}:{tool_name}")
            continue
        order.append(event_type)
    return order
