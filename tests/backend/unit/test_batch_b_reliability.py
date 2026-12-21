"""Regression tests for Batch B backend event-loop, concurrency, leak, and contract fixes."""

from __future__ import annotations

import ast
import asyncio
import threading
import time
from dataclasses import dataclass
from pathlib import Path
from unittest.mock import MagicMock, patch

import pytest

from backend.agent.schemas.action_plan import AgentActionPlan, AgentTurnResult
from backend.agent_graph.runtime.session_recorder import AgentGraphSessionRecorder
from backend.api.schemas.sse import stream_progress_events
from backend.core.agent_session import AgentContext, AgentSessionMessageEntry, AgentSessionSnapshot
from backend.core.workspace_events import WORKSPACE_EVENTS
from backend.local import application_update
from backend.shared.request_pacing import RequestPacer
from backend.video_summary.domain.models import Transcript, TranscriptSegment
from backend.video_summary.generation.stage_cache import GenerationStageCache
from backend.video_summary.infrastructure.in_memory_progress_tracker import InMemoryProgressTracker
from backend.video_summary.infrastructure.rag.agent_memory.pinpoint import (
    BGEReranker,
    SemanticScorer,
    VideoGraphPinpointService,
)


def test_progress_tracker_get_snapshot_does_not_mutate_for_unknown_ids():
    tracker = InMemoryProgressTracker()
    for index in range(100):
        snapshot = tracker.get_snapshot(f"unknown-{index}")
        assert snapshot.status == "idle"
        assert snapshot.sequence == 0
    assert tracker._snapshots == {}


def test_session_recorder_serializes_concurrent_persist_turn():
    class DelayedSessionStore:
        def __init__(self):
            self.snapshot: AgentSessionSnapshot | None = None

        def get_snapshot(self, session_id: str) -> AgentSessionSnapshot | None:
            time.sleep(0.02)
            return self.snapshot

        def append_turn(self, *, session_id, memory_key, context, messages):
            self.snapshot = AgentSessionSnapshot(
                session_id=session_id,
                memory_key=memory_key,
                context=context,
                messages=[
                    AgentSessionMessageEntry(role=m.role, content=m.content, created_at="now")
                    for m in messages
                ],
                updated_at="now",
            )

        def clear_snapshot(self, session_id: str):
            self.snapshot = None

    store = DelayedSessionStore()
    recorder = AgentGraphSessionRecorder(session_store=store)
    context = AgentContext(session_id="s-1")
    plan = AgentActionPlan(intent="qa", scope_type="video")

    def worker(i: int):
        recorder.persist_turn(
            session_id="s-1",
            context=context,
            user_message=f"q-{i}",
            result={},
            turn_result=AgentTurnResult(assistant_message=f"a-{i}", plan=plan, citations=[]),
        )

    threads = [threading.Thread(target=worker, args=(i,)) for i in range(4)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()

    assert store.snapshot is not None
    assert store.snapshot.message_count == 8


def test_pinpoint_prefilters_large_transcripts_before_reranking():
    @dataclass
    class FakeTranscript:
        series_id: str
        video_id: str
        title: str
        segments: list[TranscriptSegment]

    class RecordingScorer(SemanticScorer):
        def __init__(self):
            self.calls: list[int] = []

        def score(self, *, query: str, texts: list[str]) -> list[float]:
            self.calls.append(len(texts))
            return [0.5] * len(texts)

    segments = [
        TranscriptSegment(
            start_seconds=float(i * 5),
            end_seconds=float(i * 5 + 4),
            text="transformer attention mechanism" if i == 250 else f"generic lecture segment {i}",
        )
        for i in range(350)
    ]
    workspace = MagicMock()
    workspace.get_video_transcript.return_value = FakeTranscript(
        series_id="s1",
        video_id="v1",
        title="Long Lecture",
        segments=segments,
    )
    scorer = RecordingScorer()
    service = VideoGraphPinpointService(workspace=workspace, semantic_scorer=scorer)

    result, _tools = service.locate(series_id="s1", video_id="v1", query="transformer attention")

    assert scorer.calls == [120]
    assert result["best_match"]["start_seconds"] == 250 * 5


def test_bge_reranker_initializes_model_once_under_concurrency():
    init_calls = 0

    class FakeCrossEncoder:
        def __init__(self, **kwargs):
            nonlocal init_calls
            time.sleep(0.02)
            init_calls += 1

        def rerank(self, query, texts):
            return [0.1] * len(texts)

    reranker = BGEReranker(device="cpu")
    with patch(
        "backend.video_summary.infrastructure.rag.agent_memory.pinpoint._load_text_cross_encoder_cls",
        return_value=FakeCrossEncoder,
    ):
        results = []

        def run():
            results.append(reranker.score(query="q", texts=["a"]))

        threads = [threading.Thread(target=run) for _ in range(5)]
        for t in threads:
            t.start()
        for t in threads:
            t.join()

    assert init_calls == 1
    assert len(results) == 5


def test_request_pacer_and_stage_cache_self_heal_corrupt_json(tmp_path: Path):
    state_file = tmp_path / "pacer.json"
    state_file.write_text("{corrupt json", encoding="utf-8")
    pacer = RequestPacer(interval_seconds=0.01, state_path=state_file)
    pacer.wait()
    assert state_file.exists()

    video_file = tmp_path / "video.mp4"
    video_file.write_bytes(b"fake video")
    cache = GenerationStageCache(tmp_path / "cache", video_file)
    manifest = tmp_path / "cache" / "whisper" / "manifest.json"
    manifest.parent.mkdir(parents=True, exist_ok=True)
    manifest.write_text("{corrupt", encoding="utf-8")
    assert cache.load_transcript("whisper", identity="id-1") is None

    cache.store_transcript(
        "whisper",
        Transcript(language="zh", segments=[TranscriptSegment(0.0, 1.0, "ok")]),
        identity="id-1",
    )
    (tmp_path / "cache" / "whisper" / "transcript.raw.json").write_text("{bad", encoding="utf-8")
    assert cache.load_transcript("whisper", identity="id-1") is None


def test_stream_progress_events_stops_when_shutdown_starts():
    tracker = InMemoryProgressTracker()
    tracker.create_reporter("task-shutdown")

    async def collect():
        WORKSPACE_EVENTS.begin_shutdown()
        try:
            chunks = []
            async for chunk in stream_progress_events(
                tracker=tracker,
                task_id="task-shutdown",
                terminal_statuses={"completed", "failed", "cancelled"},
            ):
                chunks.append(chunk)
            return chunks
        finally:
            WORKSPACE_EVENTS.reset_shutdown()

    assert asyncio.run(collect()) == []


def test_application_update_invokes_graceful_shutdown_hook_before_exit(monkeypatch):
    events: list[str] = []
    monkeypatch.setattr(application_update.time, "sleep", lambda _s: None)
    monkeypatch.setattr(application_update.os, "_exit", lambda code: events.append(f"exit:{code}"))
    application_update.register_graceful_shutdown_callback(lambda: events.append("graceful"))
    try:
        application_update._exit_after_delay()
    finally:
        application_update.register_graceful_shutdown_callback(None)

    assert events == ["graceful", "exit:0"]


def test_sql_agent_session_store_respects_importlinter_boundary():
    store_path = (
        Path(__file__).resolve().parents[3]
        / "src"
        / "backend"
        / "video_summary"
        / "infrastructure"
        / "persistence"
        / "sql_agent_session_store.py"
    )
    tree = ast.parse(store_path.read_text(encoding="utf-8"))
    for node in ast.walk(tree):
        if isinstance(node, ast.ImportFrom) and node.module:
            assert not node.module.startswith("backend.agent"), f"Forbidden import: {node.module}"
        elif isinstance(node, ast.Import):
            for alias in node.names:
                assert not alias.name.startswith("backend.agent"), f"Forbidden import: {alias.name}"


def test_materialize_artifact_uses_ansi_escape_and_escapes_wildcards(tmp_path: Path):
    from contextlib import contextmanager
    from backend.video_summary.infrastructure.persistence.sql_video_workspace import SqlVideoWorkspace

    captured: list[tuple[str, dict]] = []

    class FakeResult:
        def mappings(self):
            return self

        def first(self):
            return None

    class FakeSession:
        def execute(self, statement, params=None):
            captured.append((str(statement), dict(params or {})))
            return FakeResult()

    @contextmanager
    def session_factory():
        yield FakeSession()

    ws = SqlVideoWorkspace.__new__(SqlVideoWorkspace)
    ws._sessions = session_factory
    ws._workspace_id = "ws-test"
    ws._cache_root = tmp_path

    assert ws.materialize_artifact(video_id="v1", kind="frame", filename="a!b_100%.jpg") is None
    assert len(captured) == 1
    sql_text, params = captured[0]
    assert "ESCAPE '!'" in sql_text
    assert "ESCAPE '\\'" not in sql_text
    assert params["suffix"] == "%/a!!b!_100!%.jpg"


def test_attach_downloaded_file_respects_relink_return_flag(tmp_path: Path):
    from backend.video_summary.infrastructure.persistence.sql_video_workspace import SqlVideoWorkspace

    ws = SqlVideoWorkspace.__new__(SqlVideoWorkspace)

    external_file = tmp_path / "external.mp4"
    external_file.write_bytes(b"keep-me")
    with patch.object(ws, "relink_external_video", return_value=True):
        ws.attach_downloaded_file("s1", "ext-source-id", external_file)
    assert external_file.exists()

    managed_temp = tmp_path / "temp-download.mp4"
    managed_temp.write_bytes(b"delete-me")
    with patch.object(ws, "relink_external_video", return_value=False):
        ws.attach_downloaded_file("s1", "ext-source-id", managed_temp)
    assert not managed_temp.exists()
