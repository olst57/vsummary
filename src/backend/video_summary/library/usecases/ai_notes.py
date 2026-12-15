"""AI 概括与下游制品共用的图片标记、画面上下文辅助函数。"""

from __future__ import annotations

import re

from backend.video_summary.library.note_images import NOTE_IMAGE_MARKER, parse_note_image_markers


_INLINE_CODE_SPAN_RE = re.compile(r"`[^`\n]+`")
_EMBEDDED_SUBHEADING_RE = re.compile(r"[ \t]*(#{2,6}[ \t]+)(?=\S)")
_COLLAPSED_IMAGE_MARKER_RE = re.compile(rf"[ \t]*({NOTE_IMAGE_MARKER.pattern})[ \t]*")
_ZH_SENTENCE_BREAK_RE = re.compile(r"[。！？]\s*(?=\S)")
_ASCII_SENTENCE_BREAK_RE = re.compile(r"[.!?][ \t]+(?=\S)")
_MAX_HEADING_ONLY_CHARS = 100
_MIN_SENTENCE_PREFIX_CHARS = 15
_MIN_ZH_SENTENCE_TAIL_CHARS = 20
_MIN_ASCII_SENTENCE_TAIL_CHARS = 30


def _normalize_newlines(content: str) -> str:
    return content.replace("\r\n", "\n").replace("\r", "\n")


def _iter_non_inline_code_segments(text: str):
    cursor = 0
    for match in _INLINE_CODE_SPAN_RE.finditer(text):
        if match.start() > cursor:
            yield False, cursor, text[cursor : match.start()]
        yield True, match.start(), match.group(0)
        cursor = match.end()
    if cursor < len(text):
        yield False, cursor, text[cursor:]


def _has_embedded_subheading(text: str, *, allow_at_start: bool = False) -> bool:
    for is_code, offset, segment in _iter_non_inline_code_segments(text):
        if is_code:
            continue
        for match in _EMBEDDED_SUBHEADING_RE.finditer(segment):
            if allow_at_start or (offset + match.start()) > 0:
                return True
    return False


def _has_glued_sentence_body(after_h1: str) -> bool:
    if len(after_h1) > _MAX_HEADING_ONLY_CHARS:
        return True
    for is_code, offset, segment in _iter_non_inline_code_segments(after_h1):
        if is_code:
            continue
        for match in _ZH_SENTENCE_BREAK_RE.finditer(segment):
            prefix_len = offset + match.start()
            tail_non_ws = len(re.sub(r"\s+", "", after_h1[offset + match.end() :]))
            if prefix_len >= 4 and tail_non_ws >= _MIN_ZH_SENTENCE_TAIL_CHARS:
                return True
        for match in _ASCII_SENTENCE_BREAK_RE.finditer(segment):
            prefix_len = offset + match.start()
            tail_non_ws = len(re.sub(r"\s+", "", after_h1[offset + match.end() :]))
            if prefix_len >= _MIN_SENTENCE_PREFIX_CHARS and tail_non_ws >= _MIN_ASCII_SENTENCE_TAIL_CHARS:
                return True
    return False


def is_collapsed_single_line_markdown(content: str) -> bool:
    """判断文本是否因丢失所有换行符导致标题、章节或正文粘连成单行。"""
    stripped = _normalize_newlines(content).strip()
    if not stripped or "\n" in stripped:
        return False
    if stripped.startswith("# "):
        after_h1 = stripped[2:].strip()
        if not after_h1:
            return False
        return _has_embedded_subheading(after_h1, allow_at_start=True) or _has_glued_sentence_body(after_h1)
    return _has_embedded_subheading(stripped, allow_at_start=False)


def is_heading_only_markdown(content: str) -> bool:
    """判断文本是否仅包含一级标题行而没有任何正文。"""
    stripped = _normalize_newlines(content).strip()
    if not stripped:
        return False
    first_line, _, rest = stripped.partition("\n")
    if not first_line.strip().startswith("# ") or rest.strip():
        return False
    return not is_collapsed_single_line_markdown(stripped)


def repair_collapsed_markdown(content: str) -> str:
    """在单行缺失换行的 Markdown 中按安全边界恢复块级换行。"""
    normalized = _normalize_newlines(content)
    if "\n" in normalized.strip():
        return normalized
    stripped = normalized.strip()
    if not stripped:
        return normalized
    parts: list[str] = []
    for is_code, offset, segment in _iter_non_inline_code_segments(stripped):
        if is_code:
            parts.append(segment)
            continue

        def _split_subheading(match: re.Match[str], *, base_offset: int = offset) -> str:
            if base_offset + match.start() == 0:
                return match.group(0)
            return f"\n\n{match.group(1)}"

        repaired = _EMBEDDED_SUBHEADING_RE.sub(_split_subheading, segment)
        repaired = _COLLAPSED_IMAGE_MARKER_RE.sub(r"\n\n\1\n\n", repaired)
        parts.append(repaired)
    joined = "".join(parts)
    return re.sub(r"\n{3,}", "\n\n", joined).strip()


def _split_note_title(content: str, *, fallback: str) -> tuple[str, str]:
    """把模型输出的首行一级标题拆出来作为笔记标题。

    提示词要求正文第一行是 `# 标题`；拆出后从正文中移除，避免与笔记详情页
    自身的标题重复渲染。首行不是一级标题时标题回退到 `fallback`。

    Args:
        content: 模型返回的 Markdown 笔记。
        fallback: 没有可用标题时的兜底标题（通常是视频标题）。

    Returns:
        `(笔记标题, 去掉标题行后的正文)`。
    """
    normalized = _normalize_newlines(content)
    if not normalized.strip():
        raise ValueError("AI 概括正文不能为空。")
    collapsed = is_collapsed_single_line_markdown(normalized)
    if collapsed:
        normalized = repair_collapsed_markdown(normalized)
    stripped = normalized.lstrip("\n")
    first_line, _, rest = stripped.partition("\n")
    heading = first_line.strip()
    if heading == "#" and rest.strip():
        return fallback, rest.lstrip("\n")
    if heading.startswith("# "):
        title = heading[2:].strip().strip("#").strip()
        body = rest.lstrip("\n")
        if title:
            if body.strip():
                return title, body
            if collapsed:
                return fallback, heading[2:].strip()
            raise ValueError("AI 概括正文不能为空，不能仅包含标题行。")
        if not body.strip():
            raise ValueError("AI 概括正文不能为空，不能仅包含标题行。")
        return fallback, body
    return fallback, normalized


def constrain_ai_note_image_markers(
    content: str,
    *,
    duration_seconds: float,
    enabled: bool,
    max_images: int,
    min_gap_seconds: float,
) -> str:
    """过滤不满足自动配图约束的 AI 概括标记，手动笔记不走此函数。"""
    markers = parse_note_image_markers(content)
    if not enabled:
        return _filter_markers(content, set())
    accepted: set[tuple[int, int]] = set()
    accepted_timestamps: list[float] = []
    kept: set[tuple[int, int]] = set()
    for marker in markers:
        # 超时长标记仍保留在正文中，由前端呈现不可用占位；它不消耗图片配额。
        if marker.seconds > duration_seconds:
            kept.add((marker.start, marker.end))
            continue
        if len(accepted) >= max_images:
            continue
        if any(abs(marker.seconds - timestamp) < min_gap_seconds for timestamp in accepted_timestamps):
            continue
        accepted.add((marker.start, marker.end))
        accepted_timestamps.append(marker.seconds)
    return _filter_markers(content, accepted | kept)


def _filter_markers(content: str, accepted: set[tuple[int, int]]) -> str:
    """仅保留指定位置的合法标记；不合法标记本来就不会被解析或删除。"""
    markers = parse_note_image_markers(content)
    if not markers:
        return content
    parts: list[str] = []
    previous = 0
    for marker in markers:
        parts.append(content[previous:marker.start])
        if (marker.start, marker.end) in accepted:
            parts.append(marker.raw)
        previous = marker.end
    parts.append(content[previous:])
    return "".join(parts)
