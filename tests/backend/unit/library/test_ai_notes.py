from __future__ import annotations

import unittest

from backend.video_summary.library.usecases.ai_notes import _split_note_title, constrain_ai_note_image_markers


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
