"""将现有生成工作流的临时文件结果发布到 SQL。"""

from __future__ import annotations
from backend.video_summary.generation.errors import MediaSourceUnavailableError

import json
import shutil
from pathlib import Path
from typing import Callable
from uuid import uuid4

from backend.core.citations import CitationReference
from backend.core.preferences import current_preferences, normalize_ai_summary_template
from backend.video_summary.domain.models import ManualTranscriptInput
from backend.video_summary.generation.cancellation import GenerationCancellationContext
from backend.video_summary.generation.ports import ProgressReporter
from backend.video_summary.infrastructure.persistence.sql_video_workspace import SqlVideoWorkspace
from backend.video_summary.infrastructure.video_summary_workflow import ConfiguredVideoSummaryWorkflow
from backend.video_summary.infrastructure.mindmap_workflow import ConfiguredMindmapWorkflow
from backend.video_summary.infrastructure.series_mindmap_workflow import ConfiguredSeriesMindmapWorkflow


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
        output_dir = self._temp_root / "generation" / video_id / uuid4().hex
        cache_dir = self._workspace.cache_root / "generation-stages" / video_id
        try:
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
            payload = {
                "transcript": {
                    "language": str(transcript.get("language") or "und"),
                    "source_type": "generated",
                    "duration_ms": round(float(transcript.get("duration_seconds") or 0) * 1000),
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
            if ai_summary_path.is_file():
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
                self._workspace.save_video_ai_summary(
                    series_id,
                    video_id,
                    title=str(ai_summary.get("title") or source.title),
                    content=str(ai_summary.get("content") or ""),
                    citations=parsed_citations,
                    template=normalize_ai_summary_template(ai_summary.get("template") or ai_summary_template),
                )
                evidence_path = output_dir / "ai_summary.visual_evidence.json"
                if evidence_path.is_file():
                    evidence = json.loads(evidence_path.read_text(encoding="utf-8"))
                    from backend.video_summary.library.models import AiSummaryVisualEvidenceDTO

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
        finally:
            shutil.rmtree(output_dir, ignore_errors=True)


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
