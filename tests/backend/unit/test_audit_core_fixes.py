"""Regression tests for backend core P0/P1/P2 audit fixes."""

from __future__ import annotations

import asyncio
from contextlib import contextmanager
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
import json
from pathlib import Path
import threading
from types import SimpleNamespace
from unittest.mock import MagicMock, patch
from zipfile import ZipFile
from io import BytesIO

import pytest

from backend.core.citations import CitationReference, CitationSlot
from backend.shared.llm.litellm_gateway import LiteLLMCompletionGateway
from backend.video_summary.domain.models import SummaryDocument, Transcript, TranscriptSegment, VideoAsset
from backend.video_summary.generation import TranscriptEnhancementPayload
from backend.video_summary.generation.cancellation import GenerationCancellationContext
from backend.video_summary.generation.schemas import TranscriptSegmentPayload
from backend.video_summary.generation.usecases.generate_summary import (
    GenerateCancelledError,
    GenerateVideoSummary,
    _mirror_progress_cancellation,
)
from backend.video_summary.generation.visuals import ExtractedChapterFrame
from backend.video_summary.infrastructure.llm.litellm_knowledge_card_generator import (
    KnowledgeCardCollectionPayload,
    KnowledgeCardPayload,
    LiteLLMKnowledgeCardGenerator,
)
from backend.video_summary.infrastructure.llm.litellm_note_generator import (
    LiteLLMNoteGenerator,
)
from backend.video_summary.infrastructure.llm.litellm_transcript_enhancer import (
    _parse_corrected_segments,
)
from backend.video_summary.infrastructure.llm.litellm_visual_summary_enricher import (
    LiteLLMVisualSummaryEnricher,
)
from backend.video_summary.infrastructure.persistence.control_plane_repository import (
    SqlControlPlaneRepository,
    SubmittedJob,
)
from backend.video_summary.infrastructure.persistence.execution_context import JobLeaseLostError
from backend.video_summary.infrastructure.persistence.job_repository import (
    ClaimedJob,
    SqlJobRepository,
)
from backend.video_summary.infrastructure.persistence.job_worker import (
    SqlJobWorker,
    WorkerOptions,
)
from backend.video_summary.infrastructure.persistence.models import IdempotencyKey, Job
from backend.video_summary.infrastructure.persistence.sql_video_workspace import SqlVideoWorkspace
from backend.video_summary.infrastructure.rag.agent_memory.retrieval import SeriesRetrievalService
from backend.video_summary.infrastructure.storage.mindmap_export import render_mindmap_html
from backend.video_summary.library.markdown_exports import parse_transcript_markdown
from backend.video_summary.library.models import (
    GeneratedVideoAiNoteDTO,
    LibrarySeriesDTO,
    LibraryVideoCardDTO,
    TranscriptSegmentDTO,
    VideoAiNoteVisualContextDTO,
    VideoAiSummaryDTO,
    VideoTranscriptDTO,
)
from backend.video_summary.library.usecases.ai_notes import constrain_ai_note_image_markers
from backend.video_summary.library.usecases.ai_summary import GenerateVideoAiSummary
from backend.video_summary.library.usecases.series_exports import ExportSeriesArchive
from tests._api_fixtures import make_workspace_services


# ---------------------------------------------------------------------------
# P0-4: Manual edit inverted timestamps & failed publish job cleanup
# ---------------------------------------------------------------------------


def test_p0_4_parse_transcript_markdown_rejects_inverted_timestamps() -> None:
    markdown = "# Demo 转写稿\n\n## 原文转写\n\n### 00:15 - 00:10\n倒置时间段\n"
    with pytest.raises(ValueError, match="结束时间不能早于开始时间"):
        parse_transcript_markdown(markdown)


def test_p0_4_publish_manual_content_marks_job_failed_on_stage_error_and_preserves_artifacts_on_edit() -> None:
    executed_sql: list[tuple[str, dict[str, object]]] = []

    class _FakeSession:
        def execute(self, statement, params=None):
            executed_sql.append((str(statement), dict(params or {})))
            return MagicMock()

    class _FakeSessionFactory:
        @contextmanager
        def begin(self):
            yield _FakeSession()

    workspace = SqlVideoWorkspace.__new__(SqlVideoWorkspace)
    workspace._workspace_id = "ws-1"
    workspace._sessions = _FakeSessionFactory()
    workspace._control = MagicMock()
    workspace._control.submit_job.return_value = SubmittedJob(id="job-edit-1", created=True, status="queued")
    workspace._content = MagicMock()
    workspace._content.stage.side_effect = RuntimeError("invalid stage payload")
    workspace._rag_source = MagicMock()
    workspace.clear_generated_artifacts = MagicMock()
    workspace.get_video_summary = MagicMock(return_value="summary-dto")

    with pytest.raises(RuntimeError, match="invalid stage payload"):
        workspace._publish_manual_content("s-1", "v-1", {"transcript": {}}, "transcript_edit")

    assert any(
        "UPDATE jobs SET status='failed', active_key=NULL" in sql and params.get("job_id") == "job-edit-1"
        for sql, params in executed_sql
    )
    workspace.clear_generated_artifacts.assert_not_called()

    # Now succeed with summary_edit -> artifacts must NOT be cleared
    workspace._content.stage.side_effect = None
    result = workspace._publish_manual_content("s-1", "v-1", {"summary": {}}, "summary_edit")
    assert result == "summary-dto"
    workspace.clear_generated_artifacts.assert_not_called()

    # Succeed with generate -> artifacts SHOULD be cleared
    workspace._publish_manual_content("s-1", "v-1", {"summary": {}}, "generate")
    workspace.clear_generated_artifacts.assert_called_once_with("v-1")


# ---------------------------------------------------------------------------
# P0-5: Clearing claimed_by / lease_token on terminal/re-opened jobs
# ---------------------------------------------------------------------------


class _FakeJobRow:
    def __init__(self, **kwargs):
        self.id = kwargs.get("id", "job-1")
        self.workspace_id = kwargs.get("workspace_id", "ws-1")
        self.parent_job_id = kwargs.get("parent_job_id")
        self.resource_type = kwargs.get("resource_type", "series")
        self.resource_id = kwargs.get("resource_id", "series-1")
        self.operation = kwargs.get("operation", "generate_series_batch")
        self.status = kwargs.get("status", "running")
        self.attempt_count = kwargs.get("attempt_count", 1)
        self.max_attempts = kwargs.get("max_attempts", 1)
        self.cancel_requested_at = kwargs.get("cancel_requested_at")
        self.failure_code = kwargs.get("failure_code")
        self.failure_detail = kwargs.get("failure_detail")
        self.result_content_version = kwargs.get("result_content_version")
        self.started_at = kwargs.get("started_at")
        self.finished_at = kwargs.get("finished_at")
        self.actor_id = kwargs.get("actor_id")
        self.created_at = kwargs.get("created_at")
        self.accounting_status = kwargs.get("accounting_status", "none")
        self.active_key = kwargs.get("active_key", "active-key")
        self.claimed_by = kwargs.get("claimed_by", "worker-1")
        self.lease_token = kwargs.get("lease_token", "lease-1")
        self.lease_expires_at = kwargs.get("lease_expires_at", datetime(2026, 1, 1, 12, 0, 0))
        self.available_at = kwargs.get("available_at")
        self.request_payload = kwargs.get("request_payload", {})


def test_p0_5_mark_cancelled_fail_and_reopen_parent_clear_lease_columns() -> None:
    now = datetime(2026, 1, 1, 12, 0, 0)
    claim = ClaimedJob(
        id="job-1",
        workspace_id="ws-1",
        resource_type="video",
        resource_id="vid-1",
        operation="generate_summary",
        request_payload={},
        attempt_no=1,
        worker_id="worker-1",
        lease_token="lease-1",
        lease_expires_at=now + timedelta(minutes=5),
    )

    def _make_repo(scalar_results, scalars_results=None):
        scalar_iter = iter(scalar_results)
        scalars_iter = iter(scalars_results or [])

        class _Sess:
            def scalar(self, _stmt):
                return next(scalar_iter)

            def scalars(self, _stmt):
                return next(scalars_iter)

            def add(self, _obj):
                pass

        class _Factory:
            @contextmanager
            def begin(self):
                yield _Sess()

            @contextmanager
            def __call__(self):
                yield _Sess()

        repo = SqlJobRepository(_Factory())
        repo._finish_attempt = MagicMock()
        repo._append_event = MagicMock()
        return repo

    # 1. mark_cancelled clears claimed_by & lease_token
    cancelled_job = _FakeJobRow(status="running", claimed_by="worker-1", lease_token="lease-1")
    repo = _make_repo([now, cancelled_job])
    repo.mark_cancelled(claim, detail="cancelled")
    assert cancelled_job.status == "cancelled"
    assert cancelled_job.claimed_by is None
    assert cancelled_job.lease_token is None
    assert cancelled_job.lease_expires_at is None
    assert cancelled_job.active_key is None

    # 2. terminal fail clears claimed_by & lease_token
    failed_job = _FakeJobRow(status="running", attempt_count=3, max_attempts=3, claimed_by="worker-1", lease_token="lease-1")
    repo = _make_repo([now, failed_job])
    repo.fail(claim, failure_code="boom", failure_detail="boom", retry_delay_seconds=None)
    assert failed_job.status == "failed"
    assert failed_job.claimed_by is None
    assert failed_job.lease_token is None
    assert failed_job.lease_expires_at is None

    # 3. request_cancel_series_generation reopening terminal parent clears claimed_by & lease_token
    parent = _FakeJobRow(
        id="parent-1",
        status="failed",
        claimed_by="stale-worker",
        lease_token="stale-lease",
        lease_expires_at=None,
        request_payload={"run_id": "run-1"},
    )
    child = _FakeJobRow(
        id="child-1",
        parent_job_id="parent-1",
        operation="generate_summary",
        status="running",
        claimed_by="worker-2",
        lease_token="lease-2",
    )
    repo = _make_repo([parent, now], [[child]])
    snapshots = repo.request_cancel_series_generation(workspace_id="ws-1", series_id="series-1", run_id="run-1")
    assert parent.status == "cancelling"
    assert parent.claimed_by is None
    assert parent.lease_token is None
    assert parent.lease_expires_at is None
    assert snapshots[0].status == "cancelling"


# ---------------------------------------------------------------------------
# P1-13: Naive vs timezone-aware datetime comparison & DB clock consistency
# ---------------------------------------------------------------------------


def test_p1_13_existing_idempotency_result_compares_naive_db_datetimes_without_type_error() -> None:
    db_now = datetime(2026, 6, 1, 10, 0, 0)  # naive, matching MySQL DATETIME / func.now()
    valid_record = SimpleNamespace(
        expires_at=db_now + timedelta(hours=1),
        request_hash="hash-ok",
        job_id="job-123",
    )
    expired_record = SimpleNamespace(
        expires_at=db_now - timedelta(seconds=1),
        request_hash="hash-ok",
        job_id="job-123",
    )
    fake_job = SimpleNamespace(id="job-123", status="queued")

    def _make_control(record):
        scalar_results = iter([record, db_now])

        class _Sess:
            def scalar(self, _stmt):
                return next(scalar_results)

            def get(self, _model, _pk):
                return fake_job

        class _Factory:
            @contextmanager
            def __call__(self):
                yield _Sess()

        return SqlControlPlaneRepository(_Factory())

    valid = _make_control(valid_record)._existing_idempotency_result(
        scope_id="scope-1",
        key="idem-1",
        request_hash="hash-ok",
    )
    assert valid == SubmittedJob(id="job-123", created=False, status="queued")

    expired = _make_control(expired_record)._existing_idempotency_result(
        scope_id="scope-1",
        key="idem-1",
        request_hash="hash-ok",
    )
    assert expired is None


def test_p1_13_submit_job_sets_idempotency_expires_at_from_db_clock() -> None:
    db_now = datetime(2026, 6, 1, 10, 0, 0)  # naive DB clock
    added: list[object] = []

    class _Sess:
        def scalar(self, _stmt):
            return db_now

        def get(self, _model, _pk, **_kwargs):
            return None

        def add(self, obj):
            added.append(obj)

        def flush(self):
            pass

    class _Factory:
        @contextmanager
        def begin(self):
            yield _Sess()

    repo = SqlControlPlaneRepository(_Factory())
    repo._find_idempotent_job = MagicMock(return_value=None)
    ttl = timedelta(hours=6)
    repo.submit_job(
        workspace_id="ws-1",
        resource_type="workspace",
        resource_id="ws-1",
        operation="refresh_rag_index",
        request_payload={"kind": "test"},
        active_key=None,
        idempotency_scope_id="scope-1",
        idempotency_key="key-1",
        idempotency_ttl=ttl,
    )

    idem_rows = [item for item in added if isinstance(item, IdempotencyKey)]
    assert len(idem_rows) == 1
    assert idem_rows[0].expires_at == db_now + ttl
    assert idem_rows[0].expires_at.tzinfo is None


# ---------------------------------------------------------------------------
# P1-14 (part 2): update_video_ai_summary preserves existing citations
# ---------------------------------------------------------------------------


def test_p1_14_update_video_ai_summary_preserves_existing_citations() -> None:
    from contextlib import contextmanager

    existing_citations = [
        CitationReference(
            id="1",
            label="Demo",
            source_type="transcript",
            search_scope="transcript",
            slots=[
                CitationSlot(
                    slot=1,
                    target_type="video",
                    video_id="v-1",
                    video_title="Demo",
                    start_seconds=1.0,
                    end_seconds=5.0,
                )
            ],
        )
    ]
    updated_dto = VideoAiSummaryDTO(
        series_id="s-1",
        video_id="v-1",
        title="New Title",
        content="Edited [1]",
        created_at="2026-01-01T00:00:00",
        updated_at="2026-01-01T00:01:00",
        citations=existing_citations,
        template="detailed",
    )
    executed_sql: list[tuple[str, dict]] = []

    class _FakeSession:
        def execute(self, stmt, params=None):
            executed_sql.append((str(stmt), dict(params or {})))
            return SimpleNamespace(rowcount=1)

    class _FakeSessions:
        @contextmanager
        def begin(self):
            yield _FakeSession()

    workspace = SqlVideoWorkspace.__new__(SqlVideoWorkspace)
    workspace._sessions = _FakeSessions()
    workspace._workspace_id = "ws-1"
    workspace._enqueue_index_change = MagicMock()
    workspace.get_video_ai_summary = MagicMock(return_value=updated_dto)

    result = workspace.update_video_ai_summary("s-1", "v-1", title="New Title", content="Edited [1]")

    assert result == updated_dto
    assert len(executed_sql) == 1
    sql_text, sql_params = executed_sql[0]
    assert "UPDATE ai_summaries" in sql_text
    assert "citations" not in sql_text.lower()
    assert "template" not in sql_text.lower()
    assert sql_params["title"] == "New Title"
    assert sql_params["content"] == "Edited [1]"
    workspace._enqueue_index_change.assert_called_once()


# ---------------------------------------------------------------------------
# P1-15: _mirror_progress_cancellation & SqlJobWorker / GenerateVideoSummary
# ---------------------------------------------------------------------------


def test_p1_15_mirror_progress_cancellation_offloads_to_thread_retries_transient_and_handles_lease_loss() -> None:
    async def _run() -> None:
        loop_thread_id = threading.get_ident()
        observed_threads: list[int] = []
        calls = 0

        class _FlakyReporter:
            def is_cancel_requested(self) -> bool:
                nonlocal calls
                calls += 1
                observed_threads.append(threading.get_ident())
                if calls == 1:
                    raise RuntimeError("transient mysql timeout")
                return True

        ctx = GenerationCancellationContext("task-1")
        await asyncio.wait_for(
            _mirror_progress_cancellation(_FlakyReporter(), ctx, poll_interval=0.01),
            timeout=1.0,
        )
        assert ctx.cancel_requested is True
        assert calls == 2
        assert all(tid != loop_thread_id for tid in observed_threads)

        # JobLeaseLostError triggers cancellation and exits cleanly without raising
        class _LeaseLostReporter:
            def is_cancel_requested(self) -> bool:
                raise JobLeaseLostError("lease stolen")

        ctx_lost = GenerationCancellationContext("task-2")
        await asyncio.wait_for(
            _mirror_progress_cancellation(_LeaseLostReporter(), ctx_lost, poll_interval=0.01),
            timeout=1.0,
        )
        assert ctx_lost.cancel_requested is True

    asyncio.run(_run())


def test_p1_15_job_worker_passes_cancellation_and_suppresses_watcher_errors_in_finally() -> None:
    async def _run() -> None:
        seen_cancellation: list[object] = []

        class _FakeRepo:
            def __init__(self) -> None:
                self.succeeded: list[str] = []
                self.failed: list[str] = []

            def cancel_requested(self, _claim) -> bool:
                return False

            def append_progress(self, *_args, **_kwargs) -> None:
                return None

            def get(self, _job_id, *, workspace_id=None):
                return SimpleNamespace(
                    id="job-1",
                    status="running",
                    result_content_version=1,
                    cancel_requested=False,
                    parent_job_id=None,
                )

            def succeed(self, _claim, *, detail: str) -> None:
                self.succeeded.append(detail)

            def fail(self, _claim, **_kwargs) -> None:
                self.failed.append("failed")

            def finalize_accounting(self, _job_id, *, workspace_id: str) -> None:
                pass

        class _FakeGenerator:
            async def run(self, **kwargs) -> None:
                seen_cancellation.append(kwargs.get("cancellation"))

        async def _crashing_watcher(_reporter, _cancellation):
            raise RuntimeError("unexpected watcher boom")

        repo = _FakeRepo()
        worker = SqlJobWorker(
            repository=repo,
            get_execution_services=lambda _ws: make_workspace_services(job_summary_generator=_FakeGenerator()),
            options=WorkerOptions(worker_id="w-1"),
        )
        claim = ClaimedJob(
            id="job-1",
            workspace_id="ws-1",
            resource_type="video",
            resource_id="vid-1",
            operation="generate_summary",
            request_payload={"series_id": "s-1", "processing_mode": "summary"},
            attempt_no=1,
            worker_id="w-1",
            lease_token="tok-1",
            lease_expires_at=datetime.now(timezone.utc) + timedelta(minutes=5),
        )

        with patch(
            "backend.video_summary.infrastructure.persistence.job_worker._mirror_progress_cancellation",
            side_effect=_crashing_watcher,
        ):
            await worker._execute(claim)

        assert len(seen_cancellation) == 1
        assert isinstance(seen_cancellation[0], GenerationCancellationContext)
        assert repo.succeeded == ["生成内容已保存"]
        assert repo.failed == []

    asyncio.run(_run())


def test_p1_15_generate_summary_skips_duplicate_watcher_when_cancellation_provided(tmp_path: Path) -> None:
    async def _run() -> None:
        use_case = GenerateVideoSummary.__new__(GenerateVideoSummary)

        async def _return_none(**_kwargs):
            return None

        use_case._run_with_cancellation = _return_none
        reporter = MagicMock()
        cancellation = GenerationCancellationContext("job-1")

        with patch(
            "backend.video_summary.generation.usecases.generate_summary._mirror_progress_cancellation"
        ) as mock_watcher:
            await use_case.run(
                tmp_path / "video.mp4",
                tmp_path / "out",
                progress_reporter=reporter,
                cancellation=cancellation,
            )
            mock_watcher.assert_not_called()

    asyncio.run(_run())


# ---------------------------------------------------------------------------
# P1-16: LiteLLMVisualSummaryEnricher re-raises cancellation errors
# ---------------------------------------------------------------------------


@pytest.mark.parametrize("exc_type", [GenerateCancelledError, asyncio.CancelledError])
def test_p1_16_visual_summary_enricher_propagates_cancellation(tmp_path: Path, exc_type) -> None:
    frame_path = tmp_path / "frame.jpg"
    frame_path.write_bytes(b"\xff\xd8\xff\xd9")

    class _CancelledGateway:
        output_language = "auto"

        async def acomplete_structured(self, *_args, **_kwargs):
            raise exc_type("cancelled")

    enricher = LiteLLMVisualSummaryEnricher(_CancelledGateway())  # type: ignore[arg-type]
    video = VideoAsset(source_path=tmp_path / "v.mp4", title="Demo", duration_seconds=60.0)
    transcript = Transcript(language="zh", segments=[TranscriptSegment(0.0, 5.0, "hello")])
    draft = SummaryDocument(markdown="# Demo", summary_data={"chapters": []}, mindmap_data={})
    frames = [ExtractedChapterFrame(chapter_id="c-1", timestamp_seconds=1.0, image_filename="frame.jpg", path=frame_path)]

    with pytest.raises(exc_type):
        asyncio.run(enricher.enrich(video=video, transcript=transcript, draft=draft, frames=frames))


# ---------------------------------------------------------------------------
# P1-17: refresh_incremental falls back to _rebuild_index on missing/mismatched metadata
# ---------------------------------------------------------------------------


def test_p1_17_refresh_incremental_rebuilds_on_missing_profile_or_schema_mismatch(tmp_path: Path) -> None:
    service = SeriesRetrievalService.__new__(SeriesRetrievalService)
    service._index_lock = threading.RLock()
    service._embedding_profile = {"provider": "fastembed", "model": "BAAI/bge-small-zh-v1.5", "text_format": 3}
    service._rebuild_index = MagicMock()

    # Case 1: missing source_dir / embedding-profile.json
    missing_dir = tmp_path / "does-not-exist"
    service.refresh_incremental(missing_dir, [{"action": "upsert_video", "series_id": "s-1", "video_id": "v-1"}])
    assert service._rebuild_index.call_count == 1

    # Case 2: valid profile + existing table dir, but old schema version in index-content.json
    old_schema_dir = tmp_path / "old-schema"
    old_schema_dir.mkdir()
    (old_schema_dir / "embedding-profile.json").write_text(
        json.dumps(service._embedding_profile), encoding="utf-8"
    )
    (old_schema_dir / "index-content.json").write_text(
        json.dumps({"table": "agent_graph_evidence_v1", "series": {}}), encoding="utf-8"
    )
    with patch(
        "backend.video_summary.infrastructure.rag.agent_memory.retrieval._table_exists",
        return_value=True,
    ):
        service.refresh_incremental(old_schema_dir, [{"action": "upsert_video", "series_id": "s-1", "video_id": "v-1"}])
    assert service._rebuild_index.call_count == 2


# ---------------------------------------------------------------------------
# P1-18: duration_seconds=None handling in constrain_ai_note_image_markers & callers
# ---------------------------------------------------------------------------


def test_p1_18_constrain_ai_note_image_markers_handles_none_duration_and_callers_fallback() -> None:
    content = "段落一\n\n[[IMG:10]]\n\n段落二\n\n[[IMG:30]]\n"
    constrained = constrain_ai_note_image_markers(
        content,
        duration_seconds=None,
        enabled=True,
        max_images=1,
        min_gap_seconds=5.0,
    )
    assert "[[IMG:10]]" in constrained
    assert "[[IMG:30]]" not in constrained

    # LiteLLMNoteGenerator falls back to max segment end_seconds when transcript.duration_seconds is None
    transcript = VideoTranscriptDTO(
        series_id="s-1",
        video_id="v-1",
        title="Demo",
        duration_seconds=None,
        segments=[TranscriptSegmentDTO(start_seconds=0.0, end_seconds=20.0, text="hello world")],
    )
    gateway = MagicMock()
    gateway.output_language = "auto"
    gateway.complete_text_with_meta.return_value = (
        "# Demo\n\n段落一 [[REF:S1]]\n\n[[IMG:10]]\n\n段落二\n\n[[IMG:99]]\n",
        "stop",
    )
    note_gen = LiteLLMNoteGenerator(gateway)
    generated = note_gen.run_ai_summary(
        transcript=transcript,
        summary=None,
        visual_context=VideoAiNoteVisualContextDTO(frames=[]),
        template="general",
        multimodal_enabled=False,
        note_visual_mode="screenshots",
        note_max_images=1,
        note_image_min_gap_seconds=5.0,
    )
    # 10 <= 20 (accepted within quota), 99 > 20 (kept as out-of-range placeholder without crashing)
    assert "[[IMG:10]]" in generated.content
    assert "[[IMG:99]]" in generated.content

    # GenerateVideoAiSummary also handles transcript.duration_seconds is None
    workspace = MagicMock()
    workspace.get_video_source.return_value = None
    workspace.get_video_transcript.return_value = transcript
    saved_payloads: list[dict[str, object]] = []

    def _save_ai_summary(series_id, video_id, *, title, content, citations=None):
        saved_payloads.append({"title": title, "content": content})
        return VideoAiSummaryDTO(
            series_id=series_id,
            video_id=video_id,
            title=title,
            content=content,
            created_at="2026-01-01T00:00:00",
            updated_at="2026-01-01T00:00:00",
            citations=[],
        )

    workspace.save_video_ai_summary.side_effect = _save_ai_summary
    fake_gen = MagicMock()
    fake_gen.run_ai_summary.return_value = GeneratedVideoAiNoteDTO(
        content="# Demo\n\n正文内容",
        note_visual_mode="screenshots",
        note_max_images=2,
        note_image_min_gap_seconds=5.0,
        visual_evidence=(),
        citations=(),
    )
    use_case = GenerateVideoAiSummary(workspace=workspace, generator=fake_gen, multimodal_enabled=False)
    result = use_case.run("s-1", "v-1")
    assert result is not None
    assert saved_payloads[0]["content"] == "正文内容"


# ---------------------------------------------------------------------------
# P1-19: LiteLLMCompletionGateway stream iteration errors & empty-content fallback
# ---------------------------------------------------------------------------


def _chunk(content: str | None = None, reasoning: str | None = None) -> dict[str, object]:
    delta: dict[str, object] = {}
    if content is not None:
        delta["content"] = content
    if reasoning is not None:
        delta["reasoning_content"] = reasoning
    return {"choices": [{"delta": delta}]}


def test_p1_19_stream_iteration_catches_unsupported_reasoning_effort() -> None:
    def _failing_sync_stream(**_kwargs):
        def _gen():
            raise RuntimeError("BadRequestError: reasoning_effort is unsupported for this model")
            yield  # pragma: no cover

        return _gen()

    async def _failing_async_stream(**_kwargs):
        async def _agen():
            raise RuntimeError("BadRequestError: model does not support reasoning_effort")
            yield  # pragma: no cover

        return _agen()

    gateway = LiteLLMCompletionGateway(
        provider="openai",
        model="gpt-4o-mini",
        base_url="https://api.openai.com/v1",
        api_key="sk-test",
        reasoning_effort="high",
        completion_fn=_failing_sync_stream,
        acompletion_fn=_failing_async_stream,
    )

    with pytest.raises(RuntimeError, match="此模型不支持思考强度"):
        list(gateway.stream_text([{"role": "user", "content": "hi"}]))

    with pytest.raises(RuntimeError, match="此模型不支持思考强度"):
        list(gateway.stream_text_with_metadata([{"role": "user", "content": "hi"}]))

    async def _consume_async():
        return [chunk async for chunk in gateway.astream_text([{"role": "user", "content": "hi"}])]

    with pytest.raises(RuntimeError, match="此模型不支持思考强度"):
        asyncio.run(_consume_async())


def test_p1_19_empty_content_fallback_forwards_format_and_effort_and_excludes_think() -> None:
    sync_calls: list[dict[str, object]] = []
    async_calls: list[dict[str, object]] = []

    def _sync_completion(**kwargs):
        sync_calls.append(dict(kwargs))
        if not kwargs.get("stream"):
            return {"choices": [{"message": {"content": ""}, "finish_reason": "stop"}]}
        return iter([
            _chunk(reasoning="secret chain of thought"),
            _chunk(content='{"ok": true}'),
        ])

    async def _async_completion(**kwargs):
        async_calls.append(dict(kwargs))
        if not kwargs.get("stream"):
            return {"choices": [{"message": {"content": ""}, "finish_reason": "stop"}]}

        async def _agen():
            yield _chunk(reasoning="secret chain of thought")
            yield _chunk(content='{"ok": true}')

        return _agen()

    gateway = LiteLLMCompletionGateway(
        provider="openai",
        model="gpt-4o-mini",
        base_url="https://api.openai.com/v1",
        api_key="sk-test",
        reasoning_effort="high",
        completion_fn=_sync_completion,
        acompletion_fn=_async_completion,
    )

    content, _ = gateway._complete_text_with_meta(
        [{"role": "user", "content": "hi"}],
        response_format={"type": "json_object"},
        reasoning_effort_override="low",
    )
    assert content == '{"ok": true}'
    assert "<think>" not in content
    assert sync_calls[1]["response_format"] == {"type": "json_object"}
    assert sync_calls[1]["reasoning_effort"] == "low"

    acontent, _ = asyncio.run(
        gateway._acomplete_text_with_meta(
            [{"role": "user", "content": "hi"}],
            response_format={"type": "json_object"},
            reasoning_effort_override="low",
        )
    )
    assert acontent == '{"ok": true}'
    assert "<think>" not in acontent
    assert async_calls[1]["response_format"] == {"type": "json_object"}
    assert async_calls[1]["reasoning_effort"] == "low"

    # When fallback stream ONLY emits reasoning (no content_delta), must raise instead of returning <think>
    def _reasoning_only_sync(**kwargs):
        if not kwargs.get("stream"):
            return {"choices": [{"message": {"content": ""}, "finish_reason": "stop"}]}
        return iter([_chunk(reasoning="only thinking, no answer")])

    gateway_only_think = LiteLLMCompletionGateway(
        provider="openai",
        model="gpt-4o-mini",
        base_url="https://api.openai.com/v1",
        api_key="sk-test",
        completion_fn=_reasoning_only_sync,
    )
    with pytest.raises(RuntimeError, match="模型返回缺少 message.content"):
        gateway_only_think._complete_text_with_meta([{"role": "user", "content": "hi"}])


# ---------------------------------------------------------------------------
# P2-11: request_cancel passes snapshot.workspace_id to finalize_accounting
# ---------------------------------------------------------------------------


def test_p2_11_request_cancel_passes_snapshot_workspace_id_to_finalize_accounting() -> None:
    now = datetime(2026, 6, 1, 12, 0, 0)
    job = _FakeJobRow(id="job-9", workspace_id="ws-real", operation="generate_summary", status="queued")
    scalar_results = iter([now, job])

    class _Sess:
        def scalar(self, _stmt):
            return next(scalar_results)

    class _Factory:
        @contextmanager
        def begin(self):
            yield _Sess()

    repo = SqlJobRepository(_Factory())
    repo._append_event = MagicMock()
    repo.finalize_accounting = MagicMock()

    snapshot = repo.request_cancel("job-9", workspace_id=None)

    assert snapshot is not None
    assert snapshot.workspace_id == "ws-real"
    repo.finalize_accounting.assert_called_once_with("job-9", workspace_id="ws-real")


# ---------------------------------------------------------------------------
# P2-12: Knowledge card duplicate ID disambiguation & related_card_ids dedupe
# ---------------------------------------------------------------------------


def test_p2_12_knowledge_card_generator_disambiguates_ids_and_dedupes_related_ids() -> None:
    gateway = MagicMock()
    gateway.output_language = "auto"
    gateway.complete_structured.return_value = KnowledgeCardCollectionPayload(
        cards=[
            KnowledgeCardPayload(
                id="card-1",
                title="First",
                kind="concept",
                summary="s1",
                details="d1",
                tags=["python", "async"],
                keywords=["k1"],
            ),
            KnowledgeCardPayload(
                id="card-1",
                title="Second",
                kind="concept",
                summary="s2",
                details="d2",
                tags=["python", "async"],
                keywords=["k2"],
            ),
            KnowledgeCardPayload(
                id="card-1-2",
                title="Third",
                kind="concept",
                summary="s3",
                details="d3",
                tags=["python"],
                keywords=["k3"],
            ),
        ]
    )

    cards = LiteLLMKnowledgeCardGenerator(gateway).run(title="Demo", summary_data={"chapters": []})

    ids = [card.id for card in cards]
    assert len(ids) == len(set(ids)) == 3
    assert ids == ["card-1", "card-1-2", "card-1-2-2"]
    # card[0] shares TWO tags ("python", "async") with card[1], so card[1].id must only appear ONCE
    assert cards[0].related_card_ids == ["card-1-2", "card-1-2-2"]
    assert cards[1].related_card_ids == ["card-1", "card-1-2-2"]


# ---------------------------------------------------------------------------
# P2-13: _parse_corrected_segments preserves original ASR timestamps
# ---------------------------------------------------------------------------


def test_p2_13_parse_corrected_segments_preserves_fallback_timestamps() -> None:
    fallback = [
        TranscriptSegment(start_seconds=1.0, end_seconds=4.5, text="raw one"),
        TranscriptSegment(start_seconds=4.5, end_seconds=9.0, text="raw two"),
    ]
    payload = TranscriptEnhancementPayload(
        segments=[
            TranscriptSegmentPayload(start_seconds=99.0, end_seconds=-5.0, text="fixed one"),
            TranscriptSegmentPayload(start_seconds=50.0, end_seconds=10.0, text="   "),
        ]
    )

    result = _parse_corrected_segments(payload, fallback)

    assert result == [
        TranscriptSegment(start_seconds=1.0, end_seconds=4.5, text="fixed one"),
        TranscriptSegment(start_seconds=4.5, end_seconds=9.0, text="raw two"),
    ]


# ---------------------------------------------------------------------------
# P2-14: Series SRT export skips zero-duration / blank-only transcripts
# ---------------------------------------------------------------------------


def test_p2_14_series_srt_export_skips_zero_duration_transcripts() -> None:
    series = LibrarySeriesDTO(
        id="s-1",
        title="Demo Series",
        videos=[
            LibraryVideoCardDTO(id="v-bad", title="Bad Video", source_name="bad.mp4", status="ready", processed=True),
            LibraryVideoCardDTO(id="v-good", title="Good Video", source_name="good.mp4", status="ready", processed=True),
        ],
    )
    transcripts = {
        "v-bad": VideoTranscriptDTO(
            series_id="s-1",
            video_id="v-bad",
            title="Bad Video",
            duration_seconds=5.0,
            segments=[
                TranscriptSegmentDTO(start_seconds=1.0, end_seconds=1.0, text="zero duration"),
                TranscriptSegmentDTO(start_seconds=2.0, end_seconds=4.0, text="   "),
            ],
        ),
        "v-good": VideoTranscriptDTO(
            series_id="s-1",
            video_id="v-good",
            title="Good Video",
            duration_seconds=10.0,
            segments=[
                TranscriptSegmentDTO(start_seconds=0.0, end_seconds=3.0, text="Valid subtitle"),
            ],
        ),
    }

    workspace = MagicMock()
    workspace.list_series.return_value = [series]
    workspace.get_series_export_flags = None
    workspace.get_video_transcript.side_effect = lambda _sid, vid: transcripts.get(vid)
    workspace.get_video_summary.return_value = None
    workspace.get_video_knowledge_cards.return_value = None
    workspace.get_video_mindmap.return_value = None

    exporter = ExportSeriesArchive(workspace)
    avail = {item.kind: item for item in exporter.availability("s-1")}
    assert avail["srt"].available == 1
    assert [m.id for m in avail["srt"].missing] == ["v-bad"]

    archive = exporter.run("s-1", "srt")
    with ZipFile(BytesIO(archive.content)) as zf:
        names = zf.namelist()
        assert len(names) == 1
        assert "Valid subtitle" in zf.read(names[0]).decode("utf-8")


# ---------------------------------------------------------------------------
# P2-15: render_mindmap_html escapes </script> and <title>
# ---------------------------------------------------------------------------


def test_p2_15_render_mindmap_html_escapes_script_tag_and_title() -> None:
    node = {
        "id": "root",
        "title": "Root </script><script>alert(1)</script>",
        "summary": "contains </script>",
        "children": [],
    }
    rendered = render_mindmap_html(node, title="Test </title><script>xss()</script>")

    assert "<title>Test &lt;/title&gt;&lt;script&gt;xss()&lt;/script&gt;</title>" in rendered
    assert "</script><script>alert(1)" not in rendered
    assert "\\u003c/script>" in rendered
