from types import SimpleNamespace

from backend.agent.context.budget import AgentContextBudgetService, _merge_context, estimate_tokens
from backend.agent.memory.context import AgentContext, ToolAvailability
from backend.agent.session.models import AgentSessionMessageEntry, AgentSessionSnapshot
from backend.agent_graph.runtime.nodes import (
    build_video_injected_context_items,
    estimate_video_scope_context_tokens,
)
from backend.video_summary.agent_adapter import _parse_session_id


def test_merge_context_revalidates_tool_availability_models():
    base_context = AgentContext(
        session_id="session-1",
        overview=ToolAvailability(available=True, generated=True, status="ready"),
    )
    context_override = AgentContext(
        session_id="session-1",
        overview=ToolAvailability(available=False, generated=False, status="idle"),
    )

    merged_context = _merge_context(base_context, context_override)

    assert isinstance(merged_context.overview, ToolAvailability)
    assert merged_context.overview.available is False
    assert merged_context.overview.generated is False
    assert merged_context.overview.status == "idle"


def test_session_parser_ignores_frontend_conversation_instance_suffix():
    assert _parse_session_id("video|series-1|video-1::1758274800000") == (
        "video",
        "series-1",
        "video-1",
    )


class _StaticContextLoader:
    def __init__(self, context: AgentContext) -> None:
        self._context = context

    def load(self, session_id: str) -> AgentContext:
        return self._context.model_copy(update={"session_id": session_id})


class _StaticSessionStore:
    def __init__(self, snapshot: AgentSessionSnapshot | None) -> None:
        self._snapshot = snapshot

    def get_snapshot(self, session_id: str) -> AgentSessionSnapshot | None:
        return self._snapshot


class _FakeVideoWorkspace:
    def __init__(self, *, summary=None, transcript=None, visual_evidence=None) -> None:
        self._summary = summary
        self._transcript = transcript
        self._visual_evidence = visual_evidence

    def get_video_summary(self, series_id: str, video_id: str):
        return self._summary

    def get_video_transcript(self, series_id: str, video_id: str):
        return self._transcript

    def get_video_visual_evidence(self, series_id: str, video_id: str):
        return self._visual_evidence


def _make_video_artifacts(*, transcript_chars: int = 3000):
    summary = SimpleNamespace(
        series_id="series-1",
        video_id="video-1",
        title="示例视频",
        summary={
            "one_sentence_summary": "这是一段用于测试上下文预算估算的视频概括。",
            "core_problem": "验证单视频正文是否计入上下文预算。",
            "key_takeaways": ["概括要点 A", "概括要点 B"],
            "chapters": [{"title": "第一章", "summary": "核心概念说明"}],
        },
    )
    transcript = SimpleNamespace(
        series_id="series-1",
        video_id="video-1",
        title="示例视频",
        segments=[
            SimpleNamespace(
                start_seconds=0.0,
                end_seconds=15.0,
                text="转写内容" * max(1, transcript_chars // 4),
            )
        ],
    )
    visual = SimpleNamespace(
        series_id="series-1",
        video_id="video-1",
        frames=[SimpleNamespace(timestamp_seconds=10.0, text="画面标题：架构总览")],
    )
    return summary, transcript, visual


def test_video_scope_budget_includes_summary_visual_and_full_transcript_when_fitting():
    summary, transcript, visual = _make_video_artifacts(transcript_chars=4000)
    workspace = _FakeVideoWorkspace(summary=summary, transcript=transcript, visual_evidence=visual)
    video_context = AgentContext(
        session_id="video|series-1|video-1",
        scope_type="video",
        series_id="series-1",
        video_id="video-1",
        video_title="示例视频",
    )

    injected_items, mode, has_summary = build_video_injected_context_items(
        workspace=workspace,
        series_id="series-1",
        video_id="video-1",
        memory_messages=[],
        context_window_tokens=1_000_000,
        reserved_output_tokens=20_000,
    )
    assert mode == "full_transcript"
    assert has_summary is True
    expected_video_tokens = estimate_tokens(injected_items)
    assert expected_video_tokens > 2_000

    baseline_service = AgentContextBudgetService(
        context_loader=_StaticContextLoader(video_context),
        window_tokens=1_000_000,
        reserved_output_tokens=20_000,
    )
    calibrated_service = AgentContextBudgetService(
        context_loader=_StaticContextLoader(video_context),
        scope_content_estimator=lambda **kwargs: estimate_video_scope_context_tokens(
            workspace=workspace,
            **kwargs,
        ),
        window_tokens=1_000_000,
        reserved_output_tokens=20_000,
    )

    baseline_usage = baseline_service.inspect(session_id=video_context.session_id, context_override=None)
    calibrated_usage = calibrated_service.inspect(session_id=video_context.session_id, context_override=None)

    assert calibrated_usage.estimated_total_tokens - baseline_usage.estimated_total_tokens == expected_video_tokens
    workspace_source = next(s for s in calibrated_usage.sources if s.id == "workspace_context")
    baseline_source = next(s for s in baseline_usage.sources if s.id == "workspace_context")
    assert workspace_source.estimated_tokens - baseline_source.estimated_tokens == expected_video_tokens
    assert calibrated_usage.usage_percent > baseline_usage.usage_percent
    assert calibrated_usage.level == "normal"


def test_video_scope_budget_drops_full_transcript_when_exceeding_window():
    summary, huge_transcript, visual = _make_video_artifacts(transcript_chars=40_000)
    workspace = _FakeVideoWorkspace(summary=summary, transcript=huge_transcript, visual_evidence=visual)
    video_context = AgentContext(
        session_id="video|series-1|video-1",
        scope_type="video",
        series_id="series-1",
        video_id="video-1",
    )

    injected_items, mode, _ = build_video_injected_context_items(
        workspace=workspace,
        series_id="series-1",
        video_id="video-1",
        memory_messages=[],
        context_window_tokens=16_000,
        reserved_output_tokens=4_000,
    )
    assert mode == "summary_plus_transcript_rag"
    assert all(item["source_type"] != "transcript_full" for item in injected_items)

    service = AgentContextBudgetService(
        context_loader=_StaticContextLoader(video_context),
        scope_content_estimator=lambda **kwargs: estimate_video_scope_context_tokens(
            workspace=workspace,
            **kwargs,
        ),
        window_tokens=16_000,
        reserved_output_tokens=4_000,
    )
    usage = service.inspect(session_id=video_context.session_id, context_override=None)
    # Full transcript was dropped to match build_video_context RAG fallback, so budget stays well below window.
    assert usage.estimated_total_tokens < 4_000
    assert usage.level == "normal"


def test_video_scope_budget_caps_level_at_warning_when_history_is_empty():
    # Craft a video whose full transcript fits (window - reserved = 9500) yet exceeds 92% of window (9200).
    summary, transcript, _visual = _make_video_artifacts(transcript_chars=2_800)
    workspace = _FakeVideoWorkspace(summary=summary, transcript=transcript, visual_evidence=None)
    video_context = AgentContext(
        session_id="video|series-1|video-1",
        scope_type="video",
        series_id="series-1",
        video_id="video-1",
    )

    # Measure exact injected tokens to pick a tight window where static video context alone >= 92%.
    injected_tokens = estimate_video_scope_context_tokens(
        workspace=workspace,
        context=video_context,
        memory_messages=[],
        window_tokens=1_000_000,
        reserved_output_tokens=0,
    )
    tight_window = int(injected_tokens / 0.94)

    empty_history_service = AgentContextBudgetService(
        context_loader=_StaticContextLoader(video_context),
        scope_content_estimator=lambda **kwargs: estimate_video_scope_context_tokens(
            workspace=workspace,
            **kwargs,
        ),
        window_tokens=tight_window,
        reserved_output_tokens=100,
    )
    empty_usage = empty_history_service.inspect(session_id=video_context.session_id, context_override=None)
    assert empty_usage.estimated_total_tokens >= empty_usage.blocking_threshold_tokens
    # Empty history must never emit "blocking" or "compact" on first turn.
    assert empty_usage.level == "warning"

    # Once conversation history exists, crossing blocking threshold properly escalates to "blocking".
    snapshot = AgentSessionSnapshot(
        session_id=video_context.session_id,
        memory_key=video_context.session_id,
        context=video_context,
        messages=[
            AgentSessionMessageEntry(role="user", content="请总结要点", created_at="2026-01-01T00:00:00Z"),
            AgentSessionMessageEntry(role="assistant", content="好的，要点如下。", created_at="2026-01-01T00:00:01Z"),
        ],
        updated_at="2026-01-01T00:00:01Z",
    )
    with_history_service = AgentContextBudgetService(
        context_loader=_StaticContextLoader(video_context),
        session_store=_StaticSessionStore(snapshot),
        scope_content_estimator=lambda **kwargs: estimate_video_scope_context_tokens(
            workspace=workspace,
            **kwargs,
        ),
        window_tokens=tight_window,
        reserved_output_tokens=100,
    )
    history_usage = with_history_service.inspect(session_id=video_context.session_id, context_override=None)
    assert history_usage.estimated_total_tokens >= history_usage.blocking_threshold_tokens
    assert history_usage.level == "blocking"


def test_series_scope_returns_zero_from_video_scope_estimator():
    class _ForbiddenWorkspace:
        def get_video_summary(self, series_id: str, video_id: str):
            raise AssertionError("video summary must not be read for series scope")

    series_context = AgentContext(
        session_id="series|series-1",
        scope_type="series",
        series_id="series-1",
    )
    assert (
        estimate_video_scope_context_tokens(
            workspace=_ForbiddenWorkspace(),
            context=series_context,
            memory_messages=[],
            window_tokens=1_000_000,
            reserved_output_tokens=20_000,
        )
        == 0
    )
