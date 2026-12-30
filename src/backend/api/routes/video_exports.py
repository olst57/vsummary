"""Video and series export, cover, screenshot, and note-frame HTTP routes."""

from __future__ import annotations

from io import BytesIO
import mimetypes
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile

from fastapi import APIRouter, HTTPException
from fastapi.responses import FileResponse, Response

from backend.api.dependencies import WorkspaceServicesDep
from backend.api.routes.video_response_helpers import (
    _content_disposition_attachment,
    _ensure_source_media_available,
    _ensure_video_exists,
    _export_filename,
    _html_response,
    _markdown_response,
    _media_filename,
    _require_video_source,
    _zip_response,
)
from backend.video_summary.generation.renderers import render_markdown
from backend.video_summary.infrastructure.storage.mindmap_export import (
    render_mindmap_html,
    render_mindmap_markdown,
)
from backend.video_summary.library.export_filenames import clean_filename_stem
from backend.video_summary.library.markdown_exports import (
    render_knowledge_cards_markdown,
    render_mixed_overview_markdown,
    render_notes_markdown,
    render_transcript_markdown,
)
from backend.video_summary.library.subtitle_exports import render_srt

router = APIRouter()


@router.get("/api/videos/{series_id}/{video_id}/exports/summary.md")
def export_video_summary_markdown(series_id: str, video_id: str, container: WorkspaceServicesDep) -> Response:
    """GET /api/videos/{series_id}/{video_id}/exports/summary.md — 导出总结 Markdown 文件。"""
    video = _ensure_video_exists(container, series_id, video_id)
    summary = container.get_video_summary.run(series_id, video_id)
    if summary is None:
        raise HTTPException(status_code=404, detail=f"summary markdown not found for video '{series_id}/{video_id}'")
    return _markdown_response(render_markdown(summary.summary), _export_filename(video, "概括"))


@router.get("/api/videos/{series_id}/{video_id}/exports/ai-summary.md")
def export_video_ai_summary_markdown(series_id: str, video_id: str, container: WorkspaceServicesDep) -> Response:
    """导出当前可编辑的 AI 概括 Markdown 文件。"""
    video = _ensure_video_exists(container, series_id, video_id)
    summary = container.get_video_ai_summary.run(series_id, video_id)
    if summary is None:
        raise HTTPException(status_code=404, detail=f"ai summary not found for video '{series_id}/{video_id}'")
    markdown = f"# {summary.title.strip()}\n\n{summary.content.strip()}\n"
    return _markdown_response(markdown, _export_filename(video, "AI概括"))


@router.get("/api/videos/{series_id}/{video_id}/exports/summary-with-screenshots.zip")
def export_video_summary_with_screenshots(series_id: str, video_id: str, container: WorkspaceServicesDep) -> Response:
    """导出概况 Markdown 与章节截图，保持相对图片链接可离线读取。"""
    video = _ensure_video_exists(container, series_id, video_id)
    summary = container.get_video_summary.run(series_id, video_id)
    screenshots = container.linked_series_workspace.list_artifacts(video_id=video_id, kind="screenshot")
    if summary is None or not screenshots:
        raise HTTPException(status_code=404, detail=f"summary screenshots not found for video '{series_id}/{video_id}'")
    buffer = BytesIO()
    with ZipFile(buffer, "w", compression=ZIP_DEFLATED) as archive:
        archive.writestr("summary.md", render_markdown(summary.summary).encode("utf-8"))
        for screenshot in screenshots:
            archive.write(screenshot, f"screenshots/{screenshot.name}")
    return _zip_response(buffer.getvalue(), _export_filename(video, "概括与截图", ".zip"))


@router.get("/api/videos/{series_id}/{video_id}/screenshots/{filename}")
def get_video_summary_screenshot(
    series_id: str,
    video_id: str,
    filename: str,
    container: WorkspaceServicesDep,
) -> FileResponse:
    """返回已随概况成功提交的章节截图。"""
    if Path(filename).name != filename or Path(filename).suffix.lower() != ".jpg":
        raise HTTPException(status_code=404, detail="screenshot not found")
    _ensure_video_exists(container, series_id, video_id)
    screenshot = container.linked_series_workspace.materialize_artifact(video_id=video_id, kind="screenshot", filename=filename)
    if screenshot is None:
        raise HTTPException(status_code=404, detail="screenshot not found")
    return FileResponse(screenshot, media_type="image/jpeg", headers={"Cache-Control": "private, max-age=86400"})


@router.get("/api/videos/{series_id}/{video_id}/cover")
def get_video_cover(series_id: str, video_id: str, container: WorkspaceServicesDep) -> FileResponse:
    """返回视频封面：优先平台封面的本地副本，其次第一章截图。"""
    _ensure_video_exists(container, series_id, video_id)
    workspace = container.linked_series_workspace
    cover = (
        workspace.materialize_artifact(video_id=video_id, kind="cover", filename="cover.jpg")
        or workspace.materialize_artifact(video_id=video_id, kind="screenshot", filename="chapter-01.jpg")
    )
    if cover is None:
        raise HTTPException(status_code=404, detail="cover not found")
    return FileResponse(cover, media_type="image/jpeg", headers={"Cache-Control": "private, max-age=604800"})


@router.get("/api/videos/{series_id}/{video_id}/frames/{filename}")
def get_video_note_frame(
    series_id: str,
    video_id: str,
    filename: str,
    container: WorkspaceServicesDep,
) -> FileResponse:
    """返回由笔记图片标记按时间抽取的共享视频帧。"""
    if Path(filename).name != filename or Path(filename).suffix.lower() != ".jpg":
        raise HTTPException(status_code=404, detail="frame not found")
    _ensure_video_exists(container, series_id, video_id)
    frame = container.linked_series_workspace.materialize_artifact(video_id=video_id, kind="note_frame", filename=filename)
    if frame is None:
        raise HTTPException(status_code=404, detail="frame not found")
    return FileResponse(frame, media_type="image/jpeg")


@router.get("/api/videos/{series_id}/{video_id}/exports/video")
def export_video_source(series_id: str, video_id: str, container: WorkspaceServicesDep) -> FileResponse:
    """GET /api/videos/{series_id}/{video_id}/exports/video — 下载原始视频文件。"""
    source = _require_video_source(container, series_id, video_id)
    _ensure_source_media_available(source)
    media_type, _ = mimetypes.guess_type(source.source_path.name)
    return FileResponse(
        source.source_path,
        media_type=media_type or "application/octet-stream",
        filename=_media_filename(
            _ensure_video_exists(container, series_id, video_id),
            source.source_path.suffix,
        ),
    )


@router.get("/api/videos/{series_id}/{video_id}/exports/transcript.md")
def export_video_transcript_markdown(series_id: str, video_id: str, container: WorkspaceServicesDep) -> Response:
    """GET /api/videos/{series_id}/{video_id}/exports/transcript.md — 导出转写 Markdown 文件。"""
    video = _ensure_video_exists(container, series_id, video_id)
    transcript = container.get_video_transcript.run(series_id, video_id)
    if transcript is None:
        raise HTTPException(status_code=404, detail=f"transcript not found for video '{series_id}/{video_id}'")
    markdown = render_transcript_markdown(
        {
            "title": transcript.title,
            "duration_seconds": transcript.duration_seconds,
            "segments": [
                {"start_seconds": item.start_seconds, "end_seconds": item.end_seconds, "text": item.text}
                for item in transcript.segments
            ],
        }
    )
    return _markdown_response(markdown, _export_filename(video, "转写稿"))


@router.get("/api/videos/{series_id}/{video_id}/exports/subtitles.srt")
def export_video_subtitles_srt(series_id: str, video_id: str, container: WorkspaceServicesDep) -> Response:
    """GET /api/videos/{series_id}/{video_id}/exports/subtitles.srt — 导出标准 SRT 字幕。"""
    video = _ensure_video_exists(container, series_id, video_id)
    transcript = container.get_video_transcript.run(series_id, video_id)
    if transcript is None or not transcript.segments:
        raise HTTPException(status_code=404, detail=f"subtitles not found for video '{series_id}/{video_id}'")
    try:
        srt_content = render_srt(transcript.segments)
    except ValueError as error:
        raise HTTPException(status_code=404, detail=f"subtitles not found for video '{series_id}/{video_id}'") from error
    return Response(
        content=srt_content,
        media_type="application/x-subrip; charset=utf-8",
        headers={"Content-Disposition": _content_disposition_attachment(_media_filename(video, ".srt"))},
    )


@router.get("/api/videos/{series_id}/{video_id}/exports/mixed.md")
def export_video_mixed_markdown(series_id: str, video_id: str, container: WorkspaceServicesDep) -> Response:
    """GET /api/videos/{series_id}/{video_id}/exports/mixed.md — 导出混合综述 Markdown。"""
    video = _ensure_video_exists(container, series_id, video_id)
    summary = container.get_video_summary.run(series_id, video_id)
    transcript = container.get_video_transcript.run(series_id, video_id)
    if summary is None:
        raise HTTPException(status_code=404, detail=f"summary not found for video '{series_id}/{video_id}'")
    if transcript is None:
        raise HTTPException(status_code=404, detail=f"transcript not found for video '{series_id}/{video_id}'")
    markdown = render_mixed_overview_markdown(
        summary.summary,
        {
            "title": transcript.title,
            "duration_seconds": transcript.duration_seconds,
            "segments": [
                {"start_seconds": item.start_seconds, "end_seconds": item.end_seconds, "text": item.text}
                for item in transcript.segments
            ],
        },
    )
    return _markdown_response(markdown, _export_filename(video, "概括与转写"))


@router.get("/api/videos/{series_id}/{video_id}/exports/knowledge-cards.md")
def export_video_knowledge_cards_markdown(series_id: str, video_id: str, container: WorkspaceServicesDep) -> Response:
    """GET /api/videos/{series_id}/{video_id}/exports/knowledge-cards.md — 导出知识卡 Markdown。"""
    video = _ensure_video_exists(container, series_id, video_id)
    cards = container.get_video_cards.run(series_id, video_id)
    if cards is None or not cards.cards:
        raise HTTPException(status_code=404, detail=f"knowledge cards not found for video '{series_id}/{video_id}'")
    markdown = render_knowledge_cards_markdown({"title": cards.title, "cards": [item.__dict__ for item in cards.cards]})
    return _markdown_response(markdown, _export_filename(video, "知识卡片"))


@router.get("/api/videos/{series_id}/{video_id}/exports/notes.md")
def export_video_notes_markdown(series_id: str, video_id: str, container: WorkspaceServicesDep) -> Response:
    """GET /api/videos/{series_id}/{video_id}/exports/notes.md — 导出笔记 Markdown。"""
    video = _ensure_video_exists(container, series_id, video_id)
    notes = container.get_video_notes.run(series_id, video_id)
    if notes is None or not notes.notes:
        raise HTTPException(status_code=404, detail=f"notes not found for video '{series_id}/{video_id}'")
    markdown = render_notes_markdown(notes.title, {"notes": [item.__dict__ for item in notes.notes]})
    return _markdown_response(markdown, _export_filename(video, "笔记"))


@router.get("/api/videos/{series_id}/{video_id}/mindmap/export")
def export_video_mindmap(series_id: str, video_id: str, format: str = "md", container: WorkspaceServicesDep = None):
    """GET /api/videos/{series_id}/{video_id}/mindmap/export?format=md|html — 导出思维导图。"""
    if format not in ("md", "html"):
        raise HTTPException(status_code=400, detail=f"不支持的导出格式: {format}，仅支持 md / html")
    _ensure_video_exists(container, series_id, video_id)
    video_mindmap = container.get_video_mindmap.run(series_id, video_id)
    if video_mindmap is None:
        raise HTTPException(status_code=404, detail=f"mindmap not found for video '{series_id}/{video_id}'")
    if format == "html":
        content = render_mindmap_html(video_mindmap.mindmap, video_mindmap.title)
        filename = f"{clean_filename_stem(video_mindmap.title)}-思维导图.html"
        return _html_response(content, filename)
    markdown = render_mindmap_markdown(video_mindmap.mindmap)
    filename = f"{clean_filename_stem(video_mindmap.title)}-思维导图.md"
    return _markdown_response(markdown, filename)


@router.get("/api/series/{series_id}/mindmap/export")
def export_series_mindmap(series_id: str, format: str = "md", container: WorkspaceServicesDep = None):
    if format not in ("md", "html"):
        raise HTTPException(status_code=400, detail=f"不支持的导出格式: {format}，仅支持 md / html")
    mindmap = container.get_series_mindmap.run(series_id)
    if mindmap is None:
        raise HTTPException(status_code=404, detail=f"series mindmap not found for '{series_id}'")
    if format == "html":
        content = render_mindmap_html(mindmap.mindmap, mindmap.title)
        filename = f"{clean_filename_stem(mindmap.title)}-思维导图.html"
        return _html_response(content, filename)
    markdown = render_mindmap_markdown(mindmap.mindmap)
    filename = f"{clean_filename_stem(mindmap.title)}-思维导图.md"
    return _markdown_response(markdown, filename)


@router.get("/api/series/{series_id}/exports/availability")
def get_series_export_availability(
    series_id: str,
    container: WorkspaceServicesDep,
    video_ids: str = "",
) -> dict[str, object]:
    """GET /api/series/{series_id}/exports/availability — 每类批量导出能导出几个视频、缺哪些。"""
    selected_video_ids = list(dict.fromkeys(item.strip() for item in video_ids.split(",") if item.strip()))
    try:
        kinds = container.export_series_archive.availability(series_id, selected_video_ids)
    except LookupError as error:
        raise HTTPException(status_code=404, detail=str(error)) from error
    return {
        "kinds": {
            item.kind: {
                "available": item.available,
                "total": item.total,
                "missing": [{"id": video.id, "title": video.title} for video in item.missing],
            }
            for item in kinds
        }
    }


@router.get("/api/series/{series_id}/exports/{export_kind}.zip")
def export_series_archive(
    series_id: str,
    export_kind: str,
    container: WorkspaceServicesDep,
    video_ids: str = "",
) -> Response:
    """GET /api/series/{series_id}/exports/{kind}.zip — 批量导出系列制品压缩包。"""
    try:
        selected_video_ids = list(dict.fromkeys(item.strip() for item in video_ids.split(",") if item.strip()))
        archive = (
            container.export_series_archive.run(series_id, export_kind, selected_video_ids)
            if selected_video_ids
            else container.export_series_archive.run(series_id, export_kind)
        )
    except ValueError as error:
        raise HTTPException(status_code=400, detail=str(error)) from error
    except LookupError as error:
        raise HTTPException(status_code=404, detail=str(error)) from error
    return _zip_response(archive.content, archive.filename)
