from __future__ import annotations

import unittest

from backend.video_summary.library.usecases.ai_notes import (
    _split_note_title,
    constrain_ai_note_image_markers,
    is_collapsed_single_line_markdown,
    is_heading_only_markdown,
    repair_collapsed_markdown,
)


class AiNoteMarkerConstraintTests(unittest.TestCase):
    def test_split_note_title_extracts_heading_and_body(self) -> None:
        title, body = _split_note_title("# 标题\n\n第一段正文", fallback="默认标题")
        self.assertEqual(title, "标题")
        self.assertEqual(body, "第一段正文")

    def test_split_note_title_rejects_heading_only_or_blank_content(self) -> None:
        with self.assertRaisesRegex(ValueError, "正文不能为空"):
            _split_note_title("# DeepSeek V4.1 发布解读", fallback="默认标题")
        with self.assertRaisesRegex(ValueError, "正文不能为空"):
            _split_note_title("# DeepSeek V4.1 发布解读\n\n   ", fallback="默认标题")
        with self.assertRaisesRegex(ValueError, "正文不能为空"):
            _split_note_title("   \n", fallback="默认标题")
        with self.assertRaisesRegex(ValueError, "正文不能为空"):
            _split_note_title("# Title ##", fallback="默认标题")
        with self.assertRaisesRegex(ValueError, "正文不能为空"):
            _split_note_title("# Title `## not a heading`", fallback="默认标题")
        with self.assertRaisesRegex(ValueError, "正文不能为空"):
            _split_note_title("# Dr. Smith Explains Quantum Computing", fallback="默认标题")
        with self.assertRaisesRegex(ValueError, "正文不能为空"):
            _split_note_title("# 1. Introduction to Distributed Systems and Consensus", fallback="默认标题")

    def test_split_note_title_recovers_collapsed_single_line_markdown_with_subheadings(self) -> None:
        raw = "# Grape 接入 Agent 的三条路## 1. 三条接入路线与能力边界视频开头给出三条路线[[IMG:00:15]]## 2. 落地建议总结如下。"
        self.assertTrue(is_collapsed_single_line_markdown(raw))
        self.assertFalse(is_heading_only_markdown(raw))
        title, body = _split_note_title(raw, fallback="默认标题")
        self.assertEqual(title, "Grape 接入 Agent 的三条路")
        self.assertEqual(
            body,
            "## 1. 三条接入路线与能力边界视频开头给出三条路线\n\n[[IMG:00:15]]\n\n## 2. 落地建议总结如下。",
        )

    def test_split_note_title_recovers_collapsed_single_line_body_without_subheadings(self) -> None:
        raw = "# Grape 接入 Agent 总结。视频开头给出了三条主要接入路线，分别是原生插件、MCP 协议和 CLI 封装，接着对比了权限边界与落地成本。"
        self.assertTrue(is_collapsed_single_line_markdown(raw))
        title, body = _split_note_title(raw, fallback="默认标题")
        self.assertEqual(title, "默认标题")
        self.assertTrue(body.startswith("Grape 接入 Agent 总结。"))

    def test_repair_collapsed_markdown_leaves_multiline_and_inline_code_intact(self) -> None:
        multiline = "# 标题\n\n正文含 `## code` 与内容"
        self.assertEqual(repair_collapsed_markdown(multiline), multiline)
        single_line = "# 标题## 1. 章节含 `## code` 示例## 2. 结论"
        self.assertEqual(
            repair_collapsed_markdown(single_line),
            "# 标题\n\n## 1. 章节含 `## code` 示例\n\n## 2. 结论",
        )

    def test_allows_ai_image_markers_without_a_summary(self) -> None:
        content = constrain_ai_note_image_markers(
            "正文\n\n[[IMG:00:05]]",
            duration_seconds=10,
            enabled=True,
            max_images=1,
            min_gap_seconds=5,
        )

        self.assertIn("[[IMG:00:05]]", content)

    def test_keeps_out_of_duration_marker_for_the_renderer(self) -> None:
        content = constrain_ai_note_image_markers(
            "正文\n\n[[IMG:00:15]]\n\n[[IMG:00:05]]",
            duration_seconds=10,
            enabled=True,
            max_images=1,
            min_gap_seconds=5,
        )

        self.assertIn("[[IMG:00:15]]", content)
        self.assertIn("[[IMG:00:05]]", content)

    def test_generate_video_ai_summary_rejects_empty_body_after_marker_strip(self) -> None:
        from backend.video_summary.library.models import (
            GeneratedVideoAiNoteDTO,
            TranscriptSegmentDTO,
            VideoTranscriptDTO,
        )
        from backend.video_summary.library.usecases.ai_summary import GenerateVideoAiSummary

        saved: list[dict] = []

        class _FakeWorkspace:
            def get_video_source(self, _s: str, _v: str):
                return None

            def get_video_transcript(self, s: str, v: str):
                return VideoTranscriptDTO(
                    series_id=s,
                    video_id=v,
                    title="测试视频",
                    duration_seconds=30.0,
                    segments=[TranscriptSegmentDTO(0.0, 5.0, "你好世界")],
                )

            def save_video_ai_summary(self, series_id: str, video_id: str, *, title: str, content: str, citations=None):
                saved.append({"series_id": series_id, "video_id": video_id, "title": title, "content": content})
                return None

        class _FakeGenerator:
            def run_ai_summary(self, **_kwargs):
                return GeneratedVideoAiNoteDTO(
                    content="# 标题\n\n[[IMG:00:05]]",
                    note_visual_mode="off",
                    note_max_images=0,
                    note_image_min_gap_seconds=5.0,
                    visual_evidence=(),
                    citations=(),
                )

        usecase = GenerateVideoAiSummary(_FakeWorkspace(), _FakeGenerator(), multimodal_enabled=False)
        with self.assertRaisesRegex(ValueError, "正文不能为空"):
            usecase.run("s1", "v1")
        self.assertEqual(saved, [])

    def test_sql_workspace_save_video_ai_summary_rejects_blank_title_or_content(self) -> None:
        from backend.video_summary.infrastructure.persistence.sql_video_workspace import SqlVideoWorkspace

        workspace = object.__new__(SqlVideoWorkspace)
        with self.assertRaisesRegex(ValueError, "不能为空"):
            workspace.save_video_ai_summary("s1", "v1", title="标题", content="   ")
        with self.assertRaisesRegex(ValueError, "不能为空"):
            workspace.save_video_ai_summary("s1", "v1", title="   ", content="正文")


if __name__ == "__main__":
    unittest.main()
