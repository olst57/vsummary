"""Shared video route validation, task ID, and download-response helpers."""

from __future__ import annotations

from pathlib import Path
from urllib.parse import quote

from fastapi import HTTPException
from fastapi.responses import Response

from backend.video_summary.library.export_filenames import video_media_stem, video_title_stem


def _build_task_id(series_id: str, video_id: str) -> str:
    """构建单个视频的进度跟踪任务 ID。"""
    return f"{series_id}/{video_id}"


def _build_series_task_id(series_id: str) -> str:
    """构建系列级批量生成的进度跟踪任务 ID。"""
    return f"series/{series_id}"


def _build_mindmap_task_id(series_id: str, video_id: str) -> str:
    """构建单视频思维导图生成的进度跟踪任务 ID。"""
    return f"mindmap|{series_id}|{video_id}"


def _get_pending_series_videos(container, series_id: str) -> list[object]:
    """获取系列下所有未处理（processed=False）的视频列表。"""
    library = container.list_video_library.run()
    series = next((item for item in library.series if item.id == series_id), None)
    if series is None:
        raise HTTPException(status_code=404, detail=f"series not found '{series_id}'")
    return [video for video in series.videos if not video.processed]


def _ensure_video_exists(container, series_id: str, video_id: str):
    """确认视频资源存在；媒体动作由调用方额外要求可用源文件。

    优先走单条主键查询 `SqlVideoWorkspace.get_video_identity`，避免在封面/截图等
    高频端点扫描整个工作区视频库；若测试中注入的是 mock workspace，则平滑回退到
    `list_video_library`。
    """
    from backend.video_summary.infrastructure.persistence.sql_video_workspace import SqlVideoWorkspace

    workspace = getattr(container, "linked_series_workspace", None)
    if isinstance(workspace, SqlVideoWorkspace):
        video = workspace.get_video_identity(series_id, video_id)
        if video is None:
            raise HTTPException(status_code=404, detail=f"未找到该视频，可能尚未下载：{series_id}/{video_id}")
        return video
    library = container.list_video_library.run()
    series = next((item for item in library.series if item.id == series_id), None)
    video = next((item for item in series.videos if item.id == video_id), None) if series is not None else None
    if video is None:
        raise HTTPException(status_code=404, detail=f"未找到该视频，可能尚未下载：{series_id}/{video_id}")
    return video


def _ensure_source_media_available(source) -> None:
    """将断开的外部媒体引用转换为可读的 HTTP 错误。"""
    if not source.source_path.is_file():
        raise HTTPException(status_code=503, detail=f"source media unavailable: {source.source_path}")


def _require_video_source(container, series_id: str, video_id: str):
    _ensure_video_exists(container, series_id, video_id)
    source = container.get_video_source.run(series_id, video_id)
    if source is None:
        raise HTTPException(status_code=503, detail=f"source media unavailable: {series_id}/{video_id}")
    return source


def _html_response(html: str, filename: str) -> Response:
    """构造带 Content-Disposition 下载头的 HTML HTTP 响应。"""
    return Response(
        content=html,
        media_type="text/html; charset=utf-8",
        headers={"Content-Disposition": _content_disposition_attachment(filename)},
    )


def _markdown_response(markdown: str, filename: str) -> Response:
    """构造带 Content-Disposition 下载头的 Markdown HTTP 响应。"""
    return Response(
        content=markdown,
        media_type="text/markdown; charset=utf-8",
        headers={"Content-Disposition": _content_disposition_attachment(filename)},
    )


def _zip_response(content: bytes, filename: str) -> Response:
    """构造带 Content-Disposition 下载头的 ZIP HTTP 响应。"""
    return Response(
        content=content,
        media_type="application/zip",
        headers={"Content-Disposition": _content_disposition_attachment(filename)},
    )


def _content_disposition_attachment(filename: str) -> str:
    """构建兼容 ASCII 和 UTF-8 的 Content-Disposition attachment 头。"""
    suffix = Path(filename).suffix
    ascii_filename = filename.encode("ascii", errors="ignore").decode("ascii").strip(" .-_")
    if not any(char.isalnum() for char in Path(ascii_filename).stem):
        # 中文名去掉非 ASCII 后只剩符号；新浏览器读 filename*，这里只给旧客户端兜底。
        ascii_filename = f"export{suffix}"
    quoted_filename = ascii_filename.replace("\\", "\\\\").replace('"', r"\"")
    encoded_filename = quote(filename, safe="")
    return f'attachment; filename="{quoted_filename}"; filename*=UTF-8\'\'{encoded_filename}'


def _export_filename(video, export_label: str, suffix: str = ".md") -> str:
    """单个视频导出的文件名：`{标题}-{类型}{后缀}`，如 `4.8 子查询-转写稿.md`。"""
    return f"{video_title_stem(video.title, video.id)}-{export_label}{suffix}"


def _media_filename(video, suffix: str) -> str:
    """字幕和原视频的文件名：本地视频沿用原文件名，链接视频用标题。"""
    return f"{video_media_stem(video.title, video.source_name, video.id, is_linked=video.is_linked)}{suffix}"
