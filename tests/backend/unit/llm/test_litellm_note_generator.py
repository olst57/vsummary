from __future__ import annotations

import asyncio
from pathlib import Path

import pytest

from backend.shared.llm import LiteLLMCompletionGateway
from backend.shared.llm.litellm_gateway import (
    bind_reasoning_stepdown_listener,
    clear_reasoning_effort_cache,
    clear_structured_mode_cache,
)
from backend.video_summary.infrastructure.llm.litellm_note_generator import (
    LiteLLMNoteGenerator,
    _resolve_visual_evidence_timestamp,
    parse_markdown_ai_summary,
)
from backend.video_summary.library.models import (
    TranscriptSegmentDTO,
    VideoAiNoteVisualContextDTO,
    VideoTranscriptDTO,
    VideoVisualInputFrameDTO,
)
from backend.video_summary.library.note_images import parse_note_image_markers
from backend.video_summary.library.usecases.ai_notes import split_note_title


@pytest.fixture(autouse=True)
def _reset_gateway_caches():
    clear_structured_mode_cache()
    clear_reasoning_effort_cache()
    yield
    clear_structured_mode_cache()
    clear_reasoning_effort_cache()


def _sample_transcript() -> VideoTranscriptDTO:
    return VideoTranscriptDTO(
        series_id="series-1",
        video_id="video-1",
        title="贝拉技术传奇",
        duration_seconds=120.0,
        segments=[
            TranscriptSegmentDTO(2.5, 8.0, "2000 年他用假名发布了 FFmpeg。"),
            TranscriptSegmentDTO(10.0, 20.0, "随后他独立写出了 QEMU 虚拟化引擎。"),
            TranscriptSegmentDTO(25.0, 40.0, "2009 年用普通台式机打破圆周率世界纪录。"),
        ],
    )


def test_resolves_second_precision_grid_label_to_real_frame_timestamp() -> None:
    assert _resolve_visual_evidence_timestamp(58.0, (51.443, 58.302, 61.731)) == 58.302


def test_rejects_timestamp_outside_grid_label_tolerance() -> None:
    assert _resolve_visual_evidence_timestamp(60.0, (51.443, 58.302)) is None


def test_parses_inline_segment_refs_multi_refs_dedup_and_timestamp_fallback() -> None:
    transcript = _sample_transcript()
    raw = (
        "# 贝拉的三项底座\n\n"
        "## 1. 音视频与虚拟化\n\n"
        "他发布了 FFmpeg [[REF:S1]]，并写出 QEMU [[REF:S2]]。\n"
        "综合两项成果 [[REF:S1, S2]]，也可按秒数定位 [[REF:25.0]] 与重复引用 [[REF:S1]]。\n"
    )

    note = parse_markdown_ai_summary(
        raw_text=raw,
        indexed_segments=transcript.segments,
        transcript=transcript,
        allowed_timestamps=(),
        multimodal_enabled=False,
        note_visual_mode="off",
        note_max_images=0,
        note_image_min_gap_seconds=0,
    )

    assert "[[REF:" not in note.content
    assert "他发布了 FFmpeg [1]，并写出 QEMU [2]。" in note.content
    assert "综合两项成果 [1][2]，也可按秒数定位 [3] 与重复引用 [1]。" in note.content
    assert [c.id for c in note.citations] == ["1", "2", "3"]
    assert [c.slots[0].start_seconds for c in note.citations] == [2.5, 10.0, 25.0]
    assert note.citations[0].slots[1].text == "2000 年他用假名发布了 FFmpeg。"


def test_caps_unique_citations_at_20_and_strips_overflow_markers_cleanly() -> None:
    segments = [
        TranscriptSegmentDTO(float(i * 5), float(i * 5 + 4), f"第 {i + 1} 段事实")
        for i in range(25)
    ]
    transcript = VideoTranscriptDTO("s", "v", "长视频", 200.0, segments)
    lines = ["# 长视频概括", "", "## 1. 要点汇总", ""]
    for i in range(1, 26):
        lines.append(f"- 要点 {i} [[REF:S{i}]]")
    # 独立一整行仅含超限或无效标记，剥离后不能留下纯空格行
    lines.extend(["", "[[REF:S2]] [[REF:S999]]", "", "## 2. 结语", "", "总结完毕。"])

    note = parse_markdown_ai_summary(
        raw_text="\n".join(lines),
        indexed_segments=segments,
        transcript=transcript,
        allowed_timestamps=(),
        multimodal_enabled=False,
        note_visual_mode="off",
        note_max_images=0,
        note_image_min_gap_seconds=0,
    )

    assert len(note.citations) == 20
    assert [c.id for c in note.citations] == [str(i) for i in range(1, 21)]
    assert "[[REF:" not in note.content
    # 均匀采样覆盖全片首尾（S1 与 S25 均被保留）
    assert note.citations[0].slots[0].start_seconds == 0.0
    assert note.citations[-1].slots[0].start_seconds == 120.0
    assert "- 要点 1 [1]" in note.content
    assert "- 要点 25 [20]" in note.content
    assert "[21]" not in note.content
    # 被剥离标记不留纯空格行或尾随空格
    assert all(not (ln and not ln.strip()) for ln in note.content.splitlines())
    assert all(not ln.endswith(" ") for ln in note.content.splitlines())


def test_multimodal_visual_evidence_normalized_before_vref_and_unmatched_vref_stripped() -> None:
    transcript = _sample_transcript()
    raw = (
        "# 含画面证据的笔记\n\n"
        "## 1. 架构与数据\n\n"
        "转写提到 FFmpeg [[REF:S1]]，画面展示了架构图 [[VREF:51.0]]，"
        "伪造画面引用 [[VREF:99.0]] 必须被静默剥离。\n\n"
        "<!-- visual_evidence -->\n"
        "- [51.0] 屏幕展示了 FFmpeg 编解码管线架构图\n"
        "- [99.0] 超出容差的无效帧\n"
    )

    note = parse_markdown_ai_summary(
        raw_text=raw,
        indexed_segments=transcript.segments,
        transcript=transcript,
        allowed_timestamps=(51.443, 80.2),
        multimodal_enabled=True,
        note_visual_mode="off",
        note_max_images=0,
        note_image_min_gap_seconds=0,
    )

    assert "<!-- visual_evidence -->" not in note.content
    assert "[[VREF:" not in note.content
    assert "[[REF:" not in note.content
    assert "转写提到 FFmpeg [1]，画面展示了架构图 [2]，伪造画面引用 必须被静默剥离。" in note.content
    assert len(note.visual_evidence) == 1
    assert note.visual_evidence[0].timestamp_seconds == 51.443
    assert note.visual_evidence[0].text == "屏幕展示了 FFmpeg 编解码管线架构图"
    assert [(c.id, c.source_type, c.slots[0].start_seconds) for c in note.citations] == [
        ("1", "transcript", 2.5),
        ("2", "visual", 51.443),
    ]


def test_non_multimodal_unconditionally_strips_accidental_vref_and_trailing_evidence_block() -> None:
    transcript = _sample_transcript()
    raw = (
        "# 纯文本笔记\n\n"
        "## 1. 正文\n\n"
        "有效转写 [[REF:S1]]，意外视觉引用 [[VREF:51.4]]，畸形标签 [[REF:S999]] [[REF:bad] 均应清理。\n\n"
        "<!-- visual_evidence -->\n"
        "- [51.4] 不应保留的幻觉画面证据\n"
    )

    note = parse_markdown_ai_summary(
        raw_text=raw,
        indexed_segments=transcript.segments,
        transcript=transcript,
        allowed_timestamps=(),
        multimodal_enabled=False,
        note_visual_mode="off",
        note_max_images=0,
        note_image_min_gap_seconds=0,
    )

    assert note.visual_evidence == ()
    assert [c.id for c in note.citations] == ["1"]
    assert "<!-- visual_evidence -->" not in note.content
    assert "[[VREF" not in note.content
    assert "[[REF" not in note.content
    assert "幻觉画面证据" not in note.content


@pytest.mark.parametrize("evidence_inside_fence", [True, False])
def test_outer_markdown_fence_unwrapping_handles_inner_code_and_trailing_evidence(
    evidence_inside_fence: bool,
) -> None:
    transcript = _sample_transcript()
    inner_body = (
        "# 带代码与公式的笔记\n\n"
        "## 1. 示例\n\n"
        "路径 `C:\\Users\\admin\\vsummary` 与公式 $\\frac{a}{b}$ 与正文引用 [[REF:S1]] [[VREF:51.4]]。\n\n"
        "```python\n"
        "# 代码块内的 [[REF:S2]] 与 [[VREF:51.4]] 必须原样保留\n"
        'path = "D:\\\\AiWork\\\\vsummary"\n'
        "```\n"
    )
    evidence_tail = "\n<!-- visual_evidence -->\n- [51.4] 终端输出截图\n"
    if evidence_inside_fence:
        raw = f"```markdown\n{inner_body}{evidence_tail}```"
    else:
        raw = f"```markdown\n{inner_body}```\n{evidence_tail}"

    note = parse_markdown_ai_summary(
        raw_text=raw,
        indexed_segments=transcript.segments,
        transcript=transcript,
        allowed_timestamps=(51.4,),
        multimodal_enabled=True,
        note_visual_mode="off",
        note_max_images=0,
        note_image_min_gap_seconds=0,
    )

    assert not note.content.startswith("```markdown")
    assert "# 代码块内的 [[REF:S2]] 与 [[VREF:51.4]] 必须原样保留" in note.content
    assert 'path = "D:\\\\AiWork\\\\vsummary"' in note.content
    assert "正文引用 [1] [2]。" in note.content
    assert "<!-- visual_evidence -->" not in note.content
    assert len(note.visual_evidence) == 1


def test_preserves_legitimate_trailing_code_block_when_note_has_no_outer_fence() -> None:
    transcript = _sample_transcript()
    raw = (
        "# 命令行总结\n\n"
        "## 1. 启动命令\n\n"
        "说明如下 [[REF:S1]]：\n\n"
        "```bash\n"
        "ffmpeg -i input.mp4 output.mp4\n"
        "```"
    )

    note = parse_markdown_ai_summary(
        raw_text=raw,
        indexed_segments=transcript.segments,
        transcript=transcript,
        allowed_timestamps=(),
        multimodal_enabled=False,
        note_visual_mode="off",
        note_max_images=0,
        note_image_min_gap_seconds=0,
    )

    assert note.content.endswith("```bash\nffmpeg -i input.mp4 output.mp4\n```")
    title, body = split_note_title(note.content, fallback="fallback")
    assert title == "命令行总结"
    assert "ffmpeg -i input.mp4 output.mp4" in body


@pytest.mark.parametrize("asynchronous", [False, True])
def test_note_generator_uses_plain_text_no_response_format_and_constrains_images(
    asynchronous: bool,
) -> None:
    calls: list[dict] = []
    markdown_response = (
        "# 贝拉与互联网底座\n\n"
        "## 1. 核心贡献\n\n"
        "2000 年发布 FFmpeg [[REF:S1]]。\n\n"
        "[[IMG:5.0]]\n\n"
        "[[IMG:6.0]]\n\n"
        "[[IMG:20.0]]\n\n"
        "## 2. 虚拟化\n\n"
        "独立写出 QEMU [[REF:S2]]。\n"
    )

    def fake_sync(**kwargs):
        calls.append(dict(kwargs))
        return {"choices": [{"message": {"content": markdown_response}, "finish_reason": "stop"}]}

    async def fake_async(**kwargs):
        calls.append(dict(kwargs))
        return {"choices": [{"message": {"content": markdown_response}, "finish_reason": "stop"}]}

    gateway = LiteLLMCompletionGateway(
        provider="openai",
        model="workbuddy/deepseek-v4.1-flash",
        base_url="http://127.0.0.1:3425/v1",
        api_key="test-key",
        reasoning_effort="none",
        completion_fn=fake_sync,
        acompletion_fn=fake_async,
    )
    generator = LiteLLMNoteGenerator(gateway)
    arguments = dict(
        transcript=_sample_transcript(),
        summary=None,
        visual_context=VideoAiNoteVisualContextDTO(frames=[]),
        template="general",
        multimodal_enabled=False,
        note_visual_mode="screenshots",
        note_max_images=10,
        note_image_min_gap_seconds=5.0,
    )

    note = (
        asyncio.run(generator.arun_ai_summary(**arguments))
        if asynchronous
        else generator.run_ai_summary(**arguments)
    )

    assert len(calls) == 1
    assert calls[0]["response_format"] is None
    assert calls[0]["reasoning_effort"] == "none"
    prompt_text = str(calls[0]["messages"][0]["content"])
    assert "[S1 | 2.5-8.0]" in prompt_text
    assert "[[REF:S12]]" in prompt_text
    assert "不要自己手写 `[1]`" in prompt_text
    assert "visual_evidence" not in prompt_text
    assert [m.seconds for m in parse_note_image_markers(note.content)] == [5.0, 20.0]
    assert [c.id for c in note.citations] == ["1", "2"]


@pytest.mark.parametrize("asynchronous", [False, True])
def test_note_generator_retries_heading_only_and_rejects_persistent_heading_only(
    asynchronous: bool,
) -> None:
    calls: list[dict] = []
    responses = iter(
        [
            {"choices": [{"message": {"content": "# 仅有一行标题"}, "finish_reason": "stop"}]},
            {
                "choices": [
                    {
                        "message": {
                            "content": "# 完整标题\n\n## 1. 第一节\n\n完整正文内容 [[REF:S1]]。"
                        },
                        "finish_reason": "stop",
                    }
                ]
            },
        ]
    )

    def fake_sync(**kwargs):
        calls.append(dict(kwargs))
        return next(responses)

    async def fake_async(**kwargs):
        calls.append(dict(kwargs))
        return next(responses)

    gateway = LiteLLMCompletionGateway(
        provider="openai",
        model="retry-heading-model",
        base_url="http://127.0.0.1:3425/v1",
        api_key="test-key",
        completion_fn=fake_sync,
        acompletion_fn=fake_async,
    )
    generator = LiteLLMNoteGenerator(gateway)
    arguments = dict(
        transcript=_sample_transcript(),
        summary=None,
        visual_context=VideoAiNoteVisualContextDTO(frames=[]),
        template="general",
        multimodal_enabled=False,
        note_visual_mode="off",
        note_max_images=0,
        note_image_min_gap_seconds=0,
    )

    note = (
        asyncio.run(generator.arun_ai_summary(**arguments))
        if asynchronous
        else generator.run_ai_summary(**arguments)
    )
    assert len(calls) == 2
    assert "assistant" not in [m["role"] for m in calls[1]["messages"]]
    assert "## 1. 第一节" in note.content

    # 连续两次仅标题行应抛出 ValueError，不能静默存空稿
    bad_gw = LiteLLMCompletionGateway(
        provider="openai",
        model="always-heading-only",
        base_url="http://127.0.0.1:3425/v1",
        api_key="test-key",
        completion_fn=lambda **_kw: {"choices": [{"message": {"content": "# 仅标题"}, "finish_reason": "stop"}]},
        acompletion_fn=lambda **_kw: asyncio.sleep(0, result={"choices": [{"message": {"content": "# 仅标题"}, "finish_reason": "stop"}]}),
    )
    bad_gen = LiteLLMNoteGenerator(bad_gw)
    with pytest.raises(ValueError, match="仅包含标题行"):
        if asynchronous:
            asyncio.run(bad_gen.arun_ai_summary(**arguments))
        else:
            bad_gen.run_ai_summary(**arguments)


@pytest.mark.parametrize("initial_effort,expected_second_effort,expect_notice", [
    ("low", "none", True),
    ("none", "none", False),
])
def test_note_generator_length_truncation_steps_down_and_never_reverts_none_to_omit(
    initial_effort: str,
    expected_second_effort: str,
    expect_notice: bool,
) -> None:
    calls: list[dict] = []
    responses = iter(
        [
            {"choices": [{"message": {"content": "# 被截断的笔记\n\n## 1. 半截内容"}, "finish_reason": "length"}]},
            {"choices": [{"message": {"content": "# 精简完整笔记\n\n## 1. 核心内容\n\n完整结论 [[REF:S1]]。"}, "finish_reason": "stop"}]},
        ]
    )

    def fake_sync(**kwargs):
        calls.append(dict(kwargs))
        return next(responses)

    gateway = LiteLLMCompletionGateway(
        provider="openai",
        model=f"trunc-model-{initial_effort}",
        base_url="http://127.0.0.1:3425/v1",
        api_key="test-key",
        reasoning_effort=initial_effort,
        completion_fn=fake_sync,
        acompletion_fn=lambda **_kw: None,  # type: ignore[arg-type]
    )
    generator = LiteLLMNoteGenerator(gateway)
    stepdowns: list[tuple] = []
    with bind_reasoning_stepdown_listener(lambda prev, nxt, name, reason: stepdowns.append((prev, nxt, name, reason))):
        note = generator.run_ai_summary(
            transcript=_sample_transcript(),
            summary=None,
            visual_context=VideoAiNoteVisualContextDTO(frames=[]),
            template="general",
            multimodal_enabled=False,
            note_visual_mode="off",
            note_max_images=0,
            note_image_min_gap_seconds=0,
        )

    assert len(calls) == 2
    assert calls[0].get("reasoning_effort") == initial_effort
    assert calls[1].get("reasoning_effort") == expected_second_effort
    assert bool(stepdowns) is expect_notice
    assert "## 1. 核心内容" in note.content


def test_multimodal_prompt_includes_vref_and_visual_evidence_instructions(tmp_path: Path) -> None:
    frame_file = tmp_path / "grid_01.jpg"
    frame_file.write_bytes(b"\xff\xd8\xff\xd9")
    calls: list[dict] = []

    def fake_sync(**kwargs):
        calls.append(dict(kwargs))
        return {
            "choices": [
                {
                    "message": {
                        "content": (
                            "# 多模态笔记\n\n## 1. 画面分析\n\n"
                            "讲解要点 [[REF:S1]]，画面验证 [[VREF:51.4]]。\n\n"
                            "<!-- visual_evidence -->\n"
                            "- [51.4] 架构图节点清晰\n"
                        )
                    },
                    "finish_reason": "stop",
                }
            ]
        }

    gateway = LiteLLMCompletionGateway(
        provider="openai",
        model="mm-model",
        base_url="http://127.0.0.1:3425/v1",
        api_key="test-key",
        completion_fn=fake_sync,
        acompletion_fn=lambda **_kw: None,  # type: ignore[arg-type]
    )
    generator = LiteLLMNoteGenerator(gateway)
    note = generator.run_ai_summary(
        transcript=_sample_transcript(),
        summary=None,
        visual_context=VideoAiNoteVisualContextDTO(
            frames=[
                VideoVisualInputFrameDTO(
                    chapter_id="visual-frame-pool",
                    timestamp_seconds=51.443,
                    image_filename="grid_01.jpg",
                    image_path=frame_file,
                )
            ],
            evidence_timestamps=(51.443,),
        ),
        template="general",
        multimodal_enabled=True,
        note_visual_mode="off",
        note_max_images=0,
        note_image_min_gap_seconds=0,
    )

    assert len(calls) == 1
    assert isinstance(calls[0]["messages"][0]["content"], list)
    text_part = calls[0]["messages"][0]["content"][0]["text"]
    assert "[[VREF:帧时间]]" in text_part
    assert "<!-- visual_evidence -->" in text_part
    assert len(note.visual_evidence) == 1
    assert note.visual_evidence[0].timestamp_seconds == 51.443
    assert [(c.id, c.source_type) for c in note.citations] == [("1", "transcript"), ("2", "visual")]


@pytest.mark.parametrize("asynchronous", [False, True])
@pytest.mark.parametrize("image_seconds", [[], [5, 7, 20, 35]])
def test_accepts_sparse_images_without_retry_and_preserves_image_limits(
    asynchronous: bool,
    image_seconds: list[int],
) -> None:
    calls: list[dict] = []
    markers = "\n\n".join(f"[[IMG:{sec}.0]]" for sec in image_seconds)
    markdown_response = f"# 稀缺配图测试\n\n## 1. 正文\n\n核心内容 [[REF:S1]]。\n\n{markers}\n"

    def fake_sync(**kwargs):
        calls.append(dict(kwargs))
        return {"choices": [{"message": {"content": markdown_response}, "finish_reason": "stop"}]}

    async def fake_async(**kwargs):
        calls.append(dict(kwargs))
        return {"choices": [{"message": {"content": markdown_response}, "finish_reason": "stop"}]}

    gateway = LiteLLMCompletionGateway(
        provider="openai",
        model="sparse-img-model",
        base_url="http://127.0.0.1:3425/v1",
        api_key="test-key",
        completion_fn=fake_sync,
        acompletion_fn=fake_async,
    )
    generator = LiteLLMNoteGenerator(gateway)
    arguments = dict(
        transcript=_sample_transcript(),
        summary=None,
        visual_context=VideoAiNoteVisualContextDTO(frames=[]),
        template="general",
        multimodal_enabled=False,
        note_visual_mode="screenshots",
        note_max_images=2,
        note_image_min_gap_seconds=5.0,
    )

    note = (
        asyncio.run(generator.arun_ai_summary(**arguments))
        if asynchronous
        else generator.run_ai_summary(**arguments)
    )

    assert len(calls) == 1
    parsed_seconds = [m.seconds for m in parse_note_image_markers(note.content)]
    if not image_seconds:
        assert parsed_seconds == []
    else:
        # 5.0 保留，7.0 因间距 < 5.0 丢弃，20.0 保留，35.0 因 max_images=2 丢弃
        assert parsed_seconds == [5.0, 20.0]


def test_audio_only_off_mode_strips_leaked_img_and_vref_markers() -> None:
    markdown_response = (
        "# 纯音频播客笔记\n\n"
        "## 1. 要点\n\n"
        "主持人提到 FFmpeg [[REF:S1]]，模型误吐视觉引用 [[VREF:12.5]]。\n\n"
        "[[IMG:10.0]]\n\n"
        "<!-- visual_evidence -->\n"
        "- [12.5] 幻觉画面\n"
    )
    gateway = LiteLLMCompletionGateway(
        provider="openai",
        model="audio-only-model",
        base_url="http://127.0.0.1:3425/v1",
        api_key="test-key",
        completion_fn=lambda **_kw: {"choices": [{"message": {"content": markdown_response}, "finish_reason": "stop"}]},
        acompletion_fn=lambda **_kw: None,  # type: ignore[arg-type]
    )
    generator = LiteLLMNoteGenerator(gateway)
    note = generator.run_ai_summary(
        transcript=_sample_transcript(),
        summary=None,
        visual_context=VideoAiNoteVisualContextDTO(frames=[]),
        template="general",
        multimodal_enabled=False,
        note_visual_mode="off",
        note_max_images=0,
        note_image_min_gap_seconds=0,
    )

    assert "[[IMG:" not in note.content
    assert "[[VREF:" not in note.content
    assert "<!-- visual_evidence -->" not in note.content
    assert note.visual_evidence == ()
    assert [c.id for c in note.citations] == ["1"]


def test_accepts_rounded_and_in_segment_transcript_citation_timestamps() -> None:
    transcript = _sample_transcript()
    raw = (
        "# 时间戳回退测试\n\n"
        "## 1. 细节\n\n"
        "段内时间 [[REF:15.0]]，取整容差 [[REF:9.2]]，分秒格式 [[REF:00:25]]，超容差 [[REF:99.0]]。\n"
    )

    note = parse_markdown_ai_summary(
        raw_text=raw,
        indexed_segments=transcript.segments,
        transcript=transcript,
        allowed_timestamps=(),
        multimodal_enabled=False,
        note_visual_mode="off",
        note_max_images=0,
        note_image_min_gap_seconds=0,
    )

    assert "[[REF:" not in note.content
    assert [c.slots[0].start_seconds for c in note.citations] == [10.0, 25.0]
    assert "段内时间 [1]，取整容差 [1]，分秒格式 [2]，超容差。" in note.content


def test_preserves_arrays_years_markdown_links_and_avoids_manual_bracket_collision() -> None:
    transcript = _sample_transcript()
    raw = (
        "# 对抗语法边界\n\n"
        "## 1. 混合语法\n\n"
        "数组索引 a[0] 与 `arr[1]`、年份 [2024]、链接 [官方文档](https://example.com) 和 [1](https://example.org/doc) 保持原样。\n"
        "即便模型违抗指令手写了 [1]，后续自动引用 [[REF:S1]] 与 [[REF:S2]] 也绝不抢占 1 号槽位。\n"
    )

    note = parse_markdown_ai_summary(
        raw_text=raw,
        indexed_segments=transcript.segments,
        transcript=transcript,
        allowed_timestamps=(),
        multimodal_enabled=False,
        note_visual_mode="off",
        note_max_images=0,
        note_image_min_gap_seconds=0,
    )

    assert "数组索引 a[0] 与 `arr[1]`" in note.content
    assert "年份 [2024]" in note.content
    assert "[官方文档](https://example.com)" in note.content
    assert "[1](https://example.org/doc)" in note.content
    assert "手写了 [1]" in note.content
    # 自动编号跳过已被正文占用的 1，分配为 [2] 与 [3]
    assert [c.id for c in note.citations] == ["2", "3"]
    assert "后续自动引用 [2] 与 [3]" in note.content


@pytest.mark.parametrize("evidence_inside_fence", [True, False])
def test_outer_markdown_fence_with_multiple_nested_code_blocks_and_trailing_visual_evidence(
    evidence_inside_fence: bool,
) -> None:
    transcript = _sample_transcript()
    inner = (
        "# 多代码块嵌套笔记\n\n"
        "## 1. Python 示例\n\n"
        "背景说明 [[REF:S1]]。\n\n"
        "```python\n"
        "arr = [1, 2, 3]\n"
        "print(arr[0], '[[REF:S2]]')\n"
        "```\n\n"
        "## 2. Shell 与 JSON 配置\n\n"
        "画面验证 [[VREF:51.4]]。\n\n"
        "```bash\n"
        "ffmpeg -i input.mp4 output.mp4\n"
        "```\n\n"
        "```json\n"
        '{"key": "C:\\\\Users\\\\demo", "ref": "[[VREF:51.4]]"}\n'
        "```\n\n"
        "结尾总结 [[REF:S2]]。\n"
    )
    tail = "\n<!-- visual_evidence -->\n- [51.4] 终端输出 JSON 配置\n"
    raw = f"```markdown\n{inner}{tail}```" if evidence_inside_fence else f"```markdown\n{inner}```\n{tail}"

    note = parse_markdown_ai_summary(
        raw_text=raw,
        indexed_segments=transcript.segments,
        transcript=transcript,
        allowed_timestamps=(51.4,),
        multimodal_enabled=True,
        note_visual_mode="off",
        note_max_images=0,
        note_image_min_gap_seconds=0,
    )

    assert not note.content.startswith("```markdown")
    assert "print(arr[0], '[[REF:S2]]')" in note.content
    assert "ffmpeg -i input.mp4 output.mp4" in note.content
    assert '{"key": "C:\\\\Users\\\\demo", "ref": "[[VREF:51.4]]"}' in note.content
    assert "结尾总结 [3]。" in note.content
    assert "<!-- visual_evidence -->" not in note.content
    assert len(note.visual_evidence) == 1
    assert [(c.id, c.source_type) for c in note.citations] == [
        ("1", "transcript"),
        ("2", "visual"),
        ("3", "transcript"),
    ]


@pytest.mark.parametrize("asynchronous", [False, True])
def test_discards_invalid_citation_markers_immediately_without_regenerating(asynchronous: bool) -> None:
    calls: list[dict] = []
    markdown_response = "# 容错引用测试\n\n## 1. 正文\n\n有效 [[REF:S1]]，越界 [[REF:S999]]，畸形 [[REF:bad] 结束。"

    def fake_sync(**kwargs):
        calls.append(dict(kwargs))
        return {"choices": [{"message": {"content": markdown_response}, "finish_reason": "stop"}]}

    async def fake_async(**kwargs):
        calls.append(dict(kwargs))
        return {"choices": [{"message": {"content": markdown_response}, "finish_reason": "stop"}]}

    gateway = LiteLLMCompletionGateway(
        provider="openai",
        model="invalid-ref-no-retry",
        base_url="http://127.0.0.1:3425/v1",
        api_key="test-key",
        completion_fn=fake_sync,
        acompletion_fn=fake_async,
    )
    generator = LiteLLMNoteGenerator(gateway)
    arguments = dict(
        transcript=_sample_transcript(),
        summary=None,
        visual_context=VideoAiNoteVisualContextDTO(frames=[]),
        template="general",
        multimodal_enabled=False,
        note_visual_mode="off",
        note_max_images=0,
        note_image_min_gap_seconds=0,
    )

    note = (
        asyncio.run(generator.arun_ai_summary(**arguments))
        if asynchronous
        else generator.run_ai_summary(**arguments)
    )
    assert len(calls) == 1
    assert "[[REF" not in note.content
    assert [c.id for c in note.citations] == ["1"]


def test_template_style_instruction_is_forwarded_to_prompt() -> None:
    seen_prompts: list[str] = []

    def fake_sync(**kwargs):
        seen_prompts.append(str(kwargs["messages"][0]["content"]))
        return {"choices": [{"message": {"content": "# 标题\n\n## 1. 正文\n\n内容 [[REF:S1]]。"}, "finish_reason": "stop"}]}

    gateway = LiteLLMCompletionGateway(
        provider="openai",
        model="style-model",
        base_url="http://127.0.0.1:3425/v1",
        api_key="test-key",
        completion_fn=fake_sync,
        acompletion_fn=lambda **_kw: None,  # type: ignore[arg-type]
    )
    generator = LiteLLMNoteGenerator(gateway)
    for template_key, expected_label in (("minimal", "要点速览"), ("tutorial", "操作教程"), ("academic", "学术论文")):
        generator.run_ai_summary(
            transcript=_sample_transcript(),
            summary=None,
            visual_context=VideoAiNoteVisualContextDTO(frames=[]),
            template=template_key,
            multimodal_enabled=False,
            note_visual_mode="off",
            note_max_images=0,
            note_image_min_gap_seconds=0,
        )
        assert expected_label in seen_prompts[-1]


def test_all_eight_note_templates_have_distinct_conflict_free_prompt_rules() -> None:
    from backend.video_summary.infrastructure.llm.prompts.notes import NOTE_TEMPLATES, build_ai_note_prompt

    assert set(NOTE_TEMPLATES.keys()) == {
        "general",
        "minimal",
        "detailed",
        "tutorial",
        "academic",
        "life_journal",
        "task_oriented",
        "meeting_minutes",
    }

    prompts = {
        key: build_ai_note_prompt(
            title="示例视频",
            transcript_text="[S1 | 0.0-10.0] 示例内容",
            template=key,
            outline_text="- 00:00 第一章\n- 01:00 第二章",
        )
        for key in NOTE_TEMPLATES
    }

    # 8 套模板产出的提示词必须两两不同
    assert len(set(prompts.values())) == 8

    # minimal 绝不能包含与精简冲突的“记录全面 / 不要只留骨架”条款，且不强制照搬视频章节
    assert "300–600 字" in prompts["minimal"]
    assert "3 到 8 条" in prompts["minimal"]
    assert "记录全面" not in prompts["minimal"]
    assert "不要只留骨架" not in prompts["minimal"]
    assert "不要照搬其时间线章节结构" in prompts["minimal"]

    # detailed 保留深度详记与大纲跟随
    assert "不要为了简短而删减论据" in prompts["detailed"]
    assert "章节划分可以参考它" in prompts["detailed"]

    # 功能重组类模板各具专属版式特征且不照搬时间线
    assert "## 2. 分步操作指南" in prompts["tutorial"]
    assert "## 1. 摘要与核心命题" in prompts["academic"]
    assert "- [ ]" in prompts["task_oriented"]
    assert "### 议题一" in prompts["meeting_minutes"]
    assert "散文段落为主" in prompts["life_journal"]
    for reorganized_key in ("minimal", "tutorial", "academic", "task_oriented", "meeting_minutes"):
        assert "不要照搬其时间线章节结构" in prompts[reorganized_key]


def test_shorthand_double_bracket_and_single_bracket_citation_markers_are_resolved_and_never_leak() -> None:
    from backend.video_summary.infrastructure.llm.litellm_note_generator import parse_markdown_ai_summary

    transcript = _sample_transcript()
    indexed_segments = list(transcript.segments)
    raw = (
        "# 标题\n\n"
        "## 1. 第一节\n\n"
        "模型省略 REF 前缀写了双括号 [[S1]][[S2]]，区间写法 [[S1-S2]]，单括号 [REF:S3]，"
        "越界缩写 [[S999]]，以及正常配图与代码块 `[[S1]]`。\n\n"
        "[[IMG:12.0]]\n"
    )
    dto = parse_markdown_ai_summary(
        raw_text=raw,
        indexed_segments=indexed_segments,
        transcript=transcript,
        allowed_timestamps=(),
        multimodal_enabled=False,
        note_visual_mode="screenshots",
        note_max_images=5,
        note_image_min_gap_seconds=0,
    )
    assert "[[S1]]" not in dto.content.replace("`[[S1]]`", "")
    assert "[[S2]]" not in dto.content
    assert "[[S1-S2]]" not in dto.content
    assert "[REF:S3]" not in dto.content
    assert "[[S999]]" not in dto.content
    assert "`[[S1]]`" in dto.content
    assert "[[IMG:12.0]]" in dto.content
    assert "[1][2]" in dto.content
    assert "[3]" in dto.content
    assert [c.id for c in dto.citations] == ["1", "2", "3"]
