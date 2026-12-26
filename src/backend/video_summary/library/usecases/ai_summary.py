"""唯一 AI 概括的生成与编辑用例。"""

from __future__ import annotations

import asyncio
import inspect
from pathlib import Path
from typing import Protocol, Callable

from backend.core.errors import UserVisibleError
from backend.video_summary.generation.cancellation import GenerationCancellationContext, cancellable_await
from backend.video_summary.library.constants import AUDIO_SUFFIXES
from backend.video_summary.library.models import (
    GeneratedVideoAiNoteDTO,
    VideoAiSummaryDTO,
    VideoAiNoteVisualContextDTO,
    VideoSummaryDTO,
    VideoTranscriptDTO,
    VideoVisualInputFrameDTO,
    AiSummaryVisualEvidenceDTO,
)
from backend.video_summary.library.ports import NoteFrameMaterializer, VideoAiSummaryStore as VideoAiSummaryStorePort, VideoLibraryReader, VisualFramePoolBuilder, WorkspaceIndexRefresher
from backend.video_summary.library.usecases.ai_notes import (
    _split_note_title,
    constrain_ai_note_image_markers,
)
from backend.video_summary.library.note_images import materialize_note_frames, parse_note_image_markers


class AiSummaryGenerator(Protocol):
    """复用 AI 笔记生成器的多模态输入和 Markdown 输出能力。"""

    def run_ai_summary(
        self,
        *,
        transcript: VideoTranscriptDTO,
        summary: VideoSummaryDTO | None,
        visual_context,
        template: str,
    ) -> GeneratedVideoAiNoteDTO:
        ...

    async def arun_ai_summary(self, *, transcript: VideoTranscriptDTO, summary: VideoSummaryDTO | None,
        visual_context: VideoAiNoteVisualContextDTO, template: str) -> GeneratedVideoAiNoteDTO:
        ...


class VideoAiSummaryStore(VideoLibraryReader, VideoAiSummaryStorePort, Protocol):
    """AI 概括生成所需的读取和唯一制品写入能力。"""


def _accepts_kwarg(callable_obj: object, name: str) -> bool:
    side_effect = getattr(callable_obj, "side_effect", None)
    target = side_effect if callable(side_effect) else callable_obj
    try:
        params = inspect.signature(target).parameters
    except (TypeError, ValueError):
        return False
    return name in params or any(p.kind == inspect.Parameter.VAR_KEYWORD for p in params.values())


def _raise_if_cancelled(cancellation: GenerationCancellationContext | None) -> None:
    if cancellation is not None and cancellation.cancel_requested:
        from backend.video_summary.generation.usecases.generate_summary import GenerateCancelledError

        raise GenerateCancelledError("任务已取消")


def _is_audio_only_workspace_video(workspace: object, series_id: str, video_id: str, source: object | None) -> bool:
    checker = getattr(workspace, "is_audio_only_media", None)
    if callable(checker):
        try:
            if checker(series_id, video_id) is True:
                return True
        except Exception:
            pass
    source_path = getattr(source, "source_path", None)
    if isinstance(source_path, Path) and source_path.suffix.lower() in AUDIO_SUFFIXES:
        return True
    return False


class GenerateVideoAiSummary:
    """生成并原子替换每个视频唯一的 AI 概括。"""

    def __init__(
        self,
        workspace: VideoAiSummaryStore,
        generator: AiSummaryGenerator,
        index_refresher: WorkspaceIndexRefresher | None = None,
        max_visual_input_images: int | None = None,
        max_visual_input_images_policy: Callable[[], int | None] | None = None,
        multimodal_enabled: bool = True,
        frame_pool_builder: VisualFramePoolBuilder | None = None,
        frame_pool_output_dir: Callable[[str], Path] | None = None,
        note_frame_materializer: NoteFrameMaterializer | None = None,
        multimodal_policy: Callable[[], bool] | None = None,
        saved_visual_context=None,
    ) -> None:
        self._workspace = workspace
        self._generator = generator
        self._index_refresher = index_refresher
        self._max_visual_input_images = max_visual_input_images
        self._max_visual_input_images_policy = max_visual_input_images_policy
        self._multimodal_enabled = multimodal_enabled
        self._multimodal_policy = multimodal_policy
        self._saved_visual_context = saved_visual_context
        self._frame_pool_builder = frame_pool_builder
        self._frame_pool_output_dir = frame_pool_output_dir
        self._note_frame_materializer = note_frame_materializer

    def _prepare_request(
        self,
        series_id: str,
        video_id: str,
        *,
        template: str,
        on_progress: Callable[[str, float | None, str], None] | None = None,
        cancellation: GenerationCancellationContext | None = None,
        generator_callable: object | None = None,
    ) -> tuple[dict[str, object], VideoTranscriptDTO, object | None, VideoAiNoteVisualContextDTO, bool, bool]:
        _raise_if_cancelled(cancellation)
        if on_progress is not None:
            on_progress("prepare", 5.0, "正在准备 AI 概括素材")
        multimodal_enabled = self._multimodal_policy() if self._multimodal_policy is not None else self._multimodal_enabled
        max_visual_input_images = (
            self._max_visual_input_images_policy()
            if self._max_visual_input_images_policy is not None
            else self._max_visual_input_images
        )
        audio_only = _is_audio_only_workspace_video(self._workspace, series_id, video_id, None)
        if audio_only:
            multimodal_enabled = False
        source = self._workspace.get_video_source(series_id, video_id) if multimodal_enabled else None
        if not audio_only and source is not None and _is_audio_only_workspace_video(self._workspace, series_id, video_id, source):
            audio_only = True
            multimodal_enabled = False
        transcript = self._workspace.get_video_transcript(series_id, video_id)
        if transcript is None:
            raise UserVisibleError("transcript_required", "这个视频还没有转写结果，请先成功生成转写，再生成 AI 概括。")
        # B 的事实输入是原始转写和独立帧池，不反向依赖 A 的章节文案或封面图。
        visual_context = VideoAiNoteVisualContextDTO(frames=[])
        if multimodal_enabled and source is None and self._saved_visual_context is not None:
            visual_context = self._saved_visual_context(series_id, video_id)
        if source is not None and multimodal_enabled and max_visual_input_images is not None and self._frame_pool_builder is not None:
            if on_progress is not None:
                on_progress("sample_frames", 20.0, "正在选取视频画面，供 AI 阅读图片和屏幕内容")
            pool_output_dir = (
                self._frame_pool_output_dir(video_id)
                if self._frame_pool_output_dir is not None
                else source.output_dir
            )
            visual_context = _build_frame_pool_context(
                source,
                visual_context,
                max_visual_input_images,
                self._frame_pool_builder,
                pool_output_dir=pool_output_dir,
                cancellation=cancellation,
            )
        _raise_if_cancelled(cancellation)
        request: dict[str, object] = dict(
            transcript=transcript,
            summary=None,
            visual_context=visual_context,
            template=template,
        )
        if audio_only and generator_callable is not None:
            if _accepts_kwarg(generator_callable, "multimodal_enabled"):
                request["multimodal_enabled"] = False
            if _accepts_kwarg(generator_callable, "note_visual_mode"):
                request["note_visual_mode"] = "off"
        return request, transcript, source, visual_context, multimodal_enabled, audio_only

    def _finalize_result(
        self,
        *,
        series_id: str,
        video_id: str,
        template: str = "general",
        generated: GeneratedVideoAiNoteDTO,
        transcript: VideoTranscriptDTO,
        source: object | None,
        visual_context: VideoAiNoteVisualContextDTO,
        multimodal_enabled: bool,
        audio_only: bool,
        on_progress: Callable[[str, float | None, str], None] | None = None,
        cancellation: GenerationCancellationContext | None = None,
    ) -> VideoAiSummaryDTO | None:
        _raise_if_cancelled(cancellation)
        title, content = _split_note_title(generated.content, fallback=transcript.title)
        effective_duration = (
            transcript.duration_seconds
            if transcript.duration_seconds is not None
            else max((segment.end_seconds for segment in transcript.segments), default=None)
        )
        allow_screenshots = (not audio_only) and generated.note_visual_mode == "screenshots"
        content = constrain_ai_note_image_markers(
            content,
            duration_seconds=effective_duration,
            enabled=allow_screenshots,
            max_images=generated.note_max_images,
            min_gap_seconds=generated.note_image_min_gap_seconds,
        )
        if not content.strip():
            raise ValueError("AI 概括正文不能为空。")
        markers = parse_note_image_markers(content)
        if markers and not multimodal_enabled:
            source = self._workspace.get_video_source(series_id, video_id)
            if source is None and self._saved_visual_context is not None:
                visual_context = self._saved_visual_context(series_id, video_id)
        if markers and source is not None and self._note_frame_materializer is not None:
            if on_progress is not None:
                on_progress("note_images", 85.0, "正在为概况添加视频截图")
            materialized = self._note_frame_materializer(
                video_id=video_id,
                video_path=source.source_path,
                output_dir=source.output_dir,
                content=content,
            )
            if materialized is False:
                content = constrain_ai_note_image_markers(
                    content,
                    duration_seconds=effective_duration,
                    enabled=False,
                    max_images=0,
                    min_gap_seconds=generated.note_image_min_gap_seconds,
                )
                markers = []
        if source is None:
            available = {round(frame.timestamp_seconds, 3) for frame in visual_context.frames}
            if any(round(marker.seconds, 3) not in available for marker in markers):
                raise ValueError('生成内容引用了尚未保存的图片时间点。')
        _raise_if_cancelled(cancellation)
        if on_progress is not None:
            on_progress("save", 95.0, "正在保存 AI 概括")
        save_kwargs: dict[str, object] = {
            "title": title,
            "content": content,
            "citations": list(generated.citations),
        }
        if _accepts_kwarg(self._workspace.save_video_ai_summary, "template"):
            save_kwargs["template"] = template
        result = self._workspace.save_video_ai_summary(
            series_id,
            video_id,
            **save_kwargs,
        )
        evidence_writer = getattr(self._workspace, "save_video_ai_summary_visual_evidence", None)
        if result is not None and callable(evidence_writer):
            evidence_writer(series_id, video_id, frames=list(generated.visual_evidence))
        if result is not None and self._index_refresher is not None:
            self._index_refresher.upsert_video(series_id, video_id)
        return result

    def run(
        self,
        series_id: str,
        video_id: str,
        *,
        template: str = "general",
        on_progress: Callable[[str, float | None, str], None] | None = None,
        cancellation: GenerationCancellationContext | None = None,
    ) -> VideoAiSummaryDTO | None:
        request, transcript, source, visual_context, multimodal_enabled, audio_only = self._prepare_request(
            series_id,
            video_id,
            template=template,
            on_progress=on_progress,
            cancellation=cancellation,
            generator_callable=self._generator.run_ai_summary,
        )
        if on_progress is not None:
            on_progress("generate_ai_summary", 40.0, "正在生成 AI 概括")
        generated = self._generator.run_ai_summary(**request)
        return self._finalize_result(
            series_id=series_id,
            video_id=video_id,
            template=template,
            generated=generated,
            transcript=transcript,
            source=source,
            visual_context=visual_context,
            multimodal_enabled=multimodal_enabled,
            audio_only=audio_only,
            on_progress=on_progress,
            cancellation=cancellation,
        )

    async def arun(
        self,
        series_id: str,
        video_id: str,
        *,
        template: str = "general",
        on_progress: Callable[[str, float | None, str], None] | None = None,
        cancellation: GenerationCancellationContext | None = None,
    ) -> VideoAiSummaryDTO | None:
        request, transcript, source, visual_context, multimodal_enabled, audio_only = await asyncio.to_thread(
            self._prepare_request,
            series_id,
            video_id,
            template=template,
            on_progress=on_progress,
            cancellation=cancellation,
            generator_callable=self._generator.arun_ai_summary,
        )
        if on_progress is not None:
            on_progress(
                "understand_frames" if visual_context.frames else "generate_ai_summary",
                40.0,
                "正在识别画面中的文字和内容，并结合讲话生成概况" if visual_context.frames else "正在根据讲话内容生成概况",
            )
        llm_coro = self._generator.arun_ai_summary(**request)
        generated = await (cancellable_await(llm_coro, cancellation) if cancellation is not None else llm_coro)
        return await asyncio.to_thread(
            self._finalize_result,
            series_id=series_id,
            video_id=video_id,
            template=template,
            generated=generated,
            transcript=transcript,
            source=source,
            visual_context=visual_context,
            multimodal_enabled=multimodal_enabled,
            audio_only=audio_only,
            on_progress=on_progress,
            cancellation=cancellation,
        )


class UpdateVideoAiSummary:
    """编辑既有唯一 AI 概括，不影响时间轴索引或视觉 evidence。"""

    def __init__(self, workspace: VideoAiSummaryStore, index_refresher: WorkspaceIndexRefresher | None = None) -> None:
        self._workspace = workspace
        self._index_refresher = index_refresher

    def run(self, series_id: str, video_id: str, *, title: str, content: str) -> VideoAiSummaryDTO | None:
        result = self._workspace.update_video_ai_summary(series_id, video_id, title=title, content=content)
        if result is not None and self._index_refresher is not None:
            self._index_refresher.upsert_video(series_id, video_id)
        return result


def _build_frame_pool_context(
    source,
    existing: VideoAiNoteVisualContextDTO,
    max_input_images: int,
    frame_pool_builder: VisualFramePoolBuilder,
    *,
    pool_output_dir: Path | None = None,
    cancellation: GenerationCancellationContext | None = None,
) -> VideoAiNoteVisualContextDTO:
    pool_kwargs: dict[str, object] = {
        "video_path": source.source_path,
        "output_dir": pool_output_dir if pool_output_dir is not None else source.output_dir,
        "max_input_images": max_input_images,
    }
    if cancellation is not None and _accepts_kwarg(frame_pool_builder, "cancellation"):
        pool_kwargs["cancellation"] = cancellation
    pool = frame_pool_builder(**pool_kwargs)
    frames = [
        VideoVisualInputFrameDTO(
            chapter_id="visual-frame-pool",
            timestamp_seconds=timestamps[0] if timestamps else 0.0,
            image_filename=path.name,
            image_path=path,
        )
        for path, timestamps in zip(pool.image_paths, pool.timestamps_by_image, strict=True)
    ]
    return VideoAiNoteVisualContextDTO(
        frames=frames,
        evidence_text=existing.evidence_text,
        evidence_timestamps=tuple(timestamp for group in pool.timestamps_by_image for timestamp in group),
    )
