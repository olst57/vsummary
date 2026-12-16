"""Inspect published indexes without loading an embedding model or rebuilding data."""

from __future__ import annotations

import json
import logging

from backend.video_summary.infrastructure.rag.agent_memory.index_metadata import (
    INDEX_TABLE_NAME,
    _build_video_signature,
    _escape_lance_string,
    _read_signature_file,
    embedding_profiles_equivalent,
    has_lance_table_dir,
    validate_lance_table_dir,
)


LOGGER = logging.getLogger(__name__)


def _extract_stored_video_ids(series_id: str, stored_series: tuple[str, ...]) -> frozenset[str]:
    prefix = f"{series_id}:"
    prefix_len = len(prefix)
    video_ids: set[str] = set()
    for entry in stored_series:
        if not isinstance(entry, str) or not entry.startswith(prefix):
            continue
        rest = entry[prefix_len:]
        video_id, sep, _ = rest.partition(":")
        if sep and video_id:
            video_ids.add(video_id)
    return frozenset(video_ids)


def inspect_index_health(*, workspace, plan, embedding_profile, series_id: str | None = None):
    index_state = "missing"
    signatures = {}
    error = None
    profile_stale = False
    indexed_video_ids = set()
    stored_series: tuple[str, ...] = ()
    stored_set: frozenset[str] = frozenset()
    stored_video_ids: frozenset[str] = frozenset()
    series = None
    if series_id:
        series = next((item for item in workspace.list_series() if item.id == series_id), None)
        if series is None:
            raise LookupError("series not found")
    try:
        if plan.generation:
            index_dir = workspace.cache_root / "rag-index" / plan.generation
            if index_dir.is_dir() and has_lance_table_dir(str(index_dir), INDEX_TABLE_NAME):
                validate_lance_table_dir(str(index_dir), INDEX_TABLE_NAME)
                stored = _read_signature_file(str(index_dir), INDEX_TABLE_NAME)
                profile_path = index_dir / "embedding-profile.json"
                if stored is not None and profile_path.is_file():
                    signatures = stored
                    profile = json.loads(profile_path.read_text(encoding="utf-8"))
                    profile_stale = not embedding_profiles_equivalent(profile, embedding_profile)
                    index_state = "stale" if (
                        plan.revision > plan.completed_revision or profile_stale
                    ) else "ready"
                    if series is not None:
                        stored_series = signatures.get(series.id, ())
                        stored_set = frozenset(stored_series)
                        stored_video_ids = _extract_stored_video_ids(series.id, stored_series)
                        videos_to_probe = [
                            video
                            for video in series.videos
                            if (video.processed or video.has_transcript)
                            and video.id in stored_video_ids
                        ]
                        if videos_to_probe:
                            import lancedb

                            table = lancedb.connect(str(index_dir)).open_table(INDEX_TABLE_NAME)
                            for video in videos_to_probe:
                                where = (
                                    f"metadata.series_id = '{_escape_lance_string(series.id)}' "
                                    f"AND metadata.video_id = '{_escape_lance_string(video.id)}'"
                                )
                                if table.count_rows(where):
                                    indexed_video_ids.add(video.id)
    except (OSError, ValueError, KeyError, RuntimeError, TypeError):
        LOGGER.exception("Published RAG index inspection failed")
        index_state = "failed"
        error = "检索索引无法读取，请重建索引。"

    video_states = {}
    if series is not None:
        for video in series.videos:
            if not video.processed and not video.has_transcript:
                video_states[video.id] = "not_required"
                continue
            if index_state in {"missing", "failed"}:
                video_states[video.id] = index_state
                continue
            if video.id not in indexed_video_ids or video.id not in stored_video_ids:
                video_states[video.id] = "missing"
            elif profile_stale or _build_video_signature(workspace, series, video) not in stored_set:
                video_states[video.id] = "stale"
            else:
                video_states[video.id] = "ready"
        if index_state == "ready" and any(value in {"missing", "stale"} for value in video_states.values()):
            index_state = "stale"
    return {"index_state": index_state, "video_states": video_states, "series_id": series_id,
        "requested_revision": plan.revision, "completed_revision": plan.completed_revision,
        "generation": plan.generation, "index_error": error}
