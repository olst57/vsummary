"""基于 LiteLLM 的视频 AI 概括生成器（Markdown-First + 内联引用协议）。"""

from __future__ import annotations

from dataclasses import replace
from pathlib import Path
import re
from threading import Lock
from typing import Any

from backend.core.citations import CitationReference, CitationSlot
from backend.core.preferences import preference_cache_key
from backend.shared.llm import LiteLLMCompletionGateway, build_multimodal_user_content
from backend.shared.llm.diagnostics import log_llm_event
from backend.shared.llm.litellm_gateway import (
    notify_reasoning_stepdown,
    step_down_reasoning_effort,
)
from backend.shared.llm.usage import LlmUsageCategory, LlmUsageRecorder
from backend.video_summary.infrastructure.config.settings import ensure_settings_file
from backend.video_summary.infrastructure.config.user_preferences import load_effective_settings
from backend.video_summary.infrastructure.llm.prompts.notes import build_ai_note_prompt
from backend.video_summary.infrastructure.video_summary_runtime import build_litellm_completion_gateway
from backend.video_summary.library.models import (
    AiSummaryVisualEvidenceDTO,
    GeneratedVideoAiNoteDTO,
    TranscriptSegmentDTO,
    VideoAiNoteVisualContextDTO,
    VideoSummaryDTO,
    VideoTranscriptDTO,
)
from backend.video_summary.library.note_images import parse_note_image_timestamp
from backend.video_summary.library.usecases.ai_notes import (
    constrain_ai_note_image_markers,
    is_heading_only_markdown,
)


# 笔记属于创作型任务：温度略高于 0，避免模型挑最保守的写法导致句式死板、篇幅偏短。
NOTE_TEMPERATURE = 0.3
_MAX_AI_SUMMARY_ATTEMPTS = 2
_MAX_AI_SUMMARY_CITATIONS = 20
_TRANSCRIPT_SEGMENT_BOUNDARY_TOLERANCE_SECONDS = 0.5
_TRANSCRIPT_NEAREST_TOLERANCE_SECONDS = 2.0

_CODE_SPAN_OR_FENCE_RE = re.compile(r"(```[\s\S]*?```|~~~[\s\S]*?~~~|`[^`\n]+`)")
_FENCE_LINE_RE = re.compile(r"^[ \t]{0,3}(`{3,}|~{3,})(.*)$")
_VISUAL_EVIDENCE_SENTINEL_RE = re.compile(
    r"^[ \t]*(?:<!--\s*visual[_ -]?evidence\s*-->|-{3,}\s*visual[_ -]?evidence\s*-{3,})[ \t]*$",
    re.IGNORECASE,
)
_VISUAL_EVIDENCE_BRACKET_LINE_RE = re.compile(
    r"^[ \t]*(?:[-*+]\s*)?\[([^\]]+)\]\s*(.+?)\s*$"
)
_VISUAL_EVIDENCE_COLON_LINE_RE = re.compile(
    r"^[ \t]*(?:[-*+]\s*)?(\d+(?::\d{2}){1,2}(?:\.\d+)?|\d+(?:\.\d+)?)\s*[:：\-—]\s*(.+?)\s*$"
)
_INLINE_CITATION_MARKER_RE = re.compile(
    r"\[\[(V?REF)\s*[:：]\s*([^\]]*?)\]\]"
    r"|(?<!\[)\[(V?REF)\s*[:：]\s*([^\]]*?)\](?!\()"
    r"|\[\[(\s*S\d+(?:(?:\s*[-–—~]\s*S?\d+)|(?:\s*[,，;；、\s]\s*S\d+))*\s*)\]\]",
    re.IGNORECASE,
)
_MALFORMED_CITATION_MARKER_RE = re.compile(
    r"\[\[(?:V?REF)\b[^\n\]]*\]?"
    r"|(?<!\[)\[(?:V?REF)\s*[:：][^\n\]]*\]?(?!\()"
    r"|\[\[\s*S\d+(?:\s*[-–—~]\s*S?\d+|\s*[,，;；、\s]\s*S?\d+)*\s*\]?",
    re.IGNORECASE,
)
_SEGMENT_INDEX_TOKEN_RE = re.compile(r"^S(\d+)$", re.IGNORECASE)
_SEGMENT_RANGE_TOKEN_RE = re.compile(r"^S(\d+)\s*[-–—~]\s*S?(\d+)$", re.IGNORECASE)
_MARKER_TOKEN_SPLIT_RE = re.compile(r"[\[\],，;；、\s]+")
_PREEXISTING_NUMERIC_BRACKET_RE = re.compile(r"\[(\d+)\](?!\()")


def _extract_citation_match(match: re.Match[str]) -> tuple[str, str]:
    """统一提取标准 ``[[REF:...]]``、单括号 ``[REF:...]`` 与省略前缀的 ``[[S1]]`` 标记。"""
    if match.group(1) is not None:
        return match.group(1).upper(), (match.group(2) or "").strip()
    if match.group(3) is not None:
        return match.group(3).upper(), (match.group(4) or "").strip()
    return "REF", (match.group(5) or "").strip()


def _expand_citation_tokens(kind: str, payload: str) -> list[str]:
    """拆解引用标记内的多值列表与短区间（如 ``S1-S3`` → ``['S1', 'S2', 'S3']``）。"""
    if not payload:
        return []
    raw_tokens = [token for token in _MARKER_TOKEN_SPLIT_RE.split(payload) if token]
    if kind == "VREF":
        return raw_tokens
    expanded: list[str] = []
    for token in raw_tokens:
        range_match = _SEGMENT_RANGE_TOKEN_RE.match(token)
        if range_match:
            start_idx, end_idx = int(range_match.group(1)), int(range_match.group(2))
            if start_idx <= end_idx and (end_idx - start_idx) <= 10:
                expanded.extend(f"S{i}" for i in range(start_idx, end_idx + 1))
            else:
                expanded.append(f"S{start_idx}")
        else:
            expanded.append(token)
    return expanded


class LiteLLMNoteGenerator:
    """把已有视频转写整理为一篇原生 Markdown AI 概括（含确定性内联引用解析）。"""

    def __init__(self, gateway: LiteLLMCompletionGateway) -> None:
        self._gateway = gateway

    def run_ai_summary(
        self,
        *,
        transcript: VideoTranscriptDTO,
        summary: VideoSummaryDTO | None,
        visual_context: VideoAiNoteVisualContextDTO,
        template: str,
        multimodal_enabled: bool,
        note_visual_mode: str,
        note_max_images: int,
        note_image_min_gap_seconds: float,
    ) -> GeneratedVideoAiNoteDTO:
        messages, indexed_segments, allowed_timestamps = self._build_ai_summary_request(
            transcript=transcript,
            summary=summary,
            visual_context=visual_context,
            template=template,
            multimodal_enabled=multimodal_enabled,
            note_visual_mode=note_visual_mode,
            note_max_images=note_max_images,
        )
        current_reasoning_effort = getattr(self._gateway, "_reasoning_effort", None)
        use_effort_override = False
        active_messages = list(messages)
        last_error: ValueError | None = None

        for attempt_index in range(_MAX_AI_SUMMARY_ATTEMPTS):
            log_llm_event(
                "ai_summary_round_started",
                round=attempt_index + 1,
                visual_images=len(visual_context.frames) if multimodal_enabled else 0,
            )
            raw_text, finish_reason = self._complete_text_with_meta(
                active_messages,
                reasoning_effort_override=current_reasoning_effort if use_effort_override else None,
                apply_effort_override=use_effort_override,
            )
            note, retry_reason = _evaluate_markdown_attempt(
                raw_text=raw_text,
                finish_reason=finish_reason,
                indexed_segments=indexed_segments,
                transcript=transcript,
                allowed_timestamps=allowed_timestamps,
                multimodal_enabled=multimodal_enabled,
                note_visual_mode=note_visual_mode,
                note_max_images=note_max_images,
                note_image_min_gap_seconds=note_image_min_gap_seconds,
                allow_truncated_accept=attempt_index == _MAX_AI_SUMMARY_ATTEMPTS - 1,
            )
            if note is not None:
                return _finalize_ai_summary_note(note=note, transcript=transcript)

            last_error = ValueError(
                "AI 概括正文不能为空，不能仅包含标题行。"
                if retry_reason != "length"
                else "AI 概括输出被截断且未能生成有效正文。"
            )
            if attempt_index + 1 >= _MAX_AI_SUMMARY_ATTEMPTS:
                raise last_error

            previous_effort = current_reasoning_effort
            if retry_reason == "length":
                current_reasoning_effort = step_down_reasoning_effort(current_reasoning_effort)
                use_effort_override = current_reasoning_effort != previous_effort
                if use_effort_override:
                    notify_reasoning_stepdown(
                        previous_effort,
                        current_reasoning_effort,
                        "AiSummaryMarkdown",
                        finish_reason or "length",
                    )
            log_llm_event(
                "ai_summary_retry",
                round=attempt_index + 1,
                reason=retry_reason,
                finish_reason=finish_reason,
                next_reasoning_effort=current_reasoning_effort,
            )
            active_messages = _build_markdown_retry_messages(messages, retry_reason)

        raise last_error or ValueError("AI 概括生成失败。")

    async def arun_ai_summary(
        self,
        *,
        transcript: VideoTranscriptDTO,
        summary: VideoSummaryDTO | None,
        visual_context: VideoAiNoteVisualContextDTO,
        template: str,
        multimodal_enabled: bool,
        note_visual_mode: str,
        note_max_images: int,
        note_image_min_gap_seconds: float,
    ) -> GeneratedVideoAiNoteDTO:
        messages, indexed_segments, allowed_timestamps = self._build_ai_summary_request(
            transcript=transcript,
            summary=summary,
            visual_context=visual_context,
            template=template,
            multimodal_enabled=multimodal_enabled,
            note_visual_mode=note_visual_mode,
            note_max_images=note_max_images,
        )
        current_reasoning_effort = getattr(self._gateway, "_reasoning_effort", None)
        use_effort_override = False
        active_messages = list(messages)
        last_error: ValueError | None = None

        for attempt_index in range(_MAX_AI_SUMMARY_ATTEMPTS):
            log_llm_event(
                "ai_summary_round_started",
                round=attempt_index + 1,
                visual_images=len(visual_context.frames) if multimodal_enabled else 0,
            )
            raw_text, finish_reason = await self._acomplete_text_with_meta(
                active_messages,
                reasoning_effort_override=current_reasoning_effort if use_effort_override else None,
                apply_effort_override=use_effort_override,
            )
            note, retry_reason = _evaluate_markdown_attempt(
                raw_text=raw_text,
                finish_reason=finish_reason,
                indexed_segments=indexed_segments,
                transcript=transcript,
                allowed_timestamps=allowed_timestamps,
                multimodal_enabled=multimodal_enabled,
                note_visual_mode=note_visual_mode,
                note_max_images=note_max_images,
                note_image_min_gap_seconds=note_image_min_gap_seconds,
                allow_truncated_accept=attempt_index == _MAX_AI_SUMMARY_ATTEMPTS - 1,
            )
            if note is not None:
                return _finalize_ai_summary_note(note=note, transcript=transcript)

            last_error = ValueError(
                "AI 概括正文不能为空，不能仅包含标题行。"
                if retry_reason != "length"
                else "AI 概括输出被截断且未能生成有效正文。"
            )
            if attempt_index + 1 >= _MAX_AI_SUMMARY_ATTEMPTS:
                raise last_error

            previous_effort = current_reasoning_effort
            if retry_reason == "length":
                current_reasoning_effort = step_down_reasoning_effort(current_reasoning_effort)
                use_effort_override = current_reasoning_effort != previous_effort
                if use_effort_override:
                    notify_reasoning_stepdown(
                        previous_effort,
                        current_reasoning_effort,
                        "AiSummaryMarkdown",
                        finish_reason or "length",
                    )
            log_llm_event(
                "ai_summary_retry",
                round=attempt_index + 1,
                reason=retry_reason,
                finish_reason=finish_reason,
                next_reasoning_effort=current_reasoning_effort,
            )
            active_messages = _build_markdown_retry_messages(messages, retry_reason)

        raise last_error or ValueError("AI 概括生成失败。")

    def _complete_text_with_meta(
        self,
        messages: list[dict[str, object]],
        *,
        reasoning_effort_override: str | None,
        apply_effort_override: bool,
    ) -> tuple[str, str | None]:
        with_meta = getattr(self._gateway, "complete_text_with_meta", None)
        if callable(with_meta):
            kwargs: dict[str, Any] = {"temperature": NOTE_TEMPERATURE}
            if apply_effort_override:
                kwargs["reasoning_effort_override"] = reasoning_effort_override
            return with_meta(messages, **kwargs)
        return self._gateway.complete_text(messages, temperature=NOTE_TEMPERATURE), None

    async def _acomplete_text_with_meta(
        self,
        messages: list[dict[str, object]],
        *,
        reasoning_effort_override: str | None,
        apply_effort_override: bool,
    ) -> tuple[str, str | None]:
        with_meta = getattr(self._gateway, "acomplete_text_with_meta", None)
        if callable(with_meta):
            kwargs: dict[str, Any] = {"temperature": NOTE_TEMPERATURE}
            if apply_effort_override:
                kwargs["reasoning_effort_override"] = reasoning_effort_override
            return await with_meta(messages, **kwargs)
        return await self._gateway.acomplete_text(messages, temperature=NOTE_TEMPERATURE), None

    def _build_ai_summary_request(
        self,
        *,
        transcript: VideoTranscriptDTO,
        summary: VideoSummaryDTO | None,
        visual_context: VideoAiNoteVisualContextDTO,
        template: str,
        multimodal_enabled: bool,
        note_visual_mode: str,
        note_max_images: int,
    ) -> tuple[list[dict[str, object]], list[TranscriptSegmentDTO], tuple[float, ...]]:
        indexed_segments = [segment for segment in transcript.segments if segment.text.strip()]
        if not indexed_segments:
            raise ValueError("视频转写为空，无法生成 AI 概括。")
        transcript_text = "\n".join(
            f"[S{index} | {segment.start_seconds:.1f}-{segment.end_seconds:.1f}] {segment.text.strip()}"
            for index, segment in enumerate(indexed_segments, start=1)
        )
        effective_visual_context = (
            visual_context if multimodal_enabled else VideoAiNoteVisualContextDTO(frames=[])
        )
        prompt = build_ai_note_prompt(
            title=transcript.title,
            transcript_text=transcript_text,
            template=template,
            summary_text=_extract_summary_text(summary),
            outline_text=_build_outline_text(summary),
            visual_context=effective_visual_context,
            note_visual_mode=note_visual_mode,
            note_max_images=note_max_images,
            output_language=getattr(self._gateway, "output_language", "auto"),
            structured_json=False,
        )
        message_content = (
            build_multimodal_user_content(
                text=prompt,
                image_paths=[frame.image_path for frame in visual_context.frames],
            )
            if multimodal_enabled and visual_context.frames
            else prompt
        )
        allowed_timestamps = tuple(visual_context.evidence_timestamps) if multimodal_enabled else ()
        return [{"role": "user", "content": message_content}], indexed_segments, allowed_timestamps


def _build_markdown_retry_messages(
    base_messages: list[dict[str, object]],
    retry_reason: str,
) -> list[dict[str, object]]:
    if retry_reason == "length":
        feedback = (
            "上一轮输出因达到最大长度上限被截断。"
            "请精简措辞，直接输出完整的原生 Markdown 笔记（首行 `# 标题`，空行后写出分章节正文），"
            "不要包在代码块围栏里，不要输出 JSON。"
        )
    else:
        feedback = (
            "上一轮输出缺少正文内容（为空或仅包含标题行）。"
            "请直接输出完整的原生 Markdown 笔记：首行 `# 标题` 后务必空一行，并写出分章节的完整正文段落，"
            "不要包在代码块围栏里，不要输出 JSON。"
        )
    return [*base_messages, {"role": "user", "content": feedback}]


def _evaluate_markdown_attempt(
    *,
    raw_text: str,
    finish_reason: str | None,
    indexed_segments: list[TranscriptSegmentDTO],
    transcript: VideoTranscriptDTO,
    allowed_timestamps: tuple[float, ...],
    multimodal_enabled: bool,
    note_visual_mode: str,
    note_max_images: int,
    note_image_min_gap_seconds: float,
    allow_truncated_accept: bool,
) -> tuple[GeneratedVideoAiNoteDTO | None, str]:
    note = parse_markdown_ai_summary(
        raw_text=raw_text,
        indexed_segments=indexed_segments,
        transcript=transcript,
        allowed_timestamps=allowed_timestamps,
        multimodal_enabled=multimodal_enabled,
        note_visual_mode=note_visual_mode,
        note_max_images=note_max_images,
        note_image_min_gap_seconds=note_image_min_gap_seconds,
    )
    has_valid_body = bool(note.content.strip()) and not is_heading_only_markdown(note.content)
    if finish_reason == "length":
        if allow_truncated_accept and has_valid_body:
            return note, ""
        return None, "length"
    if not has_valid_body:
        return None, "empty_or_heading_only"
    return note, ""


def _finalize_ai_summary_note(
    *,
    note: GeneratedVideoAiNoteDTO,
    transcript: VideoTranscriptDTO,
) -> GeneratedVideoAiNoteDTO:
    effective_duration = (
        transcript.duration_seconds
        if transcript.duration_seconds is not None
        else max((segment.end_seconds for segment in transcript.segments), default=None)
    )
    content = constrain_ai_note_image_markers(
        note.content,
        duration_seconds=effective_duration,
        enabled=note.note_visual_mode == "screenshots",
        max_images=note.note_max_images,
        min_gap_seconds=note.note_image_min_gap_seconds,
    )
    return replace(note, content=content)


def parse_markdown_ai_summary(
    *,
    raw_text: str,
    indexed_segments: list[TranscriptSegmentDTO],
    transcript: VideoTranscriptDTO,
    allowed_timestamps: tuple[float, ...],
    multimodal_enabled: bool,
    note_visual_mode: str,
    note_max_images: int,
    note_image_min_gap_seconds: float,
) -> GeneratedVideoAiNoteDTO:
    """将原生 Markdown 输出解析为 ``GeneratedVideoAiNoteDTO``。

    处理顺序严格保证：
    1. 兼容切分外层 ```` ```markdown ```` 围栏内/外的 ``<!-- visual_evidence -->`` 尾块并剥离围栏；
    2. 先解析尾块并按 ``<= 1.0s`` 容差归一化为真实帧时间得到 ``visual_evidence``（非多模态下恒为空）；
    3. 保护代码块与行内代码，扫描正文内联 ``[[REF:...]]`` / ``[[VREF:...]]``：
       仅对命中真实转写或已验证 ``visual_evidence`` 的标记自动去重编号为 ``[1]..[N]``（上限 20 条）；
    4. 无条件剥离未命中或畸形的原始 ``[[REF:...]]`` / ``[[VREF:...]]`` 标记与尾块，确保前端零源码泄漏。
    """
    normalized = (raw_text or "").replace("\r\n", "\n").replace("\r", "\n").strip()
    if not normalized:
        return GeneratedVideoAiNoteDTO(
            content="",
            note_visual_mode=note_visual_mode,
            note_max_images=note_max_images,
            note_image_min_gap_seconds=note_image_min_gap_seconds,
            visual_evidence=(),
            citations=(),
        )

    # 1. 先尝试剥离包裹全文的最外层 ```markdown 围栏（兼容尾块在围栏内），
    #    再切分围栏外的 <!-- visual_evidence --> 尾块，最后再兜底剥离一次（兼容尾块在围栏外）。
    unwrapped = _strip_outer_markdown_fence(normalized)
    body_text, evidence_block = _split_trailing_visual_evidence(unwrapped)
    final_body = _strip_outer_markdown_fence(body_text)
    if final_body != body_text and not evidence_block:
        final_body, evidence_block = _split_trailing_visual_evidence(final_body)

    # 2. 先解析并归一化 visual_evidence（非多模态或无候选帧时恒为空列表，尾块已被无条件剥离）
    visual_evidence = (
        _parse_visual_evidence_block(evidence_block, allowed_timestamps)
        if multimodal_enabled and allowed_timestamps and evidence_block
        else []
    )

    # 3. 扫描正文内联引用，按出现顺序自动编号并构造 CitationReference，未命中/畸形一律剥离
    cleaned_markdown, citations = _resolve_inline_citations(
        markdown=final_body,
        indexed_segments=indexed_segments,
        transcript=transcript,
        visual_evidence=visual_evidence,
    )

    return GeneratedVideoAiNoteDTO(
        content=cleaned_markdown.strip(),
        note_visual_mode=note_visual_mode,
        note_max_images=note_max_images,
        note_image_min_gap_seconds=note_image_min_gap_seconds,
        visual_evidence=tuple(visual_evidence),
        citations=tuple(citations),
    )


def _split_trailing_visual_evidence(text: str) -> tuple[str, str]:
    """在非代码块区域查找最后一个 ``<!-- visual_evidence -->`` 哨兵并切分正文与尾块。

    当首行为外层 ```` ```markdown ```` / ```` ```md ```` 围栏时，使用嵌套栈追踪
    内层带语言标识的代码块，确保外层围栏闭合后的尾块能被准确切分。
    """
    lines = text.splitlines()
    fence_stack: list[tuple[str, int]] = []
    allow_nested_markdown = False
    if lines:
        first_match = _FENCE_LINE_RE.match(lines[0])
        if first_match and first_match.group(2).strip().lower() in {"markdown", "md"}:
            allow_nested_markdown = True
    split_index: int | None = None

    for idx, line in enumerate(lines):
        fence_match = _FENCE_LINE_RE.match(line)
        if fence_match:
            marker, info = fence_match.group(1), fence_match.group(2).strip()
            if not fence_stack:
                fence_stack.append((marker[0], len(marker)))
            else:
                top_char, top_len = fence_stack[-1]
                if not info and marker[0] == top_char and len(marker) >= top_len:
                    fence_stack.pop()
                elif allow_nested_markdown and info and len(fence_stack) == 1:
                    fence_stack.append((marker[0], len(marker)))
            continue
        if not fence_stack and _VISUAL_EVIDENCE_SENTINEL_RE.match(line):
            split_index = idx

    if split_index is None:
        return text, ""
    body = "\n".join(lines[:split_index]).rstrip()
    trailing = "\n".join(lines[split_index + 1 :]).strip()
    return body, trailing


def _strip_outer_markdown_fence(text: str) -> str:
    """仅当整篇内容被最外层 ```` ```markdown ... ``` ```` 成对包裹时剥离外层围栏。

    严格校验内部代码块围栏成对平衡，绝不误删文内末尾合法代码块。
    """
    stripped = text.strip()
    if not stripped:
        return stripped
    lines = stripped.splitlines()
    if len(lines) < 3:
        return stripped
    open_match = _FENCE_LINE_RE.match(lines[0])
    close_match = _FENCE_LINE_RE.match(lines[-1])
    if open_match is None or close_match is None:
        return stripped
    open_marker, open_info = open_match.group(1), open_match.group(2).strip().lower()
    close_marker, close_info = close_match.group(1), close_match.group(2).strip()
    if open_marker[0] != close_marker[0] or len(close_marker) < len(open_marker) or close_info:
        return stripped
    if open_info not in {"", "markdown", "md"}:
        return stripped

    # 若为无语言标识的 3 字符裸围栏，不允许中间再出现同字符围栏，防止误剥
    # “正文首尾各有一个独立无语言代码块”的文档；若为 ```markdown / ```md 或 >=4 字符围栏，
    # 则校验中间围栏成对平衡即可。
    require_no_inner_same_char = open_info == "" and len(open_marker) == 3
    inner_open = False
    inner_char = ""
    inner_len = 0
    for line in lines[1:-1]:
        m = _FENCE_LINE_RE.match(line)
        if not m:
            continue
        marker, info = m.group(1), m.group(2).strip()
        if require_no_inner_same_char and marker[0] == open_marker[0] and len(marker) >= len(open_marker):
            return stripped
        if not inner_open:
            inner_open = True
            inner_char = marker[0]
            inner_len = len(marker)
        elif marker[0] == inner_char and len(marker) >= inner_len and not info:
            inner_open = False
            inner_char = ""
            inner_len = 0

    if inner_open:
        return stripped
    return "\n".join(lines[1:-1]).strip()


def _parse_visual_evidence_block(
    block: str,
    allowed_timestamps: tuple[float, ...],
) -> list[AiSummaryVisualEvidenceDTO]:
    evidence: list[AiSummaryVisualEvidenceDTO] = []
    seen: set[float] = set()
    for raw_line in block.splitlines():
        line = raw_line.strip()
        if not line:
            continue
        match = _VISUAL_EVIDENCE_BRACKET_LINE_RE.match(line) or _VISUAL_EVIDENCE_COLON_LINE_RE.match(line)
        if match is None:
            continue
        raw_ts, raw_desc = match.group(1).strip(), match.group(2).strip()
        if not raw_desc:
            continue
        try:
            seconds = parse_note_image_timestamp(raw_ts)
        except (ValueError, OverflowError):
            continue
        resolved = _resolve_visual_evidence_timestamp(seconds, allowed_timestamps)
        if resolved is None or resolved in seen:
            continue
        seen.add(resolved)
        evidence.append(AiSummaryVisualEvidenceDTO(timestamp_seconds=resolved, text=raw_desc))
    return evidence


def _select_evenly_spaced_indices(total: int, limit: int) -> set[int]:
    """当去重后的有效引用超过上限时，在全文跨度内均匀采样保留，避免全部挤在开头章节。"""
    if total <= limit:
        return set(range(total))
    if limit <= 1:
        return {0}
    return {round(i * (total - 1) / (limit - 1)) for i in range(limit)}


def _pick_strip_sentinel(text: str) -> str:
    for candidate in ("\x00", "\ue01f", "\ue020", "\ue021"):
        if candidate not in text:
            return candidate
    return "\ue022"


def _cleanup_stripped_marker_whitespace(segment: str, sentinel: str) -> str:
    if sentinel not in segment:
        return segment
    escaped = re.escape(sentinel)
    # 1. 若某整行原本只有被剥离的标记与空白，整行移除避免残留空空格行
    cleaned, removed_lines = re.subn(
        rf"(?m)^[ \t]*{escaped}(?:[ \t]*{escaped})*[ \t]*\n?",
        "",
        segment,
    )
    # 2. 若行内剥离标记前有空白且其后紧跟空白、行尾或标点，一并收拢多余空格
    cleaned = re.sub(
        rf"[ \t]+{escaped}+(?=[ \t]|$|[\r\n,，.。;；:：!！?？、）\)\]])",
        "",
        cleaned,
    )
    cleaned = cleaned.replace(sentinel, "")
    if removed_lines:
        cleaned = re.sub(r"\n{3,}", "\n\n", cleaned)
    return cleaned


def _resolve_inline_citations(
    *,
    markdown: str,
    indexed_segments: list[TranscriptSegmentDTO],
    transcript: VideoTranscriptDTO,
    visual_evidence: list[AiSummaryVisualEvidenceDTO],
) -> tuple[str, list[CitationReference]]:
    segments_split = list(_iter_non_code_segments(markdown))

    # 0. 扫描正文（代码外）已存在的裸数字角标（如模型违抗指令手写的 [1] 或未加反引号的 a[1]），
    #    自动编号时跳过这些编号，避免与正文原有数字方括号冲突。
    reserved_ids: set[int] = set()
    for is_code, seg_text in segments_split:
        if is_code:
            continue
        for m in _PREEXISTING_NUMERIC_BRACKET_RE.finditer(seg_text):
            try:
                reserved_ids.add(int(m.group(1)))
            except ValueError:
                continue

    def _lookup_transcript_source(token: str):
        idx_match = _SEGMENT_INDEX_TOKEN_RE.match(token)
        if idx_match:
            one_based = int(idx_match.group(1))
            if 1 <= one_based <= len(indexed_segments):
                segment = indexed_segments[one_based - 1]
                return (
                    ("transcript", one_based - 1),
                    lambda cid, seg=segment: _build_transcript_citation_ref(cid, transcript, seg),
                )
            return None
        try:
            seconds = parse_note_image_timestamp(token)
        except (ValueError, OverflowError):
            return None
        segment = _resolve_transcript_segment(seconds, transcript)
        if segment is None:
            return None
        seg_key = (round(segment.start_seconds, 3), round(segment.end_seconds, 3))
        for idx, candidate in enumerate(indexed_segments):
            if candidate is segment or (
                round(candidate.start_seconds, 3),
                round(candidate.end_seconds, 3),
            ) == seg_key:
                return (
                    ("transcript", idx),
                    lambda cid, cand=candidate: _build_transcript_citation_ref(cid, transcript, cand),
                )
        return (
            ("transcript_ts", seg_key),
            lambda cid, seg=segment: _build_transcript_citation_ref(cid, transcript, seg),
        )

    def _lookup_visual_source(token: str):
        if not visual_evidence:
            return None
        try:
            seconds = parse_note_image_timestamp(token)
        except (ValueError, OverflowError):
            return None
        evidence = _resolve_visual_evidence(seconds, visual_evidence)
        if evidence is None:
            return None
        return (
            ("visual", evidence.timestamp_seconds),
            lambda cid, ev=evidence: _build_visual_citation_ref(cid, transcript, ev),
        )

    # 1. 第一遍：按正文出现顺序收集所有去重后的有效引用源
    discovered_keys: list[tuple[str, object]] = []
    discovered_factories: dict[tuple[str, object], Any] = {}
    for is_code, seg_text in segments_split:
        if is_code:
            continue
        for match in _INLINE_CITATION_MARKER_RE.finditer(seg_text):
            kind, payload = _extract_citation_match(match)
            for token in _expand_citation_tokens(kind, payload):
                resolved = (
                    _lookup_visual_source(token) if kind == "VREF" else _lookup_transcript_source(token)
                )
                if resolved is None:
                    continue
                source_key, factory = resolved
                if source_key not in discovered_factories:
                    discovered_keys.append(source_key)
                    discovered_factories[source_key] = factory

    # 2. 若有效引用数超过上限 20，均匀采样覆盖全片跨度并按出现顺序分配不冲突的编号
    selected_indices = _select_evenly_spaced_indices(len(discovered_keys), _MAX_AI_SUMMARY_CITATIONS)
    source_to_id: dict[tuple[str, object], int] = {}
    citations: list[CitationReference] = []
    next_id = 1
    for idx, source_key in enumerate(discovered_keys):
        if idx not in selected_indices:
            continue
        while next_id in reserved_ids:
            next_id += 1
        source_to_id[source_key] = next_id
        citations.append(discovered_factories[source_key](str(next_id)))
        next_id += 1

    # 3. 第二遍：回写 [id] 并使用哨兵精准清理被剥离标记残留的空白与空行
    sentinel = _pick_strip_sentinel(markdown)

    def _replace_marker(match: re.Match[str]) -> str:
        kind, payload = _extract_citation_match(match)
        tokens = _expand_citation_tokens(kind, payload)
        if not tokens:
            return sentinel
        emitted_ids: list[int] = []
        for token in tokens:
            resolved = (
                _lookup_visual_source(token) if kind == "VREF" else _lookup_transcript_source(token)
            )
            if resolved is None:
                continue
            cid = source_to_id.get(resolved[0])
            if cid is not None and cid not in emitted_ids:
                emitted_ids.append(cid)
        if not emitted_ids:
            return sentinel
        return "".join(f"[{cid}]" for cid in emitted_ids)

    parts: list[str] = []
    for is_code, seg_text in segments_split:
        if is_code:
            parts.append(seg_text)
            continue
        replaced = _INLINE_CITATION_MARKER_RE.sub(_replace_marker, seg_text)
        # 兜底清理任何残留或半闭合的 [[REF... / [[VREF... 原始标签，绝不泄漏到前端
        marked = _MALFORMED_CITATION_MARKER_RE.sub(sentinel, replaced)
        parts.append(_cleanup_stripped_marker_whitespace(marked, sentinel))
    return "".join(parts), citations


def _build_transcript_citation_ref(
    citation_id: str,
    transcript: VideoTranscriptDTO,
    segment: TranscriptSegmentDTO,
) -> CitationReference:
    return CitationReference(
        id=citation_id,
        label=transcript.title,
        source_type="transcript",
        search_scope="transcript",
        slots=[
            CitationSlot(
                slot=1,
                target_type="video",
                video_id=transcript.video_id,
                video_title=transcript.title,
                start_seconds=segment.start_seconds,
                end_seconds=segment.end_seconds,
            ),
            CitationSlot(
                slot=2,
                target_type="transcript",
                video_id=transcript.video_id,
                video_title=transcript.title,
                start_seconds=segment.start_seconds,
                end_seconds=segment.end_seconds,
                text=segment.text,
            ),
        ],
    )


def _build_visual_citation_ref(
    citation_id: str,
    transcript: VideoTranscriptDTO,
    evidence: AiSummaryVisualEvidenceDTO,
) -> CitationReference:
    return CitationReference(
        id=citation_id,
        label=transcript.title,
        source_type="visual",
        search_scope="visual",
        slots=[
            CitationSlot(
                slot=1,
                target_type="video",
                video_id=transcript.video_id,
                video_title=transcript.title,
                start_seconds=evidence.timestamp_seconds,
                end_seconds=evidence.timestamp_seconds,
                text=evidence.text,
            )
        ],
    )


class ConfiguredNoteGenerator:
    """按当前设置懒加载并复用 AI 笔记生成器。"""

    def __init__(self, root_dir: Path, usage_recorder: LlmUsageRecorder | None = None) -> None:
        self._root_dir = root_dir
        self._usage_recorder = usage_recorder
        self._config_path = root_dir / "config" / "settings.toml"
        self._dotenv_path = root_dir / ".env"
        self._lock = Lock()
        self._signature: tuple[object, ...] | None = None
        self._generator: LiteLLMNoteGenerator | None = None

    def run_ai_summary(
        self,
        *,
        transcript: VideoTranscriptDTO,
        summary: VideoSummaryDTO | None,
        visual_context: VideoAiNoteVisualContextDTO,
        template: str,
        multimodal_enabled: bool | None = None,
        note_visual_mode: str | None = None,
    ) -> GeneratedVideoAiNoteDTO:
        generator = self._get_generator()
        settings = load_effective_settings(config_path=self._config_path, root_dir=self._root_dir)
        return generator.run_ai_summary(
            transcript=transcript,
            summary=summary,
            visual_context=visual_context,
            template=template,
            multimodal_enabled=(
                settings.generation.ai_summary_multimodal_enabled
                if multimodal_enabled is None
                else multimodal_enabled
            ),
            note_visual_mode=(
                settings.generation.note_visual_mode
                if note_visual_mode is None
                else note_visual_mode
            ),
            note_max_images=settings.generation.note_max_images,
            note_image_min_gap_seconds=settings.generation.note_image_min_gap_seconds,
        )

    async def arun_ai_summary(
        self,
        *,
        multimodal_enabled: bool | None = None,
        note_visual_mode: str | None = None,
        **kwargs,
    ) -> GeneratedVideoAiNoteDTO:
        generator = self._get_generator()
        settings = load_effective_settings(config_path=self._config_path, root_dir=self._root_dir)
        return await generator.arun_ai_summary(
            **kwargs,
            multimodal_enabled=(
                settings.generation.ai_summary_multimodal_enabled
                if multimodal_enabled is None
                else multimodal_enabled
            ),
            note_visual_mode=(
                settings.generation.note_visual_mode
                if note_visual_mode is None
                else note_visual_mode
            ),
            note_max_images=settings.generation.note_max_images,
            note_image_min_gap_seconds=settings.generation.note_image_min_gap_seconds,
        )

    def _get_generator(self) -> LiteLLMNoteGenerator:
        ensure_settings_file(self._config_path)
        signature = (
            preference_cache_key(),
            self._config_path.read_text(encoding="utf-8"),
            self._dotenv_path.read_text(encoding="utf-8") if self._dotenv_path.exists() else "",
        )
        with self._lock:
            if self._generator is None or signature != self._signature:
                settings = load_effective_settings(config_path=self._config_path, root_dir=self._root_dir)
                self._generator = LiteLLMNoteGenerator(
                    build_litellm_completion_gateway(
                        settings,
                        usage_recorder=self._usage_recorder,
                        usage_category=LlmUsageCategory.GENERATION if self._usage_recorder is not None else None,
                    )
                )
                self._signature = signature
            return self._generator


def _extract_summary_text(summary: VideoSummaryDTO | None) -> str:
    """取出概况里的核心问题描述。"""
    if summary is None:
        return ""
    value = summary.summary.get("core_problem")
    return str(value).strip() if isinstance(value, str) else ""


def _build_outline_text(summary: VideoSummaryDTO | None) -> str:
    """把概况的章节标题整理成参考大纲。"""
    if summary is None:
        return ""
    chapters = summary.summary.get("chapters")
    if not isinstance(chapters, list):
        return ""
    lines: list[str] = []
    for index, chapter in enumerate(chapters, start=1):
        if not isinstance(chapter, dict):
            continue
        chapter_title = str(chapter.get("title") or "").strip()
        if not chapter_title:
            continue
        lines.append(f"{index}. {chapter_title}")
    return "\n".join(lines)


def _resolve_visual_evidence_timestamp(value: float, allowed: tuple[float, ...]) -> float | None:
    """把九宫格显示到秒的模型输出回填为真实候选帧时间（容差 <= 1.0s）。"""
    if not allowed:
        return None
    candidate = min(allowed, key=lambda timestamp: abs(timestamp - value))
    return candidate if abs(candidate - value) <= 1.0 else None


def _iter_non_code_segments(markdown: str):
    cursor = 0
    for match in _CODE_SPAN_OR_FENCE_RE.finditer(markdown):
        if match.start() > cursor:
            yield False, markdown[cursor : match.start()]
        yield True, match.group(0)
        cursor = match.end()
    if cursor < len(markdown):
        yield False, markdown[cursor:]


def _resolve_transcript_segment(timestamp: float, transcript: VideoTranscriptDTO):
    if not transcript.segments:
        return None
    containing = [
        segment
        for segment in transcript.segments
        if segment.start_seconds - _TRANSCRIPT_SEGMENT_BOUNDARY_TOLERANCE_SECONDS
        <= timestamp
        <= segment.end_seconds + _TRANSCRIPT_SEGMENT_BOUNDARY_TOLERANCE_SECONDS
    ]
    if containing:
        return min(containing, key=lambda segment: abs(segment.start_seconds - timestamp))
    candidate = min(
        transcript.segments,
        key=lambda segment: min(abs(timestamp - segment.start_seconds), abs(timestamp - segment.end_seconds)),
    )
    distance = min(abs(timestamp - candidate.start_seconds), abs(timestamp - candidate.end_seconds))
    return candidate if distance <= _TRANSCRIPT_NEAREST_TOLERANCE_SECONDS else None


def _resolve_visual_evidence(
    timestamp: float,
    evidence: list[AiSummaryVisualEvidenceDTO],
) -> AiSummaryVisualEvidenceDTO | None:
    if not evidence:
        return None
    candidate = min(evidence, key=lambda item: abs(item.timestamp_seconds - timestamp))
    return candidate if abs(candidate.timestamp_seconds - timestamp) <= 1.0 else None
