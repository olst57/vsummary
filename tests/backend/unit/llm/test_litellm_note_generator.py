import asyncio

import pytest

from backend.shared.llm.litellm_gateway import clear_reasoning_effort_cache, clear_structured_mode_cache
from backend.video_summary.infrastructure.llm.litellm_note_generator import LiteLLMNoteGenerator, _resolve_visual_evidence_timestamp
from backend.video_summary.infrastructure.llm.litellm_note_generator import (
    AiSummaryCitationPayload,
    AiSummaryEvidencePayload,
    AiSummaryPayload,
    _build_ai_summary_citations,
    _to_generated_note,
    _to_generated_note_with_degraded_citations,
)
from backend.video_summary.library.models import AiSummaryVisualEvidenceDTO, TranscriptSegmentDTO, VideoAiNoteVisualContextDTO, VideoTranscriptDTO
from backend.video_summary.library.note_images import parse_note_image_markers


@pytest.fixture(autouse=True)
def _reset_gateway_caches():
    clear_structured_mode_cache()
    clear_reasoning_effort_cache()
    yield
    clear_structured_mode_cache()
    clear_reasoning_effort_cache()


def test_resolves_second_precision_grid_label_to_real_frame_timestamp() -> None:
    assert _resolve_visual_evidence_timestamp(58.0, (51.443, 58.302, 61.731)) == 58.302


def test_rejects_timestamp_outside_grid_label_tolerance() -> None:
    assert _resolve_visual_evidence_timestamp(60.0, (51.443, 58.302)) is None


def test_builds_seekable_citations_only_from_real_transcript_and_visual_evidence() -> None:
    transcript = VideoTranscriptDTO(
        series_id="series-1",
        video_id="video-1",
        title="视频标题",
        duration_seconds=20,
        segments=[TranscriptSegmentDTO(2.5, 5.0, "真实转写内容")],
    )
    citations = _build_ai_summary_citations(
        markdown="转写事实[1]，画面事实[2]。",
        citations=[
            AiSummaryCitationPayload(citation_id=1, source_type="transcript", timestamp_seconds=2.5),
            AiSummaryCitationPayload(citation_id=2, source_type="visual", timestamp_seconds=8.25),
        ],
        transcript=transcript,
        visual_evidence=[AiSummaryVisualEvidenceDTO(timestamp_seconds=8.25, text="真实画面描述")],
    )

    assert citations[0].slots[0].start_seconds == 2.5
    assert citations[0].slots[1].text == "真实转写内容"
    assert citations[1].slots[0].start_seconds == 8.25


def test_rejects_markers_without_matching_declared_citation() -> None:
    transcript = VideoTranscriptDTO("series-1", "video-1", "视频标题", 20, [TranscriptSegmentDTO(0, 1, "内容")])
    try:
        _build_ai_summary_citations(
            markdown="没有对应引用[1]。",
            citations=[],
            transcript=transcript,
            visual_evidence=[],
        )
    except ValueError as error:
        assert "一一对应" in str(error)
    else:
        raise AssertionError("缺少声明引用时必须失败")


def test_discards_unverified_visual_evidence_and_its_citation_without_rejecting_note() -> None:
    transcript = VideoTranscriptDTO(
        "series-1", "video-1", "视频标题", 20, [TranscriptSegmentDTO(2.5, 5.0, "真实转写内容")]
    )
    note = _to_generated_note(
        payload=AiSummaryPayload(
            markdown="转写事实[1]，模型推断的画面事实[2]。",
            visual_evidence=[AiSummaryEvidencePayload(timestamp_seconds=15.0, text="不存在的帧")],
            citations=[
                AiSummaryCitationPayload(citation_id=1, source_type="transcript", timestamp_seconds=2.5),
                AiSummaryCitationPayload(citation_id=2, source_type="visual", timestamp_seconds=15.0),
            ],
        ),
        transcript=transcript,
        allowed_timestamps=(8.25,),
        note_visual_mode="off",
        note_max_images=0,
        note_image_min_gap_seconds=0,
    )

    assert note.content == "转写事实[1]，模型推断的画面事实。"
    assert note.visual_evidence == ()
    assert [citation.id for citation in note.citations] == ["1"]


def test_degraded_citations_keep_verified_transcript_references_and_remove_useless_markers() -> None:
    transcript = VideoTranscriptDTO(
        "series-1", "video-1", "视频标题", 20, [TranscriptSegmentDTO(2.5, 5.0, "真实转写内容")]
    )
    note = _to_generated_note_with_degraded_citations(
        payload=AiSummaryPayload(
            markdown="真实依据[3]，不存在的时间[4]，未声明角标[9]。",
            citations=[
                AiSummaryCitationPayload(citation_id=3, source_type="transcript", timestamp_seconds=2.5),
                AiSummaryCitationPayload(citation_id=4, source_type="transcript", timestamp_seconds=15.0),
            ],
        ),
        transcript=transcript,
        allowed_timestamps=(),
        note_visual_mode="off",
        note_max_images=0,
        note_image_min_gap_seconds=0,
    )

    assert note.content == "真实依据[1]，不存在的时间，未声明角标。"
    assert [citation.id for citation in note.citations] == ["1"]


@pytest.mark.parametrize("asynchronous", [False, True])
def test_discards_invalid_citation_markers_immediately_without_regenerating(asynchronous: bool) -> None:
    payload = AiSummaryPayload(
        markdown="保留真实引用[2]，抹除错误时间角标[1]，抹除未声明角标[9]。",
        citations=[
            AiSummaryCitationPayload(citation_id=1, source_type="transcript", timestamp_seconds=15.0),
            AiSummaryCitationPayload(citation_id=2, source_type="transcript", timestamp_seconds=2.5),
        ],
    )
    gateway = _SequencedGateway([payload])
    generator = LiteLLMNoteGenerator(gateway)
    arguments = dict(
        transcript=VideoTranscriptDTO(
            "series-1", "video-1", "视频标题", 20, [TranscriptSegmentDTO(2.5, 5.0, "真实转写内容")]
        ),
        summary=None,
        visual_context=VideoAiNoteVisualContextDTO(frames=[]),
        template="general",
        multimodal_enabled=False,
        note_visual_mode="off",
        note_max_images=0,
        note_image_min_gap_seconds=0,
    )

    note = asyncio.run(generator.arun_ai_summary(**arguments)) if asynchronous else generator.run_ai_summary(**arguments)

    assert len(gateway.messages) == 1
    assert note.content == "保留真实引用[1]，抹除错误时间角标，抹除未声明角标。"
    assert [citation.id for citation in note.citations] == ["1"]


def test_accepts_out_of_range_or_empty_citation_payload_without_structured_schema_retry() -> None:
    segments = [TranscriptSegmentDTO(float(i), float(i) + 0.5, f"片段{i}") for i in range(1, 25)]
    payload = AiSummaryPayload(
        markdown=" ".join(f"要点{i}[{i}]" for i in range(1, 23)) + " 无效角标[0] 负时间[99]",
        citations=[
            *[
                AiSummaryCitationPayload(citation_id=i, source_type="transcript", timestamp_seconds=float(i))
                for i in range(1, 23)
            ],
            AiSummaryCitationPayload(citation_id=0, source_type="transcript", timestamp_seconds=1.0),
            AiSummaryCitationPayload(citation_id=99, source_type="transcript", timestamp_seconds=-1.0),
        ],
    )
    gateway = _SequencedGateway([payload])
    note = LiteLLMNoteGenerator(gateway).run_ai_summary(
        transcript=VideoTranscriptDTO("series-1", "video-1", "视频标题", 60, segments),
        summary=None,
        visual_context=VideoAiNoteVisualContextDTO(frames=[]),
        template="general",
        multimodal_enabled=False,
        note_visual_mode="off",
        note_max_images=0,
        note_image_min_gap_seconds=0,
    )

    assert len(gateway.messages) == 1
    assert "无效角标 " in note.content and "[0]" not in note.content and "[99]" not in note.content
    assert [citation.id for citation in note.citations] == [str(i) for i in range(1, 23)]


@pytest.mark.parametrize("asynchronous", [False, True])
@pytest.mark.parametrize("image_seconds", [[], [5, 7, 20, 35]])
def test_accepts_sparse_images_without_retry_and_preserves_image_limits(asynchronous, image_seconds) -> None:
    markdown = "\n".join(f"## {index}. Section\nContent" for index in range(1, 6))
    markdown += "\nFact[1].\n" + "\n".join(f"[[IMG:{seconds}]]" for seconds in image_seconds)
    payload = AiSummaryPayload(
        markdown=markdown,
        citations=[AiSummaryCitationPayload(citation_id=1, source_type="transcript", timestamp_seconds=2.5)],
    )
    gateway = _SequencedGateway([payload])
    generator = LiteLLMNoteGenerator(gateway)
    arguments = dict(
        transcript=VideoTranscriptDTO(
            "series-1", "video-1", "Video", 60, [TranscriptSegmentDTO(2.5, 5.0, "Fact")]
        ),
        summary=None,
        visual_context=VideoAiNoteVisualContextDTO(frames=[]),
        template="general",
        multimodal_enabled=False,
        note_visual_mode="screenshots",
        note_max_images=2,
        note_image_min_gap_seconds=10,
    )

    note = asyncio.run(generator.arun_ai_summary(**arguments)) if asynchronous else generator.run_ai_summary(**arguments)

    assert len(gateway.messages) == 1
    assert [marker.seconds for marker in parse_note_image_markers(note.content)] == ([5, 20] if image_seconds else [])
    assert [citation.id for citation in note.citations] == ["1"]


def test_accepts_rounded_and_in_segment_transcript_citation_timestamps() -> None:
    transcript = VideoTranscriptDTO(
        series_id="series-1",
        video_id="video-1",
        title="视频标题",
        duration_seconds=300,
        segments=[
            TranscriptSegmentDTO(123.456, 127.890, "第一段重点"),
            TranscriptSegmentDTO(200.123, 204.500, "第二段重点"),
        ],
    )
    citations = _build_ai_summary_citations(
        markdown="四舍五入时间[1]，段内时间[2]，边界容差内[3]。",
        citations=[
            AiSummaryCitationPayload(citation_id=1, source_type="transcript", timestamp_seconds=123.5),
            AiSummaryCitationPayload(citation_id=2, source_type="transcript", timestamp_seconds=125.0),
            AiSummaryCitationPayload(citation_id=3, source_type="transcript", timestamp_seconds=206.0),
        ],
        transcript=transcript,
        visual_evidence=[],
    )
    assert [c.slots[0].start_seconds for c in citations] == [123.456, 123.456, 200.123]


def test_ignores_years_code_spans_and_markdown_links_and_keeps_repeated_citations() -> None:
    transcript = VideoTranscriptDTO(
        "series-1",
        "video-1",
        "2027年江苏省考复盘",
        60,
        [TranscriptSegmentDTO(10.0, 15.0, "增长率公式")],
    )
    note = _to_generated_note(
        payload=AiSummaryPayload(
            markdown="[2027] 年真题见 [1](https://example.com)，代码 `arr[1]` 中索引不变；核心结论[1]，再次引用[1]。",
            citations=[
                AiSummaryCitationPayload(citation_id=1, source_type="transcript", timestamp_seconds=12.0),
                AiSummaryCitationPayload(citation_id=2, source_type="transcript", timestamp_seconds=10.0),
            ],
        ),
        transcript=transcript,
        allowed_timestamps=(),
        note_visual_mode="off",
        note_max_images=0,
        note_image_min_gap_seconds=0,
    )
    assert note.content == "[2027] 年真题见 [1](https://example.com)，代码 `arr[1]` 中索引不变；核心结论[1]，再次引用[1]。"
    assert [c.id for c in note.citations] == ["1"]


def test_degraded_citations_preserve_repeated_valid_marker_and_year_brackets() -> None:
    transcript = VideoTranscriptDTO(
        "series-1",
        "video-1",
        "视频",
        60,
        [TranscriptSegmentDTO(10.0, 15.0, "真实内容")],
    )
    note = _to_generated_note_with_degraded_citations(
        payload=AiSummaryPayload(
            markdown="[2027] 事实一[2]，事实二复用[2]，无效时间[3]。",
            citations=[
                AiSummaryCitationPayload(citation_id=2, source_type="transcript", timestamp_seconds=11.0),
                AiSummaryCitationPayload(citation_id=3, source_type="transcript", timestamp_seconds=50.0),
            ],
        ),
        transcript=transcript,
        allowed_timestamps=(),
        note_visual_mode="off",
        note_max_images=0,
        note_image_min_gap_seconds=0,
    )
    assert note.content == "[2027] 事实一[1]，事实二复用[1]，无效时间。"
    assert [c.id for c in note.citations] == ["1"]


@pytest.mark.parametrize(
    "bad_markdown",
    [
        "   \n  ",
        "# DeepSeek V4.1 发布解读",
        "# DeepSeek V4.1 发布解读\n\n   \n",
        "# Title ##",
        "# Dr. Smith Explains Quantum Computing",
        "# 1. Introduction to Distributed Systems and Consensus",
        "# " + ("A" * 150),
    ],
)
def test_ai_summary_payload_rejects_empty_or_heading_only_markdown(bad_markdown: str) -> None:
    from pydantic import ValidationError

    with pytest.raises(ValidationError):
        AiSummaryPayload(markdown=bad_markdown)
    with pytest.raises(ValidationError):
        AiSummaryPayload.model_validate({"markdown": bad_markdown}, context={"allow_collapsed_markdown": True})


def test_ai_summary_payload_reports_missing_newlines_and_repairs_when_allowed() -> None:
    from pydantic import ValidationError

    collapsed = "# Grape 接入 Agent 的三条路## 1. 三条接入路线与能力边界视频开头给出三条路线[1]。## 2. 方案对比结论如下。"
    with pytest.raises(ValidationError, match="缺少换行符"):
        AiSummaryPayload(markdown=collapsed)

    repaired = AiSummaryPayload.model_validate(
        {"markdown": collapsed},
        context={"allow_collapsed_markdown": True},
    )
    assert repaired.markdown == (
        "# Grape 接入 Agent 的三条路\n\n"
        "## 1. 三条接入路线与能力边界视频开头给出三条路线[1]。\n\n"
        "## 2. 方案对比结论如下。"
    )


@pytest.mark.parametrize("asynchronous", [False, True])
def test_note_generator_retries_once_on_collapsed_markdown_and_accepts_fixed_multiline(asynchronous: bool) -> None:
    import json
    from backend.shared.llm import LiteLLMCompletionGateway

    calls: list[dict] = []
    collapsed_json = json.dumps(
        {
            "markdown": "# Grape 接入 Agent 的三条路## 1. 三条接入路线与能力边界视频开头给出三条路线[1]。",
            "visual_evidence": [],
            "citations": [{"citation_id": 1, "source_type": "transcript", "timestamp_seconds": 2.5}],
        },
        ensure_ascii=False,
    )
    fixed_json = json.dumps(
        {
            "markdown": "# Grape 接入 Agent 的三条路\n\n## 1. 三条接入路线与能力边界\n\n视频开头给出三条路线[1]。",
            "visual_evidence": [],
            "citations": [{"citation_id": 1, "source_type": "transcript", "timestamp_seconds": 2.5}],
        },
        ensure_ascii=False,
    )
    responses = iter([
        {"choices": [{"message": {"content": collapsed_json}, "finish_reason": "stop"}]},
        {"choices": [{"message": {"content": fixed_json}, "finish_reason": "stop"}]},
    ])

    def fake_completion(**kwargs):
        calls.append(dict(kwargs))
        return next(responses)

    async def fake_acompletion(**kwargs):
        calls.append(dict(kwargs))
        return next(responses)

    gateway = LiteLLMCompletionGateway(
        provider="openai",
        model="ds-v4.1-flash-1017",
        base_url="http://127.0.0.1:3425/v1",
        api_key="test-key",
        completion_fn=fake_completion,
        acompletion_fn=fake_acompletion,
    )
    generator = LiteLLMNoteGenerator(gateway)
    arguments = dict(
        transcript=VideoTranscriptDTO(
            "series-1", "video-1", "Grape 视频", 60, [TranscriptSegmentDTO(2.5, 5.0, "视频开头给出三条路线")]
        ),
        summary=None,
        visual_context=VideoAiNoteVisualContextDTO(frames=[]),
        template="general",
        multimodal_enabled=False,
        note_visual_mode="off",
        note_max_images=0,
        note_image_min_gap_seconds=0,
    )

    note = asyncio.run(generator.arun_ai_summary(**arguments)) if asynchronous else generator.run_ai_summary(**arguments)

    assert len(calls) == 2
    assert "缺少换行符" in str(calls[1]["messages"][-1]["content"])
    assert note.content == "# Grape 接入 Agent 的三条路\n\n## 1. 三条接入路线与能力边界\n\n视频开头给出三条路线[1]。"
    assert [c.id for c in note.citations] == ["1"]


@pytest.mark.parametrize("asynchronous", [False, True])
def test_note_generator_recovers_when_gateway_persistently_strips_newlines(asynchronous: bool) -> None:
    import json
    from backend.shared.llm import LiteLLMCompletionGateway
    from backend.video_summary.library.usecases.ai_notes import _split_note_title

    calls: list[dict] = []
    collapsed_json = json.dumps(
        {
            "markdown": "# Grape 接入 Agent 的三条路## 1. 三条接入路线与能力边界视频开头给出三条路线[1]。## 2. 落地建议总结如下。",
            "visual_evidence": [],
            "citations": [{"citation_id": 1, "source_type": "transcript", "timestamp_seconds": 2.5}],
        },
        ensure_ascii=False,
    )

    def fake_completion(**kwargs):
        calls.append(dict(kwargs))
        return {"choices": [{"message": {"content": collapsed_json}, "finish_reason": "stop"}]}

    async def fake_acompletion(**kwargs):
        calls.append(dict(kwargs))
        return {"choices": [{"message": {"content": collapsed_json}, "finish_reason": "stop"}]}

    gateway = LiteLLMCompletionGateway(
        provider="openai",
        model="ds-v4.1-flash-1017",
        base_url="http://127.0.0.1:3425/v1",
        api_key="test-key",
        completion_fn=fake_completion,
        acompletion_fn=fake_acompletion,
    )
    generator = LiteLLMNoteGenerator(gateway)
    arguments = dict(
        transcript=VideoTranscriptDTO(
            "series-1", "video-1", "Grape 视频", 60, [TranscriptSegmentDTO(2.5, 5.0, "视频开头给出三条路线")]
        ),
        summary=None,
        visual_context=VideoAiNoteVisualContextDTO(frames=[]),
        template="general",
        multimodal_enabled=False,
        note_visual_mode="off",
        note_max_images=0,
        note_image_min_gap_seconds=0,
    )

    note = asyncio.run(generator.arun_ai_summary(**arguments)) if asynchronous else generator.run_ai_summary(**arguments)

    # 重试 1 次后仍缺少换行符即提前停止，不浪费第 3 轮，并自动恢复正文
    assert len(calls) == 2
    title, body = _split_note_title(note.content, fallback="Grape 视频")
    assert title == "Grape 接入 Agent 的三条路"
    assert body == "## 1. 三条接入路线与能力边界视频开头给出三条路线[1]。\n\n## 2. 落地建议总结如下。"
    assert [c.id for c in note.citations] == ["1"]


@pytest.mark.parametrize("asynchronous", [False, True])
def test_note_generator_still_rejects_persistent_heading_only_output(asynchronous: bool) -> None:
    import json
    from backend.shared.llm import LiteLLMCompletionGateway, StructuredValidationError

    calls: list[dict] = []
    heading_only_json = json.dumps(
        {"markdown": "# DeepSeek V4.1 发布解读", "visual_evidence": [], "citations": []},
        ensure_ascii=False,
    )

    def fake_completion(**kwargs):
        calls.append(dict(kwargs))
        return {"choices": [{"message": {"content": heading_only_json}, "finish_reason": "stop"}]}

    async def fake_acompletion(**kwargs):
        calls.append(dict(kwargs))
        return {"choices": [{"message": {"content": heading_only_json}, "finish_reason": "stop"}]}

    gateway = LiteLLMCompletionGateway(
        provider="openai",
        model="ds-v4.1-flash-1017",
        base_url="http://127.0.0.1:3425/v1",
        api_key="test-key",
        completion_fn=fake_completion,
        acompletion_fn=fake_acompletion,
    )
    generator = LiteLLMNoteGenerator(gateway)
    arguments = dict(
        transcript=VideoTranscriptDTO(
            "series-1", "video-1", "DeepSeek 视频", 60, [TranscriptSegmentDTO(2.5, 5.0, "真实内容")]
        ),
        summary=None,
        visual_context=VideoAiNoteVisualContextDTO(frames=[]),
        template="general",
        multimodal_enabled=False,
        note_visual_mode="off",
        note_max_images=0,
        note_image_min_gap_seconds=0,
    )

    with pytest.raises(StructuredValidationError):
        if asynchronous:
            asyncio.run(generator.arun_ai_summary(**arguments))
        else:
            generator.run_ai_summary(**arguments)
    assert len(calls) == 3
    # 标题行失败时应单调降级 schema -> json_object -> prompt，且不把残缺标题 JSON 作为 assistant 回塞
    assert calls[0]["response_format"] is AiSummaryPayload
    assert calls[1]["response_format"] == {"type": "json_object"}
    assert calls[2]["response_format"] is None
    for retry_call in calls[1:]:
        assert "assistant" not in [msg["role"] for msg in retry_call["messages"]]


@pytest.mark.parametrize("asynchronous", [False, True])
def test_note_generator_heading_only_recovers_after_mode_fallback_to_prompt(asynchronous: bool) -> None:
    import json
    from backend.shared.llm import LiteLLMCompletionGateway

    calls: list[dict] = []
    heading_only_json = json.dumps(
        {
            "markdown": "# 自卑者的优越感陷阱：读《地下室手记》的自我剖析与心理自救指南",
            "visual_evidence": [],
            "citations": [{"citation_id": 1, "source_type": "transcript", "timestamp_seconds": 2.5}],
        },
        ensure_ascii=False,
    )
    full_multiline_json = json.dumps(
        {
            "markdown": (
                "# 自卑者的优越感陷阱\n\n"
                "## 1. 痛苦与深度思考\n\n"
                "视频借《地下室手记》剖析自卑与自傲之间的心理张力[1]。"
            ),
            "visual_evidence": [],
            "citations": [{"citation_id": 1, "source_type": "transcript", "timestamp_seconds": 2.5}],
        },
        ensure_ascii=False,
    )
    responses = iter([
        {"choices": [{"message": {"content": heading_only_json}, "finish_reason": "stop"}]},
        {"choices": [{"message": {"content": heading_only_json}, "finish_reason": "stop"}]},
        {"choices": [{"message": {"content": full_multiline_json}, "finish_reason": "stop"}]},
    ])

    def fake_completion(**kwargs):
        calls.append(dict(kwargs))
        return next(responses)

    async def fake_acompletion(**kwargs):
        calls.append(dict(kwargs))
        return next(responses)

    gateway = LiteLLMCompletionGateway(
        provider="openai",
        model="ds-v4.1-flash-1017",
        base_url="http://127.0.0.1:3425/v1",
        api_key="test-key",
        completion_fn=fake_completion,
        acompletion_fn=fake_acompletion,
    )
    generator = LiteLLMNoteGenerator(gateway)
    arguments = dict(
        transcript=VideoTranscriptDTO(
            "series-1", "video-1", "地下室手记", 60, [TranscriptSegmentDTO(2.5, 5.0, "视频借地下室手记剖析心理张力")]
        ),
        summary=None,
        visual_context=VideoAiNoteVisualContextDTO(frames=[]),
        template="general",
        multimodal_enabled=False,
        note_visual_mode="off",
        note_max_images=0,
        note_image_min_gap_seconds=0,
    )

    note = asyncio.run(generator.arun_ai_summary(**arguments)) if asynchronous else generator.run_ai_summary(**arguments)

    assert len(calls) == 3
    assert [call["response_format"] for call in calls] == [AiSummaryPayload, {"type": "json_object"}, None]
    assert "只输出最终 Markdown 正文" not in str(calls[0]["messages"][0]["content"])
    assert "## 1. 痛苦与深度思考" in note.content
    assert [c.id for c in note.citations] == ["1"]


@pytest.mark.parametrize("asynchronous", [False, True])
def test_note_generator_recovers_richer_round_one_collapsed_markdown_over_short_retry(asynchronous: bool) -> None:
    import json
    from backend.shared.llm import LiteLLMCompletionGateway
    from backend.video_summary.library.usecases.ai_notes import split_note_title

    calls: list[dict] = []
    rich_round_one = json.dumps(
        {
            "markdown": (
                "# 自卑与自傲的心理结构"
                "## 1. 深度思考与痛苦的权衡视频以朋友断药引入核心议题，讨论失去思考深度比情绪痛苦更致命[1]。"
                "## 2. 自我接纳与行动出路将情绪转化为知识与创作产出，走出虚无主义。"
            ),
            "visual_evidence": [],
            "citations": [{"citation_id": 1, "source_type": "transcript", "timestamp_seconds": 2.5}],
        },
        ensure_ascii=False,
    )
    short_round_two = json.dumps(
        {
            "markdown": "# 自卑与自傲。视频简短总结了地下室手记中的心理矛盾与自救路径。",
            "visual_evidence": [],
            "citations": [],
        },
        ensure_ascii=False,
    )
    responses = iter([
        {"choices": [{"message": {"content": rich_round_one}, "finish_reason": "stop"}]},
        {"choices": [{"message": {"content": short_round_two}, "finish_reason": "stop"}]},
    ])

    def fake_completion(**kwargs):
        calls.append(dict(kwargs))
        return next(responses)

    async def fake_acompletion(**kwargs):
        calls.append(dict(kwargs))
        return next(responses)

    gateway = LiteLLMCompletionGateway(
        provider="openai",
        model="ds-v4.1-flash-1017",
        base_url="http://127.0.0.1:3425/v1",
        api_key="test-key",
        completion_fn=fake_completion,
        acompletion_fn=fake_acompletion,
    )
    generator = LiteLLMNoteGenerator(gateway)
    arguments = dict(
        transcript=VideoTranscriptDTO(
            "series-1", "video-1", "地下室手记", 60, [TranscriptSegmentDTO(2.5, 5.0, "朋友断药引入核心议题")]
        ),
        summary=None,
        visual_context=VideoAiNoteVisualContextDTO(frames=[]),
        template="general",
        multimodal_enabled=False,
        note_visual_mode="off",
        note_max_images=0,
        note_image_min_gap_seconds=0,
    )

    note = asyncio.run(generator.arun_ai_summary(**arguments)) if asynchronous else generator.run_ai_summary(**arguments)

    assert len(calls) == 2
    assert calls[1]["response_format"] == {"type": "json_object"}
    title, body = split_note_title(note.content, fallback="地下室手记")
    assert title == "自卑与自傲的心理结构"
    assert "## 1. 深度思考与痛苦的权衡" in body
    assert "## 2. 自我接纳与行动出路" in body
    assert [c.id for c in note.citations] == ["1"]


@pytest.mark.parametrize("asynchronous", [False, True])
def test_note_generator_rescues_round_one_collapsed_markdown_when_retries_become_heading_only(asynchronous: bool) -> None:
    import json
    from backend.shared.llm import LiteLLMCompletionGateway
    from backend.video_summary.library.usecases.ai_notes import split_note_title

    rich_round_one = json.dumps(
        {
            "markdown": (
                "# Grape 接入 Agent 的三条路"
                "## 1. 三条路线与边界视频对比了三条接入路线并给出落地建议[1]。"
            ),
            "visual_evidence": [],
            "citations": [{"citation_id": 1, "source_type": "transcript", "timestamp_seconds": 2.5}],
        },
        ensure_ascii=False,
    )
    heading_only = json.dumps(
        {"markdown": "# Grape 接入 Agent 的三条路", "visual_evidence": [], "citations": []},
        ensure_ascii=False,
    )
    responses = iter([
        {"choices": [{"message": {"content": rich_round_one}, "finish_reason": "stop"}]},
        {"choices": [{"message": {"content": heading_only}, "finish_reason": "stop"}]},
        {"choices": [{"message": {"content": heading_only}, "finish_reason": "stop"}]},
    ])

    gateway = LiteLLMCompletionGateway(
        provider="openai",
        model="ds-v4.1-flash-1017",
        base_url="http://127.0.0.1:3425/v1",
        api_key="test-key",
        completion_fn=lambda **_kw: next(responses),
        acompletion_fn=_async_iter_responder(responses),
    )
    generator = LiteLLMNoteGenerator(gateway)
    arguments = dict(
        transcript=VideoTranscriptDTO(
            "series-1", "video-1", "Grape 视频", 60, [TranscriptSegmentDTO(2.5, 5.0, "三条接入路线")]
        ),
        summary=None,
        visual_context=VideoAiNoteVisualContextDTO(frames=[]),
        template="general",
        multimodal_enabled=False,
        note_visual_mode="off",
        note_max_images=0,
        note_image_min_gap_seconds=0,
    )

    note = asyncio.run(generator.arun_ai_summary(**arguments)) if asynchronous else generator.run_ai_summary(**arguments)
    title, body = split_note_title(note.content, fallback="Grape 视频")
    assert title == "Grape 接入 Agent 的三条路"
    assert "## 1. 三条路线与边界" in body
    assert [c.id for c in note.citations] == ["1"]


def _async_iter_responder(responses):
    async def _respond(**_kwargs):
        return next(responses)

    return _respond


class _SequencedGateway:
    def __init__(self, payloads: list[AiSummaryPayload]) -> None:
        self._payloads = iter(payloads)
        self.messages = []

    def complete_structured(self, messages, **_kwargs):
        self.messages.append(messages)
        return next(self._payloads)

    async def acomplete_structured(self, messages, **kwargs):
        return self.complete_structured(messages, **kwargs)
