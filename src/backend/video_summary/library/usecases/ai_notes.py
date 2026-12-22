"""AI 概括与下游制品共用的图片标记、画面上下文与 Markdown 标题/换行修复辅助函数。"""

from __future__ import annotations

import re

from backend.video_summary.library.note_images import NOTE_IMAGE_MARKER, parse_note_image_markers


_ZH_SENTENCE_BREAK_RE = re.compile(r"[。！？]\s*(?=\S)")
_ASCII_SENTENCE_BREAK_RE = re.compile(r"[.!?][ \t]+(?=\S)")
_ASCII_TITLE_ABBREVIATIONS = frozenset(
    {"dr", "mr", "mrs", "ms", "prof", "st", "jr", "sr", "vs", "no", "fig", "vol", "ch", "pt", "eg", "ie", "etc"}
)
_MIN_ZH_SENTENCE_TAIL_CHARS = 20
_MIN_ZH_SINGLE_SENTENCE_CHARS = 18
_MIN_ASCII_SENTENCE_PREFIX_CHARS = 4
_MIN_ASCII_SENTENCE_TAIL_CHARS = 30
_MIN_GLUED_QUOTE_TAIL_CHARS = 4


def _normalize_newlines(content: str) -> str:
    return content.replace("\r\n", "\n").replace("\r", "\n")


def _find_closing_backticks(text: str, start: int, count: int, *, fenced: bool) -> int:
    """按 CommonMark 规则查找匹配的闭合反引号串，返回闭合串之后的位置；未找到返回 -1。"""
    n = len(text)
    i = start
    while i < n:
        if text[i] == "`":
            run_end = i
            while run_end < n and text[run_end] == "`":
                run_end += 1
            run_len = run_end - i
            if (fenced and run_len >= count) or (not fenced and run_len == count):
                return run_end
            i = run_end
            continue
        i += 1
    return -1


def _find_closing_math(text: str, start: int, *, double: bool) -> int:
    """查找 `$...$` 或 `$$...$$` 闭合位置（返回闭合分隔符之后的位置）；未找到返回 -1。"""
    n = len(text)
    if double:
        i = start
        while i + 1 < n:
            if text[i] == "\\" and i + 1 < n:
                i += 2
                continue
            if text[i] == "$" and text[i + 1] == "$":
                return i + 2
            i += 1
        return -1
    # 行内数学 `$...$`：开 `$` 后不能紧跟空白，闭 `$` 前不能紧跟空白，且不跨换行。
    if start >= n or text[start] in " \t\n":
        return -1
    i = start
    while i < n:
        ch = text[i]
        if ch == "\n":
            return -1
        if ch == "\\" and i + 1 < n:
            i += 2
            continue
        if ch == "$":
            if i > start and text[i - 1] not in " \t":
                return i + 1
            return -1
        i += 1
    return -1


def _find_closing_link_dest(text: str, open_paren: int) -> int:
    """从 `](` 中的 `(` 开始匹配闭合 `)`（不跨换行），返回 `)` 之后的位置；未找到返回 -1。"""
    n = len(text)
    depth = 1
    i = open_paren + 1
    while i < n:
        ch = text[i]
        if ch == "\n":
            return -1
        if ch == "\\" and i + 1 < n:
            i += 2
            continue
        if ch == "(":
            depth += 1
        elif ch == ")":
            depth -= 1
            if depth == 0:
                return i + 1
        i += 1
    return -1


def _find_inline_link_end(text: str, open_bracket: int) -> int:
    """从 `[` 开始识别完整行内链接 `[label](destination)`（不跨换行，严格线性）。

    遇到换行或未转义的嵌套 `[` 立即终止，确保大量未闭合 `[` 也不会触发二次扫描；
    跳过 `[[IMG:...]]` 图片标记。匹配成功返回闭合 `)` 之后的位置，否则返回 -1。
    """
    n = len(text)
    if open_bracket + 1 < n and text[open_bracket + 1] == "[":
        return -1
    i = open_bracket + 1
    while i < n:
        ch = text[i]
        if ch == "\n" or ch == "[":
            return -1
        if ch == "\\" and i + 1 < n:
            i += 2
            continue
        if ch == "`":
            run_end = i
            while run_end < n and text[run_end] == "`":
                run_end += 1
            close_end = _find_closing_backticks(text, run_end, run_end - i, fenced=False)
            if close_end != -1 and "\n" not in text[run_end:close_end]:
                i = close_end
                continue
            i = run_end
            continue
        if ch == "]":
            if i + 1 < n and text[i + 1] == "(":
                return _find_closing_link_dest(text, i + 1)
            return -1
        i += 1
    return -1


def _iter_markdown_spans(text: str):
    """线性单遍扫描 Markdown，产出 `(is_protected, start, end)`。

    保护区间包含：反斜杠转义、多反引号/围栏代码块、`$...$`/`$$...$$` 数学公式、
    完整 `[label](...)` 链接及残缺 `](...)` 链接目标。
    """
    n = len(text)
    plain_start = 0
    i = 0
    while i < n:
        ch = text[i]
        if ch == "\\" and i + 1 < n:
            if i > plain_start:
                yield False, plain_start, i
            yield True, i, i + 2
            i += 2
            plain_start = i
            continue
        if ch == "`":
            run_end = i
            while run_end < n and text[run_end] == "`":
                run_end += 1
            run_len = run_end - i
            close_end = _find_closing_backticks(text, run_end, run_len, fenced=run_len >= 3)
            if close_end != -1:
                if i > plain_start:
                    yield False, plain_start, i
                yield True, i, close_end
                i = close_end
                plain_start = i
                continue
            i = run_end
            continue
        if ch == "$":
            is_double = i + 1 < n and text[i + 1] == "$"
            close_end = _find_closing_math(text, i + (2 if is_double else 1), double=is_double)
            if close_end != -1:
                if i > plain_start:
                    yield False, plain_start, i
                yield True, i, close_end
                i = close_end
                plain_start = i
                continue
            i += 2 if is_double else 1
            continue
        if ch == "[":
            close_end = _find_inline_link_end(text, i)
            if close_end != -1:
                if i > plain_start:
                    yield False, plain_start, i
                yield True, i, close_end
                i = close_end
                plain_start = i
                continue
            i += 1
            continue
        if ch == "]" and i + 1 < n and text[i + 1] == "(":
            close_end = _find_closing_link_dest(text, i + 1)
            if close_end != -1:
                if i > plain_start:
                    yield False, plain_start, i
                yield True, i, close_end
                i = close_end
                plain_start = i
                continue
            i += 2
            continue
        i += 1
    if plain_start < n:
        yield False, plain_start, n


def _is_single_char_identifier_hash(text: str, hash_start: int) -> bool:
    """排除形如 `C## `、`F## ` 的单字母编程语言标识符误判为二级标题。"""
    if hash_start < 1:
        return False
    prev = text[hash_start - 1]
    if not (prev.isascii() and prev.isalpha()):
        return False
    return hash_start == 1 or not text[hash_start - 2].isalnum()


def _find_embedded_subheadings(text: str, *, allow_at_start: bool = False) -> list[tuple[int, int]]:
    """线性扫描非保护区间的 `##..###### ` 小节标题，返回 `[(hash_start, content_start), ...]`。"""
    matches: list[tuple[int, int]] = []
    n = len(text)
    for is_protected, start, end in _iter_markdown_spans(text):
        if is_protected:
            continue
        i = start
        while i < end:
            if text[i] != "#":
                i += 1
                continue
            hash_end = i
            while hash_end < end and text[hash_end] == "#":
                hash_end += 1
            hash_len = hash_end - i
            if 2 <= hash_len <= 6 and hash_end < end and text[hash_end] in " \t":
                ws_end = hash_end
                while ws_end < end and text[ws_end] in " \t":
                    ws_end += 1
                if (
                    ws_end < n
                    and text[ws_end] != "\n"
                    and (allow_at_start or i > 0)
                    and not _is_single_char_identifier_hash(text, i)
                ):
                    matches.append((i, ws_end))
                i = ws_end
                continue
            i = hash_end
    return matches


def _build_non_ws_prefix(text: str) -> list[int]:
    """线性预计算非空白字符前缀计数数组，使任意前缀/后缀非空白长度查询为 O(1)。"""
    prefix = [0] * (len(text) + 1)
    acc = 0
    for idx, ch in enumerate(text):
        if not ch.isspace():
            acc += 1
        prefix[idx + 1] = acc
    return prefix


def _has_glued_list_or_quote(after_h1: str, non_ws_prefix: list[int]) -> bool:
    """检测 H1 标题后紧跟的粘连引用块（`> ...`）或多条无序列表（`- ... - ...`），严格 O(n)。"""
    total_non_ws = non_ws_prefix[-1]
    bullet_hits = 0
    for is_protected, start, end in _iter_markdown_spans(after_h1):
        if is_protected:
            continue
        i = start
        while i < end:
            ch = after_h1[i]
            if ch == ">" and i + 2 < end and after_h1[i + 1] in " \t" and after_h1[i + 2] not in " \t\n":
                prefix_non_ws = non_ws_prefix[i]
                tail_non_ws = total_non_ws - non_ws_prefix[i + 2]
                if prefix_non_ws >= 2 and tail_non_ws >= _MIN_GLUED_QUOTE_TAIL_CHARS:
                    return True
            elif ch == "-" and i + 2 < end and after_h1[i + 1] in " \t" and after_h1[i + 2] not in " \t\n":
                if non_ws_prefix[i] >= 2:
                    bullet_hits += 1
                    if bullet_hits >= 2:
                        return True
            i += 1
    return False


_ASCII_TOKEN_DELIMITERS = frozenset(":/-([\"'（【")


def _is_ascii_abbreviation_or_ordinal_at(text: str, dot_pos: int) -> bool:
    """从句点位置向前扫描单个词元（O(词长)），判断是否为序号或英文头衔缩写。"""
    end = dot_pos
    while end > 0 and text[end - 1].isspace():
        end -= 1
    if end == 0:
        return True
    start = end
    while start > 0 and not text[start - 1].isspace() and text[start - 1] not in _ASCII_TOKEN_DELIMITERS:
        start -= 1
    token = text[start:end]
    if not token:
        return True
    if token.isdigit() or re.fullmatch(r"v\d+(?:\.\d+)*", token, re.IGNORECASE):
        return True
    return token.lower() in _ASCII_TITLE_ABBREVIATIONS


def _has_glued_sentence_body(after_h1: str) -> bool:
    """检测 H1 标题后粘连的真实正文句子（严格 O(n)，不依赖纯长度阈值）。"""
    non_ws_prefix = _build_non_ws_prefix(after_h1)
    if _has_glued_list_or_quote(after_h1, non_ws_prefix):
        return True
    total_non_ws = non_ws_prefix[-1]
    for is_protected, start, end in _iter_markdown_spans(after_h1):
        if is_protected:
            continue
        segment = after_h1[start:end]
        for match in _ZH_SENTENCE_BREAK_RE.finditer(segment):
            prefix_len = start + match.start()
            tail_non_ws = total_non_ws - non_ws_prefix[start + match.end()]
            if prefix_len >= 4 and tail_non_ws >= _MIN_ZH_SENTENCE_TAIL_CHARS:
                return True
        if total_non_ws >= _MIN_ZH_SINGLE_SENTENCE_CHARS and re.search(r"[，；].*[。！？]$", segment.rstrip()):
            return True
        for match in _ASCII_SENTENCE_BREAK_RE.finditer(segment):
            dot_pos = start + match.start()
            tail_non_ws = total_non_ws - non_ws_prefix[start + match.end()]
            if (
                non_ws_prefix[dot_pos] >= _MIN_ASCII_SENTENCE_PREFIX_CHARS
                and tail_non_ws >= _MIN_ASCII_SENTENCE_TAIL_CHARS
                and not _is_ascii_abbreviation_or_ordinal_at(after_h1, dot_pos)
            ):
                return True
    return False


def _single_h1_line_has_glued_body(after_h1: str) -> bool:
    if not after_h1.strip():
        return False
    return bool(_find_embedded_subheadings(after_h1, allow_at_start=True)) or _has_glued_sentence_body(after_h1)


def is_collapsed_single_line_markdown(content: str) -> bool:
    """判断文本是否因丢失换行符导致标题、章节或正文粘连成一行（含首行部分粘连）。"""
    stripped = _normalize_newlines(content).strip()
    if not stripped:
        return False
    if "\n" in stripped:
        first_line, _, _ = stripped.partition("\n")
        heading = first_line.strip()
        if heading.startswith("# "):
            return bool(_find_embedded_subheadings(heading[2:], allow_at_start=True))
        return False
    if stripped.startswith("# "):
        return _single_h1_line_has_glued_body(stripped[2:].strip())
    return bool(_find_embedded_subheadings(stripped, allow_at_start=False))


def is_heading_only_markdown(content: str) -> bool:
    """判断文本是否仅包含一级标题行而没有任何正文。"""
    stripped = _normalize_newlines(content).strip()
    if not stripped:
        return False
    first_line, _, rest = stripped.partition("\n")
    heading = first_line.strip()
    if not heading.startswith("# ") or rest.strip():
        return False
    after_h1 = heading[2:].strip()
    if not after_h1:
        return True
    return not _single_h1_line_has_glued_body(after_h1)


def _repair_single_line_blocks(line: str) -> str:
    """在线性时间内为单行 Markdown 按安全边界恢复小节标题与图片标记换行。"""
    subheadings = _find_embedded_subheadings(line, allow_at_start=False)
    subheading_by_pos = {hash_start: content_start for hash_start, content_start in subheadings}
    out: list[tuple[bool, str]] = []
    for is_protected, start, end in _iter_markdown_spans(line):
        if is_protected:
            out.append((True, line[start:end]))
            continue
        segment_markers = [
            (start + m.start(), start + m.end())
            for m in NOTE_IMAGE_MARKER.finditer(line[start:end])
        ]
        marker_by_pos = {m_start: m_end for m_start, m_end in segment_markers}
        cursor = start
        i = start
        while i < end:
            if i in subheading_by_pos:
                chunk = line[cursor:i]
                if chunk:
                    out.append((False, chunk))
                _rstrip_horizontal_ws(out)
                content_start = subheading_by_pos[i]
                out.append((False, "\n\n"))
                out.append((False, line[i:content_start]))
                cursor = content_start
                i = content_start
                continue
            if i in marker_by_pos:
                chunk = line[cursor:i]
                if chunk:
                    out.append((False, chunk))
                _rstrip_horizontal_ws(out)
                m_end = marker_by_pos[i]
                out.append((False, "\n\n"))
                out.append((False, line[i:m_end]))
                out.append((False, "\n\n"))
                while m_end < end and line[m_end] in " \t":
                    m_end += 1
                cursor = m_end
                i = m_end
                continue
            i += 1
        if cursor < end:
            out.append((False, line[cursor:end]))
    joined = "".join(text for _, text in out)
    return re.sub(r"\n{3,}", "\n\n", joined).strip()


def _rstrip_horizontal_ws(parts: list[tuple[bool, str]]) -> None:
    """只修剪尾部普通文本的水平空白，绝不修改任何保护区间（代码/公式/链接/转义）。"""
    while parts:
        is_protected, chunk = parts[-1]
        if is_protected:
            return
        stripped = chunk.rstrip(" \t")
        if stripped:
            parts[-1] = (False, stripped)
            return
        parts.pop()


def repair_collapsed_markdown(content: str) -> str:
    """在缺失换行的 Markdown 中按安全边界线性恢复块级换行（含首行 H1 部分粘连）。"""
    normalized = _normalize_newlines(content)
    stripped = normalized.strip()
    if not stripped:
        return normalized
    if "\n" not in stripped:
        return _repair_single_line_blocks(stripped)
    first_line, _, rest = stripped.partition("\n")
    if first_line.strip().startswith("# ") and _find_embedded_subheadings(first_line.strip()[2:], allow_at_start=True):
        repaired_first = _repair_single_line_blocks(first_line.strip())
        return f"{repaired_first}\n{rest}".strip()
    return normalized


def split_note_title(content: str, *, fallback: str) -> tuple[str, str]:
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
        after_h1 = heading[2:].strip()
        body = rest.lstrip("\n")
        if body.strip():
            # 多行文档但首行 H1 粘连了整段正文句子时，不把正文塞进标题。
            if _has_glued_sentence_body(after_h1):
                return fallback, f"{after_h1}\n\n{body}"
            title = after_h1.strip("#").strip()
            if title:
                return title, body
            return fallback, body
        if _single_h1_line_has_glued_body(after_h1):
            return fallback, after_h1
        raise ValueError("AI 概括正文不能为空，不能仅包含标题行。")
    return fallback, normalized


# 保持历史私有名称兼容，避免破坏既有内部调用方与单测导入。
_split_note_title = split_note_title


def constrain_ai_note_image_markers(
    content: str,
    *,
    duration_seconds: float | None,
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
        if duration_seconds is not None and marker.seconds > duration_seconds:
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
