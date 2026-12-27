"""Regression tests for AI summary pipeline fixes (issues 1-6)."""

from __future__ import annotations

import asyncio
from contextlib import contextmanager
import json
import threading
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock, Mock

from fastapi.testclient import TestClient
import pytest

from backend.api.common.app import create_app
from backend.core.citations import CitationReference, CitationSlot
from backend.video_summary.domain.models import Transcript, TranscriptSegment, VideoAsset
from backend.video_summary.generation.cancellation import GenerationCancellationContext
from backend.video_summary.generation.ports import NoVideoFramesError
from backend.video_summary.generation.usecases.generate_summary import GenerateCancelledError
from backend.video_summary.infrastructure.concurrent_ai_summary_runner import ConcurrentAiSummaryRunner
from backend.video_summary.infrastructure.persistence.job_repository import SqlJobRepository
from backend.video_summary.infrastructure.persistence.sql_video_workspace import SqlVideoWorkspace
from backend.video_summary.library.models import (
    GeneratedVideoAiNoteDTO,
    TranscriptSegmentDTO,
    VideoTranscriptDTO,
)
from backend.video_summary.library.note_images import materialize_note_frames
from backend.video_summary.library.usecases.ai_summary import GenerateVideoAiSummary
from tests._api_fixtures import make_api_container, make_workspace_services
from tests._job_fixtures import job_snapshot


def _make_stub_workspace_for_tools(row: dict[str, object]) -> SqlVideoWorkspace:
    class FakeResult:
        def mappings(self):
            return self

        def first(self):
            return row

    class FakeSession:
        def execute(self, _stmt, _params=None):
            return FakeResult()

    @contextmanager
    def session_factory():
        yield FakeSession()

    ws = SqlVideoWorkspace.__new__(SqlVideoWorkspace)
    ws._sessions = session_factory
    ws._workspace_id = "ws-1"
    ws._media_preview_enabled = True
    ws.is_audio_only_media = lambda _s, _v: False
    return ws


def test_ai_summary_tool_status_reflects_transcript_and_running_job() -> None:
    base = {
        "has_source": True,
        "has_summary": False,
        "has_transcript": False,
        "has_cards": False,
        "has_mindmap": False,
        "has_ai_summary": False,
        "ai_summary_running": False,
        "has_notes": False,
        "has_study_plan": False,
        "has_courseware": False,
    }

    blocked = _make_stub_workspace_for_tools(base).get_video_workspace_tools("s1", "v1")
    assert blocked is not None
    assert blocked.ai_summary.available is False
    assert blocked.ai_summary.status == "blocked"
    assert blocked.has_transcript is False

    available = _make_stub_workspace_for_tools({**base, "has_transcript": True}).get_video_workspace_tools("s1", "v1")
    assert available is not None
    assert available.ai_summary.available is True
    assert available.ai_summary.status == "available"
    assert available.has_transcript is True

    running = _make_stub_workspace_for_tools(
        {**base, "has_transcript": True, "ai_summary_running": True}
    ).get_video_workspace_tools("s1", "v1")
    assert running is not None
    assert running.ai_summary.available is True
    assert running.ai_summary.status == "running"


def test_knowledge_cards_tool_status_reflects_running_and_legacy_cards() -> None:
    base = {
        "has_source": True,
        "has_summary": False,
        "has_transcript": False,
        "has_cards": False,
        "knowledge_cards_running": False,
        "has_mindmap": False,
        "has_ai_summary": False,
        "ai_summary_running": False,
        "has_notes": False,
        "has_study_plan": False,
        "has_courseware": False,
    }

    running = _make_stub_workspace_for_tools(
        {**base, "has_summary": True, "knowledge_cards_running": True}
    ).get_video_workspace_tools("s1", "v1")
    assert running is not None
    assert running.knowledge_cards.available is True
    assert running.knowledge_cards.generated is False
    assert running.knowledge_cards.status == "running"

    legacy_only = _make_stub_workspace_for_tools(
        {**base, "has_cards": True}
    ).get_video_workspace_tools("s1", "v1")
    assert legacy_only is not None
    assert legacy_only.knowledge_cards.available is True
    assert legacy_only.knowledge_cards.generated is True
    assert legacy_only.knowledge_cards.status == "ready"


def test_ai_summary_status_endpoint_returns_durable_job_status() -> None:
    job_repo = MagicMock(spec=SqlJobRepository)
    job_repo.latest_for_resource.return_value = job_snapshot(
        id="job-ai-1",
        resource_type="video",
        resource_id="video-1",
        operation="generate_video_ai_summary",
        status="running",
    )
    job_repo.events.return_value = []
    container = make_api_container(
        job_repository=job_repo,
        services=make_workspace_services(workspace_id="ws-1"),
    )
    client = TestClient(create_app(container))
    response = client.get("/api/videos/series-1/video-1/ai-summary/status")
    assert response.status_code == 200
    body = response.json()
    assert body["job_id"] == "job-ai-1"
    assert body["status"] == "running"


def test_save_video_ai_summary_backfills_empty_citation_video_ids() -> None:
    captured_params: list[dict] = []

    class FakeSession:
        def execute(self, _stmt, params=None):
            if params and "citations" in params:
                captured_params.append(dict(params))

    class FakeSessions:
        @contextmanager
        def begin(self):
            yield FakeSession()

    ws = SqlVideoWorkspace.__new__(SqlVideoWorkspace)
    ws._sessions = FakeSessions()
    ws._workspace_id = "ws-1"
    ws.get_video_title = lambda _s, _v: "Demo Video"
    ws.get_video_ai_summary = lambda _s, _v: SimpleNamespace(title="T", content="C")
    ws._enqueue_index_change = lambda _session, *, series_id, video_id: None

    citation = CitationReference(
        id="1",
        label="Demo Video",
        source_type="transcript",
        search_scope="transcript",
        slots=[
            CitationSlot(slot=1, target_type="video", video_id="", video_title="Demo Video", start_seconds=1.0),
            CitationSlot(slot=2, target_type="transcript", video_id="", video_title="Demo Video", start_seconds=1.0, text="hi"),
        ],
    )
    ws.save_video_ai_summary("s1", "video-real-42", title="Title", content="Body", citations=[citation])
    assert len(captured_params) == 1
    persisted = json.loads(captured_params[0]["citations"])
    assert persisted[0]["slots"][0]["video_id"] == "video-real-42"
    assert persisted[0]["slots"][1]["video_id"] == "video-real-42"


def test_standalone_ai_summary_arun_offloads_io_reports_progress_and_supports_cancellation(tmp_path: Path) -> None:
    loop_thread_id: int | None = None
    pool_thread_ids: list[int] = []
    frame_thread_ids: list[int] = []
    progress_stages: list[str] = []

    grid_path = tmp_path / "grid-01.jpg"
    grid_path.write_bytes(b"jpg")

    workspace = Mock()
    workspace.is_audio_only_media.return_value = False
    workspace.get_video_source.return_value = SimpleNamespace(
        source_path=tmp_path / "video.mp4",
        output_dir=tmp_path / "out",
    )
    workspace.get_video_transcript.return_value = VideoTranscriptDTO(
        "s1", "v1", "Video", 60.0, [TranscriptSegmentDTO(0.0, 10.0, "Hello world")]
    )
    workspace.save_video_ai_summary.return_value = SimpleNamespace(title="标题", content="正文")

    def fake_pool_builder(*, video_path: Path, output_dir: Path, max_input_images: int, cancellation=None):
        pool_thread_ids.append(threading.get_ident())
        return SimpleNamespace(image_paths=[grid_path], timestamps_by_image=[[5.0]])

    def fake_materializer(*, video_id, video_path, output_dir, content):
        frame_thread_ids.append(threading.get_ident())
        return True

    note = SimpleNamespace(
        arun_ai_summary=AsyncMock(
            return_value=GeneratedVideoAiNoteDTO(
                content="# 标题\n\n正文段落。\n\n[[IMG:00:05]]",
                note_visual_mode="screenshots",
                note_max_images=5,
                note_image_min_gap_seconds=5.0,
            )
        )
    )
    use_case = GenerateVideoAiSummary(
        workspace,
        note,
        max_visual_input_images=4,
        multimodal_enabled=True,
        frame_pool_builder=fake_pool_builder,
        note_frame_materializer=fake_materializer,
    )

    async def run_normal():
        nonlocal loop_thread_id
        loop_thread_id = threading.get_ident()
        return await use_case.arun(
            "s1",
            "v1",
            on_progress=lambda stage, _pct, _detail: progress_stages.append(stage),
        )

    assert asyncio.run(run_normal()) is not None
    assert pool_thread_ids and pool_thread_ids[0] != loop_thread_id
    assert frame_thread_ids and frame_thread_ids[0] != loop_thread_id
    assert {"prepare", "sample_frames", "understand_frames", "note_images", "save"}.issubset(set(progress_stages))

    # Cancellation during LLM call aborts cleanly
    started = asyncio.Event()

    async def slow_llm(**_kwargs):
        started.set()
        await asyncio.sleep(30)

    cancel_ctx = GenerationCancellationContext("job-cancel")
    cancel_case = GenerateVideoAiSummary(
        workspace,
        SimpleNamespace(arun_ai_summary=slow_llm),
        multimodal_enabled=False,
    )

    async def run_cancelled():
        task = asyncio.create_task(cancel_case.arun("s1", "v1", cancellation=cancel_ctx))
        await started.wait()
        cancel_ctx.request_cancel()
        await task

    with pytest.raises(GenerateCancelledError):
        asyncio.run(run_cancelled())


def test_audio_only_media_disables_screenshots_and_strips_unmaterializable_img_markers(tmp_path: Path) -> None:
    # 1) materialize_note_frames returns False on NoVideoFramesError
    class AudioOnlyExtractor:
        def probe_duration(self, _path):
            return 60.0

        def extract_frame(self, _path, _seconds, _target):
            raise NoVideoFramesError("no video stream")

    assert materialize_note_frames(
        video_path=tmp_path / "audio_container.mp4",
        output_dir=tmp_path / "out1",
        content="正文\n\n[[IMG:00:05]]",
        frame_extractor=AudioOnlyExtractor(),
    ) is False

    # 2) GenerateVideoAiSummary strips [[IMG:...]] if materializer returns False (e.g. audio-only mp4)
    workspace = Mock()
    workspace.is_audio_only_media.return_value = False
    workspace.get_video_source.return_value = SimpleNamespace(
        source_path=tmp_path / "audio_container.mp4",
        output_dir=tmp_path / "out2",
    )
    workspace.get_video_transcript.return_value = VideoTranscriptDTO(
        "s1", "v1", "Audio MP4", 60.0, [TranscriptSegmentDTO(0.0, 10.0, "Hello")]
    )
    saved_payloads: list[str] = []
    workspace.save_video_ai_summary.side_effect = lambda _s, _v, *, title, content, citations=None: (
        saved_payloads.append(content) or SimpleNamespace(title=title, content=content)
    )
    note = SimpleNamespace(
        arun_ai_summary=AsyncMock(
            return_value=GeneratedVideoAiNoteDTO(
                content="# 标题\n\n正文内容。\n\n[[IMG:00:05]]\n\n结尾。",
                note_visual_mode="screenshots",
                note_max_images=5,
                note_image_min_gap_seconds=5.0,
            )
        )
    )
    use_case = GenerateVideoAiSummary(
        workspace,
        note,
        multimodal_enabled=False,
        note_frame_materializer=lambda **_kw: False,
    )
    asyncio.run(use_case.arun("s1", "v1"))
    assert len(saved_payloads) == 1
    assert "[[IMG:" not in saved_payloads[0]

    # 3) ConcurrentAiSummaryRunner disables multimodal & screenshots for .mp3 audio files
    mp3_path = tmp_path / "podcast.mp3"
    mp3_path.write_bytes(b"fake-mp3")
    seen_kwargs: list[dict] = []

    class FakeNoteGen:
        async def arun_ai_summary(self, **kwargs):
            seen_kwargs.append(kwargs)
            return GeneratedVideoAiNoteDTO(
                content="# 播客概括\n\n核心内容。\n\n[[IMG:00:05]]",
                note_visual_mode=kwargs["note_visual_mode"],
                note_max_images=5,
                note_image_min_gap_seconds=5.0,
            )

    runner = ConcurrentAiSummaryRunner(
        generator=FakeNoteGen(),
        max_input_images=4,
        multimodal_enabled=True,
        note_visual_mode="screenshots",
        note_max_images=5,
        note_image_min_gap_seconds=5.0,
        media_processor=AudioOnlyExtractor(),
    )
    out_dir = tmp_path / "concurrent_out"
    out_dir.mkdir()
    asyncio.run(
        runner.run(
            video=VideoAsset(source_path=mp3_path, title="Podcast", duration_seconds=60.0),
            transcript=Transcript(language="zh", segments=[TranscriptSegment(0.0, 10.0, "播客内容")]),
            output_dir=out_dir,
            cache_dir=tmp_path / "cache",
        )
    )
    assert seen_kwargs[0]["multimodal_enabled"] is False
    assert seen_kwargs[0]["note_visual_mode"] == "off"
    written = json.loads((out_dir / "ai_summary.json").read_text(encoding="utf-8"))
    assert "[[IMG:" not in written["content"]
    assert written["template"] == "general"


def test_ai_summary_template_is_persisted_and_preserved_across_saves_and_edits(tmp_path: Path) -> None:
    from datetime import datetime, timezone
    from backend.api.schemas.responses import VideoAiSummaryResponse
    from backend.video_summary.library.models import VideoAiSummaryDTO

    captured_params: list[dict] = []
    stored_row: dict[str, object] = {
        "title": "T",
        "content": "C",
        "citations": "[]",
        "template": "detailed",
        "created_at": datetime(2026, 12, 26, tzinfo=timezone.utc),
        "updated_at": datetime(2026, 12, 26, tzinfo=timezone.utc),
    }

    class FakeSession:
        def execute(self, stmt, params=None):
            sql = str(stmt)
            if params and "title" in params:
                captured_params.append({"sql": sql, **dict(params)})
                stored_row["title"] = params["title"]
                stored_row["content"] = params["content"]
                if "template" in params:
                    stored_row["template"] = params["template"]

            class _Res:
                rowcount = 1

                def mappings(self):
                    return self

                def first(self):
                    return dict(stored_row)

            return _Res()

    class FakeSessions:
        @contextmanager
        def __call__(self):
            yield FakeSession()

        @contextmanager
        def begin(self):
            yield FakeSession()

    ws = SqlVideoWorkspace.__new__(SqlVideoWorkspace)
    ws._sessions = FakeSessions()
    ws._workspace_id = "ws-1"
    ws.get_video_title = lambda _s, _v: "Demo Video"
    ws._enqueue_index_change = lambda _session, *, series_id, video_id: None

    saved = ws.save_video_ai_summary("s1", "v1", title="深度标题", content="详细正文", template="detailed")
    assert saved is not None
    assert saved.template == "detailed"
    assert captured_params[-1]["template"] == "detailed"

    # Manual edit uses atomic SQL UPDATE that preserves template and citations without rewriting them.
    updated = ws.update_video_ai_summary("s1", "v1", title="手动修订标题", content="手动修订正文")
    assert updated is not None
    assert updated.template == "detailed"
    assert "UPDATE ai_summaries" in captured_params[-1]["sql"]
    assert "template" not in captured_params[-1]["sql"].lower()
    assert "citations" not in captured_params[-1]["sql"].lower()

    # Unknown or overlong template values normalize safely to "general" (preventing MySQL VARCHAR(32) overflow / 422).
    fallback_saved = ws.save_video_ai_summary("s1", "v1", title="回退标题", content="正文", template="x" * 64)
    assert fallback_saved is not None
    assert fallback_saved.template == "general"
    assert captured_params[-1]["template"] == "general"

    # API response exposes the stored template.
    response = VideoAiSummaryResponse.from_model(
        VideoAiSummaryDTO(
            series_id="s1",
            video_id="v1",
            title="标题",
            content="正文",
            created_at="2026-12-26T00:00:00+00:00",
            updated_at="2026-12-26T00:00:00+00:00",
            template="academic",
        )
    )
    assert response.template == "academic"

    # GenerateVideoAiSummary passes requested template to save_video_ai_summary.
    usecase_ws = Mock()
    usecase_ws.is_audio_only_media.return_value = False
    usecase_ws.get_video_source.return_value = None
    usecase_ws.get_video_transcript.return_value = VideoTranscriptDTO(
        "s1", "v1", "Video", 60.0, [TranscriptSegmentDTO(0.0, 10.0, "Hello")]
    )
    saved_templates: list[str] = []

    def _save(_s, _v, *, title, content, citations=None, template="general"):
        saved_templates.append(template)
        return SimpleNamespace(title=title, content=content, template=template)

    usecase_ws.save_video_ai_summary.side_effect = _save
    note = SimpleNamespace(
        arun_ai_summary=AsyncMock(
            return_value=GeneratedVideoAiNoteDTO(
                content="# 教程标题\n\n步骤一。",
                note_visual_mode="off",
                note_max_images=0,
                note_image_min_gap_seconds=5.0,
            )
        )
    )
    use_case = GenerateVideoAiSummary(usecase_ws, note, multimodal_enabled=False)
    asyncio.run(use_case.arun("s1", "v1", template="tutorial"))
    assert saved_templates == ["tutorial"]
