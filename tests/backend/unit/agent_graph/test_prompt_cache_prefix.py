"""Unit tests for KV prompt-cache prefix stability, strict role alternation, and cached_tokens parsing."""

from __future__ import annotations

import json
import logging
from types import SimpleNamespace

import pytest

from backend.agent.infrastructure.chat_gateway import LiteLLMChatGateway
from backend.agent.schemas.messages import AgentChatMessage
from backend.agent_graph.actions.video_action_planner import _build_messages as build_planner_messages
from backend.agent_graph.prompts.prefix_layout import (
    COMPACTED_MEMORY_ACK,
    STATIC_CONTEXT_ACK,
    build_prefix_cached_chat_messages,
)
from backend.agent_graph.query.models import SeriesQueryUnderstanding
from backend.agent_graph.query.series_answer_synthesizer import SeriesAnswerSynthesizer
from backend.agent_graph.query.series_query_processor import SeriesQueryProcessor
from backend.agent_graph.query.video_answer_synthesizer import AnswerSynthesisProgram
from backend.shared.llm.litellm_gateway import (
    LiteLLMCompletionGateway,
    _compute_cache_hit_rate,
    _extract_usage,
)


def _assert_strict_role_alternation(messages: list[AgentChatMessage]) -> None:
    assert len(messages) >= 2
    assert messages[0].role == "system"
    assert messages[1].role == "user"
    assert messages[-1].role == "user"
    for index, message in enumerate(messages):
        assert isinstance(message.content, str)
        assert message.content.strip() != ""
        if index >= 1:
            assert message.role in {"user", "assistant"}
            assert message.role != messages[index - 1].role


def _sample_video_static_evidence(*, reverse_keys: bool = False) -> list[dict[str, object]]:
    summary = {
        "evidence_id": "local-1",
        "series_id": "series-1",
        "video_id": "video-1",
        "title": "Demo Video",
        "source_type": "summary_global",
        "source_family": "summary",
        "text": "视频总结：重点讲解前缀缓存原理。",
        "snippet": "视频总结：重点讲解前缀缓存原理。",
    }
    transcript = {
        "evidence_id": "local-2",
        "series_id": "series-1",
        "video_id": "video-1",
        "title": "Demo Video",
        "source_type": "transcript_full",
        "source_family": "transcript",
        "segments": [
            {"start_seconds": 0.0, "end_seconds": 15.0, "text": "前缀一致才能命中缓存。"},
            {"start_seconds": 15.0, "end_seconds": 30.0, "text": "动态内容应放在消息末尾。"},
        ],
    }
    if reverse_keys:
        summary = dict(reversed(list(summary.items())))
        transcript = dict(reversed(list(transcript.items())))
    return [summary, transcript]


def test_video_answer_static_prefix_is_byte_identical_across_turns_and_new_sessions() -> None:
    program = AnswerSynthesisProgram(gateway=object())

    turn1 = program.build_text_messages(
        user_message="这个视频核心讲了什么？",
        memory_messages=[],
        evidence_items=_sample_video_static_evidence(),
        meta_state={"active_tab": "summary"},
    )
    turn2 = program.build_text_messages(
        user_message="再举一个实际例子说明第二点。",
        memory_messages=[
            {"role": "user", "content": "这个视频核心讲了什么？"},
            {"role": "assistant", "content": "核心讲解了前缀缓存原理 [1]。"},
        ],
        evidence_items=_sample_video_static_evidence(reverse_keys=True),
        meta_state={"active_tab": "notes", "playback_seconds": 42},
    )
    turn3 = program.build_text_messages(
        user_message="还有哪些注意事项？",
        memory_messages=[
            {"role": "user", "content": "这个视频核心讲了什么？"},
            {"role": "assistant", "content": "核心讲解了前缀缓存原理 [1]。"},
            {"role": "user", "content": "再举一个实际例子说明第二点。"},
            {"role": "assistant", "content": "比如把动态查询放到末尾 [2.2]。"},
        ],
        evidence_items=_sample_video_static_evidence(),
        meta_state={"active_tab": "overview"},
    )
    new_session = program.build_text_messages(
        user_message="帮我列一下时间轴要点",
        memory_messages=[],
        evidence_items=_sample_video_static_evidence(reverse_keys=True),
        meta_state={},
    )

    for msgs in (turn1, turn2, turn3, new_session):
        _assert_strict_role_alternation(msgs)

    # Static prefix (system + static evidence user + fixed assistant ack) is byte-for-byte identical everywhere.
    assert turn1[2].role == "assistant"
    assert turn1[2].content == STATIC_CONTEXT_ACK
    for other in (turn2, turn3, new_session):
        assert [(m.role, m.content) for m in other[:3]] == [(m.role, m.content) for m in turn1[:3]]

    # Turn 3 also shares Turn 2's prior history prefix byte-for-byte.
    assert [(m.role, m.content) for m in turn3[:5]] == [(m.role, m.content) for m in turn2[:5]]

    # Static prefix never leaks turn-specific question or meta_state.
    assert "这个视频核心讲了什么" not in turn1[1].content
    assert "active_tab" not in turn1[1].content
    assert "这个视频核心讲了什么" in turn1[-1].content
    assert "playback_seconds" in turn2[-1].content


def test_dynamic_rag_and_web_evidence_never_pollute_video_static_prefix() -> None:
    program = AnswerSynthesisProgram(gateway=object())
    static_items = _sample_video_static_evidence()
    rag_chunk = {
        "evidence_id": "local-3",
        "source_type": "transcript_chunk",
        "source_family": "transcript",
        "text": "按本轮问题动态召回的片段",
        "snippet": "按本轮问题动态召回的片段",
    }
    web_hit = {
        "evidence_id": "web-1",
        "source_type": "web_search",
        "source_family": "web",
        "url": "https://example.com/cache",
        "title": "Prompt Cache Docs",
        "text": "联网搜索补充资料",
        "snippet": "联网搜索补充资料",
        "duration_ms": 842,
    }

    without_dynamic = program.build_text_messages(
        user_message="第一问",
        evidence_items=static_items,
    )
    with_dynamic = program.build_text_messages(
        user_message="联网核验一下最新标准",
        evidence_items=[*static_items, rag_chunk, web_hit],
    )

    _assert_strict_role_alternation(without_dynamic)
    _assert_strict_role_alternation(with_dynamic)

    # Adding per-turn RAG chunks or web search results (with duration_ms) leaves static prefix byte-identical.
    assert [(m.role, m.content) for m in with_dynamic[:3]] == [
        (m.role, m.content) for m in without_dynamic[:3]
    ]
    assert "联网搜索补充资料" not in with_dynamic[1].content
    assert "按本轮问题动态召回的片段" not in with_dynamic[1].content
    assert "duration_ms" not in with_dynamic[1].content
    assert "联网搜索补充资料" in with_dynamic[-1].content
    assert "按本轮问题动态召回的片段" in with_dynamic[-1].content


@pytest.mark.parametrize(
    "ugly_memory",
    [
        # Compacted system summary at start followed by turns
        [
            {"role": "system", "content": "早期讨论了缓存基础概念。"},
            {"role": "user", "content": "接着讲"},
            {"role": "assistant", "content": "好的。"},
        ],
        # Consecutive users and consecutive assistants
        [
            {"role": "user", "content": "问题A"},
            {"role": "user", "content": "补充A"},
            {"role": "assistant", "content": "回答A1"},
            {"role": "assistant", "content": "回答A2"},
        ],
        # Leading stray assistant + mid-history system + trailing unanswered user
        [
            {"role": "assistant", "content": "孤立开头回复"},
            {"role": "system", "content": "中间摘要"},
            {"role": "user", "content": "未回复的提问"},
        ],
        # Blank entries interspersed
        [
            {"role": "user", "content": "   "},
            {"role": "assistant", "content": ""},
            {"role": "user", "content": "有效提问"},
        ],
    ],
)
def test_prefix_cached_chat_messages_enforces_strict_alternation_and_protects_static_prefix(
    ugly_memory: list[dict[str, object]],
) -> None:
    baseline = build_prefix_cached_chat_messages(
        system_content="SYS",
        static_context_content="STATIC_BLOCK",
        memory_messages=[],
        dynamic_user_content="CURRENT_Q",
    )
    actual = build_prefix_cached_chat_messages(
        system_content="SYS",
        static_context_content="STATIC_BLOCK",
        memory_messages=ugly_memory,
        dynamic_user_content="CURRENT_Q",
    )

    _assert_strict_role_alternation(actual)
    # Static prefix (system + static user + fixed assistant ack) is NEVER mutated even with stray assistant/system history.
    assert [(m.role, m.content) for m in actual[:3]] == [(m.role, m.content) for m in baseline[:3]]
    assert actual[-1].role == "user"
    assert actual[-1].content == "CURRENT_Q"
    if any(item.get("role") == "system" for item in ugly_memory):
        assert any(m.content == COMPACTED_MEMORY_ACK and m.role == "assistant" for m in actual)


def test_series_answer_strips_volatile_catalog_timestamp_and_separates_rag_hits() -> None:
    synthesizer = SeriesAnswerSynthesizer(gateway=object())
    qu1 = SeriesQueryUnderstanding(
        normalized_query="问题一",
        subqueries=["子问题一"],
        filters={"series_id": "series-1"},
    )
    qu2 = SeriesQueryUnderstanding(
        normalized_query="问题二",
        subqueries=["子问题二"],
        filters={"series_id": "series-1"},
    )
    catalog_t1 = {
        "series_id": "series-1",
        "series_title": "AI 课程",
        "videos": [{"video_id": "v1", "title": "第一讲"}],
        "updated_at": "2026-12-30T00:00:01Z",
    }
    catalog_t2 = {
        "videos": [{"title": "第一讲", "video_id": "v1"}],
        "series_title": "AI 课程",
        "series_id": "series-1",
        "updated_at": "2026-12-30T00:05:59Z",
    }
    static_full_series = _sample_video_static_evidence()
    rag_hit = {
        "evidence_id": "rag-1",
        "source_type": "transcript_chunk",
        "source_family": "transcript",
        "text": "动态 RAG 召回段落",
        "snippet": "动态 RAG 召回段落",
    }

    m1 = synthesizer.build_text_messages(
        user_message="第一问",
        query_understanding=qu1,
        evidence_items=static_full_series,
        series_catalog=catalog_t1,
        memory_messages=[],
    )
    m2 = synthesizer.build_text_messages(
        user_message="第二问",
        query_understanding=qu2,
        evidence_items=[*static_full_series, rag_hit],
        series_catalog=catalog_t2,
        memory_messages=[
            {"role": "user", "content": "第一问"},
            {"role": "assistant", "content": "第一答"},
        ],
    )

    _assert_strict_role_alternation(m1)
    _assert_strict_role_alternation(m2)
    assert [(m.role, m.content) for m in m2[:3]] == [(m.role, m.content) for m in m1[:3]]
    assert "updated_at" not in m1[1].content
    assert "动态 RAG 召回段落" not in m2[1].content
    assert "动态 RAG 召回段落" in m2[-1].content
    assert "问题二" not in m2[1].content
    assert "问题二" in m2[-1].content


def test_planner_and_series_query_processor_keep_single_user_message_with_static_prefix_first() -> None:
    static_items = _sample_video_static_evidence()
    p1 = build_planner_messages(
        user_message="跳到 00:15",
        retrieval_results=static_items,
        memory_messages=[],
    )
    p2 = build_planner_messages(
        user_message="打开笔记",
        retrieval_results=static_items,
        memory_messages=[{"role": "user", "content": "跳到 00:15"}, {"role": "assistant", "content": "已跳转"}],
    )
    assert len(p1) == 2 and len(p2) == 2
    assert p1[0].content == p2[0].content
    static_cut_1 = p1[1].content.split("\n\nmemory_messages:\n", 1)[0]
    static_cut_2 = p2[1].content.split("\n\nmemory_messages:\n", 1)[0]
    assert static_cut_1 == static_cut_2
    assert p1[1].content.index("allowed_tool_schemas:") < p1[1].content.index("evidence:") < p1[1].content.index("user_message:")

    processor = SeriesQueryProcessor(gateway=object())
    q1 = processor._build_messages(
        user_message="这系列讲了什么",
        series_id="series-1",
        series_title="AI 课程",
        series_catalog={"series_id": "series-1", "videos": [], "updated_at": "2026-12-30T00:00:01Z"},
        memory_messages=[],
    )
    q2 = processor._build_messages(
        user_message="第二讲讲什么",
        series_id="series-1",
        series_title="AI 课程",
        series_catalog={"videos": [], "series_id": "series-1", "updated_at": "2026-12-30T00:09:00Z"},
        memory_messages=[{"role": "user", "content": "这系列讲了什么"}],
    )
    assert len(q1) == 2 and len(q2) == 2
    assert q1[1].content.split("\n\nmemory_messages:\n", 1)[0] == q2[1].content.split("\n\nmemory_messages:\n", 1)[0]
    assert "updated_at" not in q1[1].content
    assert q1[1].content.index("series_catalog:") < q1[1].content.index("memory_messages:") < q1[1].content.index("user_message:")


@pytest.mark.parametrize(
    ("raw_usage", "expected_cached"),
    [
        # 1. OpenAI / Gemini / LiteLLM standard
        (
            {
                "prompt_tokens": 10000,
                "completion_tokens": 200,
                "total_tokens": 10200,
                "prompt_tokens_details": {"cached_tokens": 8500},
            },
            8500,
        ),
        # 2. DeepSeek / OpenAI-compatible prompt_cache_hit_tokens
        (
            {
                "prompt_tokens": 10000,
                "completion_tokens": 200,
                "total_tokens": 10200,
                "prompt_cache_hit_tokens": 7200,
            },
            7200,
        ),
        # 3. Anthropic / Claude cache_read_input_tokens (object attributes)
        (
            SimpleNamespace(
                prompt_tokens=10000,
                completion_tokens=200,
                total_tokens=10200,
                cache_read_input_tokens=9100,
            ),
            9100,
        ),
    ],
)
def test_extract_usage_parses_all_three_cached_token_schemas(
    raw_usage: object,
    expected_cached: int,
) -> None:
    parsed = _extract_usage({"usage": raw_usage})
    assert parsed["prompt_tokens"] == 10000
    assert parsed["cached_tokens"] == expected_cached
    assert _compute_cache_hit_rate(parsed["prompt_tokens"], parsed["cached_tokens"]) == round(
        expected_cached / 10000, 4
    )


def test_extract_usage_reads_pydantic_model_extra_and_model_dump_and_ignores_default_zero_shadowing() -> None:
    # 1. Pydantic-style model_extra where LiteLLM defaults prompt_tokens_details.cached_tokens=0
    #    while DeepSeek's real hit count sits in model_extra["prompt_cache_hit_tokens"].
    class _PydanticLikeUsage:
        def __init__(self, *, extra: dict[str, object], dumped: dict[str, object] | None = None) -> None:
            self.prompt_tokens = 20000
            self.completion_tokens = 150
            self.total_tokens = 20150
            self.prompt_tokens_details = SimpleNamespace(cached_tokens=0)
            self.model_extra = extra
            self._dumped = dumped

        def model_dump(self) -> dict[str, object]:
            return dict(self._dumped) if self._dumped is not None else {}

    via_extra = _extract_usage(
        {"usage": _PydanticLikeUsage(extra={"prompt_cache_hit_tokens": 16400})}
    )
    assert via_extra["cached_tokens"] == 16400

    # 2. Custom wrapper where cache_read_input_tokens is only exposed via model_dump()
    via_dump = _extract_usage(
        {
            "usage": _PydanticLikeUsage(
                extra={},
                dumped={
                    "prompt_tokens": 20000,
                    "prompt_tokens_details": {"cached_tokens": 0},
                    "cache_read_input_tokens": 18200,
                },
            )
        }
    )
    assert via_dump["cached_tokens"] == 18200

    # 3. When all present cache fields are explicitly 0, return 0 (not None)
    all_zero = _extract_usage(
        {
            "usage": _PydanticLikeUsage(
                extra={"prompt_cache_hit_tokens": 0},
                dumped={"prompt_tokens_details": {"cached_tokens": 0}, "cache_read_input_tokens": 0},
            )
        }
    )
    assert all_zero["cached_tokens"] == 0


def test_non_streaming_and_streaming_gateways_log_cached_tokens_and_hit_rate(
    caplog: pytest.LogCaptureFixture,
) -> None:
    def fake_non_stream(**kwargs):
        del kwargs
        return {
            "choices": [{"message": {"content": "ok"}, "finish_reason": "stop"}],
            "usage": {
                "prompt_tokens": 20000,
                "completion_tokens": 300,
                "total_tokens": 20300,
                "prompt_tokens_details": {"cached_tokens": 18000},
            },
        }

    def fake_stream(**kwargs):
        del kwargs
        yield {"choices": [{"delta": {"content": "你好"}}]}
        yield {
            "choices": [{"delta": {}}],
            "usage": {
                "prompt_tokens": 20000,
                "completion_tokens": 150,
                "total_tokens": 20150,
                "prompt_cache_hit_tokens": 17000,
            },
        }

    caplog.set_level(logging.INFO, logger="backend.shared.llm.diagnostics")

    sync_gateway = LiteLLMCompletionGateway(
        provider="openai",
        model="test-model",
        base_url="http://127.0.0.1:9999/v1",
        api_key="sk-test",
        completion_fn=fake_non_stream,
    )
    assert sync_gateway.complete_text([{"role": "user", "content": "hi"}]) == "ok"

    chat_gateway = LiteLLMChatGateway(
        provider="openai",
        model="test-model",
        base_url="http://127.0.0.1:9999/v1",
        api_key="sk-test",
        completion_fn=fake_stream,
    )
    chunks = list(
        chat_gateway.create_text_completion_stream_with_metadata(
            [AgentChatMessage(role="user", content="hi")]
        )
    )
    usage_chunks = [chunk.usage for chunk in chunks if chunk.usage]
    assert len(usage_chunks) == 1
    assert usage_chunks[0]["cached_tokens"] == 17000

    events = [json.loads(record.getMessage()) for record in caplog.records if record.name == "backend.shared.llm.diagnostics"]
    completed = next(e for e in events if e.get("event") == "llm_call_completed")
    assert completed["prompt_tokens"] == 20000
    assert completed["cached_tokens"] == 18000
    assert completed["cache_hit_rate"] == 0.9

    streamed = next(e for e in events if e.get("event") == "llm_stream_completed")
    assert streamed["prompt_tokens"] == 20000
    assert streamed["cached_tokens"] == 17000
    assert streamed["cache_hit_rate"] == 0.85
