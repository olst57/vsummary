"""Pure row-mapping, JSON-coercion, and persistence helpers for SqlVideoWorkspace."""

from __future__ import annotations

from datetime import datetime
import hashlib
import json
import logging
import math
from pathlib import Path
from typing import Any
from urllib.parse import quote

from sqlalchemy import text
from sqlalchemy.orm import Session

from backend.core.ids import new_ulid
from backend.video_summary.infrastructure.persistence.models import OutboxEvent, Video
from backend.video_summary.library.linked_models import LinkedVideo
from backend.video_summary.library.models import KnowledgeCardDTO

LOGGER = logging.getLogger(__name__)


def _chapters_from_summary(summary: dict[str, Any]) -> list[dict[str, Any]]:
    chapters = summary.get("chapters", [])
    if not isinstance(chapters, list):
        return []
    result: list[dict[str, Any]] = []
    for chapter in chapters:
        if not isinstance(chapter, dict):
            continue
        start = chapter.get("start_seconds")
        end = chapter.get("end_seconds")
        result.append(
            {
                "title": str(chapter.get("title") or "Untitled"),
                "start_ms": round(float(start) * 1000) if isinstance(start, (int, float)) else None,
                "end_ms": round(float(end) * 1000) if isinstance(end, (int, float)) else None,
                "body": str(chapter.get("summary") or chapter.get("body") or ""),
                "payload": chapter,
            }
        )
    return result


class StudyPlanChangedError(RuntimeError):
    """勾选进度时页面上的计划已被重新生成。"""


def _clear_deleted_video_content(session: Session, *, video_id: str) -> None:
    """清除软删除视频的遗留内容，使重新导入从未下载状态开始。"""
    for table in (
        "ai_summary_visual_evidence",
        "ai_summaries",
        "notes",
        "mindmaps",
        "study_plans",
        "courseware_decks",
        "knowledge_cards",
        "knowledge_card_sets",
        "summary_chapters",
        "summaries",
        "transcript_segments",
        "transcripts",
        "video_content_state",
        "job_content_staging",
        "external_media_references",
        "media_objects",
        "artifacts",
    ):
        session.execute(text(f"DELETE FROM {table} WHERE video_id=:video"), {"video": video_id})


def _enqueue_outbox_event(
    session: Session,
    *,
    workspace_id: str,
    aggregate_type: str,
    aggregate_id: str,
    event_type: str,
    payload: dict[str, Any],
    occurred_at: datetime,
) -> None:
    if not workspace_id.strip():
        raise ValueError("Outbox events require a workspace_id.")
    session.add(
        OutboxEvent(
            id=new_ulid(),
            workspace_id=workspace_id,
            aggregate_type=aggregate_type,
            aggregate_id=aggregate_id,
            event_type=event_type,
            payload=payload,
            occurred_at=occurred_at,
            attempt_count=0,
        )
    )


def _persisted_card_ids(cards: list[KnowledgeCardDTO]) -> dict[str, str]:
    """把模型输出的局部卡片 ID 映射为全局可索引的数据库 ID。"""
    source_ids = [card.id for card in cards]
    if any(not source_id for source_id in source_ids):
        raise ValueError("Generated knowledge cards must include non-empty source IDs.")
    if len(set(source_ids)) != len(source_ids):
        raise ValueError("Generated knowledge card source IDs must be unique within a response.")
    return {source_id: new_ulid() for source_id in source_ids}


def _upsert_linked_video_row(
    session: Session,
    *,
    series_id: str,
    workspace_id: str,
    item: LinkedVideo,
    update_existing: bool,
) -> bool:
    """Insert or restore one linked video row; returns True when newly active."""
    external_source_id = item.video_id
    existing_video = session.execute(
        text("""SELECT v.id,v.deleted_at FROM videos v JOIN series s ON s.id=v.series_id
            WHERE v.series_id=:series AND s.workspace_id=:workspace AND v.external_source_id=:external FOR UPDATE"""),
        {"series": series_id, "workspace": workspace_id, "external": external_source_id},
    ).mappings().first()
    if existing_video is None:
        session.add(
            Video(
                id=new_ulid(),
                series_id=series_id,
                title=item.title,
                source_kind=item.provider,
                external_source_id=external_source_id,
                duration_ms=item.duration_seconds * 1000,
            )
        )
        return True
    if existing_video["deleted_at"] is not None:
        _clear_deleted_video_content(session, video_id=existing_video["id"])
        session.execute(
            text("""UPDATE videos
                SET deleted_at=NULL,title=:title,source_kind=:kind,duration_ms=:duration,
                    content_version=0,row_version=row_version+1,updated_at=NOW()
                WHERE id=:id"""),
            {"id": existing_video["id"], "title": item.title, "kind": item.provider, "duration": item.duration_seconds * 1000},
        )
        return True
    if update_existing:
        session.execute(
            text("UPDATE videos SET title=:title,source_kind=:kind,duration_ms=:duration,row_version=row_version+1,updated_at=NOW() WHERE id=:id"),
            {"id": existing_video["id"], "title": item.title, "kind": item.provider, "duration": item.duration_seconds * 1000},
        )
    return False


def _linked_entry_video_id(entry: object) -> str | None:
    """Safely extract the normalized video_id from a raw manifest entry."""
    if not isinstance(entry, dict):
        return None
    source_id = str(entry.get("source_id") or entry.get("bvid") or "").strip()
    if not source_id:
        return None
    try:
        item_index = int(entry.get("item_index") or entry.get("page") or 1)
    except (TypeError, ValueError):
        LOGGER.warning("Ignoring malformed linked manifest entry item_index for source_id=%s", source_id)
        return None
    return source_id if item_index == 1 else f"{source_id}_p{item_index}"


def _linked_video_from_payload(item: dict[str, object]) -> LinkedVideo:
    source_id = str(item.get("source_id") or item.get("bvid") or "").strip()
    item_index = int(item.get("item_index") or item.get("page") or 1)
    return LinkedVideo(
        source_id=source_id,
        item_index=item_index,
        title=str(item.get("title") or ""),
        cover_url=str(item.get("cover_url") or ""),
        duration_seconds=int(item.get("duration_seconds") or 0),
        source_url=str(item.get("source_url") or ""),
        provider=str(item.get("provider") or "bilibili"),
        download_key=str(item.get("download_key") or ""),
    )


def _linked_videos_from_payload(payload: dict[str, Any]) -> list[LinkedVideo]:
    raw_entries = payload.get("videos", [])
    if not isinstance(raw_entries, list):
        return []
    videos: list[LinkedVideo] = []
    for item in raw_entries:
        if not isinstance(item, dict):
            continue
        try:
            videos.append(_linked_video_from_payload(item))
        except (TypeError, ValueError):
            LOGGER.warning("Ignoring malformed linked video entry in manifest payload")
    return videos


def _linked_video_sources(payload: object) -> dict[str, LinkedVideo]:
    if payload is None:
        return {}
    return {source.video_id: source for source in _linked_videos_from_payload(_json_object(payload))}


def _json_object(value: object) -> dict[str, Any]:
    decoded = json.loads(value) if isinstance(value, str) else value
    if not isinstance(decoded, dict):
        raise ValueError("Expected a JSON object in the SQL content store.")
    return decoded


def _json_list(value: object) -> list[str]:
    decoded = json.loads(value) if isinstance(value, str) else value
    if not isinstance(decoded, list) or not all(isinstance(item, str) for item in decoded):
        raise ValueError("Expected a JSON string array in the SQL content store.")
    return decoded


def _json_list_of_objects(value: object) -> list[dict[str, Any]]:
    decoded = json.loads(value) if isinstance(value, str) else value
    if not isinstance(decoded, list) or not all(isinstance(item, dict) for item in decoded):
        raise ValueError("Expected a JSON object array in the SQL content store.")
    return decoded


def _attach_chapter_transcript(
    summary: dict[str, Any],
    transcript_segments: list[dict[str, Any]],
) -> dict[str, Any]:
    """Restore per-chapter transcript expansion from current SQL transcript rows."""
    chapters = summary.get("chapters")
    if not isinstance(chapters, list):
        return summary

    assigned_segments: list[list[dict[str, Any]]] = [[] for _ in chapters]
    valid_chapters: list[tuple[int, float, float]] = []
    for index, chapter in enumerate(chapters):
        if not isinstance(chapter, dict):
            continue
        start = _as_optional_seconds(chapter.get("start_seconds"))
        end = _as_optional_seconds(chapter.get("end_seconds"))
        if start is not None and end is not None and end >= start:
            valid_chapters.append((index, start, end))

    if valid_chapters:
        valid_chapters.sort(key=lambda item: (item[1], item[2], item[0]))
        for segment in transcript_segments:
            if not isinstance(segment, dict):
                continue
            seg_start = _as_optional_seconds(segment.get("start_seconds"))
            if seg_start is None:
                continue
            target_index = _find_target_chapter_index(seg_start, valid_chapters)
            assigned_segments[target_index].append(segment)

    enriched_chapters: list[object] = []
    for index, chapter in enumerate(chapters):
        if not isinstance(chapter, dict):
            enriched_chapters.append(chapter)
            continue
        enriched_chapters.append({**chapter, "transcript_segments": assigned_segments[index]})
    return {**summary, "chapters": enriched_chapters}


def _find_target_chapter_index(
    segment_start: float,
    valid_chapters: list[tuple[int, float, float]],
) -> int:
    """将转写分段唯一归属到一个有效章节，避免边界重复或间隙/首尾静默丢弃。"""
    for chapter_index, start, end in valid_chapters:
        if start <= segment_start < end:
            return chapter_index
    first_index, first_start, _ = valid_chapters[0]
    if segment_start < first_start:
        return first_index
    last_index, last_start, _ = valid_chapters[-1]
    if segment_start >= last_start:
        return last_index
    preceding_index = first_index
    for chapter_index, start, _ in valid_chapters:
        if start <= segment_start:
            preceding_index = chapter_index
        else:
            break
    return preceding_index


def _attach_chapter_image_urls(
    summary: dict[str, Any],
    *,
    series_id: str,
    video_id: str,
) -> dict[str, Any]:
    """为已生成的章节截图补齐前端可直接读取的 API 地址。"""
    chapters = summary.get("chapters")
    if not isinstance(chapters, list):
        return summary

    enriched_chapters: list[object] = []
    for chapter in chapters:
        if not isinstance(chapter, dict):
            enriched_chapters.append(chapter)
            continue
        image_filename = chapter.get("image_filename")
        if (
            not isinstance(image_filename, str)
            or Path(image_filename).name != image_filename
            or Path(image_filename).suffix.lower() != ".jpg"
        ):
            enriched_chapters.append(chapter)
            continue
        enriched_chapters.append(
            {
                **chapter,
                "image_url": (
                    f"/api/videos/{quote(series_id, safe='')}/{quote(video_id, safe='')}"
                    f"/screenshots/{quote(image_filename, safe='')}"
                ),
            }
        )
    return {**summary, "chapters": enriched_chapters}


def _as_optional_seconds(value: object) -> float | None:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    numeric = float(value)
    return numeric if math.isfinite(numeric) else None


def _sha256_path(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as source:
        while chunk := source.read(1_048_576):
            digest.update(chunk)
    return digest.hexdigest()
