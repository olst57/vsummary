import asyncio
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock

from backend.video_summary.library.models import GeneratedVideoAiNoteDTO, TranscriptSegmentDTO, VideoTranscriptDTO
from backend.video_summary.library.usecases.ai_summary import GenerateVideoAiSummary
from backend.video_summary.library.usecases.knowledge_cards import GenerateVideoKnowledgeCards
from backend.video_summary.library.usecases.mindmap_generation import GenerateVideoMindmapFromLibrary


def test_text_only_artifacts_do_not_materialize_media_or_load_saved_frames():
    workspace=Mock()
    workspace.get_video_source.side_effect=AssertionError('Text-only generation must not copy media.')
    workspace.get_video_ai_summary_visual_evidence.side_effect=AssertionError('Visual input is disabled.')
    workspace.get_video_summary.return_value=SimpleNamespace(title='Video',summary={'chapters':[]})
    workspace.get_video_transcript.return_value=VideoTranscriptDTO('series','video','Video',10,
        [TranscriptSegmentDTO(0,10,'Content')])
    mindmap=SimpleNamespace(run=AsyncMock())
    cards=SimpleNamespace(arun=AsyncMock(return_value=[]))
    note=SimpleNamespace(arun_ai_summary=AsyncMock(return_value=GeneratedVideoAiNoteDTO(
        content='Text-only note',note_visual_mode='off',note_max_images=0,note_image_min_gap_seconds=0)))
    saved=Mock(side_effect=AssertionError('Text-only generation must not load visual files.'))
    asyncio.run(GenerateVideoMindmapFromLibrary(workspace,mindmap,visual_input='none',saved_visual_paths=saved).run('series','video'))
    asyncio.run(GenerateVideoKnowledgeCards(workspace,cards,visual_input='none',saved_visual_paths=saved).arun('series','video'))
    asyncio.run(GenerateVideoAiSummary(workspace,note,multimodal_enabled=False,saved_visual_context=saved).arun('series','video'))
    assert 'visual_frame_paths' not in mindmap.run.call_args.kwargs
    assert 'visual_frame_paths' not in cards.arun.call_args.kwargs
    assert note.arun_ai_summary.call_args.kwargs['visual_context'].frames == []


def test_standalone_ai_summary_reads_dynamic_multimodal_policy_and_reuses_stage_cache(tmp_path):
    from pathlib import Path

    multimodal_flag = {"enabled": False, "max_images": 4}
    stage_cache_dir = tmp_path / "generation-stages" / "video-1"
    grid_path = stage_cache_dir / "visual_frame_pool" / "grid-6" / "grids" / "grid-01.jpg"
    grid_path.parent.mkdir(parents=True, exist_ok=True)
    grid_path.write_bytes(b"jpg")

    workspace = Mock()
    workspace.get_video_source.return_value = SimpleNamespace(
        source_path=tmp_path / "source.mp4",
        output_dir=tmp_path / "attempts" / "job-1" / "jobs" / "video-1",
    )
    workspace.get_video_transcript.return_value = VideoTranscriptDTO(
        "series-1", "video-1", "Video", 60, [TranscriptSegmentDTO(0, 10, "Content")]
    )
    workspace.save_video_ai_summary.return_value = SimpleNamespace(id="saved")
    note = SimpleNamespace(
        arun_ai_summary=AsyncMock(
            return_value=GeneratedVideoAiNoteDTO(
                content="# 标题\n\n正文内容。",
                note_visual_mode="off",
                note_max_images=0,
                note_image_min_gap_seconds=0,
            )
        )
    )
    pool_calls: list[dict[str, object]] = []

    def fake_pool_builder(*, video_path: Path, output_dir: Path, max_input_images: int):
        pool_calls.append({"video_path": video_path, "output_dir": output_dir, "max_input_images": max_input_images})
        return SimpleNamespace(image_paths=[grid_path], timestamps_by_image=[[1.0, 2.0]])

    use_case = GenerateVideoAiSummary(
        workspace,
        note,
        max_visual_input_images=4,
        max_visual_input_images_policy=lambda: multimodal_flag["max_images"],
        multimodal_enabled=False,
        multimodal_policy=lambda: multimodal_flag["enabled"],
        frame_pool_builder=fake_pool_builder,
        frame_pool_output_dir=lambda video_id: tmp_path / "generation-stages" / video_id,
    )

    # 首次运行时关闭多模态：不查源媒体、不抽帧
    asyncio.run(use_case.arun("series-1", "video-1"))
    assert pool_calls == []
    assert note.arun_ai_summary.call_args.kwargs["visual_context"].frames == []

    # 模拟桌面端在设置页动态打开多模态并调整最大输入图片数（无需重启重建用例）
    multimodal_flag["enabled"] = True
    multimodal_flag["max_images"] = 6
    asyncio.run(use_case.arun("series-1", "video-1"))
    assert len(pool_calls) == 1
    assert pool_calls[0]["output_dir"] == stage_cache_dir
    assert pool_calls[0]["max_input_images"] == 6
    visual_context = note.arun_ai_summary.call_args.kwargs["visual_context"]
    assert len(visual_context.frames) == 1
    assert visual_context.frames[0].image_path == grid_path
    assert visual_context.evidence_timestamps == (1.0, 2.0)
