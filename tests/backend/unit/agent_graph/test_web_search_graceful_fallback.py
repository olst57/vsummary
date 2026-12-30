"""Unit tests for explicit graceful web search fallback across video & series scopes.

Verifies:
1. Web search exceptions or missing citations never abort the turn; they log a
   warning, clear web evidence, and flow into answer synthesis.
2. Both video and series scopes (sync structured run + deferred streaming) inject
   the converged single-layer failure notice exclusively into the final dynamic
   user message (`meta_state` + `web_search_fallback`), never mutating the static
   Prompt Cache prefix (`messages[0:3]`).
"""

from __future__ import annotations

import logging
from types import SimpleNamespace

from backend.agent.schemas.messages import AgentChatMessage
from backend.agent_graph.prompts.prefix_layout import STATIC_CONTEXT_ACK
from backend.agent_graph.query.models import SeriesAnswerPayload, SeriesQueryUnderstanding
from backend.agent_graph.query.series_answer_synthesizer import SeriesAnswerSynthesizer
from backend.agent_graph.query.video_answer_synthesizer import (
    AnswerSynthesisProgram,
    VideoAnswerPayload,
)
from backend.agent_graph.runtime.graph import build_agent_graph


class _FakeVideoWorkspace:
    def get_video_summary(self, series_id: str, video_id: str):
        return SimpleNamespace(
            series_id=series_id,
            video_id=video_id,
            title="Demo Video",
            summary={
                "one_sentence_summary": "视频总结：核心讲解了缓存前缀稳定性与降级机制。",
                "core_problem": "如何在联网失败时不中断对话且不击穿缓存。",
                "key_takeaways": ["静态前缀跨轮稳定", "动态消息末尾注入降级说明"],
            },
            visual_evidence=[],
        )

    def get_video_transcript(self, series_id: str, video_id: str):
        return SimpleNamespace(
            series_id=series_id,
            video_id=video_id,
            title="Demo Video",
            segments=[
                SimpleNamespace(start_seconds=0.0, end_seconds=10.0, text="第一段讲解静态前缀。"),
                SimpleNamespace(start_seconds=10.0, end_seconds=20.0, text="第二段讲解动态消息。"),
            ],
        )

    def get_series_catalog(self, series_id: str):
        return {
            "series_id": series_id,
            "series_title": "Demo Series",
            "updated_at": "2026-12-30T20:00:00Z",
            "videos": [
                {"video_id": "video-1", "title": "Demo Video", "processed": True},
            ],
        }

    def list_series(self):
        return [
            SimpleNamespace(
                id="series-1",
                title="Demo Series",
                videos=[
                    SimpleNamespace(
                        id="video-1",
                        title="Demo Video",
                        source_name="video-1.mp4",
                        processed=True,
                        status="ready",
                    )
                ],
            )
        ]


class _CapturingVideoGateway:
    def __init__(self) -> None:
        self.last_messages: list[AgentChatMessage] = []

    def create_structured_completion(self, messages, *, response_model):
        self.last_messages = list(messages)
        assert response_model is VideoAnswerPayload
        return VideoAnswerPayload(answer="本次未能联网，以下仅基于本地视频资料回答：视频讲了前缀稳定。")


class _CapturingSeriesGateway:
    def __init__(self) -> None:
        self.last_messages: list[AgentChatMessage] = []

    def create_structured_completion(self, messages, *, response_model):
        self.last_messages = list(messages)
        assert response_model is SeriesAnswerPayload
        return SeriesAnswerPayload(
            answer="本次未能联网，以下仅基于本地系列资料回答。",
            citations=["local-1"],
            used_source_types=["summary_global"],
        )


class _StubSeriesQueryProcessor:
    def run(self, **kwargs) -> SeriesQueryUnderstanding:
        del kwargs
        return SeriesQueryUnderstanding(
            intent="fact_lookup",
            rewritten_query="最新外部信息",
            target_video_ids=[],
            scope_hint="series",
            need_summary=True,
            need_transcript=False,
        )


class _StubRetriever:
    def search(self, **kwargs):
        del kwargs
        return [
            {
                "evidence_id": "local-1",
                "series_id": "series-1",
                "video_id": "video-1",
                "title": "Demo Video",
                "source_type": "summary_global",
                "source_family": "summary",
                "text": "视频总结：核心讲解了缓存前缀稳定性与降级机制。",
                "snippet": "视频总结：核心讲解了缓存前缀稳定性与降级机制。",
            }
        ]


class _FailingWebSearchGateway:
    def __init__(self, error: Exception | None = None, *, empty: bool = False) -> None:
        self._error = error
        self._empty = empty

    def search(self, query: str, *, max_results: int, timeout_seconds: int):
        del query, max_results, timeout_seconds
        if self._empty:
            return []
        assert self._error is not None
        raise self._error


def _enabled_web_search_settings():
    return SimpleNamespace(enabled=True, max_results=3, timeout_seconds=10)


def _disabled_web_search_settings():
    return SimpleNamespace(enabled=False, max_results=3, timeout_seconds=10)


def test_video_scope_degrades_gracefully_and_preserves_static_prompt_cache_prefix(caplog) -> None:
    workspace = _FakeVideoWorkspace()
    failing_gateway = _CapturingVideoGateway()
    baseline_gateway = _CapturingVideoGateway()

    fallback_graph = build_agent_graph(
        workspace=workspace,
        answer_program=AnswerSynthesisProgram(gateway=failing_gateway),
        web_search_gateway=_FailingWebSearchGateway(
            RuntimeError(
                "litellm.UnsupportedParamsError: OpenAI does not support parameters: "
                "['web_search_options']. Learn more: https://docs.litellm.ai/docs/completion/drop_params"
            )
        ),
        web_search_settings=_enabled_web_search_settings(),
    )
    baseline_graph = build_agent_graph(
        workspace=workspace,
        answer_program=AnswerSynthesisProgram(gateway=baseline_gateway),
        web_search_gateway=None,
        web_search_settings=_disabled_web_search_settings(),
    )

    graph_input = {
        "session_id": "video|series-1|video-1",
        "scope_type": "video",
        "series_id": "series-1",
        "video_id": "video-1",
        "user_message": "请联网查询一下该框架最新版本发布时间",
        "memory_messages": [],
    }

    with caplog.at_level(logging.WARNING, logger="backend.agent_graph.runtime.nodes"):
        fallback_result = fallback_graph.invoke(graph_input)
    baseline_graph.invoke(graph_input)

    assert any("degrading to local evidence only" in record.message for record in caplog.records)
    assert fallback_result["web_search_results"] == []
    assert fallback_result["web_search_used"] is False
    assert (
        fallback_result["web_search_error"]
        == "联网搜索失败：当前模型或供应商不支持联网搜索，请关闭联网搜索或更换支持搜索的模型。"
    )
    assert "本地视频资料" in fallback_result["answer"]

    # Static prefix (system + static evidence user + fixed assistant ack) is byte-identical.
    assert failing_gateway.last_messages[2].content == STATIC_CONTEXT_ACK
    assert [(m.role, m.content) for m in failing_gateway.last_messages[:3]] == [
        (m.role, m.content) for m in baseline_gateway.last_messages[:3]
    ]
    for static_msg in failing_gateway.last_messages[:3]:
        assert "web_search_error" not in static_msg.content
        assert "web_search_fallback" not in static_msg.content

    # Failure notice appears strictly in the final dynamic user message.
    dynamic_user = failing_gateway.last_messages[-1].content
    assert "web_search_error" in dynamic_user
    assert "web_search_fallback:" in dynamic_user
    assert "当前模型或供应商不支持联网搜索" in dynamic_user
    assert "docs.litellm.ai" not in dynamic_user
    assert "web_search_fallback:" not in baseline_gateway.last_messages[-1].content


def test_video_scope_deferred_stream_injects_fallback_notice_only_in_dynamic_tail() -> None:
    workspace = _FakeVideoWorkspace()
    program = AnswerSynthesisProgram(gateway=object())

    fallback_graph = build_agent_graph(
        workspace=workspace,
        answer_program=program,
        web_search_gateway=_FailingWebSearchGateway(RuntimeError("联网搜索未返回可引用来源。")),
        web_search_settings=_enabled_web_search_settings(),
    )
    baseline_graph = build_agent_graph(
        workspace=workspace,
        answer_program=program,
        web_search_gateway=None,
        web_search_settings=_disabled_web_search_settings(),
    )

    graph_input = {
        "session_id": "video|series-1|video-1",
        "scope_type": "video",
        "series_id": "series-1",
        "video_id": "video-1",
        "user_message": "请联网查一下最新变化",
        "memory_messages": [],
        "defer_answer_stream": True,
    }

    fallback_result = fallback_graph.invoke(graph_input)
    baseline_result = baseline_graph.invoke(graph_input)

    fallback_msgs = fallback_result["stream_answer_messages"]
    baseline_msgs = baseline_result["stream_answer_messages"]

    assert fallback_result["web_search_results"] == []
    assert fallback_result["web_search_used"] is False
    assert fallback_result["web_search_error"] == "联网搜索失败：联网搜索未返回可引用来源。"
    assert fallback_msgs[:3] == baseline_msgs[:3]
    assert "web_search_fallback:" in fallback_msgs[-1]["content"]
    assert "联网搜索失败：联网搜索未返回可引用来源。" in fallback_msgs[-1]["content"]
    assert "联网搜索失败：联网搜索失败：" not in fallback_msgs[-1]["content"]


def test_series_scope_degrades_gracefully_and_preserves_static_prompt_cache_prefix(caplog) -> None:
    workspace = _FakeVideoWorkspace()
    failing_gateway = _CapturingSeriesGateway()
    baseline_gateway = _CapturingSeriesGateway()

    fallback_graph = build_agent_graph(
        workspace=workspace,
        series_query_processor=_StubSeriesQueryProcessor(),
        retrieval_service=_StubRetriever(),
        series_answer_synthesizer=SeriesAnswerSynthesizer(gateway=failing_gateway),
        web_search_gateway=_FailingWebSearchGateway(empty=True),
        web_search_settings=_enabled_web_search_settings(),
    )
    baseline_graph = build_agent_graph(
        workspace=workspace,
        series_query_processor=_StubSeriesQueryProcessor(),
        retrieval_service=_StubRetriever(),
        series_answer_synthesizer=SeriesAnswerSynthesizer(gateway=baseline_gateway),
        web_search_gateway=None,
        web_search_settings=_disabled_web_search_settings(),
    )

    graph_input = {
        "session_id": "series|series-1",
        "scope_type": "series",
        "series_id": "series-1",
        "video_id": "",
        "user_message": "请联网搜一下这个系列之外的最新进展",
        "memory_messages": [],
    }

    with caplog.at_level(logging.WARNING, logger="backend.agent_graph.runtime.nodes"):
        fallback_result = fallback_graph.invoke(graph_input)
    baseline_graph.invoke(graph_input)

    assert any("returned no citable sources" in record.message for record in caplog.records)
    assert fallback_result["web_search_results"] == []
    assert fallback_result["web_search_used"] is False
    assert fallback_result["web_search_error"] == "联网搜索失败：联网搜索未返回可引用来源。"
    assert fallback_result["answer"]

    # Static prefix (system + static catalog/evidence user + fixed assistant ack) is byte-identical.
    assert failing_gateway.last_messages[2].content == STATIC_CONTEXT_ACK
    assert [(m.role, m.content) for m in failing_gateway.last_messages[:3]] == [
        (m.role, m.content) for m in baseline_gateway.last_messages[:3]
    ]
    for static_msg in failing_gateway.last_messages[:3]:
        assert "web_search_error" not in static_msg.content
        assert "web_search_fallback" not in static_msg.content

    dynamic_user = failing_gateway.last_messages[-1].content
    assert "web_search_error" in dynamic_user
    assert "web_search_fallback:" in dynamic_user
    assert "联网搜索失败：联网搜索未返回可引用来源。" in dynamic_user
    assert "web_search_fallback:" not in baseline_gateway.last_messages[-1].content


def test_series_scope_deferred_stream_injects_fallback_notice_only_in_dynamic_tail() -> None:
    workspace = _FakeVideoWorkspace()
    synthesizer = SeriesAnswerSynthesizer(gateway=object())

    fallback_graph = build_agent_graph(
        workspace=workspace,
        series_query_processor=_StubSeriesQueryProcessor(),
        retrieval_service=_StubRetriever(),
        series_answer_synthesizer=synthesizer,
        web_search_gateway=_FailingWebSearchGateway(TimeoutError("Request timed out")),
        web_search_settings=_enabled_web_search_settings(),
    )
    baseline_graph = build_agent_graph(
        workspace=workspace,
        series_query_processor=_StubSeriesQueryProcessor(),
        retrieval_service=_StubRetriever(),
        series_answer_synthesizer=synthesizer,
        web_search_gateway=None,
        web_search_settings=_disabled_web_search_settings(),
    )

    graph_input = {
        "session_id": "series|series-1",
        "scope_type": "series",
        "series_id": "series-1",
        "video_id": "",
        "user_message": "联网查一下最新动态",
        "memory_messages": [],
        "defer_answer_stream": True,
    }

    fallback_result = fallback_graph.invoke(graph_input)
    baseline_result = baseline_graph.invoke(graph_input)

    fallback_msgs = fallback_result["stream_answer_messages"]
    baseline_msgs = baseline_result["stream_answer_messages"]

    assert fallback_result["web_search_results"] == []
    assert fallback_result["web_search_used"] is False
    assert (
        fallback_result["web_search_error"]
        == "联网搜索失败：请求超时，请稍后重试或关闭联网搜索。"
    )
    assert fallback_msgs[:3] == baseline_msgs[:3]
    assert "web_search_fallback:" in fallback_msgs[-1]["content"]
    assert "请求超时" in fallback_msgs[-1]["content"]
    assert "web_search_fallback:" not in baseline_msgs[-1]["content"]
