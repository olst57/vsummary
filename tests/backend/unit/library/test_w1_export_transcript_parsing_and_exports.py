"""Wave 1 (w1-export) regression tests for transcript parsing, exports, and chapter attachment."""

from __future__ import annotations

import math
from pathlib import Path
from types import SimpleNamespace

from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient
import pytest

from backend.api.dependencies import get_workspace_services
from backend.api.routes.video_exports import export_video_subtitles_srt, router as video_exports_router
from backend.video_summary.generation.prompts.summary import format_timestamp
from backend.video_summary.infrastructure.persistence.sql_video_workspace_helpers import (
    _attach_chapter_transcript,
)
from backend.video_summary.infrastructure.subtitle_transcripts import (
    ManualSrtTranscriptProvider,
    _validate_srt_cue_content,
    decode_srt_bytes,
    parse_srt_transcript,
)
from backend.video_summary.library.markdown_exports import (
    parse_transcript_markdown,
    render_mixed_overview_markdown,
    render_transcript_markdown,
)
from backend.video_summary.library.models import (
    LibrarySeriesDTO,
    LibraryVideoCardDTO,
    TranscriptSegmentDTO,
    VideoLibraryDTO,
    VideoTranscriptDTO,
)
from backend.video_summary.library.subtitle_exports import render_srt, render_webvtt


# ---------------------------------------------------------------------------
# H3 / M4: SRT parsing, encoding fallback, stable sorting, tag stripping
# ---------------------------------------------------------------------------


class TestSrtTranscriptParsing:
    def test_converts_srt_parse_error_to_chinese_value_error(self) -> None:
        malformed = "not a valid srt file at all\njust plain text"
        with pytest.raises(ValueError, match="SRT 字幕格式无效"):
            parse_srt_transcript(malformed)

    def test_rejects_corrupted_timestamp_line_between_blocks(self) -> None:
        corrupted = (
            "1\n"
            "00:00:00,000 --> 00:00:02,000\n"
            "正常第一句\n\n"
            "2\n"
            "00:00:02,000 --> INVALID\n"
            "损坏第二句\n"
        )
        with pytest.raises(ValueError, match="SRT 字幕"):
            parse_srt_transcript(corrupted)

    def test_rejects_swallowed_stray_arrow_line_inside_cue_text(self) -> None:
        swallowed = (
            "1\n"
            "00:00:00,000 --> 00:00:02,000\n"
            "第一句\n"
            "00:00:02,000 --> 00:00:04,000\n"
            "被吞入正文的下一句\n"
        )
        with pytest.raises(ValueError, match="损坏的时间轴"):
            parse_srt_transcript(swallowed)

    def test_rejects_swallowed_index_and_broken_timestamp_line_inside_cue_text(self) -> None:
        corrupted = (
            "1\n"
            "00:00:00,000 --> 00:00:02,000\n"
            "第一句\n"
            "2 \n"
            "00:00:02,000 -> 00:00:04,000\n"
            "缺少双横线的损坏时间轴\n"
        )
        with pytest.raises(ValueError, match="SRT 字幕"):
            parse_srt_transcript(corrupted)
        with pytest.raises(ValueError, match="损坏的时间轴"):
            _validate_srt_cue_content("第一句\n2\n00:00:02,000 -> 00:00:04,000\n第二句")

    def test_decodes_utf8_bom_and_gbk_bytes_and_files(self, tmp_path: Path) -> None:
        srt_text = (
            "1\n"
            "00:00:00,000 --> 00:00:02,500\n"
            "中文字幕测试\n"
        )
        utf8_bom_bytes = srt_text.encode("utf-8-sig")
        gbk_bytes = srt_text.encode("gbk")

        assert decode_srt_bytes(utf8_bom_bytes) == srt_text
        assert decode_srt_bytes(gbk_bytes) == srt_text

        t_bom = parse_srt_transcript(utf8_bom_bytes)
        t_gbk = parse_srt_transcript(gbk_bytes)
        assert t_bom.segments[0].text == "中文字幕测试"
        assert t_gbk.segments[0].text == "中文字幕测试"

        # ManualSrtTranscriptProvider supports GBK and UTF-8 BOM files
        gbk_dir = tmp_path / "gbk"
        gbk_dir.mkdir()
        (gbk_dir / "transcript.manual.srt").write_bytes(gbk_bytes)
        loaded_gbk = ManualSrtTranscriptProvider().load(gbk_dir)
        assert loaded_gbk is not None
        assert loaded_gbk.transcript.segments[0].text == "中文字幕测试"

        bom_dir = tmp_path / "bom"
        bom_dir.mkdir()
        (bom_dir / "transcript.manual.srt").write_bytes(utf8_bom_bytes)
        loaded_bom = ManualSrtTranscriptProvider().load(bom_dir)
        assert loaded_bom is not None
        assert loaded_bom.transcript.segments[0].text == "中文字幕测试"

    def test_sorts_out_of_order_and_bilingual_cues_stably(self) -> None:
        out_of_order = (
            "1\n"
            "00:00:05,000 --> 00:00:07,000\n"
            "第三段\n\n"
            "2\n"
            "00:00:01,000 --> 00:00:03,000\n"
            "English Line\n\n"
            "3\n"
            "00:00:01,000 --> 00:00:03,000\n"
            "中文对照行\n\n"
            "4\n"
            "00:00:01,000 --> 00:00:02,000\n"
            "更短的同起点段\n"
        )
        transcript = parse_srt_transcript(out_of_order)
        assert [seg.text for seg in transcript.segments] == [
            "更短的同起点段",
            "English Line",
            "中文对照行",
            "第三段",
        ]

    def test_strips_ass_and_html_subtitle_tags_while_preserving_math_expressions(self) -> None:
        tagged_srt = (
            "1\n"
            "00:00:00,000 --> 00:00:03,000\n"
            "{\\an8}{\\pos(100,200)}{\\i1}<b>重点</b>与<i>斜体</i><u>下划线</u><s>删除线</s>\n\n"
            "2\n"
            "00:00:03,000 --> 00:00:06,000\n"
            '<font color="#ffcc00" size="16">第一行</font><br /><c.yellow>第二行</c>\n\n'
            "3\n"
            "00:00:06,000 --> 00:00:09,000\n"
            "当 a < b 且 x > 0 时，保留 {x} 与 vector<int> 以及 i <j 和 j> 0\n\n"
            "4\n"
            "00:00:09,000 --> 00:00:10,000\n"
            "{\\an8}<i>   </i>\n"
        )
        transcript = parse_srt_transcript(tagged_srt)
        assert len(transcript.segments) == 3
        assert transcript.segments[0].text == "重点与斜体下划线删除线"
        assert transcript.segments[1].text == "第一行\n第二行"
        assert transcript.segments[2].text == "当 a < b 且 x > 0 时，保留 {x} 与 vector<int> 以及 i <j 和 j> 0"


# ---------------------------------------------------------------------------
# H2: format_timestamp(include_ms), render/parse_transcript_markdown, SRT 404
# ---------------------------------------------------------------------------


class TestTimestampsAndTranscriptMarkdown:
    def test_format_timestamp_default_and_include_ms(self) -> None:
        assert format_timestamp(65.7) == "01:05"
        assert format_timestamp(65.7, include_ms=False) == "01:05"
        assert format_timestamp(65.7, include_ms=True) == "01:05.700"
        assert format_timestamp(0.005, include_ms=True) == "00:00.005"
        assert format_timestamp(-3.5, include_ms=True) == "00:00.000"
        assert format_timestamp(59.9999, include_ms=True) == "01:00.000"
        assert format_timestamp(3661.25, include_ms=True) == "01:01:01.250"
        assert format_timestamp(100 * 3600 + 5.0, include_ms=True) == "100:00:05.000"
        assert format_timestamp(100 * 3600 + 5.0, include_ms=False) == "100:00:05"

    def test_render_and_parse_transcript_markdown_roundtrip_with_ms_and_headings_in_body(self) -> None:
        payload = {
            "title": "第一讲\n副标题",
            "language": "zh",
            "duration_seconds": 360010.0,
            "segments": [
                {
                    "start_seconds": 0.125,
                    "end_seconds": 3.5,
                    "text": "开场内容\n### 这是正文里的三级标题\n继续正文",
                },
                {
                    "start_seconds": 360005.005,
                    "end_seconds": 360009.25,
                    "text": "超长视频片段",
                },
            ],
        }
        rendered = render_transcript_markdown(payload, include_ms=True)
        assert rendered.startswith("# 第一讲 副标题 转写稿\n")
        assert "### 00:00.125 - 00:03.500\n" in rendered
        assert "### 100:00:05.005 - 100:00:09.250\n" in rendered

        parsed = parse_transcript_markdown(rendered)
        assert len(parsed) == 2
        assert parsed[0]["start_seconds"] == pytest.approx(0.125)
        assert parsed[0]["end_seconds"] == pytest.approx(3.5)
        assert parsed[0]["text"] == "开场内容\n### 这是正文里的三级标题\n继续正文"
        assert parsed[1]["start_seconds"] == pytest.approx(360005.005)
        assert parsed[1]["end_seconds"] == pytest.approx(360009.25)
        assert parsed[1]["text"] == "超长视频片段"

    def test_parse_transcript_markdown_supports_fractional_padding_and_2plus_digit_hours(self) -> None:
        markdown = (
            "# Demo 转写稿\n\n"
            "## 原文转写\n\n"
            "### 00:01.5 - 00:02.25\n"
            "一位与两位小数\n\n"
            "### 00:02.005 - 00:03\n"
            "三位小数与整数\n\n"
            "### 100:00:05.000 - 100:00:06.5\n"
            "百小时时间戳\n"
        )
        parsed = parse_transcript_markdown(markdown)
        assert parsed[0]["start_seconds"] == pytest.approx(1.5)
        assert parsed[0]["end_seconds"] == pytest.approx(2.25)
        assert parsed[1]["start_seconds"] == pytest.approx(2.005)
        assert parsed[1]["end_seconds"] == pytest.approx(3.0)
        assert parsed[2]["start_seconds"] == pytest.approx(360005.0)
        assert parsed[2]["end_seconds"] == pytest.approx(360006.5)

    @pytest.mark.parametrize(
        "bad_header",
        [
            "### 00:99 - 01:40",
            "### 60:00 - 61:00",
            "### 01:60:00 - 01:60:05",
            "### 01:00:60 - 01:01:05",
        ],
    )
    def test_parse_transcript_markdown_rejects_out_of_range_minutes_or_seconds(self, bad_header: str) -> None:
        markdown = f"# Demo 转写稿\n\n## 原文转写\n\n{bad_header}\n非法时间\n"
        with pytest.raises(ValueError, match="超出合法范围"):
            parse_transcript_markdown(markdown)

    def test_parse_transcript_markdown_rejects_empty_segments(self) -> None:
        markdown = "# Demo 转写稿\n\n## 原文转写\n\n"
        with pytest.raises(ValueError, match="至少需要一个有效时间段"):
            parse_transcript_markdown(markdown)

    def test_export_video_subtitles_srt_returns_404_when_all_segments_are_zero_duration(self) -> None:
        video = LibraryVideoCardDTO(
            id="video-1",
            title="第一讲",
            source_name="video-1.mp4",
            processed=True,
            status="ready",
        )
        series = LibrarySeriesDTO(id="series-1", title="系列", videos=[video])
        zero_duration_transcript = VideoTranscriptDTO(
            series_id="series-1",
            video_id="video-1",
            title="第一讲",
            duration_seconds=10.0,
            segments=[
                TranscriptSegmentDTO(start_seconds=2.0, end_seconds=2.0, text="零时长片段"),
            ],
        )
        fake_container = SimpleNamespace(
            list_video_library=SimpleNamespace(run=lambda: VideoLibraryDTO(workspace="ws-1", series=[series])),
            get_video_transcript=SimpleNamespace(run=lambda s_id, v_id: zero_duration_transcript),
        )

        # Direct call check
        with pytest.raises(HTTPException) as exc_info:
            export_video_subtitles_srt("series-1", "video-1", fake_container)
        assert exc_info.value.status_code == 404

        # FastAPI HTTP route check
        app = FastAPI()
        app.include_router(video_exports_router)
        app.dependency_overrides[get_workspace_services] = lambda: fake_container
        client = TestClient(app)
        response = client.get("/api/videos/series-1/video-1/exports/subtitles.srt")
        assert response.status_code == 404


# ---------------------------------------------------------------------------
# M1: _attach_chapter_transcript never drops valid segments or duplicates boundaries
# ---------------------------------------------------------------------------


class TestAttachChapterTranscript:
    def test_attaches_pre_start_boundary_gap_and_trailing_segments_without_drop_or_duplicate(self) -> None:
        summary = {
            "title": "测试视频",
            "chapters": [
                {"id": "ch-1", "title": "第一章", "start_seconds": 5.0, "end_seconds": 10.0},
                {"id": "ch-invalid", "title": "无效章节", "start_seconds": None, "end_seconds": None},
                {"id": "ch-2", "title": "第二章", "start_seconds": 15.0, "end_seconds": 20.0},
                {"id": "ch-3", "title": "第三章", "start_seconds": 20.0, "end_seconds": 30.0},
            ],
        }
        segments = [
            {"start_seconds": 0.0, "end_seconds": 2.0, "text": "pre-start"},
            {"start_seconds": 5.0, "end_seconds": 8.0, "text": "ch1-start"},
            {"start_seconds": 10.0, "end_seconds": 12.0, "text": "gap-at-ch1-end"},
            {"start_seconds": 12.5, "end_seconds": 14.0, "text": "gap-middle"},
            {"start_seconds": 15.0, "end_seconds": 19.0, "text": "ch2-in"},
            {"start_seconds": 20.0, "end_seconds": 24.0, "text": "adjacent-boundary"},
            {"start_seconds": 30.0, "end_seconds": 31.0, "text": "at-last-end"},
            {"start_seconds": 35.0, "end_seconds": 38.0, "text": "after-last-end"},
        ]

        result = _attach_chapter_transcript(summary, segments)
        chapters = result["chapters"]

        assert [s["text"] for s in chapters[0]["transcript_segments"]] == [
            "pre-start",
            "ch1-start",
            "gap-at-ch1-end",
            "gap-middle",
        ]
        assert chapters[1]["transcript_segments"] == []
        assert [s["text"] for s in chapters[2]["transcript_segments"]] == [
            "ch2-in",
        ]
        assert [s["text"] for s in chapters[3]["transcript_segments"]] == [
            "adjacent-boundary",
            "at-last-end",
            "after-last-end",
        ]

        # Verify total count equals input count (zero drops, zero duplicates)
        all_assigned = [s["text"] for ch in chapters for s in ch["transcript_segments"]]
        assert len(all_assigned) == len(segments)
        assert set(all_assigned) == {s["text"] for s in segments}


# ---------------------------------------------------------------------------
# L1: subtitle_exports & markdown_exports edge-case hardening
# ---------------------------------------------------------------------------


class TestSubtitleAndMarkdownHardening:
    def test_render_srt_skips_invalid_timestamps_clamps_negative_start_and_collapses_blank_lines(self) -> None:
        segments = [
            TranscriptSegmentDTO(start_seconds=True, end_seconds=5.0, text="bool start"),  # type: ignore[arg-type]
            TranscriptSegmentDTO(start_seconds=0.0, end_seconds=False, text="bool end"),  # type: ignore[arg-type]
            TranscriptSegmentDTO(start_seconds=math.nan, end_seconds=3.0, text="nan"),
            TranscriptSegmentDTO(start_seconds=0.0, end_seconds=math.inf, text="inf"),
            TranscriptSegmentDTO(start_seconds=5.0, end_seconds=2.0, text="inverted"),
            TranscriptSegmentDTO(start_seconds=-5.0, end_seconds=-1.0, text="both negative"),
            TranscriptSegmentDTO(start_seconds=-1.5, end_seconds=2.5, text="第一行\n\n   \n第二行"),
            TranscriptSegmentDTO(start_seconds=3.0, end_seconds=5.0, text="   \n  "),
        ]
        srt_output = render_srt(segments)
        assert "00:00:00,000 --> 00:00:02,500" in srt_output
        assert "第一行\n第二行" in srt_output
        assert "\n\n   \n" not in srt_output
        # Verify the generated SRT parses cleanly back into a single cue
        reparsed = parse_srt_transcript(srt_output)
        assert len(reparsed.segments) == 1
        assert reparsed.segments[0].start_seconds == pytest.approx(0.0)
        assert reparsed.segments[0].end_seconds == pytest.approx(2.5)
        assert reparsed.segments[0].text == "第一行\n第二行"

    def test_render_webvtt_skips_blank_text_and_invalid_timestamps_without_raising(self) -> None:
        segments = [
            TranscriptSegmentDTO(start_seconds=0.0, end_seconds=2.0, text="   \n\t  "),
            TranscriptSegmentDTO(start_seconds=True, end_seconds=3.0, text="bool"),  # type: ignore[arg-type]
            TranscriptSegmentDTO(start_seconds=math.nan, end_seconds=3.0, text="nan"),
            TranscriptSegmentDTO(start_seconds=5.0, end_seconds=2.0, text="inverted"),
            TranscriptSegmentDTO(start_seconds=-2.0, end_seconds=1.5, text="有效字幕"),
        ]
        vtt = render_webvtt(segments)
        assert vtt.startswith("WEBVTT\n")
        assert vtt.count(" --> ") == 1
        assert "00:00:00.000 --> 00:00:01.500" in vtt
        assert "有效字幕" in vtt

        # All-blank input returns empty valid WebVTT instead of raising ValueError
        empty_vtt = render_webvtt([TranscriptSegmentDTO(start_seconds=0.0, end_seconds=1.0, text="   ")])
        assert empty_vtt == "WEBVTT\n"

    def test_render_mixed_overview_sanitizes_multiline_title_and_escapes_details_tags(self) -> None:
        summary_payload = {
            "title": "混合总览\n换行标题",
            "core_problem": "核心问题",
            "key_takeaways": ["要点一"],
            "chapters": [
                {
                    "title": "章节一\n副标题",
                    "start_seconds": 0.0,
                    "end_seconds": 10.0,
                    "summary": "小结",
                    "key_points": ["关键点"],
                }
            ],
        }
        transcript_payload = {
            "segments": [
                {
                    "start_seconds": 1.0,
                    "end_seconds": 4.0,
                    "text": "第一行\n</details>\n<DETAILS open>\n第二行",
                }
            ]
        }
        markdown = render_mixed_overview_markdown(summary_payload, transcript_payload)
        assert markdown.startswith("# 混合总览 换行标题\n")
        assert "#### 章节一 副标题\n" in markdown
        # Only one real opening <details> and one real closing </details>
        assert markdown.count("<details>") == 1
        assert markdown.count("</details>") == 1
        assert "- 00:01 - 00:04 第一行 &lt;/details&gt; &lt;DETAILS open&gt; 第二行\n" in markdown

    @pytest.mark.parametrize("bad_number", [True, False, math.nan, math.inf, -math.inf])
    def test_markdown_exports_reject_bool_and_non_finite_numbers(self, bad_number: object) -> None:
        with pytest.raises(ValueError, match="必须是数字"):
            render_transcript_markdown(
                {
                    "title": "第一讲",
                    "segments": [{"start_seconds": bad_number, "end_seconds": 1.0, "text": "内容"}],
                }
            )
