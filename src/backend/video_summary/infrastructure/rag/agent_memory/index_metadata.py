"""Lightweight RAG index metadata and signature helpers with zero LanceDB/LlamaIndex imports."""

from __future__ import annotations

import hashlib
import json
from pathlib import Path
from typing import TYPE_CHECKING

if TYPE_CHECKING:
    from backend.video_summary.infrastructure.config.settings import AgentRetrievalSettings
    from backend.video_summary.library.ports import VideoLibraryReader

INDEX_SCHEMA_VERSION = 7
INDEX_TABLE_NAME = f"agent_graph_evidence_v{INDEX_SCHEMA_VERSION}"
# Bump whenever the embedded text changes, so stored indexes are rebuilt instead of mixing formats.
EMBEDDING_TEXT_FORMAT = 3
# Keep aligned with RAG_MODEL_SPECS["embedding"].model_name without importing heavy modules here.
MANAGED_FASTEMBED_EMBEDDING_MODEL = "BAAI/bge-small-zh-v1.5"
SeriesSignature = tuple[str, ...]
SeriesSignatureMap = dict[str, SeriesSignature]


def resolve_effective_embedding_model(settings: AgentRetrievalSettings) -> str:
    """Return the active embedding model for the configured provider.

    Local FastEmbed always uses the managed local model so preserved cloud
    model fields (e.g. BAAI/bge-m3) never break cloud <-> local hot-switching.
    """
    if settings.embedding_provider == "fastembed":
        return MANAGED_FASTEMBED_EMBEDDING_MODEL
    return settings.embedding_model


def build_embedding_profile(settings: AgentRetrievalSettings) -> dict[str, object]:
    """Identity of the stored vectors; a published index whose profile differs gets rebuilt."""
    if settings.embedding_provider == "fastembed":
        return {
            "provider": "fastembed",
            "model": MANAGED_FASTEMBED_EMBEDDING_MODEL,
            "text_format": EMBEDDING_TEXT_FORMAT,
        }
    return {
        "provider": settings.embedding_provider,
        "model": settings.embedding_model,
        "endpoint": settings.embedding_endpoint,
        "dimensions": settings.embedding_dimensions,
        "text_format": EMBEDDING_TEXT_FORMAT,
    }


def _normalize_profile_for_comparison(profile: object) -> dict[str, object] | None:
    if not isinstance(profile, dict):
        return None
    if profile.get("provider") == "fastembed":
        # Legacy local profiles also serialized cloud-only endpoint/dimensions fields;
        # ignore those inert fields so valid local indexes are not needlessly rebuilt.
        return {
            "provider": "fastembed",
            "model": profile.get("model"),
            "text_format": profile.get("text_format"),
        }
    return dict(profile)


def embedding_profiles_equivalent(left: object, right: object) -> bool:
    """Compare two embedding profiles while staying compatible with legacy local profile files."""
    normalized_left = _normalize_profile_for_comparison(left)
    normalized_right = _normalize_profile_for_comparison(right)
    if normalized_left is None or normalized_right is None:
        return False
    return normalized_left == normalized_right


def has_lance_table_dir(db_uri: str, table_name: str) -> bool:
    """Fast filesystem check for a local LanceDB table directory without importing lancedb."""
    return (Path(db_uri) / f"{table_name}.lance").is_dir()


def validate_lance_table_dir(db_uri: str, table_name: str) -> None:
    """Verify a local LanceDB table directory contains at least one non-empty manifest file without importing lancedb."""
    versions_dir = Path(db_uri) / f"{table_name}.lance" / "_versions"
    if not versions_dir.is_dir() or not any(
        path.is_file() and path.stat().st_size > 0 for path in versions_dir.glob("*.manifest")
    ):
        raise ValueError("RAG LanceDB table directory is corrupted or missing version manifests.")


def _escape_lance_string(value: str) -> str:
    """把字符串中的 `\\` 与 `'` 转义，供 SQL `where` 子串拼接使用。"""
    return value.replace("\\", "\\\\").replace("'", "\\'")


def _write_signature_file(
    db_uri: str,
    table_name: str,
    signature: SeriesSignatureMap,
) -> None:
    """Cache indexed content fingerprints; durable revisions remain in SQL."""
    path = Path(db_uri) / "index-content.json"
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(
        json.dumps({"table": table_name, "series": signature}, ensure_ascii=False, sort_keys=True),
        encoding="utf-8",
    )


def _read_signature_file(
    db_uri: str,
    table_name: str,
) -> SeriesSignatureMap | None:
    """Read fingerprints belonging to this immutable index generation."""
    path = Path(db_uri) / "index-content.json"
    if not path.is_file():
        return None
    payload = json.loads(path.read_text(encoding="utf-8"))
    if not isinstance(payload, dict):
        raise ValueError("RAG content cache payload must be a JSON object.")
    if payload.get("table") != table_name:
        raise ValueError("RAG content cache does not match the index table.")
    raw_series = payload.get("series")
    if not isinstance(raw_series, dict):
        raise ValueError("RAG content cache series map is invalid.")
    result: SeriesSignatureMap = {}
    for key, values in raw_series.items():
        if not isinstance(key, str) or not isinstance(values, (list, tuple)):
            raise ValueError("RAG content cache series entry is invalid.")
        if not all(isinstance(item, str) for item in values):
            raise ValueError("RAG content cache signature entry must be a string.")
        result[key] = tuple(values)
    return result


def _get_visual_evidence(workspace: VideoLibraryReader, series_id: str, video_id: str):
    """兼容尚未实现新视觉制品读取端口的历史测试/外部工作区。"""
    reader = getattr(workspace, "get_video_visual_evidence", None)
    return reader(series_id, video_id) if callable(reader) else None


def _get_ai_summary(workspace: VideoLibraryReader, series_id: str, video_id: str):
    reader = getattr(workspace, "get_video_ai_summary", None)
    return reader(series_id, video_id) if callable(reader) else None


def _get_ai_summary_visual_evidence(workspace: VideoLibraryReader, series_id: str, video_id: str):
    reader = getattr(workspace, "get_video_ai_summary_visual_evidence", None)
    return reader(series_id, video_id) if callable(reader) else None


def _artifact_fingerprint(value: object) -> str:
    """把任意 Pydantic / dict 对象序列化为 SHA1，作为内容指纹。"""
    if value is None:
        return "0"
    if hasattr(value, "model_dump"):
        payload = value.model_dump(mode="json")
    else:
        payload = value
    encoded = json.dumps(
        payload,
        ensure_ascii=False,
        sort_keys=True,
        default=str,
        separators=(",", ":"),
    ).encode("utf-8")
    return hashlib.sha1(encoded).hexdigest()


def _build_video_signature(workspace: VideoLibraryReader, series, video) -> str:
    artifacts = (
        workspace.get_video_summary(series.id, video.id),
        workspace.get_video_transcript(series.id, video.id),
        workspace.get_video_notes(series.id, video.id),
        workspace.get_video_knowledge_cards(series.id, video.id),
        _get_visual_evidence(workspace, series.id, video.id),
        _get_ai_summary(workspace, series.id, video.id),
        _get_ai_summary_visual_evidence(workspace, series.id, video.id),
        (series.title, video.title),
    )
    return f"{series.id}:{video.id}:{video.status}:{int(video.processed)}:" + ":".join(
        _artifact_fingerprint(value) for value in artifacts
    )
