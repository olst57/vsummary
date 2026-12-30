from __future__ import annotations

from contextlib import contextmanager
from dataclasses import replace
from datetime import datetime, timezone
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import MagicMock, Mock, patch

import pytest
import srt
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, event, literal, select, text
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from backend.core.context import WorkspaceContext
from backend.core.errors import ActiveJobConflictError
from backend.core.ids import new_ulid
from backend.core.quota import UsageEstimate
from backend.core.request_context import bind_workspace_context
from backend.local.http.app import create_app
from backend.video_summary.infrastructure.persistence.control_plane_repository import (
    ControlPlaneConflictError,
    SqlControlPlaneRepository,
    SubmittedJob,
)
from backend.video_summary.infrastructure.persistence.current_content_repository import (
    SqlCurrentContentRepository,
)
from backend.video_summary.infrastructure.persistence.execution_context import (
    ContentVersionConflictError,
)
from backend.video_summary.infrastructure.persistence.job_repository import (
    JobSnapshot,
    SqlJobRepository,
)
from backend.video_summary.infrastructure.persistence.models import (
    Artifact,
    Base,
    Job,
    KnowledgeCard,
    KnowledgeCardSet,
    Mindmap,
    OutboxEvent,
    Series,
    StudyPlan,
    Summary,
    SummaryChapter,
    Transcript,
    TranscriptSegment,
    Video,
    VideoContentState,
    Workspace,
)
from backend.video_summary.infrastructure.persistence.sql_video_workspace import (
    SqlVideoWorkspace,
    is_manual_transcript,
)
from backend.video_summary.library.models import (
    LibrarySeriesDTO,
    LibraryVideoCardDTO,
    TranscriptSegmentDTO,
    VideoLibraryDTO,
    VideoSourceDTO,
    VideoTranscriptDTO,
    WorkspaceDTO,
)
from backend.video_summary.library.usecases import (
    GetVideoSource,
    GetVideoTranscript,
    ListVideoLibrary,
    UpdateVideoSummary,
    UpdateVideoTranscript,
)
from tests._api_fixtures import make_api_container, make_workspace_services, mock_service


def _make_sqlite_session_factory():
    engine = create_engine(
        "sqlite+pysqlite:///:memory:",
        future=True,
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )

    @event.listens_for(engine, "connect")
    def _configure_sqlite(dbapi_connection, _connection_record):
        cursor = dbapi_connection.cursor()
        cursor.execute("PRAGMA foreign_keys=ON")
        cursor.close()
        dbapi_connection.create_function(
            "NOW",
            0,
            lambda: datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M:%S"),
        )

    @event.listens_for(engine, "before_cursor_execute", retval=True)
    def _strip_mysql_for_update(_conn, _cursor, statement, parameters, _context, _executemany):
        if " FOR UPDATE" in statement:
            statement = statement.replace(" FOR UPDATE", "")
        return statement, parameters

    Base.metadata.create_all(engine)
    with engine.begin() as conn:
        conn.execute(
            text(
                """CREATE TABLE ai_summaries (
                    video_id VARCHAR(26) PRIMARY KEY,
                    title VARCHAR(1024) NOT NULL,
                    content TEXT NOT NULL,
                    citations JSON NOT NULL,
                    template VARCHAR(64) NOT NULL DEFAULT 'general',
                    status VARCHAR(32) NOT NULL,
                    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
                    updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
                    FOREIGN KEY(video_id) REFERENCES videos(id) ON DELETE CASCADE
                )"""
            )
        )
        conn.execute(
            text(
                """CREATE TABLE ai_summary_visual_evidence (
                    id VARCHAR(26) PRIMARY KEY,
                    video_id VARCHAR(26) NOT NULL,
                    ordinal INTEGER NOT NULL,
                    timestamp_ms INTEGER NOT NULL,
                    text TEXT NOT NULL,
                    FOREIGN KEY(video_id) REFERENCES videos(id) ON DELETE CASCADE
                )"""
            )
        )
        conn.execute(
            text(
                """CREATE TABLE notes (
                    id VARCHAR(26) PRIMARY KEY,
                    video_id VARCHAR(26) NOT NULL,
                    title VARCHAR(1024) NOT NULL,
                    content TEXT NOT NULL,
                    source VARCHAR(32) NOT NULL,
                    row_version INTEGER NOT NULL DEFAULT 1,
                    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
                    updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
                    deleted_at DATETIME NULL,
                    FOREIGN KEY(video_id) REFERENCES videos(id) ON DELETE CASCADE
                )"""
            )
        )
    return sessionmaker(bind=engine, expire_on_commit=False)


def _seed_video(
    session_factory,
    *,
    workspace_id: str = "ws-1",
    series_id: str = "series-1",
    video_id: str = "video-1",
    content_version: int = 1,
    source_type: str = "manual_srt",
    with_raw_srt_artifact: bool = True,
    with_summary: bool = True,
    with_derived: bool = True,
    segments: list[tuple[int, int, str]] | None = None,
) -> dict[str, str | None]:
    raw_srt_artifact_id = new_ulid() if with_raw_srt_artifact else None
    now = datetime.now(timezone.utc)
    if segments is None:
        segments = [(0, 5000, "第一句"), (5000, 12500, "第二句")]
    with session_factory.begin() as session:
        if session.get(Workspace, workspace_id) is None:
            session.add(Workspace(id=workspace_id, owner_scope_id="local-installation", title="Test WS"))
            session.flush()
        if session.get(Series, series_id) is None:
            next_pos = session.execute(
                text("SELECT COALESCE(MAX(position), -1) + 1 FROM series WHERE workspace_id=:ws"),
                {"ws": workspace_id},
            ).scalar_one()
            session.add(
                Series(
                    id=series_id,
                    workspace_id=workspace_id,
                    title="Test Series",
                    position=int(next_pos),
                    source_kind="local",
                    storage_mode="copy",
                )
            )
            session.flush()
        session.add(
            Video(
                id=video_id,
                series_id=series_id,
                title="Test Video",
                source_kind="video",
                duration_ms=12500,
                content_version=content_version,
            )
        )
        session.flush()
        if raw_srt_artifact_id is not None:
            session.add(
                Artifact(
                    id=raw_srt_artifact_id,
                    workspace_id=workspace_id,
                    video_id=video_id,
                    content_version=content_version,
                    kind="raw_srt",
                    blob_key=f"artifacts/{video_id}/raw_srt/manual.srt",
                    sha256="a" * 64,
                    byte_size=42,
                    media_type="application/x-subrip",
                )
            )
        session.flush()
        session.add(
            Transcript(
                video_id=video_id,
                content_version=content_version,
                language="zh",
                source_type=source_type,
                duration_ms=12500,
                raw_srt_artifact_id=raw_srt_artifact_id,
            )
        )
        for ordinal, (start_ms, end_ms, seg_text) in enumerate(segments):
            session.add(
                TranscriptSegment(
                    id=new_ulid(),
                    video_id=video_id,
                    content_version=content_version,
                    ordinal=ordinal,
                    start_ms=start_ms,
                    end_ms=end_ms,
                    text=seg_text,
                )
            )
        if with_summary:
            summary_payload = {
                "title": "Test Video",
                "one_sentence_summary": "一句话总结",
                "core_problem": "核心问题",
                "key_takeaways": ["要点一"],
                "chapters": [
                    {
                        "id": "ch-1",
                        "title": "第一章",
                        "start_seconds": 0.0,
                        "end_seconds": 12.5,
                        "summary": "第一章总结",
                        "key_points": ["关键点"],
                    }
                ],
            }
            session.add(
                Summary(
                    video_id=video_id,
                    content_version=content_version,
                    title="Test Video",
                    markdown="# Test Video\n",
                    payload=summary_payload,
                    content_format_version=1,
                )
            )
            session.add(
                SummaryChapter(
                    id=new_ulid(),
                    video_id=video_id,
                    content_version=content_version,
                    ordinal=0,
                    title="第一章",
                    start_ms=0,
                    end_ms=12500,
                    body="第一章总结",
                    payload=summary_payload["chapters"][0],
                )
            )
        session.add(
            VideoContentState(
                video_id=video_id,
                content_version=content_version,
                transcript_version=content_version,
                summary_version=content_version if with_summary else 0,
                cards_version=content_version if with_derived else 0,
                mindmap_version=content_version if with_derived else 0,
            )
        )
        if with_derived:
            session.add(
                KnowledgeCardSet(
                    video_id=video_id,
                    content_version=content_version,
                    title="Cards",
                    status="ready",
                )
            )
            session.add(
                KnowledgeCard(
                    id=new_ulid(),
                    video_id=video_id,
                    ordinal=0,
                    title="Card 1",
                    kind="concept",
                    summary="Summary",
                    details="Details",
                    tags=["t1"],
                    keywords=["k1"],
                    related_card_ids=[],
                )
            )
            session.add(
                Mindmap(
                    id=new_ulid(),
                    video_id=video_id,
                    content_version=content_version,
                    title="Mindmap",
                    payload={"id": "root", "title": "Root", "children": []},
                    row_version=1,
                )
            )
            session.add(
                StudyPlan(
                    id=new_ulid(),
                    video_id=video_id,
                    content_version=content_version,
                    title="Plan",
                    payload={"id": "plan-1", "sessions": [{"index": 1}], "progress": {"1": "2026-12-30"}},
                )
            )
            session.execute(
                text(
                    """INSERT INTO ai_summaries (video_id, title, content, citations, template, status, created_at, updated_at)
                    VALUES (:video, 'AI Title', 'AI Body', '[]', 'general', 'ready', :now, :now)"""
                ),
                {"video": video_id, "now": now},
            )
            session.execute(
                text(
                    """INSERT INTO ai_summary_visual_evidence (id, video_id, ordinal, timestamp_ms, text)
                    VALUES (:id, :video, 0, 1000, 'Slide text')"""
                ),
                {"id": new_ulid(), "video": video_id},
            )
    return {
        "workspace_id": workspace_id,
        "series_id": series_id,
        "video_id": video_id,
        "raw_srt_artifact_id": raw_srt_artifact_id,
    }


def _patch_sqlite_now(monkeypatch):
    now = datetime.now(timezone.utc)
    monkeypatch.setattr(
        "backend.video_summary.infrastructure.persistence.current_content_repository.func.now",
        lambda: literal(now),
    )
    monkeypatch.setattr(
        "backend.video_summary.infrastructure.persistence.job_repository._database_now",
        lambda _session: now,
    )
    monkeypatch.setattr(
        "backend.video_summary.infrastructure.persistence.control_plane_repository._database_now",
        lambda _session: now,
    )


def _make_workspace(session_factory, tmp_path: Path, workspace_id: str = "ws-1") -> SqlVideoWorkspace:
    ws = SqlVideoWorkspace(
        session_factory=session_factory,
        blob_store=Mock(),
        cache_root=tmp_path / "cache",
        workspace_id=workspace_id,
    )
    ws._rag_source = Mock()
    return ws


# ---------------------------------------------------------------------------
# H1: _current_payload, update_video_transcript, has_manual_transcript
# ---------------------------------------------------------------------------


def test_h1_current_payload_and_update_video_transcript_preserve_raw_srt_and_update_source_and_duration(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    _patch_sqlite_now(monkeypatch)
    sf = _make_sqlite_session_factory()
    seeded = _seed_video(sf, source_type="manual_srt", with_raw_srt_artifact=True)
    ws = _make_workspace(sf, tmp_path)

    payload = ws._current_payload("series-1", "video-1")
    assert payload is not None
    assert payload["transcript"]["raw_srt_artifact_id"] == seeded["raw_srt_artifact_id"]

    edited_md = "# Test Video 转写稿\n\n## 原文转写\n\n### 00:01 - 00:20\n修改后的内容\n"
    updated = ws.update_video_transcript("series-1", "video-1", markdown=edited_md)

    assert updated is not None
    assert updated.duration_seconds == 20.0
    assert len(updated.segments) == 1
    assert updated.segments[0].text == "修改后的内容"

    with sf() as session:
        tr = session.get(Transcript, "video-1")
        assert tr is not None
        assert tr.source_type == "manual_edited"
        assert tr.raw_srt_artifact_id == seeded["raw_srt_artifact_id"]
        assert tr.duration_ms == 20000


def test_h1_update_video_transcript_keeps_existing_duration_if_segments_empty(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    _patch_sqlite_now(monkeypatch)
    sf = _make_sqlite_session_factory()
    _seed_video(sf, source_type="generated", with_raw_srt_artifact=False)
    ws = _make_workspace(sf, tmp_path)
    monkeypatch.setattr(
        "backend.video_summary.infrastructure.persistence.sql_video_workspace.parse_transcript_markdown",
        lambda _md: [],
    )

    ws.update_video_transcript("series-1", "video-1", markdown="# Test Video 转写稿\n\n## 原文转写\n")

    with sf() as session:
        tr = session.get(Transcript, "video-1")
        assert tr is not None
        assert tr.source_type == "manual_edited"
        assert tr.duration_ms == 12500


def test_h1_has_manual_transcript_projection(tmp_path: Path) -> None:
    assert is_manual_transcript("manual", None) is True
    assert is_manual_transcript("manual_srt", None) is True
    assert is_manual_transcript("manual_edited", None) is True
    assert is_manual_transcript("generated", "art-1") is True
    assert is_manual_transcript("asr", "art-1") is True
    assert is_manual_transcript("generated", None) is False
    assert is_manual_transcript("asr", None) is False

    sf = _make_sqlite_session_factory()
    _seed_video(sf, video_id="v-manual-edited", source_type="manual_edited", with_raw_srt_artifact=False)
    _seed_video(sf, video_id="v-raw-srt", source_type="generated", with_raw_srt_artifact=True)
    _seed_video(sf, video_id="v-auto", source_type="generated", with_raw_srt_artifact=False)
    ws = _make_workspace(sf, tmp_path)

    assert ws.has_manual_transcript("series-1", "v-manual-edited") is True
    assert ws.has_manual_transcript("series-1", "v-raw-srt") is True
    assert ws.has_manual_transcript("series-1", "v-auto") is False


# ---------------------------------------------------------------------------
# H2 / H5: publish() light-edit vs full-regeneration & videos.py markdown/VTT
# ---------------------------------------------------------------------------


def test_h2_h5_light_edit_preserves_derived_artifacts_and_full_regen_invalidates_all(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    _patch_sqlite_now(monkeypatch)
    sf = _make_sqlite_session_factory()
    _seed_video(sf, with_derived=True)
    ws = _make_workspace(sf, tmp_path)

    # 1. Light transcript edit -> keeps study_plans (+progress), mindmaps, knowledge_cards, ai_summaries, visual_evidence
    ws.update_video_transcript(
        "series-1",
        "video-1",
        markdown="# Test Video 转写稿\n\n## 原文转写\n\n### 00:00 - 00:10\n微调后的逐字稿\n",
    )

    with sf() as session:
        video = session.get(Video, "video-1")
        state = session.get(VideoContentState, "video-1")
        assert video.content_version == 2
        assert state.content_version == 2
        assert state.transcript_version == 2
        assert state.summary_version == 2
        assert state.cards_version == 1
        assert state.mindmap_version == 1
        plan = session.scalar(select(StudyPlan).where(StudyPlan.video_id == "video-1"))
        assert plan is not None and plan.payload["progress"] == {"1": "2026-12-30"}
        assert session.scalar(select(Mindmap).where(Mindmap.video_id == "video-1")) is not None
        assert session.scalar(select(KnowledgeCard).where(KnowledgeCard.video_id == "video-1")) is not None
        assert session.scalar(select(KnowledgeCardSet).where(KnowledgeCardSet.video_id == "video-1")) is not None
        assert session.execute(text("SELECT COUNT(*) FROM ai_summaries WHERE video_id='video-1'")).scalar() == 1
        assert (
            session.execute(text("SELECT COUNT(*) FROM ai_summary_visual_evidence WHERE video_id='video-1'")).scalar()
            == 1
        )
        outbox = session.scalars(select(OutboxEvent).where(OutboxEvent.event_type == "content_published")).all()
        assert len(outbox) == 1
        assert outbox[0].payload == {"video_id": "video-1", "content_version": 2}

    # 2. Full regeneration publish (invalidate_derived=True default) -> deletes ALL derived tables including ai_summaries & visual_evidence
    control = SqlControlPlaneRepository(sf)
    content_repo = SqlCurrentContentRepository(sf)
    job = control.submit_job(
        workspace_id="ws-1",
        resource_type="video",
        resource_id="video-1",
        operation="generate_summary",
        request_payload={"series_id": "series-1"},
        active_key="video:video-1:content_write",
    )
    regen_payload = ws._current_payload("series-1", "video-1")
    content_repo.stage(job_id=job.id, video_id="video-1", payload=regen_payload)
    published = content_repo.publish(job_id=job.id)
    assert published.content_version == 3

    with sf() as session:
        state = session.get(VideoContentState, "video-1")
        assert state.content_version == 3
        assert state.cards_version == 0
        assert state.mindmap_version == 0
        assert session.scalar(select(StudyPlan).where(StudyPlan.video_id == "video-1")) is None
        assert session.scalar(select(Mindmap).where(Mindmap.video_id == "video-1")) is None
        assert session.scalar(select(KnowledgeCard).where(KnowledgeCard.video_id == "video-1")) is None
        assert session.scalar(select(KnowledgeCardSet).where(KnowledgeCardSet.video_id == "video-1")) is None
        assert session.execute(text("SELECT COUNT(*) FROM ai_summaries WHERE video_id='video-1'")).scalar() == 0
        assert (
            session.execute(text("SELECT COUNT(*) FROM ai_summary_visual_evidence WHERE video_id='video-1'")).scalar()
            == 0
        )


def test_h2_videos_transcript_markdown_passes_include_ms_and_subtitles_vtt_returns_404_on_value_error(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    transcript = VideoTranscriptDTO(
        series_id="s1",
        video_id="v1",
        title="Demo",
        duration_seconds=10.5,
        segments=[TranscriptSegmentDTO(start_seconds=0.25, end_seconds=1.75, text="Hello")],
    )
    container = make_api_container(
        services=make_workspace_services(
            get_video_transcript=mock_service(GetVideoTranscript, run=transcript),
            linked_series_workspace=mock_service(SqlVideoWorkspace, get_video_title="Demo"),
        )
    )
    client = TestClient(create_app(container))

    captured: dict[str, object] = {}

    def _stub_render(payload, *, include_ms: bool = False):
        captured["payload"] = payload
        captured["include_ms"] = include_ms
        return "# Demo Transcript\n"

    monkeypatch.setattr("backend.api.routes.videos.render_transcript_markdown", _stub_render)
    resp = client.get("/api/videos/s1/v1/transcript/markdown")
    assert resp.status_code == 200
    assert captured["include_ms"] is True

    # Blank-text segment raises ValueError in render_webvtt -> route returns HTTP 404
    bad_transcript = VideoTranscriptDTO(
        series_id="s1",
        video_id="v1",
        title="Demo",
        duration_seconds=10.0,
        segments=[TranscriptSegmentDTO(start_seconds=0.0, end_seconds=1.0, text="   ")],
    )
    container_bad = make_api_container(
        services=make_workspace_services(
            get_video_transcript=mock_service(GetVideoTranscript, run=bad_transcript),
            linked_series_workspace=mock_service(SqlVideoWorkspace, get_video_title="Demo"),
        )
    )
    resp_vtt = TestClient(create_app(container_bad)).get("/api/videos/s1/v1/subtitles.vtt")
    assert resp_vtt.status_code == 404


# ---------------------------------------------------------------------------
# H3: SRTParseError -> 400, srt-and-generate / restore-auto 409, estimate_usage
# ---------------------------------------------------------------------------


def test_h3_srt_upload_catches_srt_parse_error_as_400(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    source_file = tmp_path / "video.mp4"
    source_file.write_bytes(b"video")
    source_dto = VideoSourceDTO(
        series_id="s1",
        video_id="v1",
        title="Demo",
        source_name="video.mp4",
        source_path=source_file,
        output_dir=tmp_path,
        processed=False,
    )
    container = make_api_container(
        services=make_workspace_services(
            get_video_source=mock_service(GetVideoSource, run=source_dto),
            linked_series_workspace=mock_service(SqlVideoWorkspace, get_video_title="Demo"),
        )
    )
    monkeypatch.setattr(
        "backend.api.routes.videos.parse_srt_transcript",
        Mock(side_effect=srt.SRTParseError(0, 1, "bad srt")),
    )
    client = TestClient(create_app(container))
    resp = client.post(
        "/api/videos/s1/v1/transcript/srt-and-generate",
        files={"file": ("sub.srt", b"not-valid-srt", "text/plain")},
    )
    assert resp.status_code == 400


def test_h3_h4_srt_and_restore_auto_return_409_on_active_job_and_cross_op_conflicts(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    _patch_sqlite_now(monkeypatch)
    sf = _make_sqlite_session_factory()
    _seed_video(sf, workspace_id="workspace-1")
    job_repo = SqlJobRepository(sf)

    source_file = tmp_path / "video.mp4"
    source_file.write_bytes(b"video")
    source_dto = VideoSourceDTO(
        series_id="series-1",
        video_id="video-1",
        title="Test Video",
        source_name="video.mp4",
        source_path=source_file,
        output_dir=tmp_path,
        processed=False,
    )
    library = VideoLibraryDTO(
        WorkspaceDTO("workspace-1", "Test WS"),
        [
            LibrarySeriesDTO(
                "series-1",
                "Test Series",
                [LibraryVideoCardDTO("video-1", "Test Video", "video.mp4", False, "pending")],
            )
        ],
    )
    container = make_api_container(
        job_repository=job_repo,
        services=make_workspace_services(
            workspace_id="workspace-1",
            list_video_library=mock_service(ListVideoLibrary, run=library),
            get_video_source=mock_service(GetVideoSource, run=source_dto),
            linked_series_workspace=mock_service(SqlVideoWorkspace, get_video_title="Test Video"),
        ),
    )
    client = TestClient(create_app(container))

    # 1. Start generate_summary -> 202 with unified active_key
    r1 = client.post("/api/videos/series-1/video-1/generate", json={"processing_mode": "summary"})
    assert r1.status_code == 202
    job_id = r1.json()["job_id"]
    with sf() as session:
        job = session.get(Job, job_id)
        assert job.active_key == "video:video-1:content_write"

    # 2. Same-operation retry -> 202 idempotent
    r_same = client.post("/api/videos/series-1/video-1/generate", json={"processing_mode": "summary"})
    assert r_same.status_code == 202
    assert r_same.json()["job_id"] == job_id

    # 3. Cross-operation generate_transcript -> 409
    r_cross = client.post("/api/videos/series-1/video-1/generate", json={"processing_mode": "transcript"})
    assert r_cross.status_code == 409

    # 4. Cross-operation process_agent_video -> 409
    r_agent = client.post("/api/agent/series/series-1/process", json={"video_ids": ["video-1"]})
    assert r_agent.status_code == 409

    # 5. srt-and-generate with active job -> 409 (MUST NOT reuse old job!)
    valid_srt = b"1\n00:00:00,000 --> 00:00:02,000\nHello world\n"
    r_srt = client.post(
        "/api/videos/series-1/video-1/transcript/srt-and-generate",
        files={"file": ("manual.srt", valid_srt, "text/plain")},
    )
    assert r_srt.status_code == 409

    # 6. restore-auto-and-generate with active job -> 409 (MUST NOT reuse old job!)
    r_restore = client.post("/api/videos/series-1/video-1/transcript/restore-auto-and-generate")
    assert r_restore.status_code == 409

    # 7. Also verify SqlJobRepository.submit directly with bound WorkspaceContext raises ControlPlaneConflictError
    ctx = WorkspaceContext("workspace-1", "actor-1", "req-1")
    with bind_workspace_context(ctx):
        with pytest.raises(ControlPlaneConflictError):
            job_repo.submit(
                workspace_id="workspace-1",
                resource_type="video",
                resource_id="video-1",
                operation="generate_summary",
                request_payload={"manual_transcript": {"raw_srt": "x", "filename": "a.srt"}},
                active_key="video:video-1:content_write",
                idempotency_scope_id=None,
                idempotency_key=None,
            )
        with pytest.raises(ControlPlaneConflictError):
            job_repo.submit(
                workspace_id="workspace-1",
                resource_type="video",
                resource_id="video-1",
                operation="generate_summary",
                request_payload={"use_saved_manual_transcript": False},
                active_key="video:video-1:content_write",
                idempotency_scope_id=None,
                idempotency_key=None,
            )


def test_h3_estimate_usage_sets_transcript_available_before_usage_estimator(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _patch_sqlite_now(monkeypatch)
    sf = _make_sqlite_session_factory()
    # v-no-tr has no transcript_version (0), v-has-tr has transcript_version=1
    _seed_video(sf, video_id="v-no-tr", content_version=0, with_summary=False, with_derived=False)
    with sf.begin() as session:
        session.get(VideoContentState, "v-no-tr").transcript_version = 0
    _seed_video(sf, video_id="v-has-tr", content_version=1, with_summary=True, with_derived=False)

    seen_estimates: list[bool | None] = []

    def _estimator(_ctx, _rt, _rid, _op, estimate: UsageEstimate):
        seen_estimates.append(estimate.transcript_available)
        return estimate

    repo = SqlJobRepository(sf, usage_estimator=_estimator)
    ctx = WorkspaceContext("ws-1", "actor-1", "req-1")

    with bind_workspace_context(ctx):
        # manual_transcript on a video without saved transcript -> True BEFORE _usage_estimator
        est_manual = repo.estimate_usage(
            ctx,
            "video",
            "v-no-tr",
            "op-1",
            processing_mode="summary",
            operation="generate_summary",
            manual_transcript={"raw_srt": "1\n00:00:00,000 --> 00:00:01,000\nhi\n", "filename": "a.srt"},
        )
        assert est_manual.transcript_available is True
        assert seen_estimates[-1] is True

        # use_saved_manual_transcript=False on a video WITH saved transcript -> False BEFORE _usage_estimator
        est_restore = repo.estimate_usage(
            ctx,
            "video",
            "v-has-tr",
            "op-2",
            processing_mode="summary",
            operation="generate_summary",
            use_saved_manual_transcript=False,
        )
        assert est_restore.transcript_available is False
        assert seen_estimates[-1] is False


# ---------------------------------------------------------------------------
# H4: Sync edits active_key=None, active job conflict -> 409, optimistic locking -> 409, cancel fix
# ---------------------------------------------------------------------------


def test_h4_sync_edits_use_no_active_key_and_return_409_on_active_job_or_version_conflict(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    _patch_sqlite_now(monkeypatch)
    sf = _make_sqlite_session_factory()
    _seed_video(sf, content_version=1, with_summary=True, with_derived=True)
    ws = _make_workspace(sf, tmp_path)
    control = SqlControlPlaneRepository(sf)

    # 1. Normal sync edit succeeds and writes active_key=None on the edit job
    ws.update_video_transcript(
        "series-1",
        "video-1",
        markdown="# Test Video 转写稿\n\n## 原文转写\n\n### 00:00 - 00:05\n编辑一次\n",
    )
    with sf() as session:
        edit_job = session.scalar(select(Job).where(Job.operation == "transcript_edit"))
        assert edit_job is not None
        assert edit_job.active_key is None
        assert edit_job.status == "succeeded"

    # 2. Active content-write job in any active status (including waiting_children) blocks sync edit with ActiveJobConflictError -> 409
    active_job = control.submit_job(
        workspace_id="ws-1",
        resource_type="video",
        resource_id="video-1",
        operation="generate_transcript",
        request_payload={"series_id": "series-1"},
        active_key="video:video-1:content_write",
    )
    with pytest.raises(ActiveJobConflictError):
        ws.update_video_transcript(
            "series-1",
            "video-1",
            markdown="# Test Video 转写稿\n\n## 原文转写\n\n### 00:00 - 00:05\n并发编辑\n",
        )

    # Finish active job so we can test optimistic version conflict
    with sf.begin() as session:
        row = session.get(Job, active_job.id)
        row.status = "succeeded"
        row.active_key = None

    # 3. Optimistic locking: expected_content_version mismatch -> ContentVersionConflictError
    payload = ws._current_payload("series-1", "video-1")
    with pytest.raises(ContentVersionConflictError):
        ws._publish_manual_content(
            "series-1",
            "video-1",
            payload,
            "transcript_edit",
            expected_content_version=999,
        )

    # 4. Route-level HTTP 409 mapping for PUT /transcript and PUT /summary (including ContentVersionConflictError which subclasses ValueError!)
    for exc in (
        ControlPlaneConflictError("conflict"),
        ContentVersionConflictError("stale version"),
        ActiveJobConflictError("active job"),
    ):
        tr_uc = mock_service(UpdateVideoTranscript)
        tr_uc.run.side_effect = exc
        su_uc = mock_service(UpdateVideoSummary)
        su_uc.run.side_effect = exc
        container = make_api_container(
            services=make_workspace_services(
                update_video_transcript=tr_uc,
                update_video_summary=su_uc,
            )
        )
        client = TestClient(create_app(container))
        r_tr = client.put("/api/videos/series-1/video-1/transcript", json={"markdown": "# T 转写稿\n"})
        r_su = client.put("/api/videos/series-1/video-1/summary", json={"markdown": "# T\n"})
        assert r_tr.status_code == 409
        assert r_su.status_code == 409


def test_h4_cancel_video_generation_cancels_all_content_writes_and_never_cancels_other_ops(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _patch_sqlite_now(monkeypatch)
    sf = _make_sqlite_session_factory()
    _seed_video(sf, workspace_id="workspace-1")
    job_repo = SqlJobRepository(sf)

    # Seed two active content-write jobs (legacy scenario without unified key) AND a mindmap + download job
    with sf.begin() as session:
        session.add_all(
            [
                Job(
                    id="job-sum",
                    workspace_id="workspace-1",
                    resource_type="video",
                    resource_id="video-1",
                    operation="generate_summary",
                    status="running",
                    request_payload={},
                    active_key=None,
                ),
                Job(
                    id="job-tr",
                    workspace_id="workspace-1",
                    resource_type="video",
                    resource_id="video-1",
                    operation="generate_transcript",
                    status="queued",
                    request_payload={},
                    active_key=None,
                ),
                Job(
                    id="job-mm",
                    workspace_id="workspace-1",
                    resource_type="video",
                    resource_id="video-1",
                    operation="generate_video_mindmap",
                    status="running",
                    request_payload={},
                    active_key="video:video-1:generate_video_mindmap",
                ),
                Job(
                    id="job-dl",
                    workspace_id="workspace-1",
                    resource_type="video",
                    resource_id="video-1",
                    operation="download_linked_video",
                    status="queued",
                    request_payload={},
                    active_key="video:video-1:download_linked_video",
                ),
            ]
        )

    container = make_api_container(
        job_repository=job_repo,
        services=make_workspace_services(workspace_id="workspace-1"),
    )
    client = TestClient(create_app(container))
    resp = client.post("/api/videos/series-1/video-1/generate/cancel")
    assert resp.status_code == 200
    body = resp.json()
    assert set(body.keys()) == {"status", "job_id"}
    assert body["job_id"] == "job-sum"
    assert body["status"] == "cancelling"

    with sf() as session:
        assert session.get(Job, "job-sum").status == "cancelling"
        assert session.get(Job, "job-tr").status == "cancelled"
        # Non-content-write jobs MUST NOT be cancelled
        assert session.get(Job, "job-mm").status == "running"
        assert session.get(Job, "job-dl").status == "queued"

    # When only non-content-write jobs remain active, cancel returns 404
    with sf.begin() as session:
        session.get(Job, "job-sum").status = "cancelled"
    resp_none = client.post("/api/videos/series-1/video-1/generate/cancel")
    assert resp_none.status_code == 404


# ---------------------------------------------------------------------------
# H6: waiting_children guards, series summary estimate, defensive deleted_at IS NULL
# ---------------------------------------------------------------------------


def test_h6_waiting_children_blocks_delete_and_is_cancellable(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    _patch_sqlite_now(monkeypatch)
    sf = _make_sqlite_session_factory()
    _seed_video(sf)
    ws = _make_workspace(sf, tmp_path)
    job_repo = SqlJobRepository(sf)

    with sf.begin() as session:
        session.add(
            Job(
                id="job-batch",
                workspace_id="ws-1",
                resource_type="series",
                resource_id="series-1",
                operation="generate_series_batch",
                status="waiting_children",
                request_payload={},
                active_key="series:series-1:generate_series_batch",
            )
        )

    with pytest.raises(ActiveJobConflictError):
        ws.delete_video("series-1", "video-1")
    with pytest.raises(ActiveJobConflictError):
        ws.delete_series("series-1")

    cancelled = job_repo.request_cancel_for_resource(
        workspace_id="ws-1",
        resource_id="series-1",
        operation="generate_series_batch",
    )
    assert cancelled is not None
    assert cancelled.id == "job-batch"
    assert cancelled.status == "cancelling"


def test_h6_estimate_usage_series_summary_counts_transcript_only_videos_and_excludes_deleted_series() -> None:
    sf = _make_sqlite_session_factory()
    # v1: transcript-only (content_version=1, transcript_version=1, summary_version=0) -> MUST be pending!
    _seed_video(sf, series_id="s-active", video_id="v1", content_version=1, with_summary=False, with_derived=False)
    # v2: already summarized (content_version=1, transcript_version=1, summary_version=1) -> NOT pending
    _seed_video(sf, series_id="s-active", video_id="v2", content_version=1, with_summary=True, with_derived=False)
    # v3: brand new (content_version=0, no VideoContentState) -> pending
    with sf.begin() as session:
        session.add(Video(id="v3", series_id="s-active", title="V3", source_kind="video", content_version=0))
    # Deleted series with an active video row -> MUST be excluded by Series.deleted_at IS NULL
    _seed_video(sf, series_id="s-deleted", video_id="v-del-series", content_version=0, with_summary=False, with_derived=False)
    with sf.begin() as session:
        session.get(Series, "s-deleted").deleted_at = datetime.now(timezone.utc)

    repo = SqlJobRepository(sf)
    ctx = WorkspaceContext("ws-1", "actor-1", "req-1")
    est = repo.estimate_usage(ctx, "series", "s-active", "op-series", processing_mode="summary", operation="generate_series_batch")
    assert est.units == 2
    child_ids = {child.operation_id.split(":")[-1] for child in est.children}
    assert child_ids == {"v1", "v3"}

    est_deleted_series = repo.estimate_usage(ctx, "series", "s-deleted", "op-del", processing_mode="summary")
    assert est_deleted_series.units == 0
    est_video_in_deleted_series = repo.estimate_usage(ctx, "video", "v-del-series", "op-del-v", processing_mode="summary")
    assert est_video_in_deleted_series.units == 0


def test_h6_soft_deleted_series_hides_video_transcript_summary_ai_summary_artifacts_and_mindmap(
    tmp_path: Path,
) -> None:
    sf = _make_sqlite_session_factory()
    _seed_video(sf, series_id="s-gone", video_id="v-gone", with_summary=True, with_derived=True)
    with sf.begin() as session:
        session.get(Series, "s-gone").deleted_at = datetime.now(timezone.utc)

    ws = _make_workspace(sf, tmp_path)
    assert ws.get_video_summary("s-gone", "v-gone") is None
    assert ws.get_video_transcript("s-gone", "v-gone") is None
    assert ws.get_video_ai_summary("s-gone", "v-gone") is None
    assert ws.update_video_ai_summary("s-gone", "v-gone", title="T", content="C") is None
    assert ws.get_video_mindmap("s-gone", "v-gone") is None
    assert ws.get_video_study_plan("s-gone", "v-gone") is None
    assert ws._current_payload("s-gone", "v-gone") is None
    assert ws.has_manual_transcript("s-gone", "v-gone") is False
    assert ws.materialize_artifact(video_id="v-gone", kind="raw_srt", filename="manual.srt") is None
    assert ws.list_artifacts(video_id="v-gone", kind="raw_srt") == []


# ---------------------------------------------------------------------------
# M7: subtitle_url & preview_url encoding, ?v={content_version}, exportable segment check
# ---------------------------------------------------------------------------


def test_m7_workspace_tools_encodes_urls_appends_version_and_checks_exportable_segments(
    tmp_path: Path,
) -> None:
    sf = _make_sqlite_session_factory()
    special_series = "series/a b#1"
    special_video = "vid/x y?2"

    # 1. Valid exportable segment -> encoded subtitle_url with ?v={content_version} and encoded preview_url
    _seed_video(
        sf,
        series_id=special_series,
        video_id=special_video,
        content_version=7,
        segments=[(1000, 3500, "有效字幕")],
        with_derived=False,
    )
    with sf.begin() as session:
        session.execute(
            text(
                """INSERT INTO external_media_references (video_id, source_path, created_at, updated_at)
                VALUES (:video, '/tmp/demo.mp4', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)"""
            ),
            {"video": special_video},
        )
    ws = _make_workspace(sf, tmp_path)
    tools = ws.get_video_workspace_tools(special_series, special_video)
    assert tools is not None
    assert tools.preview.preview_url == "/api/videos/series%2Fa%20b%231/vid%2Fx%20y%3F2/preview"
    assert tools.preview.subtitle_url == "/api/videos/series%2Fa%20b%231/vid%2Fx%20y%3F2/subtitles.vtt?v=7"

    # 2. Only non-exportable segments (zero duration or whitespace text) -> subtitle_url MUST be None
    _seed_video(
        sf,
        series_id="s-empty-sub",
        video_id="v-empty-sub",
        content_version=3,
        segments=[(1000, 1000, "零时长"), (2000, 4000, "   ")],
        with_derived=False,
    )
    tools_empty = ws.get_video_workspace_tools("s-empty-sub", "v-empty-sub")
    assert tools_empty is not None
    assert tools_empty.has_transcript is True
    assert tools_empty.preview.subtitle_url is None


def test_h4_bootstrap_series_batch_uses_unified_content_write_active_key() -> None:
    bootstrap_path = Path(__file__).resolve().parents[4] / "src" / "backend" / "api" / "di" / "bootstrap.py"
    source = bootstrap_path.read_text(encoding="utf-8")
    assert 'active_key=f"video:{video.id}:content_write"' in source
    assert 'active_key=f"video:{video.id}:{child_operation}"' not in source

