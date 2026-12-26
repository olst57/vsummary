"""Regression tests for P1-20..24 and P2-16..21 backend API, local, agent, importer & MCP fixes."""

from __future__ import annotations

import asyncio
import json
import sqlite3
import threading
import time
from dataclasses import replace
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import MagicMock, Mock, patch

import httpx
import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, text
from sqlalchemy.orm import sessionmaker

from backend.agent.memory.context import AgentContext
from backend.agent_graph.evidence.citations import build_citations_from_graph_result
from backend.agent_graph.query.models import SeriesAnswerPayload, SeriesQueryUnderstanding
from backend.agent_graph.runtime.graph import build_agent_graph
from backend.api.adapters import agent_runtime_provider
from backend.api.adapters.agent_runtime_provider import LazyAgentRuntimeProvider
from backend.api.routes.linked import _is_bilibili_cookie_required_error
from backend.api.routes.videos import stream_series_generation_progress
from backend.api.schemas.contracts import UpdateWorkspaceSettingsRequest
from backend.bilibili import ytdlp_bilibili
from backend.bilibili.ytdlp_bilibili import BILIBILI_COOKIE_REQUIRED_MESSAGE, _extract_info, _extract_view_info
from backend.chaoxing.chaoxing_api import ChaoxingCourseImporter, ChaoxingDownloaderClient
from backend.core.quota import UnlimitedQuotaGuard
from backend.core.workspace_events import WORKSPACE_EVENTS
from backend.local.http.app import create_app
from backend.local.legacy_migration import select_legacy_directory
from backend.local.persistence.legacy_workspace_importer import LegacyWorkspaceImporter
from backend.local.routes.settings import update_workspace_settings
from backend.mcp.video_series_client import _resolve_local_media_paths
from backend.shared.ytdlp import CookieRequiredError, requires_cookie, run_with_cookie_fallback
from backend.video_summary.infrastructure.config.settings import EnvSettings
from backend.video_summary.infrastructure.in_memory_progress_tracker import InMemoryProgressTracker
from backend.video_summary.infrastructure.persistence.control_plane_repository import SubmittedJob
from backend.video_summary.infrastructure.persistence.job_repository import SqlJobRepository
from backend.video_summary.library.models import (
    LibrarySeriesDTO,
    LibraryVideoCardDTO,
    VideoLibraryDTO,
    WorkspaceDTO,
)
from backend.video_summary.library.usecases import ListVideoLibrary
from tests._api_fixtures import make_api_container, make_workspace_services, mock_service
from tests._job_fixtures import job_snapshot
from tests._workspace_scope import attach_workspace_scope


# ---------------------------------------------------------------------------
# P1-20: Chaoxing delay locks & non-blocking update_workspace_settings
# ---------------------------------------------------------------------------


def test_chaoxing_configure_delays_does_not_block_during_init_and_reloads_on_next_load(tmp_path: Path) -> None:
    init_entered = threading.Event()
    release_init = threading.Event()
    loaded_delays: list[float] = []

    class _SlowInitDownloader:
        @classmethod
        def init(
            cls,
            *,
            state_dir: str,
            timeout_seconds: int = 300,
            collect_impl=None,
            cancel_check=None,
            request_delay: float = 0.0,
            course_delay: float = 0.0,
        ):
            del state_dir, timeout_seconds, collect_impl, cancel_check, request_delay, course_delay
            init_entered.set()
            assert release_init.wait(timeout=5.0)
            return SimpleNamespace(kind="from_init")

        @classmethod
        def load(cls, *, state_dir: str, request_delay: float = 0.0):
            del state_dir
            loaded_delays.append(request_delay)
            return SimpleNamespace(kind="from_load", request_delay=request_delay)

        @classmethod
        def is_initialized(cls, *, state_dir: str, request_delay: float = 0.0) -> bool:
            del state_dir, request_delay
            return True

    client = ChaoxingDownloaderClient(state_dir=tmp_path, downloader_cls=_SlowInitDownloader)
    importer = ChaoxingCourseImporter(client=client)

    init_thread = threading.Thread(target=client.init, daemon=True)
    init_thread.start()
    assert init_entered.wait(timeout=2.0)

    started = time.monotonic()
    importer.configure_delays(request_delay_seconds=1.75, init_course_delay_seconds=2.5)
    elapsed = time.monotonic() - started
    assert elapsed < 0.5, f"configure_delays blocked during init: {elapsed:.2f}s"

    release_init.set()
    init_thread.join(timeout=2.0)
    assert not init_thread.is_alive()

    reloaded = client.load()
    assert loaded_delays == [1.75]
    assert reloaded.request_delay == 1.75


def test_chaoxing_configure_delays_does_not_block_during_import_course() -> None:
    import_entered = threading.Event()
    release_import = threading.Event()

    class _BlockingImportClient:
        def __init__(self) -> None:
            self.configured: list[tuple[float, float]] = []

        def configure_delays(self, *, request_delay_seconds: float, init_course_delay_seconds: float) -> None:
            self.configured.append((request_delay_seconds, init_course_delay_seconds))

        def list_courses(self):
            return [SimpleNamespace(course_key="c1", title="Course 1")]

        def list_chapters(self, course_key: str):
            del course_key
            import_entered.set()
            assert release_import.wait(timeout=5.0)
            return [SimpleNamespace(chapter_key="ch1", title="Chapter 1", order="1")]

        def list_cached_course_videos(self, course_key: str):
            del course_key
            return []

        def list_videos(self, chapter_key: str):
            return [SimpleNamespace(video_key="v1", chapter_key=chapter_key, title="V1", duration=10, filename="v1.mp4")]

    client = _BlockingImportClient()
    importer = ChaoxingCourseImporter(client=client)

    import_thread = threading.Thread(target=importer.import_course, args=("c1",), daemon=True)
    import_thread.start()
    assert import_entered.wait(timeout=2.0)

    started = time.monotonic()
    importer.configure_delays(request_delay_seconds=0.8, init_course_delay_seconds=1.2)
    elapsed = time.monotonic() - started
    assert elapsed < 0.5, f"configure_delays blocked during import_course: {elapsed:.2f}s"
    assert client.configured == [(0.8, 1.2)]

    release_import.set()
    import_thread.join(timeout=2.0)


def test_update_workspace_settings_does_not_block_asyncio_event_loop() -> None:
    entered = threading.Event()
    release = threading.Event()

    def _fake_settings():
        return SimpleNamespace(
            theme="dark",
            show_takeaways=True,
            transcript_enhancement_enabled=False,
            asr_provider="faster_whisper",
            asr_model_quality="small",
            transcription_mode="local",
            asr_cloud_model="",
            asr_base_url="",
            has_asr_api_key=False,
            asr_api_key_masked="",
            rag_embedding_provider="fastembed",
            rag_embedding_endpoint="",
            rag_embedding_model="",
            rag_embedding_dimensions=None,
            has_rag_embedding_api_key=False,
            rag_embedding_api_key_masked="",
            rag_embedding_device="cpu",
            rag_max_hits=5,
            rag_rerank_enabled=False,
            rag_rerank_provider="fastembed",
            rag_rerank_endpoint="",
            rag_rerank_model="",
            has_rag_rerank_api_key=False,
            rag_rerank_api_key_masked="",
            window_tokens=16000,
            answer_detail_level="medium",
            reasoning_effort="medium",
            talk_custom_prompt="",
            video_generation_concurrency=2,
            chapter_visual_mode="off",
            max_visual_input_images=4,
            note_visual_mode="off",
            ai_summary_multimodal_enabled=False,
            mindmap_visual_input="none",
            cards_visual_input="none",
            note_max_images=4,
            auto_generate_artifacts=[],
            web_search_enabled=False,
            chaoxing_request_delay_seconds=0.5,
            chaoxing_init_course_delay_seconds=1.0,
            output_language="auto",
        )

    def _slow_save(**_kwargs):
        entered.set()
        assert release.wait(timeout=3.0), "event loop was blocked and could not release slow save"
        return _fake_settings()

    container = SimpleNamespace(
        settings_service=SimpleNamespace(
            get_workspace_settings=_fake_settings,
            update_workspace_settings=_slow_save,
        ),
        job_worker=SimpleNamespace(update_concurrency=Mock()),
        chaoxing_importer=SimpleNamespace(configure_delays=Mock()),
    )
    services = SimpleNamespace(
        workspace_id="ws-1",
        invalidate_agent_graph_service=Mock(),
        invalidate_agent_workspace_indexes=Mock(),
        invalidate_agent_retrieval_runtime=Mock(),
    )

    async def _run() -> None:
        req = UpdateWorkspaceSettingsRequest(
            theme="dark",
            show_takeaways=True,
            transcript_enhancement_enabled=False,
            asr_model_quality="small",
            transcription_mode="local",
            rag_embedding_device="cpu",
            rag_max_hits=5,
            rag_rerank_enabled=False,
            window_tokens=16000,
            video_generation_concurrency=2,
            web_search_enabled=False,
        )
        task = asyncio.create_task(update_workspace_settings(req, container, services))
        # Wait on event loop while update_workspace_settings is blocked in a worker thread.
        for _ in range(100):
            if entered.is_set():
                break
            await asyncio.sleep(0.01)
        assert entered.is_set()
        release.set()
        response = await task
        assert response.theme == "dark"

    asyncio.run(_run())


# ---------------------------------------------------------------------------
# P1-21: HTTP 412 / Precondition Failed cookie fallback & 409 error mapping
# ---------------------------------------------------------------------------


def test_requires_cookie_and_fallback_retry_on_http_412(monkeypatch: pytest.MonkeyPatch) -> None:
    assert requires_cookie(RuntimeError("ERROR: [BiliBili] BV1: HTTP Error 412: Precondition Failed"))
    assert requires_cookie(RuntimeError("Precondition Failed"))
    assert requires_cookie(CookieRequiredError("login required"))
    req = httpx.Request("GET", "https://api.bilibili.com/x/web-interface/view")
    assert requires_cookie(httpx.HTTPStatusError("412", request=req, response=httpx.Response(412, request=req)))

    attempts: list[str] = []

    def _op(cookie: str) -> str:
        attempts.append(cookie)
        if not cookie:
            raise RuntimeError("HTTP Error 412: Precondition Failed")
        return "ok"

    assert run_with_cookie_fallback(_op, "SESSDATA=abc") == "ok"
    assert attempts == ["", "SESSDATA=abc"]

    # _extract_info retries once with BILIBILI_COOKIE on 412, and raises CookieRequiredError if still 412
    monkeypatch.setattr(ytdlp_bilibili, "load_bilibili_headers", lambda _: {"Cookie": "SESSDATA=abc"})
    ydl_calls: list[bool] = []

    class _FakeYDL:
        def __init__(self, options):
            self._has_cookie = "cookiefile" in options

        def __enter__(self):
            return self

        def __exit__(self, *_args):
            pass

        def extract_info(self, _url, download=False):
            del download
            ydl_calls.append(self._has_cookie)
            if not self._has_cookie:
                raise Exception("ERROR: [BiliBili] BV1: HTTP Error 412: Precondition Failed")
            return {"id": "BV1xx411c7mD", "title": "Recovered"}

    monkeypatch.setattr("yt_dlp.YoutubeDL", _FakeYDL)
    assert _extract_info("https://www.bilibili.com/video/BV1xx411c7mD")["title"] == "Recovered"
    assert ydl_calls == [False, True]

    # Persistent 412 turns into CookieRequiredError with BILIBILI_COOKIE_REQUIRED_MESSAGE
    class _Always412YDL(_FakeYDL):
        def extract_info(self, _url, download=False):
            del download
            raise Exception("ERROR: [BiliBili] BV1: HTTP Error 412: Precondition Failed")

    monkeypatch.setattr("yt_dlp.YoutubeDL", _Always412YDL)
    with pytest.raises(CookieRequiredError, match=BILIBILI_COOKIE_REQUIRED_MESSAGE):
        _extract_info("https://www.bilibili.com/video/BV1xx411c7mD")

    # _extract_view_info also retries once with BILIBILI_COOKIE on HTTP 412
    view_headers: list[dict[str, str]] = []

    def _fake_get(url, **kwargs):
        view_headers.append(dict(kwargs["headers"]))
        request = httpx.Request("GET", url)
        if len(view_headers) == 1:
            return httpx.Response(412, request=request)
        return httpx.Response(200, request=request, json={"code": 0, "data": {"title": "OK"}})

    monkeypatch.setattr("backend.bilibili.ytdlp_bilibili.httpx.get", _fake_get)
    assert _extract_view_info("BV1xx411c7mD")["title"] == "OK"
    assert "Cookie" not in view_headers[0]
    assert view_headers[1]["Cookie"] == "SESSDATA=abc"


def test_bilibili_cookie_required_error_and_preview_linked_return_409() -> None:
    assert _is_bilibili_cookie_required_error(CookieRequiredError("login needed"))
    assert _is_bilibili_cookie_required_error(RuntimeError("http error 412: precondition failed"))

    for exc in (
        CookieRequiredError("Bilibili view API requires login."),
        RuntimeError("ERROR: [BiliBili] BV1: HTTP Error 412: Precondition Failed"),
    ):
        resolver = SimpleNamespace()

        async def _preview(*, provider: str, url: str, _exc=exc):
            del provider, url
            raise _exc

        resolver.preview = _preview
        container = make_api_container(services=make_workspace_services(resolve_linked_series=resolver))
        response = TestClient(create_app(container)).post(
            "/api/import/linked/preview",
            json={"url": "https://www.bilibili.com/video/BV1xx411c7mD"},
        )
        assert response.status_code == 409
        assert response.json()["detail"] == BILIBILI_COOKIE_REQUIRED_MESSAGE


# ---------------------------------------------------------------------------
# P1-22: Web search citations preserve source_number matching inline [N]
# ---------------------------------------------------------------------------


def test_web_search_citation_preserves_source_number_after_filtering() -> None:
    citations = build_citations_from_graph_result(
        {
            "used_evidence_ids": ["web-1"],
            "evidence_items": [
                {
                    "evidence_id": "local-1",
                    "video_id": "v1",
                    "title": "Video 1",
                    "source_type": "summary_global",
                    "text": "summary 1",
                },
                {
                    "evidence_id": "local-2",
                    "video_id": "v2",
                    "title": "Video 2",
                    "source_type": "summary_global",
                    "text": "summary 2",
                },
                {
                    "evidence_id": "web-1",
                    "source_type": "web_search",
                    "title": "Official Docs",
                    "url": "https://example.com/docs",
                    "text": "web snippet",
                },
            ],
        }
    )

    assert len(citations) == 1
    assert citations[0].id == "3"
    assert citations[0].source_type == "web"
    assert citations[0].slots[0].url == "https://example.com/docs"


# ---------------------------------------------------------------------------
# P1-23: Non-streaming synthesize_answer used_evidence_ids & transcript_full segments
# ---------------------------------------------------------------------------


def test_non_streaming_synthesize_answer_populates_used_evidence_ids() -> None:
    class _QueryProcessor:
        def run(self, **_kwargs):
            return SeriesQueryUnderstanding(
                normalized_query="核心结论",
                subqueries=[],
                filters={"series_id": "series-1"},
            )

    class _Retriever:
        def search(self, **_kwargs):
            return {
                "hits": [
                    {
                        "evidence_id": "e1",
                        "doc_id": "d1",
                        "series_id": "series-1",
                        "video_id": "v1",
                        "source_type": "summary_global",
                        "source_family": "summary",
                        "title": "Video 1",
                        "text": "unused",
                    },
                    {
                        "evidence_id": "e2",
                        "doc_id": "d2",
                        "series_id": "series-1",
                        "video_id": "v2",
                        "source_type": "summary_global",
                        "source_family": "summary",
                        "title": "Video 2",
                        "text": "used",
                    },
                ]
            }

    class _Synthesizer:
        def run(self, **_kwargs):
            return SeriesAnswerPayload(
                answer="只引用了第二条证据。",
                citations=["e2"],
                used_source_types=["summary_global"],
            )

    graph = build_agent_graph(
        series_query_processor=_QueryProcessor(),
        retrieval_service=_Retriever(),
        series_answer_synthesizer=_Synthesizer(),
    )
    result = graph.invoke(
        {
            "session_id": "series|series-1",
            "scope_type": "series",
            "series_id": "series-1",
            "video_id": "",
            "user_message": "核心结论是什么",
            "memory_messages": [],
        }
    )

    assert result["used_evidence_ids"] == ["e2"]
    citations = build_citations_from_graph_result(result)
    assert len(citations) == 1
    assert citations[0].id == "2"
    assert citations[0].slots[0].video_id == "v2"


def test_transcript_full_does_not_explode_segments_when_used_citation_ids_is_none() -> None:
    segments = [
        {"start_seconds": float(i * 5), "end_seconds": float((i + 1) * 5), "text": f"seg {i}"}
        for i in range(25)
    ]
    base_item = {
        "evidence_id": "local-2",
        "source_number": 2,
        "video_id": "v1",
        "title": "Lecture 1",
        "source_type": "transcript_full",
        "start_seconds": 0.0,
        "end_seconds": 125.0,
        "text": "full transcript",
        "segments": segments,
    }

    # Non-streaming: used_citation_ids is None -> single coarse citation, NOT 25 segment citations
    coarse = build_citations_from_graph_result({"evidence_items": [base_item]})
    assert len(coarse) == 1
    assert coarse[0].id == "2"
    assert coarse[0].source_type == "transcript"

    # Streaming: used_citation_ids specifies a segment anchor -> returns that exact segment citation
    anchored = build_citations_from_graph_result(
        {
            "used_citation_ids": ["2.3"],
            "evidence_items": [base_item],
        }
    )
    assert len(anchored) == 1
    assert anchored[0].id == "2.3"
    assert anchored[0].slots[0].start_seconds == 10.0


# ---------------------------------------------------------------------------
# P1-24: Legacy directory picker reuse & HTTP 503 on unavailability
# ---------------------------------------------------------------------------


def test_select_legacy_directory_delegates_and_route_maps_picker_errors_to_503() -> None:
    with patch("backend.local.legacy_migration.select_local_media_directory", return_value="/tmp/old-vsummary") as mock_picker:
        assert select_legacy_directory() == "/tmp/old-vsummary"
    mock_picker.assert_called_once_with(title="选择旧版 VSummary 目录")

    client = TestClient(create_app(make_api_container()))
    with patch("backend.local.routes.legacy_migration.select_legacy_directory", side_effect=RuntimeError("no tkinter")):
        response = client.post("/api/legacy-migration/select-source")
    assert response.status_code == 503
    assert "no tkinter" in response.json()["detail"]


# ---------------------------------------------------------------------------
# P2-16: LegacyWorkspaceImporter populates workspace_id & actor_id in llm_usage
# ---------------------------------------------------------------------------


def test_legacy_workspace_importer_populates_workspace_id_and_actor_id_for_llm_usage(tmp_path: Path) -> None:
    usage_db = tmp_path / "data" / "usage" / "llm_usage.sqlite3"
    usage_db.parent.mkdir(parents=True)
    src_conn = sqlite3.connect(usage_db)
    try:
        src_conn.execute(
            "CREATE TABLE llm_usage (created_at TEXT, category TEXT, provider TEXT, base_url TEXT, model TEXT, prompt_tokens INTEGER, completion_tokens INTEGER, total_tokens INTEGER)"
        )
        src_conn.execute(
            "INSERT INTO llm_usage VALUES ('2026-09-24 00:00:00', 'chat', 'openai', 'https://api.example/v1', 'gpt-4o', 10, 20, 30)"
        )
        src_conn.commit()
    finally:
        src_conn.close()

    engine = create_engine("sqlite:///:memory:")
    with engine.begin() as conn:
        conn.execute(
            text(
                """CREATE TABLE legacy_import_items (
                    id TEXT PRIMARY KEY,
                    source_kind TEXT NOT NULL,
                    source_key TEXT NOT NULL,
                    target_type TEXT NOT NULL,
                    target_id TEXT,
                    source_sha256 TEXT,
                    status TEXT NOT NULL,
                    failure_detail TEXT,
                    created_at TEXT DEFAULT CURRENT_TIMESTAMP,
                    updated_at TEXT DEFAULT CURRENT_TIMESTAMP
                )"""
            )
        )
        conn.execute(
            text(
                """CREATE TABLE llm_usage (
                    id TEXT PRIMARY KEY,
                    workspace_id TEXT,
                    actor_id TEXT,
                    created_at TEXT,
                    category TEXT,
                    provider TEXT,
                    base_url TEXT,
                    model TEXT,
                    prompt_tokens INTEGER,
                    completion_tokens INTEGER,
                    total_tokens INTEGER
                )"""
            )
        )
    sessions = sessionmaker(bind=engine)
    importer = LegacyWorkspaceImporter(root_dir=tmp_path, session_factory=sessions, blob_store=object())

    importer._import_llm_usage("ws-legacy-1")

    with sessions() as session:
        rows = session.execute(
            text("SELECT workspace_id, actor_id, category, model, total_tokens FROM llm_usage")
        ).all()
    assert rows == [("ws-legacy-1", "local-user", "chat", "gpt-4o", 30)]


# ---------------------------------------------------------------------------
# P2-17: process_agent_series transcript mode filters by has_transcript
# ---------------------------------------------------------------------------


def test_process_agent_series_filters_by_has_transcript_in_transcript_mode() -> None:
    videos = [
        LibraryVideoCardDTO(
            id="v-transcribed",
            title="Already transcribed",
            source_name="v1.mp4",
            processed=False,
            has_transcript=True,
            status="pending",
        ),
        LibraryVideoCardDTO(
            id="v-raw",
            title="No transcript yet",
            source_name="v2.mp4",
            processed=False,
            has_transcript=False,
            status="pending",
        ),
    ]
    library = VideoLibraryDTO(
        workspace=WorkspaceDTO(id="workspace-1", title="Workspace"),
        series=[LibrarySeriesDTO(id="series-1", title="Series 1", videos=videos, is_linked=True)],
    )

    class _JobRepo:
        def __init__(self) -> None:
            self.submitted: list[tuple[str, str]] = []

        def submit(self, *, resource_id: str, request_payload: dict[str, object], **_kwargs):
            self.submitted.append((resource_id, str(request_payload["processing_mode"])))
            return SubmittedJob(id=f"job-{len(self.submitted)}", created=True, status="queued")

    job_repo = _JobRepo()
    container = make_api_container(
        job_repository=job_repo,
        services=make_workspace_services(list_video_library=mock_service(ListVideoLibrary, run=library)),
    )
    client = TestClient(create_app(container))

    transcript_resp = client.post("/api/agent/series/series-1/process", json={"processing_mode": "transcript"})
    assert transcript_resp.status_code == 200
    assert transcript_resp.json()["video_ids"] == ["v-raw"]

    summary_resp = client.post("/api/agent/series/series-1/process", json={"processing_mode": "summary"})
    assert summary_resp.status_code == 200
    assert summary_resp.json()["video_ids"] == ["v-transcribed", "v-raw"]


# ---------------------------------------------------------------------------
# P2-18: agent_chat_stream finishes execution as 'failed' on exception
# ---------------------------------------------------------------------------


def test_agent_chat_stream_marks_execution_failed_on_exception(tmp_path: Path) -> None:
    class _FailingService:
        def stream_with_context(self, **_kwargs):
            raise RuntimeError("upstream exploded")

    class _Container:
        def __init__(self) -> None:
            self.root_dir = tmp_path
            self.config_path = tmp_path / "config" / "settings.toml"
            self.rag_model_manager = None
            self.debug_mode = False
            self.get_video_summary = SimpleNamespace(run=lambda _s, _v: object())
            self.chat_queue = MagicMock()
            self.chat_queue.try_start.return_value = True
            self.chat_queue.running.return_value.__enter__.return_value = lambda: None
            self.quota_guard = UnlimitedQuotaGuard()
            self.resource_budget = None
            self.usage_store = object()
            attach_workspace_scope(self)

        def get_agent_graph_service(self):
            return _FailingService()

    container = _Container()
    settings = SimpleNamespace(agent_context=SimpleNamespace(window_tokens=1000, reserved_output_tokens=100))
    with patch("backend.api.adapters.chat_execution.load_effective_settings", return_value=settings):
        response = TestClient(create_app(container)).post(
            "/api/agent/chat/stream",
            json={
                "session_id": "s1",
                "message": "hello",
                "context": {"scope_type": "video", "series_id": "series-1", "video_id": "video-1"},
            },
        )

    assert response.status_code == 200
    assert "event: error" in response.text
    operation_id = container.chat_queue.enqueue.call_args.args[1]
    container.chat_queue.finish.assert_called_once_with(operation_id, "failed")


# ---------------------------------------------------------------------------
# P2-19: LazyAgentRuntimeProvider does not cache signature on failed build
# ---------------------------------------------------------------------------


def test_agent_runtime_provider_only_updates_signature_after_construction_succeeds(tmp_path: Path) -> None:
    provider = LazyAgentRuntimeProvider(
        root_dir=tmp_path,
        workspace=object(),
        session_store=object(),
    )
    stale_service = object()
    provider._cached_agent_graph_service = stale_service
    provider._graph_config_signature = ("old-signature",)

    env = EnvSettings(provider="openai", base_url="https://api.openai.com/v1", model="gpt-4o-mini", api_key="sk-test")
    attempts = 0

    def _fail_load_effective(*_args, **_kwargs):
        nonlocal attempts
        attempts += 1
        raise RuntimeError("transient settings failure")

    with patch.object(agent_runtime_provider, "load_env_settings", return_value=env), patch.object(
        agent_runtime_provider, "load_effective_settings", side_effect=_fail_load_effective
    ):
        with pytest.raises(RuntimeError, match="transient settings failure"):
            provider.get_agent_graph_service()
        assert provider._graph_config_signature == ("old-signature",)

        # Calling again with the same new config must retry rather than silently returning stale_service
        with pytest.raises(RuntimeError, match="transient settings failure"):
            provider.get_agent_graph_service()
        assert attempts == 2


# ---------------------------------------------------------------------------
# P2-20: SSE shutdown/disconnect checks & legacy status/progress durable wiring
# ---------------------------------------------------------------------------


def test_stream_series_generation_progress_stops_on_disconnect_and_shutdown() -> None:
    job_repo = MagicMock(spec=SqlJobRepository)
    job_repo.get.return_value = job_snapshot(
        id="job-1",
        resource_type="series",
        resource_id="series-1",
        operation="generate_series_batch",
        status="running",
    )
    job_repo.children.return_value = []
    job_repo.events.return_value = []
    services = make_workspace_services(workspace_id="workspace-1")

    class _DisconnectingRequest:
        def __init__(self) -> None:
            self.checks = 0

        async def is_disconnected(self) -> bool:
            self.checks += 1
            return self.checks > 1

    async def _collect_on_disconnect() -> list[str]:
        req = _DisconnectingRequest()
        resp = await stream_series_generation_progress("series-1", services, job_repo, job_id="job-1", request=req)
        chunks = []
        async for chunk in resp.body_iterator:
            chunks.append(chunk)
        return chunks

    chunks = asyncio.run(_collect_on_disconnect())
    assert chunks == []

    # Also stops immediately when WORKSPACE_EVENTS.is_shutting_down is True
    async def _collect_on_shutdown() -> list[str]:
        resp = await stream_series_generation_progress("series-1", services, job_repo, job_id="job-1")
        chunks_out = []
        with patch.object(type(WORKSPACE_EVENTS), "is_shutting_down", property(lambda self: True)):
            async for chunk in resp.body_iterator:
                chunks_out.append(chunk)
        return chunks_out

    assert asyncio.run(_collect_on_shutdown()) == []


def test_legacy_video_progress_and_memory_status_prefer_durable_with_tracker_fallback() -> None:
    # 1) With durable job present -> returns durable job status
    job_repo = MagicMock(spec=SqlJobRepository)
    job_repo.latest_for_resource.return_value = job_snapshot(
        id="job-dur-1",
        resource_type="video",
        resource_id="video-1",
        operation="generate_summary",
        status="succeeded",
    )
    job_repo.events.return_value = []
    tracker = InMemoryProgressTracker()
    memory_tracker = InMemoryProgressTracker()
    container = make_api_container(
        job_repository=job_repo,
        services=make_workspace_services(
            workspace_id="workspace-1",
            generation_progress_tracker=tracker,
            knowledge_memory_progress_tracker=memory_tracker,
        ),
    )
    client = TestClient(create_app(container))

    progress_resp = client.get("/api/videos/series-1/video-1/generate/progress")
    assert progress_resp.status_code == 200
    assert '"job_id": "job-dur-1"' in progress_resp.text
    assert '"status": "succeeded"' in progress_resp.text

    job_repo.latest_for_resource.return_value = job_snapshot(
        id="job-rag-1",
        resource_type="workspace",
        resource_id="workspace-1",
        operation="refresh_rag_index",
        status="running",
    )
    mem_resp = client.get("/api/agent/memory/status")
    assert mem_resp.status_code == 200
    assert mem_resp.json()["job_id"] == "job-rag-1"
    assert mem_resp.json()["status"] == "running"

    # 2) Without durable job -> falls back cleanly to in-memory trackers
    job_repo.latest_for_resource.return_value = None
    tracker.create_reporter("series-1/video-1").completed("done from tracker")
    memory_tracker.create_reporter("agent-memory-refresh").update("index", 42.0, "indexing in memory")

    fallback_progress = client.get("/api/videos/series-1/video-1/generate/progress")
    assert fallback_progress.status_code == 200
    assert "done from tracker" in fallback_progress.text

    fallback_mem = client.get("/api/agent/memory/status")
    assert fallback_mem.status_code == 200
    assert fallback_mem.json()["detail"] == "indexing in memory"
    assert fallback_mem.json()["progress"] == 42.0


# ---------------------------------------------------------------------------
# P2-21: MCP _resolve_local_media_paths returns resolved absolute paths
# ---------------------------------------------------------------------------


def test_resolve_local_media_paths_returns_resolved_absolute_paths(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    sub = tmp_path / "media"
    sub.mkdir()
    clip = sub / "clip.mp4"
    clip.write_bytes(b"video")

    monkeypatch.chdir(tmp_path)
    resolved = _resolve_local_media_paths(["media/clip.mp4"])
    assert len(resolved) == 1
    assert resolved[0].is_absolute()
    assert resolved[0] == clip.resolve()


# ---------------------------------------------------------------------------
# Cloud-Lite empty-config RAG readiness guards (index refresh + agent chat)
# ---------------------------------------------------------------------------


def test_cloud_lite_unconfigured_embedding_blocks_index_refresh_and_agent_rag(tmp_path: Path) -> None:
    from backend.api.routes.agent import _resolve_rag_block_message
    from backend.core.errors import UserVisibleError
    from backend.video_summary.infrastructure.config.settings import (
        AgentRetrievalSettings,
        is_cloud_embedding_configured,
        is_embedding_ready,
    )
    from backend.video_summary.infrastructure.rag.rag_models import (
        RAG_CLOUD_EMBEDDING_REQUIRED_MESSAGE,
        rag_index_cloud_embedding_required_message,
    )

    incomplete = AgentRetrievalSettings(
        embedding_provider="openai_compatible",
        embedding_endpoint="",
        embedding_model="",
        embedding_api_key="",
        embedding_device="auto",
        embedding_batch_size=8,
        max_hits=5,
        rerank_enabled=False,
    )
    configured = AgentRetrievalSettings(
        embedding_provider="openai_compatible",
        embedding_endpoint="https://api.siliconflow.cn/v1/embeddings",
        embedding_model="BAAI/bge-m3",
        embedding_api_key="sk-test",
        embedding_device="auto",
        embedding_batch_size=8,
        max_hits=5,
        rerank_enabled=False,
    )
    assert is_cloud_embedding_configured(incomplete) is False
    assert is_embedding_ready(incomplete) is False
    assert is_cloud_embedding_configured(configured) is True
    assert is_embedding_ready(configured) is True

    # 1) POST /api/workspace/index/refresh returns 409 instead of queueing a doomed refresh_rag_index job
    job_repo = MagicMock(spec=SqlJobRepository)
    services = make_workspace_services(
        workspace_id="ws-1",
        get_embedding_provider=lambda: "openai_compatible",
        get_agent_retrieval_settings=lambda: incomplete,
    )
    container = make_api_container(job_repository=job_repo, services=services)
    resp = TestClient(create_app(container)).post("/api/workspace/index/refresh")
    assert resp.status_code == 409
    assert resp.json()["detail"] == rag_index_cloud_embedding_required_message()
    job_repo.request_index_refresh.assert_not_called()

    # 2) LazyAgentRuntimeProvider.refresh_workspace_indexes raises UserVisibleError instead of raw ValueError
    (tmp_path / "config").mkdir(parents=True, exist_ok=True)
    lite_template = Path(__file__).resolve().parents[3] / "scripts" / "package" / "settings.lite.toml"
    (tmp_path / "config" / "settings.toml").write_text(
        lite_template.read_text(encoding="utf-8"),
        encoding="utf-8",
    )
    provider = LazyAgentRuntimeProvider(root_dir=tmp_path, workspace=object(), session_store=object())
    with pytest.raises(UserVisibleError) as exc_info:
        provider.refresh_workspace_indexes()
    assert exc_info.value.code == "rag_embedding_missing"
    assert "云端" in str(exc_info.value)

    # 3) Series Agent chat upfront guard returns RAG_CLOUD_EMBEDDING_REQUIRED_MESSAGE before any LLM call
    series_ctx = AgentContext(session_id="s-1", scope_type="series", series_id="series-1")
    block_msg = _resolve_rag_block_message(series_ctx, services)
    assert block_msg == RAG_CLOUD_EMBEDDING_REQUIRED_MESSAGE
    ready_services = make_workspace_services(
        workspace_id="ws-1",
        get_embedding_provider=lambda: "openai_compatible",
        get_agent_retrieval_settings=lambda: configured,
    )
    assert _resolve_rag_block_message(series_ctx, ready_services) is None


def test_update_workspace_settings_route_only_forwards_rag_embedding_dimensions_when_explicitly_set() -> None:
    captured_calls: list[dict[str, object]] = []

    def _fake_settings():
        return SimpleNamespace(
            theme="light",
            show_takeaways=True,
            transcript_enhancement_enabled=False,
            asr_provider="aliyun_bailian",
            asr_model_quality="small",
            transcription_mode="accurate",
            asr_cloud_model="paraformer-v2",
            asr_base_url="",
            has_asr_api_key=False,
            asr_api_key_masked="",
            rag_embedding_provider="fastembed",
            rag_embedding_endpoint="",
            rag_embedding_model="",
            rag_embedding_dimensions=1024,
            has_rag_embedding_api_key=False,
            rag_embedding_api_key_masked="",
            rag_embedding_device="cpu",
            rag_max_hits=5,
            rag_rerank_enabled=False,
            rag_rerank_provider="fastembed",
            rag_rerank_endpoint="",
            rag_rerank_model="",
            has_rag_rerank_api_key=False,
            rag_rerank_api_key_masked="",
            window_tokens=16000,
            answer_detail_level="medium",
            reasoning_effort="low",
            generation_reasoning_effort="follow",
            talk_custom_prompt="",
            video_generation_concurrency=1,
            chapter_visual_mode="off",
            max_visual_input_images=4,
            note_visual_mode="off",
            ai_summary_multimodal_enabled=False,
            mindmap_visual_input="none",
            cards_visual_input="none",
            note_max_images=4,
            auto_generate_artifacts=[],
            web_search_enabled=False,
            chaoxing_request_delay_seconds=0.5,
            chaoxing_init_course_delay_seconds=1.0,
            output_language="auto",
        )

    def _record_update(**kwargs):
        captured_calls.append(kwargs)
        return _fake_settings()

    container = SimpleNamespace(
        settings_service=SimpleNamespace(
            get_workspace_settings=_fake_settings,
            update_workspace_settings=_record_update,
        ),
        job_worker=SimpleNamespace(update_concurrency=Mock()),
        chaoxing_importer=SimpleNamespace(configure_delays=Mock()),
    )
    services = SimpleNamespace(
        workspace_id="ws-1",
        invalidate_agent_graph_service=Mock(),
        invalidate_agent_workspace_indexes=Mock(),
        invalidate_agent_retrieval_runtime=Mock(),
    )

    omitted_req = UpdateWorkspaceSettingsRequest(
        theme="light",
        show_takeaways=True,
        transcript_enhancement_enabled=False,
        asr_model_quality="small",
        transcription_mode="accurate",
        rag_embedding_provider="fastembed",
        rag_embedding_device="cpu",
        rag_max_hits=5,
        rag_rerank_enabled=False,
        window_tokens=16000,
        video_generation_concurrency=1,
        web_search_enabled=False,
    )
    explicit_null_req = UpdateWorkspaceSettingsRequest(
        theme="light",
        show_takeaways=True,
        transcript_enhancement_enabled=False,
        asr_model_quality="small",
        transcription_mode="accurate",
        rag_embedding_provider="openai_compatible",
        rag_embedding_dimensions=None,
        rag_embedding_device="cpu",
        rag_max_hits=5,
        rag_rerank_enabled=False,
        window_tokens=16000,
        video_generation_concurrency=1,
        web_search_enabled=False,
    )

    asyncio.run(update_workspace_settings(omitted_req, container, services))
    asyncio.run(update_workspace_settings(explicit_null_req, container, services))

    assert "rag_embedding_dimensions" not in captured_calls[0]
    assert "rag_embedding_dimensions" in captured_calls[1]
    assert captured_calls[1]["rag_embedding_dimensions"] is None
