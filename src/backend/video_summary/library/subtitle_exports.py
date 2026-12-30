"""将工作区转写渲染为浏览器原生字幕轨道。"""

from __future__ import annotations

from datetime import timedelta
from html import escape
import math
import re

import srt

from backend.video_summary.library.models import TranscriptSegmentDTO

_CUE_BREAK_PATTERN = re.compile(r"[^,，、;；。！？!?]+[,，、;；。！？!?]*")
_MAX_CUE_CHARACTERS = 28


def render_webvtt(segments: list[TranscriptSegmentDTO]) -> str:
    """将带时间轴的转写分段转换为 UTF-8 WebVTT 文本。"""
    cues = ["WEBVTT"]
    for segment in segments:
        window = _valid_time_window(segment, require_positive_duration=False)
        if window is None:
            continue
        if not isinstance(segment.text, str) or not segment.text.strip():
            continue
        start_seconds, end_seconds = window
        visual_cues = _split_visual_cues(segment.text)
        if not visual_cues:
            continue
        total_characters = sum(len(cue) for cue in visual_cues)
        elapsed = start_seconds
        duration = end_seconds - start_seconds
        for index, cue_text in enumerate(visual_cues):
            cue_end = (
                end_seconds
                if index == len(visual_cues) - 1
                else elapsed + duration * len(cue_text) / total_characters
            )
            cues.extend(
                [
                    "",
                    f"{_format_timestamp(elapsed)} --> {_format_timestamp(cue_end)}",
                    _escape_cue_text(cue_text),
                ]
            )
            elapsed = cue_end
    return "\n".join(cues) + "\n"


def render_srt(segments: list[TranscriptSegmentDTO]) -> str:
    """将工作区标准转写渲染为 UTF-8 SRT。"""
    subtitles: list[srt.Subtitle] = []
    for segment in segments:
        window = _valid_time_window(segment, require_positive_duration=True)
        if window is None:
            continue
        content = _sanitize_srt_text(segment.text)
        if not content:
            continue
        start_seconds, end_seconds = window
        subtitles.append(
            srt.Subtitle(
                index=len(subtitles) + 1,
                start=timedelta(seconds=start_seconds),
                end=timedelta(seconds=end_seconds),
                content=content,
            )
        )
    if not subtitles:
        raise ValueError("转写中没有可导出的字幕片段。")
    return srt.compose(subtitles)


def _valid_time_window(
    segment: TranscriptSegmentDTO,
    *,
    require_positive_duration: bool,
) -> tuple[float, float] | None:
    """校验并规范化字幕片段时间窗；忽略 bool、非有限值、倒置或无效区间。"""
    raw_start = segment.start_seconds
    raw_end = segment.end_seconds
    if (
        isinstance(raw_start, bool)
        or isinstance(raw_end, bool)
        or not isinstance(raw_start, (int, float))
        or not isinstance(raw_end, (int, float))
    ):
        return None
    start = float(raw_start)
    end = float(raw_end)
    if not (math.isfinite(start) and math.isfinite(end)):
        return None
    if end < start:
        return None
    start = max(0.0, start)
    if end < start:
        return None
    if require_positive_duration and end <= start:
        return None
    return start, end


def _sanitize_srt_text(text: object) -> str:
    """折叠正文中的空行（`\\n\\n`），防止单个 SRT 字幕块被意外截断。"""
    if not isinstance(text, str):
        return ""
    normalized = text.replace("\r\n", "\n").replace("\r", "\n")
    lines = [line.strip() for line in normalized.split("\n") if line.strip()]
    return "\n".join(lines)


def _split_visual_cues(text: str) -> list[str]:
    """按自然停顿切分过长转写，避免单个 cue 覆盖整个画面。"""
    normalized = " ".join(text.replace("\r\n", "\n").replace("\r", "\n").split())
    if not normalized:
        raise ValueError("字幕文本不能为空。")

    phrases = _CUE_BREAK_PATTERN.findall(normalized) or [normalized]
    cues: list[str] = []
    current = ""
    for phrase in phrases:
        for part in _split_long_phrase(phrase):
            if current and len(current) + len(part) > _MAX_CUE_CHARACTERS:
                cues.append(current)
                current = part
            else:
                current += part
    if current:
        cues.append(current)
    return cues


def _split_long_phrase(phrase: str) -> list[str]:
    if len(phrase) <= _MAX_CUE_CHARACTERS:
        return [phrase]
    return [phrase[index:index + _MAX_CUE_CHARACTERS] for index in range(0, len(phrase), _MAX_CUE_CHARACTERS)]


def _format_timestamp(seconds: float) -> str:
    if isinstance(seconds, bool) or not isinstance(seconds, (int, float)) or not math.isfinite(seconds) or seconds < 0:
        raise ValueError("字幕时间必须是非负有限数字。")
    total_milliseconds = round(seconds * 1000)
    hours, remainder = divmod(total_milliseconds, 3_600_000)
    minutes, remainder = divmod(remainder, 60_000)
    whole_seconds, milliseconds = divmod(remainder, 1000)
    return f"{hours:02d}:{minutes:02d}:{whole_seconds:02d}.{milliseconds:03d}"


def _escape_cue_text(text: str) -> str:
    if not isinstance(text, str) or not text.strip():
        raise ValueError("字幕文本不能为空。")
    return "\n".join(escape(line, quote=False) for line in text.replace("\r\n", "\n").replace("\r", "\n").split("\n"))
