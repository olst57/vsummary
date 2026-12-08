from __future__ import annotations

import json
import threading
import time

from fastapi.testclient import TestClient

from backend.core.context import WorkspaceContext
from backend.core.ids import new_ulid
from backend.core.request_context import bind_workspace_context
from backend.local.http.app import create_app
from backend.video_summary.infrastructure.persistence.control_plane_repository import SqlControlPlaneRepository
from backend.video_summary.infrastructure.persistence.file_blob_store import FileBlobStore
from backend.video_summary.infrastructure.persistence.job_repository import SqlJobRepository
from backend.video_summary.infrastructure.persistence.sql_video_workspace import SqlVideoWorkspace
from backend.video_summary.library.linked_models import LinkedVideo
from backend.video_summary.library.usecases import GetSeriesMindmap, GetVideoSource, ListVideoLibrary
from tests._api_fixtures import make_api_container, make_workspace_services


def _workspace_setup(mysql_sessions, tmp_path):
    control = SqlControlPlaneRepository(mysql_sessions)
    workspace_id = control.create_workspace(owner_scope_id=f"events-{new_ulid()}", title="SSE Workspace")
    workspace = SqlVideoWorkspace(
        session_factory=mysql_sessions,
        blob_store=FileBlobStore(tmp_path / "blobs"),
        cache_root=tmp_path / "cache",
        workspace_id=workspace_id,
    )
    repo = SqlJobRepository(mysql_sessions)
    return workspace, repo, workspace_id


def test_workspace_watch_snapshot_tracks_library_and_job_progress(mysql_sessions, tmp_path):
    workspace, repo, workspace_id = _workspace_setup(mysql_sessions, tmp_path)
    initial = repo.workspace_watch_snapshot(workspace_id=workspace_id, actor_id="local-user")
    assert initial["active_jobs"] == []

    inbox_id = workspace.ensure_bilibili_inbox_series()
    assert workspace.upsert_linked_video(
        series_id=inbox_id,
        video=LinkedVideo(
            source_id="BV1sse01",
            item_index=1,
            title="SSE Video",
            cover_url="",
            duration_seconds=90,
            source_url="https://www.bilibili.com/video/BV1sse01",
        ),
    ) is True
    after_import = repo.workspace_watch_snapshot(workspace_id=workspace_id, actor_id="local-user")
    assert after_import["library_version"] != initial["library_version"]

    video_id = next(item for item in workspace.list_series() if item.id == inbox_id).videos[0].id
    context = WorkspaceContext(workspace_id=workspace_id, actor_id="local-user", request_id="req-sse-1")
    with bind_workspace_context(context):
        submitted = repo.submit(
            workspace_id=workspace_id,
            resource_type="video",
            resource_id=video_id,
            operation="process_agent_video",
            request_payload={"series_id": inbox_id, "video_id": video_id},
            active_key=f"video:{video_id}:process_agent_video",
            idempotency_scope_id=None,
            idempotency_key=None,
        )

    queued_snapshot = repo.workspace_watch_snapshot(workspace_id=workspace_id, actor_id="local-user")
    assert len(queued_snapshot["active_jobs"]) == 1
    assert queued_snapshot["active_jobs"][0]["job_id"] == submitted.id
    assert queued_snapshot["active_jobs"][0]["status"] == "queued"

    claim = repo.claim(worker_id="sse-worker", lease_seconds=60, operations=frozenset({"process_agent_video"}))
    assert claim is not None
    repo.append_progress(claim, stage="transcribe", progress=62.5, detail="正在识别讲话并转换为文字")

    running_snapshot = repo.workspace_watch_snapshot(workspace_id=workspace_id, actor_id="local-user")
    assert running_snapshot["jobs_version"] != queued_snapshot["jobs_version"]
    assert running_snapshot["active_jobs"][0]["status"] == "running"
    assert running_snapshot["active_jobs"][0]["stage"] == "transcribe"
    assert running_snapshot["active_jobs"][0]["progress"] == 62.5
    assert running_snapshot["active_jobs"][0]["detail"] == "正在识别讲话并转换为文字"

    assert repo.succeed(claim, detail="完成") is True
    finished_snapshot = repo.workspace_watch_snapshot(workspace_id=workspace_id, actor_id="local-user")
    assert finished_snapshot["active_jobs"] == []
    assert finished_snapshot["jobs_version"] != running_snapshot["jobs_version"]


def test_workspace_events_sse_pushes_updates_on_change(mysql_sessions, tmp_path):
    workspace, repo, workspace_id = _workspace_setup(mysql_sessions, tmp_path)
    container = make_api_container(
        job_repository=repo,
        services=make_workspace_services(
            workspace_id=workspace_id,
            list_video_library=ListVideoLibrary(workspace),
            get_video_source=GetVideoSource(workspace),
            get_series_mindmap=GetSeriesMindmap(workspace),
            linked_series_workspace=workspace,
        ),
    )
    client = TestClient(create_app(container))

    def _mutate_soon():
        time.sleep(0.15)
        inbox_id = workspace.ensure_bilibili_inbox_series()
        workspace.upsert_linked_video(
            series_id=inbox_id,
            video=LinkedVideo(
                source_id="BV1sse02",
                item_index=1,
                title="Live Event Video",
                cover_url="",
                duration_seconds=45,
                source_url="https://www.bilibili.com/video/BV1sse02",
            ),
        )

    thread = threading.Thread(target=_mutate_soon, daemon=True)
    thread.start()
    response = client.get("/api/workspace/events", params={"max_events": 2})
    thread.join(timeout=5)

    assert response.status_code == 200
    assert "text/event-stream" in response.headers["content-type"]
    payloads = [
        json.loads(line.removeprefix("data: "))
        for line in response.text.splitlines()
        if line.startswith("data: ")
    ]
    assert len(payloads) == 2
    assert payloads[0]["library_version"] != payloads[1]["library_version"]
