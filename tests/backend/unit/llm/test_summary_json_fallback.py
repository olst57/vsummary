"""回归测试：json_mode 防错捞、SummaryPayload 门禁与 schema→json_object 降级缓存、知识卡片依据拦截。"""

from __future__ import annotations

import asyncio
import json
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock

import pytest
from pydantic import ValidationError

from backend.shared.llm import LiteLLMCompletionGateway
from backend.shared.llm.json_mode import extract_json_document
from backend.shared.llm.litellm_gateway import clear_reasoning_effort_cache, clear_structured_mode_cache
from backend.video_summary.domain.models import Transcript, TranscriptSegment, VideoAsset
from backend.video_summary.generation.prompts.summary import (
    DOCUMENT_SUMMARY_PROMPT_TEMPLATE,
    TRANSCRIPT_DOCUMENT_SUMMARY_PROMPT_TEMPLATE,
)
from backend.video_summary.generation.schemas import SummaryPayload, summary_repair_context
from backend.video_summary.infrastructure.llm.litellm_knowledge_card_generator import build_knowledge_card_prompt
from backend.video_summary.infrastructure.llm.litellm_summarizer import LiteLLMCompletionSummarizer
from backend.video_summary.library.models import TranscriptSegmentDTO, VideoTranscriptDTO
from backend.video_summary.library.usecases.knowledge_cards import GenerateVideoKnowledgeCards


@pytest.fixture(autouse=True)
def _reset_gateway_caches():
    clear_structured_mode_cache()
    clear_reasoning_effort_cache()
    yield
    clear_structured_mode_cache()
    clear_reasoning_effort_cache()


def test_extract_json_document_rejects_salvaging_inner_object_on_even_unescaped_quotes() -> None:
    broken_even_quotes = (
        '{\n'
        '  "title": "互联网中文的异化现象",\n'
        '  "one_sentence_summary": "分析言论审查如何异化互联网中文。",\n'
        '  "core_problem": "言论审查如何破坏表达能力。",\n'
        '  "chapters": [\n'
        '    {"id": "chapter-1", "title": "互联网中文的异化与"伞兵"案例", "start_seconds": 0, "end_seconds": 118.9},\n'
        '    {"id": "chapter-4", "title": "互联网中文的异化现象", "start_seconds": 337.4, "end_seconds": 405.5, "summary": "干净子对象", "key_points": ["A"]}\n'
        '  ],\n'
        '  "key_takeaways": ["结论1"]\n'
        '}'
    )
    for variant in (
        broken_even_quotes,
        f"```json\n{broken_even_quotes}\n```",
        f"以下是总结结果：\n{broken_even_quotes}\n希望对你有帮助。",
    ):
        with pytest.raises(ValueError, match="JSON"):
            extract_json_document(variant, require_object=True)


def test_extract_json_document_rejects_salvaging_inner_object_on_odd_quotes_or_truncation() -> None:
    broken_odd_quotes = (
        '{\n'
        '  "title": "互联网中文的异化现象",\n'
        '  "chapters": [\n'
        '    {"id": "chapter-1", "title": "正常章节", "start_seconds": 0, "end_seconds": 60},\n'
        '    {"id": "chapter-2", "title": "奇数引号"未闭合", "start_seconds": 60, "end_seconds": 120}\n'
        '  ]\n'
        '}'
    )
    truncated_outer = (
        '{\n'
        '  "title": "被截断的总结",\n'
        '  "chapters": [\n'
        '    {"id": "chapter-1", "title": "完整第一章", "start_seconds": 0, "end_seconds": 60},\n'
        '    {"id": "chapter-2", "title": "被截断的第二章'
    )
    for raw in (broken_odd_quotes, truncated_outer):
        for variant in (raw, f"```json\n{raw}\n```", f"好的，输出如下：\n{raw}"):
            with pytest.raises(ValueError, match="JSON"):
                extract_json_document(variant, require_object=True)


def test_extract_json_document_still_extracts_valid_json_after_prose_braces() -> None:
    prose = '提示：这里有个 {占位符} 和孤立 { 符号，下面是合法 JSON：\n{"title": "ok", "chapters": []}\n结束。'
    extracted = extract_json_document(prose, require_object=True)
    assert extracted == {"title": "ok", "chapters": []}


def test_summary_payload_llm_guard_rejects_empty_shell_and_chapter_dict_while_keeping_manual_edit_compatible() -> None:
    legacy = SummaryPayload.model_validate({"title": "历史总结", "chapters": []})
    assert legacy.title == "历史总结"

    llm_ctx = summary_repair_context(717.6, require_content=True)
    with pytest.raises(ValidationError, match="chapters 不能为空"):
        SummaryPayload.model_validate(
            {
                "title": "互联网中文的异化现象",
                "one_sentence_summary": "",
                "core_problem": "",
                "chapters": [],
                "key_takeaways": [],
            },
            context=llm_ctx,
        )

    with pytest.raises(ValidationError, match="未定义的顶层字段"):
        SummaryPayload.model_validate(
            {
                "id": "chapter-4",
                "title": "互联网中文的异化现象",
                "start_seconds": 337.4,
                "end_seconds": 405.5,
                "summary": "单章节误入",
                "key_points": ["要点"],
            },
            context=llm_ctx,
        )

    with pytest.raises(ValidationError, match="one_sentence_summary"):
        SummaryPayload.model_validate(
            {
                "title": "互联网中文的异化现象",
                "one_sentence_summary": "",
                "core_problem": "",
                "chapters": [
                    {
                        "id": "chapter-1",
                        "title": "开篇",
                        "start_seconds": 0.0,
                        "end_seconds": 717.6,
                        "summary": "小结",
                        "key_points": ["要点"],
                    }
                ],
            },
            context=llm_ctx,
        )


def test_summary_prompt_templates_include_json_quote_guidance() -> None:
    assert "中文引号" in DOCUMENT_SUMMARY_PROMPT_TEMPLATE
    assert "中文引号" in TRANSCRIPT_DOCUMENT_SUMMARY_PROMPT_TEMPLATE


def test_summarizer_schema_unescaped_quote_falls_back_to_json_object_and_caches() -> None:
    calls: list[dict] = []
    broken_schema_output = (
        '{\n'
        '  "title": "互联网中文的异化现象",\n'
        '  "one_sentence_summary": "通过"伞兵"等案例分析语言异化。",\n'
        '  "core_problem": "言论审查导致的语义迁移。",\n'
        '  "chapters": [\n'
        '    {"id": "chapter-1", "title": "互联网中文的异化与"伞兵"案例", "start_seconds": 0, "end_seconds": 60, "summary": "小结", "key_points": ["A"]},\n'
        '    {"id": "chapter-2", "title": "互联网中文的异化现象", "start_seconds": 60, "end_seconds": 120, "summary": "干净子对象", "key_points": ["B"]}\n'
        '  ],\n'
        '  "key_takeaways": ["结论1"]\n'
        '}'
    )
    valid_summary_json = json.dumps(
        {
            "title": "互联网中文的异化现象",
            "one_sentence_summary": "通过「伞兵」等案例分析言论审查导致的语言异化。",
            "core_problem": "言论审查如何使普通词汇被赋予替代语义并破坏表达能力。",
            "chapters": [
                {
                    "id": "chapter-1",
                    "title": "互联网中文的异化与「伞兵」案例",
                    "start_seconds": 0.0,
                    "end_seconds": 60.0,
                    "image_timestamp_seconds": 25.0,
                    "summary": "以「伞兵」替代词为例说明审查导致的语义迁移。",
                    "key_points": ["屏蔽词汇无法消灭表达需求"],
                },
                {
                    "id": "chapter-2",
                    "title": "语义重构与现实蔓延",
                    "start_seconds": 60.0,
                    "end_seconds": 120.0,
                    "image_timestamp_seconds": 90.0,
                    "summary": "总结长期规避审查对语言表达能力的副作用。",
                    "key_points": ["语言应服务思想表达而非躲避规则"],
                },
            ],
            "key_takeaways": ["屏蔽词汇只会制造新的敏感替代语义"],
        },
        ensure_ascii=False,
    )
    responses = iter(
        [
            {"choices": [{"message": {"content": broken_schema_output}, "finish_reason": "stop"}]},
            {"choices": [{"message": {"content": valid_summary_json}, "finish_reason": "stop"}]},
            {"choices": [{"message": {"content": valid_summary_json}, "finish_reason": "stop"}]},
        ]
    )

    async def fake_async(**kwargs):
        calls.append(dict(kwargs))
        return next(responses)

    gateway = LiteLLMCompletionGateway(
        provider="openai",
        model="group/hy4-flash",
        base_url="http://127.0.0.1:3425/v1",
        api_key="test-key",
        reasoning_effort="none",
        acompletion_fn=fake_async,
    )
    summarizer = LiteLLMCompletionSummarizer(
        gateway=gateway,
        context_window_tokens=100_000,
        reserved_output_tokens=4_000,
        direct_summary_threshold_ratio=0.9,
    )
    video = VideoAsset(source_path=Path("demo.mp4"), title="互联网中文的异化现象", duration_seconds=120.0)
    transcript = Transcript(
        language="zh",
        segments=[
            TranscriptSegment(start_seconds=0.0, end_seconds=60.0, text="第一段内容"),
            TranscriptSegment(start_seconds=60.0, end_seconds=120.0, text="第二段内容"),
        ],
    )

    first = asyncio.run(summarizer.summarize(video, transcript))
    second = asyncio.run(summarizer.summarize(video, transcript))

    assert len(first.summary_data["chapters"]) == 2
    assert len(second.summary_data["chapters"]) == 2
    assert len(calls) == 3
    assert calls[0]["response_format"] is SummaryPayload
    assert calls[1]["response_format"] == {"type": "json_object"}
    assert all('互联网中文的异化与"伞兵"案例' not in str(m.get("content", "")) for m in calls[1]["messages"])
    assert calls[2]["response_format"] == {"type": "json_object"}


def test_knowledge_cards_blocks_empty_shell_without_grounding_and_caps_supplement_budget() -> None:
    workspace = Mock()
    workspace.get_video_summary.return_value = SimpleNamespace(
        title="互联网中文的异化现象",
        summary={"title": "互联网中文的异化现象", "chapters": [], "one_sentence_summary": "", "core_problem": "", "key_takeaways": []},
    )
    workspace.get_video_transcript.return_value = None
    workspace.get_video_ai_summary.return_value = None
    generator = SimpleNamespace(arun=AsyncMock(return_value=[]))

    result = asyncio.run(GenerateVideoKnowledgeCards(workspace, generator, visual_input="none").arun("s1", "v1"))
    assert result is None
    generator.arun.assert_not_called()

    workspace.get_video_transcript.return_value = VideoTranscriptDTO(
        "s1", "v1", "互联网中文的异化现象", 120.0, [TranscriptSegmentDTO(0.0, 10.0, "伞兵替代词案例")]
    )
    workspace.get_video_ai_summary.return_value = SimpleNamespace(content="# AI 概括\n\n核心内容。")
    workspace.get_video_knowledge_cards.return_value = SimpleNamespace(cards=[])
    asyncio.run(GenerateVideoKnowledgeCards(workspace, generator, visual_input="none").arun("s1", "v1"))
    generator.arun.assert_awaited_once()
    assert generator.arun.call_args.kwargs["transcript_text"] == "伞兵替代词案例"
    assert generator.arun.call_args.kwargs["ai_summary_text"] == "# AI 概括\n\n核心内容。"

    prompt = build_knowledge_card_prompt(
        title="长视频",
        summary_data={
            "title": "长视频",
            "chapters": [
                {
                    "id": "c1",
                    "title": "第一章",
                    "summary": "摘要",
                    "image_filename": "frame.jpg",
                    "transcript_segments": [{"text": "不应重复进入 prompt"}],
                }
            ],
        },
        ai_summary_text="A" * 2000,
        transcript_text="B" * 5000,
    )
    assert "image_filename" not in prompt
    assert "transcript_segments" not in prompt
    assert "A" * 2000 in prompt
    assert "B" * 1000 in prompt
    assert "B" * 1001 not in prompt
