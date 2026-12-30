"""将现有生成工作流的临时文件结果发布到 SQL。"""

from __future__ import annotations

from dataclasses import dataclass
import io
import json
import logging
import shutil
from pathlib import Path
from typing import Callable
from uuid import uuid4

from sqlalchemy import text
from sqlalchemy.orm import Session, sessionmaker

from backend.core.blob_store import BlobReference, BlobStoreError
from backend.core.citations import CitationReference
from backend.core.ids import new_ulid
from backend.core.preferences import current_preferences, normalize_ai_summary_template
from backend.video_summary.domain.models import ManualTranscriptInput
from backend.video_summary.generation.cancellation import GenerationCancellationContext
from backend.video_summary.generation.errors import MediaSourceUnavailableError
from backend.video_summary.generation.ports import ProgressReporter
from backend.video_summary.infrastructure.persistence.execution_context import (
    ContentVersionConflictError,
    observe_video_version,
    require_execution_lease,
)
from backend.video_summary.infrastructure.persistence.models import Artifact
from backend.video_summary.infrastructure.persistence.sql_video_workspace import SqlVideoWorkspace
from backend.video_summary.infrastructure.video_summary_workflow import ConfiguredVideoSummaryWorkflow
from backend.video_summary.infrastructure.mindmap_workflow import ConfiguredMindmapWorkflow
from backend.video_summary.infrastructure.series_mindmap_workflow import ConfiguredSeriesMindmapWorkflow


LOGGER = logging.getLogger(__name__)

_MANUAL_SRT_SOURCE_TYPES = ("manual", "manual_srt")
_REUSABLE_GENERATED_SOURCE_TYPES = ("generated", "legacy")


@dataclass(frozen=True)
class _ExistingTranscriptState:
    source_type: str
    raw_srt_artifact_id: str | None
    language: str
    duration_ms: int | None
    segments: tuple[dict[str, object], ...]
    raw_srt_blob: BlobReference | None


def _workspace_session_factory(workspace: object) -> sessionmaker[Session] | None:
    session_factory = getattr(workspace, "session_factory", None)
    return session_factory if isinstance(session_factory, sessionmaker) else None


class SqlBackedVideoSummaryGenerator:
    """运行既有工作流到临时目录，再发布其 JSON 结果到 SQL。"""

    def __init__(
        self,
        *,
        workspace: SqlVideoWorkspace,
        workflow: ConfiguredVideoSummaryWorkflow,
        temp_root: Path,
        default_ai_summary_template: Callable[[], str] | None = None,
    ) -> None:
        self._workspace = workspace
        self._workflow = workflow
        self._temp_root = temp_root
        self._default_ai_summary_template = default_ai_summary_template

    async def run(
        self,
        *,
        series_id: str,
        video_id: str,
        progress_reporter: ProgressReporter | None = None,
        cancellation: GenerationCancellationContext | None = None,
        transcript_enhancement_enabled: bool | None = None,
        manual_transcript: ManualTranscriptInput | None = None,
        use_saved_manual_transcript: bool = True,
        processing_mode: str = "summary",
        ai_summary_template: str | None = None,
        job_id: str | None = None,
        worker_id: str | None = None,
        lease_token: str | None = None,
    ) -> None:
        if progress_reporter is not None:
            progress_reporter.update("prepare", 1.0, "正在准备生成素材")
        source = self._workspace.get_video_source(series_id, video_id)
        if source is None:
            raise MediaSourceUnavailableError("视频原媒体不可用，请重新上传后再处理。")
        if ai_summary_template is None:
            # Priority chain: explicit arg -> Cloud user preference -> live local settings -> "general".
            pref_template = (current_preferences() or {}).get("ai_summary_template")
            if isinstance(pref_template, str) and pref_template.strip():
                ai_summary_template = normalize_ai_summary_template(pref_template)
            elif self._default_ai_summary_template is not None:
                ai_summary_template = normalize_ai_summary_template(self._default_ai_summary_template())
            else:
                ai_summary_template = "general"
        else:
            ai_summary_template = normalize_ai_summary_template(ai_summary_template)
        session_factory = _workspace_session_factory(self._workspace)
        existing_transcript = (
            self._load_existing_transcript_state(session_factory, series_id=series_id, video_id=video_id)
            if session_factory is not None
            else None
        )
        output_dir = self._temp_root / "generation" / video_id / uuid4().hex
        cache_dir = self._workspace.cache_root / "generation-stages" / video_id
        try:
            (
                resolved_source_type,
                resolved_raw_srt_artifact_id,
                persist_new_manual_srt,
                artifact_id_to_cleanup,
            ) = self._hydrate_existing_transcript(
                output_dir=output_dir,
                title=source.title,
                existing=existing_transcript,
                manual_transcript=manual_transcript,
                use_saved_manual_transcript=use_saved_manual_transcript,
                processing_mode=processing_mode,
            )
            workflow_kwargs: dict[str, object] = {
                "cache_dir": cache_dir,
                "source_url": source.source_url,
                "title": source.title,
                "progress_reporter": progress_reporter,
                "transcript_enhancement_enabled": transcript_enhancement_enabled,
                "manual_transcript": manual_transcript,
                "use_saved_manual_transcript": use_saved_manual_transcript,
                "processing_mode": processing_mode,
                "ai_summary_template": ai_summary_template,
            }
            if cancellation is not None:
                workflow_kwargs["cancellation"] = cancellation
            await self._workflow.run(source.source_path, output_dir, **workflow_kwargs)
            transcript_path = output_dir / "transcript.cleaned.json"
            summary_path = output_dir / "summary.json"
            if not transcript_path.is_file():
                raise RuntimeError("Generation completed without a transcript artifact.")
            transcript = json.loads(transcript_path.read_text(encoding="utf-8"))
            if processing_mode == "transcript":
                summary = None
            else:
                if not summary_path.is_file():
                    raise RuntimeError("Generation completed without a summary artifact.")
                summary = json.loads(summary_path.read_text(encoding="utf-8"))

            newly_persisted_artifact: tuple[str, BlobReference] | None = None
            if persist_new_manual_srt and manual_transcript is not None and session_factory is not None:
                newly_persisted_artifact = self._persist_manual_srt_artifact(
                    session_factory,
                    video_id=video_id,
                    raw_srt=manual_transcript.raw_srt,
                )
                resolved_raw_srt_artifact_id = newly_persisted_artifact[0]

            payload = {
                "transcript": {
                    "language": str(transcript.get("language") or "und"),
                    "source_type": resolved_source_type,
                    "duration_ms": round(float(transcript.get("duration_seconds") or 0) * 1000),
                    "raw_srt_artifact_id": resolved_raw_srt_artifact_id,
                    "segments": [
                        {"start_ms": round(float(item["start_seconds"]) * 1000), "end_ms": round(float(item["end_seconds"]) * 1000), "text": str(item["text"])}
                        for item in transcript.get("segments", []) if isinstance(item, dict)
                    ],
                },
                "summary": None if summary is None else {
                    "title": str(summary.get("title") or source.title),
                    "markdown": (output_dir / "summary.md").read_text(encoding="utf-8") if (output_dir / "summary.md").is_file() else "",
                    "payload": summary,
                    "chapters": _chapters(summary),
                },
            }
            try:
                if job_id is None:
                    self._workspace._publish_manual_content(series_id, video_id, payload, "generate")
                else:
                    if not worker_id or not lease_token:
                        raise ValueError("Worker-owned generation requires worker_id and lease_token.")
                    self._workspace.publish_generated_content(
                        series_id=series_id,
                        video_id=video_id,
                        job_id=job_id,
                        worker_id=worker_id,
                        lease_token=lease_token,
                        payload=payload,
                    )
            except Exception:
                if newly_persisted_artifact is not None and session_factory is not None:
                    self._delete_unreferenced_artifact(
                        session_factory,
                        video_id=video_id,
                        artifact_id=newly_persisted_artifact[0],
                        fallback_blob=newly_persisted_artifact[1],
                    )
                raise

            if (
                artifact_id_to_cleanup is not None
                and artifact_id_to_cleanup != resolved_raw_srt_artifact_id
                and session_factory is not None
            ):
                self._delete_unreferenced_artifact(
                    session_factory,
                    video_id=video_id,
                    artifact_id=artifact_id_to_cleanup,
                )

            published_version = (
                self._resolve_published_content_version(
                    session_factory,
                    video_id=video_id,
                    job_id=job_id,
                )
                if session_factory is not None
                else None
            )
            if published_version is not None:
                observe_video_version(video_id, published_version, published=True)

            for image in (output_dir / "screenshots").glob("*.jpg") if (output_dir / "screenshots").is_dir() else []:
                self._workspace.save_binary_artifact(video_id=video_id, kind="screenshot", source_path=image)
            for image in (output_dir / "frames").glob("*.jpg") if (output_dir / "frames").is_dir() else []:
                self._workspace.save_binary_artifact(video_id=video_id, kind="note_frame", source_path=image)
            for manifest in _iter_visual_frame_pool_manifests(output_dir=output_dir, cache_dir=cache_dir):
                pool = json.loads(manifest.read_text(encoding='utf-8'))
                image_paths: list[Path] = []
                for filename in pool.get('images', []):
                    if not isinstance(filename, str) or Path(filename).name != filename:
                        raise ValueError('Invalid visual frame-pool filename.')
                    grid_path = manifest.parent / 'grids' / filename
                    flat_path = manifest.parent / filename
                    resolved = grid_path if grid_path.is_file() else flat_path
                    if not resolved.is_file():
                        image_paths = []
                        break
                    image_paths.append(resolved)
                if not image_paths:
                    continue
                for image_path in image_paths:
                    self._workspace.save_generated_artifact(
                        video_id=video_id,
                        kind='visual_frame',
                        source_path=image_path,
                        media_type='image/jpeg',
                    )
                self._workspace.save_generated_artifact(
                    video_id=video_id,
                    kind='visual_frame_manifest',
                    source_path=manifest,
                    media_type='application/json',
                )
                break
            ai_summary_path = output_dir / "ai_summary.json"
            if processing_mode != "transcript" and ai_summary_path.is_file():
                if (
                    session_factory is not None
                    and published_version is not None
                    and not self._video_content_version_matches(
                        session_factory,
                        video_id=video_id,
                        expected_version=published_version,
                    )
                ):
                    LOGGER.warning(
                        "Skipping stale AI summary save for video %s (published content_version=%s is no longer current).",
                        video_id,
                        published_version,
                    )
                else:
                    ai_summary = json.loads(ai_summary_path.read_text(encoding="utf-8"))
                    parsed_citations: list[CitationReference] = []
                    for item in ai_summary.get("citations", []):
                        if not isinstance(item, dict):
                            continue
                        citation = CitationReference.model_validate(item)
                        if any(not slot.video_id for slot in citation.slots):
                            citation = citation.model_copy(
                                update={
                                    "slots": [
                                        slot.model_copy(update={"video_id": video_id}) if not slot.video_id else slot
                                        for slot in citation.slots
                                    ]
                                }
                            )
                        parsed_citations.append(citation)
                    ai_summary_saved = False
                    try:
                        self._workspace.save_video_ai_summary(
                            series_id,
                            video_id,
                            title=str(ai_summary.get("title") or source.title),
                            content=str(ai_summary.get("content") or ""),
                            citations=parsed_citations,
                            template=normalize_ai_summary_template(ai_summary.get("template") or ai_summary_template),
                        )
                        ai_summary_saved = True
                    except ContentVersionConflictError:
                        LOGGER.warning(
                            "Skipped stale AI summary save for video %s due to concurrent content_version drift (expected=%s).",
                            video_id,
                            published_version,
                        )
                    evidence_path = output_dir / "ai_summary.visual_evidence.json"
                    if ai_summary_saved and evidence_path.is_file():
                        if (
                            session_factory is not None
                            and published_version is not None
                            and not self._video_content_version_matches(
                                session_factory,
                                video_id=video_id,
                                expected_version=published_version,
                            )
                        ):
                            LOGGER.warning(
                                "Skipping stale AI summary visual evidence save for video %s (published content_version=%s is no longer current).",
                                video_id,
                                published_version,
                            )
                        else:
                            evidence = json.loads(evidence_path.read_text(encoding="utf-8"))
                            from backend.video_summary.library.models import AiSummaryVisualEvidenceDTO

                            try:
                                self._workspace.save_video_ai_summary_visual_evidence(
                                    series_id,
                                    video_id,
                                    frames=[
                                        AiSummaryVisualEvidenceDTO(
                                            timestamp_seconds=float(item["timestamp_seconds"]),
                                            text=str(item["text"]),
                                        )
                                        for item in evidence.get("frames", [])
                                        if isinstance(item, dict)
                                        and isinstance(item.get("timestamp_seconds"), (int, float))
                                        and isinstance(item.get("text"), str)
                                        and item["text"].strip()
                                    ],
                                )
                            except ContentVersionConflictError:
                                LOGGER.warning(
                                    "Skipped stale AI summary visual evidence save for video %s due to concurrent content_version drift (expected=%s).",
                                    video_id,
                                    published_version,
                                )
        finally:
            shutil.rmtree(output_dir, ignore_errors=True)

    def _load_existing_transcript_state(
        self,
        session_factory: sessionmaker[Session],
        *,
        series_id: str,
        video_id: str,
    ) -> _ExistingTranscriptState | None:
        with session_factory() as session:
            row = session.execute(
                text(
                    """SELECT t.source_type, t.raw_srt_artifact_id, t.language, t.duration_ms
                    FROM transcripts t
                    JOIN videos v ON v.id = t.video_id
                    JOIN series s ON s.id = v.series_id
                    WHERE t.video_id = :video
                      AND v.series_id = :series
                      AND s.workspace_id = :workspace
                      AND v.deleted_at IS NULL
                      AND s.deleted_at IS NULL"""
                ),
                {
                    "video": video_id,
                    "series": series_id,
                    "workspace": self._workspace.workspace_id,
                },
            ).mappings().first()
            if row is None:
                return None
            segment_rows = session.execute(
                text(
                    """SELECT start_ms, end_ms, text
                    FROM transcript_segments
                    WHERE video_id = :video
                    ORDER BY ordinal"""
                ),
                {"video": video_id},
            ).mappings().all()
            raw_srt_artifact_id = row["raw_srt_artifact_id"]
            raw_srt_blob: BlobReference | None = None
            if raw_srt_artifact_id:
                artifact_row = session.execute(
                    text(
                        """SELECT blob_key, sha256, byte_size, media_type
                        FROM artifacts
                        WHERE id = :artifact_id
                          AND workspace_id = :workspace
                          AND video_id = :video"""
                    ),
                    {
                        "artifact_id": raw_srt_artifact_id,
                        "workspace": self._workspace.workspace_id,
                        "video": video_id,
                    },
                ).mappings().first()
                if artifact_row is not None:
                    raw_srt_blob = BlobReference(
                        key=artifact_row["blob_key"],
                        sha256=artifact_row["sha256"],
                        byte_size=int(artifact_row["byte_size"]),
                        content_type=artifact_row["media_type"],
                    )
        segments = tuple(
            {
                "start_seconds": int(item["start_ms"]) / 1000.0,
                "end_seconds": int(item["end_ms"]) / 1000.0,
                "text": str(item["text"]).strip(),
            }
            for item in segment_rows
            if str(item["text"] or "").strip()
        )
        return _ExistingTranscriptState(
            source_type=str(row["source_type"] or "generated"),
            raw_srt_artifact_id=str(raw_srt_artifact_id) if raw_srt_artifact_id else None,
            language=str(row["language"] or "und"),
            duration_ms=int(row["duration_ms"]) if row["duration_ms"] is not None else None,
            segments=segments,
            raw_srt_blob=raw_srt_blob,
        )

    def _hydrate_existing_transcript(
        self,
        *,
        output_dir: Path,
        title: str,
        existing: _ExistingTranscriptState | None,
        manual_transcript: ManualTranscriptInput | None,
        use_saved_manual_transcript: bool,
        processing_mode: str,
    ) -> tuple[str, str | None, bool, str | None]:
        """Hydrate SQL transcript / manual SRT into ``output_dir`` before workflow execution.

        Returns ``(source_type, raw_srt_artifact_id, persist_new_manual_srt, artifact_id_to_cleanup)``.
        """
        previous_artifact_id = existing.raw_srt_artifact_id if existing is not None else None

        # Case A: new manual SRT uploaded in this run.
        if manual_transcript is not None:
            return "manual_srt", None, True, previous_artifact_id

        # Case C: restore-auto-and-generate (force fresh subtitle/ASR extraction and clear old manual SRT).
        if not use_saved_manual_transcript:
            return "generated", None, False, previous_artifact_id

        if existing is None:
            return "generated", None, False, None

        # Case B1: user-edited transcript takes precedence over any older uploaded raw SRT.
        if existing.source_type == "manual_edited" and existing.segments:
            if processing_mode != "transcript":
                self._write_cleaned_transcript(output_dir, title=title, existing=existing)
                return "manual_edited", existing.raw_srt_artifact_id, False, None
            return "generated", None, False, previous_artifact_id

        # Case B2: saved manual SRT hydrated from BlobStore into output_dir/transcript.manual.srt.
        if existing.source_type in _MANUAL_SRT_SOURCE_TYPES or existing.raw_srt_artifact_id is not None:
            if existing.raw_srt_artifact_id and existing.raw_srt_blob is not None:
                if self._hydrate_manual_srt(output_dir, existing.raw_srt_blob):
                    return "manual_srt", existing.raw_srt_artifact_id, False, None
            if existing.segments and processing_mode != "transcript":
                self._write_cleaned_transcript(output_dir, title=title, existing=existing)
                return "manual_srt", existing.raw_srt_artifact_id, False, None
            return "generated", None, False, previous_artifact_id

        # Case B3: reuse existing generated/legacy SQL transcript for summary runs without re-running ASR.
        if existing.segments and processing_mode != "transcript":
            self._write_cleaned_transcript(output_dir, title=title, existing=existing)
            preserved_source_type = (
                existing.source_type if existing.source_type in _REUSABLE_GENERATED_SOURCE_TYPES else "generated"
            )
            return preserved_source_type, None, False, None

        return "generated", None, False, previous_artifact_id

    def _write_cleaned_transcript(
        self,
        output_dir: Path,
        *,
        title: str,
        existing: _ExistingTranscriptState,
    ) -> None:
        output_dir.mkdir(parents=True, exist_ok=True)
        duration_seconds = (
            existing.duration_ms / 1000.0
            if existing.duration_ms is not None
            else max((float(seg["end_seconds"]) for seg in existing.segments), default=0.0)
        )
        payload = {
            "title": title,
            "language": existing.language or "und",
            "duration_seconds": duration_seconds,
            "segments": list(existing.segments),
        }
        (output_dir / "transcript.cleaned.json").write_text(
            json.dumps(payload, ensure_ascii=False, indent=2),
            encoding="utf-8",
        )

    def _hydrate_manual_srt(self, output_dir: Path, blob_ref: BlobReference) -> bool:
        try:
            with self._workspace.blob_store.open(blob_ref) as stream:
                raw_bytes = stream.read()
        except (BlobStoreError, OSError):
            LOGGER.warning("Failed to hydrate manual SRT blob %s", blob_ref.key, exc_info=True)
            return False
        output_dir.mkdir(parents=True, exist_ok=True)
        (output_dir / "transcript.manual.srt").write_bytes(raw_bytes)
        return True

    def _persist_manual_srt_artifact(
        self,
        session_factory: sessionmaker[Session],
        *,
        video_id: str,
        raw_srt: str,
    ) -> tuple[str, BlobReference]:
        artifact_id = new_ulid()
        raw_bytes = raw_srt.encode("utf-8")
        staged = self._workspace.blob_store.put_staging(
            job_id=f"manual_srt_{artifact_id}",
            source=io.BytesIO(raw_bytes),
            content_type="application/x-subrip",
        )
        try:
            reference = self._workspace.blob_store.commit(
                staged,
                object_key=f"artifacts/{video_id}/manual_srt/{artifact_id}/transcript.manual.srt",
            )
        except Exception:
            try:
                self._workspace.blob_store.discard_staging(staged)
            except Exception:
                LOGGER.warning("Failed to discard staged manual_srt blob", exc_info=True)
            raise
        try:
            with session_factory.begin() as session:
                require_execution_lease(session, self._workspace.workspace_id)
                session.add(
                    Artifact(
                        id=artifact_id,
                        workspace_id=self._workspace.workspace_id,
                        video_id=video_id,
                        content_version=None,
                        kind="manual_srt",
                        blob_key=reference.key,
                        sha256=reference.sha256,
                        byte_size=reference.byte_size,
                        media_type=reference.content_type,
                    )
                )
        except Exception:
            try:
                self._workspace.blob_store.delete(reference)
            except Exception:
                LOGGER.warning("Failed to delete orphaned manual_srt blob %s", reference.key, exc_info=True)
            raise
        return artifact_id, reference

    def _delete_unreferenced_artifact(
        self,
        session_factory: sessionmaker[Session],
        *,
        video_id: str,
        artifact_id: str,
        fallback_blob: BlobReference | None = None,
    ) -> None:
        blob_to_delete: BlobReference | None = None
        try:
            with session_factory.begin() as session:
                referenced = session.execute(
                    text("SELECT 1 FROM transcripts WHERE raw_srt_artifact_id = :artifact_id LIMIT 1"),
                    {"artifact_id": artifact_id},
                ).scalar()
                if referenced is not None:
                    return
                row = session.execute(
                    text(
                        """SELECT blob_key, sha256, byte_size, media_type
                        FROM artifacts
                        WHERE id = :artifact_id
                          AND workspace_id = :workspace
                          AND video_id = :video"""
                    ),
                    {
                        "artifact_id": artifact_id,
                        "workspace": self._workspace.workspace_id,
                        "video": video_id,
                    },
                ).mappings().first()
                if row is not None:
                    session.execute(
                        text(
                            """DELETE FROM artifacts
                            WHERE id = :artifact_id
                              AND workspace_id = :workspace
                              AND video_id = :video"""
                        ),
                        {
                            "artifact_id": artifact_id,
                            "workspace": self._workspace.workspace_id,
                            "video": video_id,
                        },
                    )
                    blob_to_delete = BlobReference(
                        key=row["blob_key"],
                        sha256=row["sha256"],
                        byte_size=int(row["byte_size"]),
                        content_type=row["media_type"],
                    )
                elif fallback_blob is not None:
                    blob_to_delete = fallback_blob
        except Exception:
            LOGGER.warning(
                "Failed to clean up unreferenced manual_srt artifact %s for video %s",
                artifact_id,
                video_id,
                exc_info=True,
            )
            return
        if blob_to_delete is not None:
            try:
                self._workspace.blob_store.delete(blob_to_delete)
            except Exception:
                LOGGER.warning(
                    "Failed to delete unreferenced manual_srt blob %s for video %s",
                    blob_to_delete.key,
                    video_id,
                    exc_info=True,
                )

    def _resolve_published_content_version(
        self,
        session_factory: sessionmaker[Session],
        *,
        video_id: str,
        job_id: str | None,
    ) -> int | None:
        with session_factory() as session:
            if job_id is not None:
                version = session.execute(
                    text("SELECT result_content_version FROM jobs WHERE id = :job_id"),
                    {"job_id": job_id},
                ).scalar()
                if version is not None:
                    return int(version)
            else:
                version = session.execute(
                    text(
                        """SELECT result_content_version
                        FROM jobs
                        WHERE workspace_id = :workspace
                          AND resource_id = :video
                          AND operation = 'generate'
                          AND status = 'succeeded'
                          AND result_content_version IS NOT NULL
                        ORDER BY id DESC
                        LIMIT 1"""
                    ),
                    {"workspace": self._workspace.workspace_id, "video": video_id},
                ).scalar()
                if version is not None:
                    return int(version)
            version = session.execute(
                text(
                    """SELECT v.content_version
                    FROM videos v
                    JOIN series s ON s.id = v.series_id
                    WHERE v.id = :video
                      AND s.workspace_id = :workspace
                      AND v.deleted_at IS NULL
                      AND s.deleted_at IS NULL"""
                ),
                {"video": video_id, "workspace": self._workspace.workspace_id},
            ).scalar()
        return int(version) if version is not None else None

    def _video_content_version_matches(
        self,
        session_factory: sessionmaker[Session],
        *,
        video_id: str,
        expected_version: int,
    ) -> bool:
        with session_factory() as session:
            actual = session.execute(
                text(
                    """SELECT v.content_version
                    FROM videos v
                    JOIN series s ON s.id = v.series_id
                    WHERE v.id = :video
                      AND s.workspace_id = :workspace
                      AND v.deleted_at IS NULL
                      AND s.deleted_at IS NULL"""
                ),
                {"video": video_id, "workspace": self._workspace.workspace_id},
            ).scalar()
        return actual is not None and int(actual) == expected_version


class SqlBackedVideoMindmapGenerator:
    """保留既有 LLM 导图生成，最终只把临时 JSON 发布至 SQL。"""

    def __init__(self, *, workspace: SqlVideoWorkspace, workflow: ConfiguredMindmapWorkflow, temp_root: Path) -> None:
        self._workspace = workspace
        self._workflow = workflow
        self._temp_root = temp_root

    async def run(self, *, series_id: str, video_id: str, summary_data: dict[str, object], transcript_text: str = "", visual_evidence_text: str = "", visual_frame_paths=None, progress_reporter=None, max_depth: int | None = None) -> None:
        title = self._workspace.get_video_title(series_id, video_id)
        if title is None:
            raise LookupError(f"video not found '{series_id}/{video_id}'")
        output_dir = self._temp_root / "mindmap" / video_id / uuid4().hex
        try:
            await self._workflow.run(None, output_dir, summary_data, title=title, transcript_text=transcript_text, visual_evidence_text=visual_evidence_text, visual_frame_paths=visual_frame_paths, progress_reporter=progress_reporter, max_depth=max_depth)
            path = output_dir / "mindmap.json"
            if not path.is_file():
                raise RuntimeError("Mindmap generation completed without a mindmap artifact.")
            self._workspace.save_video_mindmap(series_id, video_id, mindmap=json.loads(path.read_text(encoding="utf-8")))
        finally:
            shutil.rmtree(output_dir, ignore_errors=True)


class SqlBackedSeriesMindmapGenerator:
    """系列导图工作流仅使用临时目录，最终结果写入 SQL。"""

    def __init__(self, *, workspace: SqlVideoWorkspace, workflow: ConfiguredSeriesMindmapWorkflow, temp_root: Path) -> None:
        self._workspace = workspace
        self._workflow = workflow
        self._temp_root = temp_root

    async def run(self, *, series_id: str, series_title: str, catalog: dict[str, object] | None, video_summaries: list[dict[str, object]], progress_reporter=None, max_depth: int | None = None) -> None:
        output_dir = self._temp_root / "series-mindmap" / series_id / uuid4().hex
        try:
            await self._workflow.run(output_dir, series_title, catalog, video_summaries, progress_reporter=progress_reporter, max_depth=max_depth)
            path = output_dir / "mindmap.json"
            if not path.is_file():
                raise RuntimeError("Series mindmap generation completed without a mindmap artifact.")
            self._workspace.save_series_mindmap(series_id, mindmap=json.loads(path.read_text(encoding="utf-8")))
        finally:
            shutil.rmtree(output_dir, ignore_errors=True)


def _iter_visual_frame_pool_manifests(*, output_dir: Path, cache_dir: Path) -> list[Path]:
    """Locate visual frame-pool manifests written to cache_dir (or output_dir), newest first."""
    candidates: list[Path] = []
    seen: set[Path] = set()
    for base_dir in (output_dir, cache_dir):
        pool_root = base_dir / "visual_frame_pool"
        if not pool_root.is_dir():
            continue
        for manifest in pool_root.glob("*/manifest.json"):
            resolved = manifest.resolve()
            if resolved not in seen and manifest.is_file():
                seen.add(resolved)
                candidates.append(manifest)
    candidates.sort(key=lambda path: path.stat().st_mtime_ns, reverse=True)
    return candidates


def _chapters(summary: dict[str, object]) -> list[dict[str, object]]:
    result = []
    for item in summary.get("chapters", []) if isinstance(summary.get("chapters"), list) else []:
        if isinstance(item, dict):
            result.append({"title": str(item.get("title") or "Untitled"), "start_ms": round(float(item["start_seconds"]) * 1000) if isinstance(item.get("start_seconds"), (int, float)) else None, "end_ms": round(float(item["end_seconds"]) * 1000) if isinstance(item.get("end_seconds"), (int, float)) else None, "body": str(item.get("summary") or ""), "payload": item})
    return result
