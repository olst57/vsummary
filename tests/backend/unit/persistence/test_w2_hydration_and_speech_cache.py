from __future__ import annotations

import asyncio
from datetime import datetime, timezone
import json
from pathlib import Path
import sqlite3
from unittest.mock import Mock

import pytest
from sqlalchemy import create_engine, event, literal, select, text
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from backend.core.errors import UserVisibleError
from backend.core.ids import new_ulid
from backend.video_summary.domain.models import (
    ManualTranscriptInput,
    SummaryDocument,
    Transcript as DomainTranscript,
    TranscriptSegment as DomainTranscriptSegment,
)
from backend.video_summary.generation.stage_cache import GenerationStageCache
from backend.video_summary.generation.usecases.generate_summary import GenerateVideoSummary
from backend.video_summary.infrastructure.persistence.execution_context import (
    ContentVersionConflictError,
    bind_execution_claim,
)
from backend.video_summary.infrastructure.persistence.file_blob_store import FileBlobStore
from backend.video_summary.infrastructure.persistence.job_repository import SqlJobRepository
from backend.video_summary.infrastructure.persistence.models import (
    Artifact,
    Base,
    ExternalMediaReference,
    Series,
    Transcript,
    TranscriptSegment,
    Video,
    Workspace,
)
from backend.video_summary.infrastructure.persistence.sql_generation_adapters import (
    SqlBackedVideoSummaryGenerator,
)
from backend.video_summary.infrastructure.persistence.sql_rag_source import SqlRagSourceRepository
from backend.video_summary.infrastructure.persistence.sql_video_workspace import SqlVideoWorkspace
from backend.video_summary.infrastructure.storage.temporary_generation_artifact_store import (
    TemporaryGenerationArtifactStore,
)
from backend.video_summary.infrastructure.subtitle_transcripts import (
    CleanedTranscriptProvider,
    ManualSrtTranscriptProvider,
    parse_srt_transcript,
)


_SRT_V1 = """1
00:00:00,000 --> 00:00:03,000
第一版人工字幕第一句

2
00:00:03,000 --> 00:00:06,000
第一版人工字幕第二句
"""

_SRT_V2 = """1
00:00:00,000 --> 00:00:04,000
第二版人工字幕内容
"""


def _make_sqlite_session_factory():
    engine = create_engine(
        "sqlite+pysqlite:///:memory:",
        future=True,
        connect_args={
            "check_same_thread": False,
            "detect_types": sqlite3.PARSE_DECLTYPES | sqlite3.PARSE_COLNAMES,
        },
        poolclass=StaticPool,
    )

    @event.listens_for(engine, "connect")
    def _configure_sqlite(dbapi_connection, _connection_record):
        cursor = dbapi_connection.cursor()
        cursor.execute("PRAGMA foreign_keys=ON")
        cursor.close()
        dbapi_connection.create_function(
            "NOW",
            0,
            lambda: datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M:%S"),
        )

    @event.listens_for(engine, "before_cursor_execute", retval=True)
    def _strip_mysql_for_update(_conn, _cursor, statement, parameters, _context, _executemany):
        if " FOR UPDATE" in statement:
            statement = statement.replace(" FOR UPDATE", "")
        if "ON DUPLICATE KEY UPDATE" in statement:
            # SQLite compatibility for SqlVideoWorkspace.save_video_ai_summary upsert
            statement = (
                "INSERT INTO ai_summaries (video_id,title,content,citations,template,status,created_at,updated_at) "
                "VALUES (:video,:title,:content,:citations,:template,'ready',NOW(),NOW()) "
                "ON CONFLICT(video_id) DO UPDATE SET "
                "title=excluded.title,content=excluded.content,citations=excluded.citations,"
                "template=excluded.template,status='ready',updated_at=NOW()"
            )
        return statement, parameters

    Base.metadata.create_all(engine)
    with engine.begin() as conn:
        conn.execute(
            text(
                """CREATE TABLE linked_series_metadata (
                    series_id VARCHAR(26) PRIMARY KEY,
                    payload JSON NOT NULL,
                    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
                    updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
                )"""
            )
        )
        conn.execute(
            text(
                """CREATE TABLE ai_summaries (
                    video_id VARCHAR(26) PRIMARY KEY,
                    title VARCHAR(1024) NOT NULL,
                    content TEXT NOT NULL,
                    citations JSON NOT NULL,
                    template VARCHAR(64) NOT NULL DEFAULT 'general',
                    status VARCHAR(32) NOT NULL,
                    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
                    updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
                    FOREIGN KEY(video_id) REFERENCES videos(id) ON DELETE CASCADE
                )"""
            )
        )
        conn.execute(
            text(
                """CREATE TABLE ai_summary_visual_evidence (
                    id VARCHAR(26) PRIMARY KEY,
                    video_id VARCHAR(26) NOT NULL,
                    ordinal INTEGER NOT NULL,
                    timestamp_ms INTEGER NOT NULL,
                    text TEXT NOT NULL,
                    FOREIGN KEY(video_id) REFERENCES videos(id) ON DELETE CASCADE
                )"""
            )
        )
        conn.execute(
            text(
                """CREATE TABLE notes (
                    id VARCHAR(26) PRIMARY KEY,
                    video_id VARCHAR(26) NOT NULL,
                    title VARCHAR(1024) NOT NULL,
                    content TEXT NOT NULL,
                    source VARCHAR(32) NOT NULL,
                    row_version INTEGER NOT NULL DEFAULT 1,
                    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
                    updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
                    deleted_at DATETIME NULL,
                    FOREIGN KEY(video_id) REFERENCES videos(id) ON DELETE CASCADE
                )"""
            )
        )
        conn.execute(
            text(
                """CREATE TABLE rag_documents (
                    id VARCHAR(26) PRIMARY KEY,
                    workspace_id VARCHAR(26) NOT NULL,
                    series_id VARCHAR(26) NOT NULL,
                    video_id VARCHAR(26) NULL,
                    source_content_version INTEGER NOT NULL,
                    source_type VARCHAR(64) NOT NULL,
                    content_hash VARCHAR(64) NOT NULL,
                    state VARCHAR(32) NOT NULL,
                    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
                    updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
                    UNIQUE(video_id, source_type)
                )"""
            )
        )
        conn.execute(
            text(
                """CREATE TABLE rag_chunks (
                    id VARCHAR(26) PRIMARY KEY,
                    document_id VARCHAR(26) NOT NULL,
                    source_content_version INTEGER NOT NULL,
                    ordinal INTEGER NOT NULL,
                    text TEXT NOT NULL,
                    text_hash VARCHAR(64) NOT NULL,
                    start_ms INTEGER NULL,
                    end_ms INTEGER NULL,
                    chapter_id VARCHAR(26) NULL,
                    note_id VARCHAR(26) NULL,
                    card_id VARCHAR(26) NULL,
                    metadata JSON NOT NULL,
                    FOREIGN KEY(document_id) REFERENCES rag_documents(id) ON DELETE CASCADE
                )"""
            )
        )
    return sessionmaker(bind=engine, expire_on_commit=False)


def _patch_sqlite_now(monkeypatch: pytest.MonkeyPatch) -> None:
    now = datetime.now(timezone.utc)
    monkeypatch.setattr(
        "backend.video_summary.infrastructure.persistence.current_content_repository.func.now",
        lambda: literal(now),
    )
    monkeypatch.setattr(
        "backend.video_summary.infrastructure.persistence.execution_context.func.now",
        lambda: literal(now),
    )
    monkeypatch.setattr(
        "backend.video_summary.infrastructure.persistence.job_repository._database_now",
        lambda _session: now,
    )
    monkeypatch.setattr(
        "backend.video_summary.infrastructure.persistence.control_plane_repository._database_now",
        lambda _session: now,
    )


def _seed_video_with_media(
    session_factory,
    tmp_path: Path,
    *,
    workspace_id: str = "ws-1",
    series_id: str = "series-1",
    video_id: str = "video-1",
    content_version: int = 0,
) -> Path:
    media_path = tmp_path / f"{video_id}.mp4"
    media_path.write_bytes(b"fake-mp4-data")
    with session_factory.begin() as session:
        if session.get(Workspace, workspace_id) is None:
            session.add(Workspace(id=workspace_id, owner_scope_id="local-installation", title="Test WS"))
            session.flush()
        if session.get(Series, series_id) is None:
            next_pos = session.execute(
                text("SELECT COALESCE(MAX(position), -1) + 1 FROM series WHERE workspace_id=:ws"),
                {"ws": workspace_id},
            ).scalar_one()
            session.add(
                Series(
                    id=series_id,
                    workspace_id=workspace_id,
                    title="Test Series",
                    position=int(next_pos),
                    source_kind="local",
                    storage_mode="external_reference",
                )
            )
            session.flush()
        session.add(
            Video(
                id=video_id,
                series_id=series_id,
                title="Test Video",
                source_kind="video",
                duration_ms=6000,
                content_version=content_version,
            )
        )
        session.flush()
        session.add(ExternalMediaReference(video_id=video_id, source_path=str(media_path)))
    return media_path


def _make_workspace(session_factory, tmp_path: Path, workspace_id: str = "ws-1") -> tuple[SqlVideoWorkspace, FileBlobStore]:
    blob_store = FileBlobStore(tmp_path / "blobs")
    ws = SqlVideoWorkspace(
        session_factory=session_factory,
        blob_store=blob_store,
        cache_root=tmp_path / "cache",
        workspace_id=workspace_id,
    )
    return ws, blob_store


class _UnexpectedMediaProcessor:
    def probe_duration(self, video_path: Path) -> float:
        raise AssertionError("Should not probe duration when transcript is hydrated")

    def extract_audio(self, video_path: Path, audio_path: Path, cancellation=None) -> Path:
        raise AssertionError("Should not extract audio when transcript is hydrated")


class _UnexpectedTranscriber:
    def transcribe(self, audio_path: Path, output_stem: Path, on_progress=None) -> DomainTranscript:
        raise AssertionError("Should not call ASR when transcript is hydrated")


class _UnexpectedSubtitleProvider:
    def load(self, video_path: Path, staging_dir: Path, cancellation=None, *, source_url=""):
        raise AssertionError("Should not probe subtitles when transcript is hydrated")


class _AutoMediaProcessor:
    def __init__(self, duration: float = 10.0) -> None:
        self.duration = duration
        self.extract_calls = 0

    def probe_duration(self, video_path: Path) -> float:
        return self.duration

    def extract_audio(self, video_path: Path, audio_path: Path, cancellation=None) -> Path:
        self.extract_calls += 1
        audio_path.write_bytes(b"wav-audio")
        return audio_path


class _SequenceTranscriber:
    cache_identity = "test-seq-asr-v1"

    def __init__(self, outputs: list[DomainTranscript]) -> None:
        self._outputs = list(outputs)
        self.calls = 0

    def transcribe(self, audio_path: Path, output_stem: Path, on_progress=None) -> DomainTranscript:
        idx = min(self.calls, len(self._outputs) - 1)
        self.calls += 1
        return self._outputs[idx]


class _RecordingSummarizer:
    def __init__(self, title: str = "总结标题") -> None:
        self.title = title
        self.seen_transcripts: list[DomainTranscript] = []

    async def summarize(self, video, transcript: DomainTranscript, cancellation=None) -> SummaryDocument:
        self.seen_transcripts.append(transcript)
        return SummaryDocument(
            markdown=f"# {self.title}\n",
            summary_data={
                "title": self.title,
                "one_sentence_summary": "一句话总结",
                "core_problem": "核心问题",
                "key_takeaways": ["要点一"],
                "chapters": [
                    {
                        "id": "ch-1",
                        "title": "第一章",
                        "start_seconds": 0.0,
                        "end_seconds": max(1.0, video.duration_seconds),
                        "summary": transcript.full_text,
                        "key_points": [],
                    }
                ],
            },
        )


class _UseCaseWorkflowAdapter:
    """Thin adapter letting SqlBackedVideoSummaryGenerator drive a real GenerateVideoSummary."""

    def __init__(self, use_case: GenerateVideoSummary, *, pre_run_hook=None, write_ai_summary: dict | None = None, write_visual_evidence: list[dict] | None = None) -> None:
        self._use_case = use_case
        self._pre_run_hook = pre_run_hook
        self._write_ai_summary = write_ai_summary
        self._write_visual_evidence = write_visual_evidence

    async def run(self, source_path: Path, output_dir: Path, **kwargs) -> None:
        if self._pre_run_hook is not None:
            self._pre_run_hook(output_dir, kwargs)
        await self._use_case.run(
            video_path=source_path,
            output_dir=output_dir,
            progress_reporter=kwargs.get("progress_reporter"),
            cancellation=kwargs.get("cancellation"),
            manual_transcript=kwargs.get("manual_transcript"),
            use_saved_manual_transcript=kwargs.get("use_saved_manual_transcript", True),
            processing_mode=kwargs.get("processing_mode", "summary"),
            ai_summary_template=kwargs.get("ai_summary_template", "general"),
            source_url=kwargs.get("source_url", ""),
            cache_dir=kwargs.get("cache_dir"),
            title=kwargs.get("title", ""),
        )
        if self._write_ai_summary is not None:
            (output_dir / "ai_summary.json").write_text(
                json.dumps(self._write_ai_summary, ensure_ascii=False),
                encoding="utf-8",
            )
        if self._write_visual_evidence is not None:
            (output_dir / "ai_summary.visual_evidence.json").write_text(
                json.dumps({"frames": self._write_visual_evidence}, ensure_ascii=False),
                encoding="utf-8",
            )


def _manual_input(raw_srt: str, filename: str = "upload.srt") -> ManualTranscriptInput:
    return ManualTranscriptInput(
        transcript=parse_srt_transcript(raw_srt),
        raw_srt=raw_srt,
        filename=filename,
    )


# ---------------------------------------------------------------------------
# H1 Case A: Manual SRT upload persistence + previous artifact cleanup
# ---------------------------------------------------------------------------


def test_h1_case_a_manual_srt_persists_artifact_and_cleans_previous_after_publish(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    _patch_sqlite_now(monkeypatch)
    sf = _make_sqlite_session_factory()
    _seed_video_with_media(sf, tmp_path)
    ws, blob_store = _make_workspace(sf, tmp_path)

    summarizer = _RecordingSummarizer("人工字幕总结")
    use_case = GenerateVideoSummary(
        media_processor=_UnexpectedMediaProcessor(),
        transcriber=_UnexpectedTranscriber(),
        transcript_enhancer=None,
        summarizer=summarizer,
        artifact_store=TemporaryGenerationArtifactStore(),
        subtitle_provider=_UnexpectedSubtitleProvider(),
        manual_transcript_provider=ManualSrtTranscriptProvider(),
        saved_transcript_provider=CleanedTranscriptProvider(),
        chapter_screenshots_enabled=False,
    )
    gen = SqlBackedVideoSummaryGenerator(
        workspace=ws,
        workflow=_UseCaseWorkflowAdapter(use_case),
        temp_root=tmp_path / "tmp",
    )

    # 1. First upload
    asyncio.run(gen.run(series_id="series-1", video_id="video-1", manual_transcript=_manual_input(_SRT_V1)))

    with sf() as session:
        tr = session.get(Transcript, "video-1")
        assert tr is not None
        assert tr.source_type == "manual_srt"
        assert tr.raw_srt_artifact_id is not None
        art1 = session.get(Artifact, tr.raw_srt_artifact_id)
        assert art1 is not None
        assert art1.kind == "manual_srt"
        art1_id = art1.id
        art1_blob_path = blob_store._object_path(art1.blob_key)
        assert art1_blob_path.is_file()
        assert art1_blob_path.read_text(encoding="utf-8") == _SRT_V1
    assert ws.has_manual_transcript("series-1", "video-1") is True

    # 2. Second upload (replaces SRT) -> old artifact row + blob cleaned up AFTER publish without FK violation
    asyncio.run(gen.run(series_id="series-1", video_id="video-1", manual_transcript=_manual_input(_SRT_V2)))

    with sf() as session:
        tr2 = session.get(Transcript, "video-1")
        assert tr2 is not None
        assert tr2.source_type == "manual_srt"
        assert tr2.raw_srt_artifact_id is not None
        assert tr2.raw_srt_artifact_id != art1_id
        assert session.get(Artifact, art1_id) is None
        art2 = session.get(Artifact, tr2.raw_srt_artifact_id)
        assert art2 is not None
        assert art2.kind == "manual_srt"
        assert blob_store._object_path(art2.blob_key).read_text(encoding="utf-8") == _SRT_V2
    assert not art1_blob_path.exists()

    # 3. Re-uploading identical SRT bytes still succeeds cleanly (unique object key) and cleans up previous
    art2_id = tr2.raw_srt_artifact_id
    art2_blob_path = blob_store._object_path(art2.blob_key)
    asyncio.run(gen.run(series_id="series-1", video_id="video-1", manual_transcript=_manual_input(_SRT_V2)))
    with sf() as session:
        tr3 = session.get(Transcript, "video-1")
        assert tr3 is not None
        assert tr3.raw_srt_artifact_id != art2_id
        assert session.get(Artifact, art2_id) is None
        art3 = session.get(Artifact, tr3.raw_srt_artifact_id)
        assert art3 is not None
        assert blob_store._object_path(art3.blob_key).is_file()
    assert not art2_blob_path.exists()


def test_h1_case_a_publish_failure_cleans_up_new_manual_srt_artifact(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    _patch_sqlite_now(monkeypatch)
    sf = _make_sqlite_session_factory()
    _seed_video_with_media(sf, tmp_path)
    ws, blob_store = _make_workspace(sf, tmp_path)

    use_case = GenerateVideoSummary(
        media_processor=_UnexpectedMediaProcessor(),
        transcriber=_UnexpectedTranscriber(),
        transcript_enhancer=None,
        summarizer=_RecordingSummarizer(),
        artifact_store=TemporaryGenerationArtifactStore(),
        subtitle_provider=_UnexpectedSubtitleProvider(),
        manual_transcript_provider=ManualSrtTranscriptProvider(),
        saved_transcript_provider=CleanedTranscriptProvider(),
        chapter_screenshots_enabled=False,
    )
    gen = SqlBackedVideoSummaryGenerator(
        workspace=ws,
        workflow=_UseCaseWorkflowAdapter(use_case),
        temp_root=tmp_path / "tmp",
    )

    monkeypatch.setattr(ws, "_publish_manual_content", Mock(side_effect=ContentVersionConflictError("conflict")))
    with pytest.raises(ContentVersionConflictError):
        asyncio.run(gen.run(series_id="series-1", video_id="video-1", manual_transcript=_manual_input(_SRT_V1)))

    with sf() as session:
        assert session.scalars(select(Artifact).where(Artifact.video_id == "video-1")).all() == []
    blob_files = list((tmp_path / "blobs" / "objects").rglob("*")) if (tmp_path / "blobs" / "objects").exists() else []
    assert [p for p in blob_files if p.is_file()] == []


# ---------------------------------------------------------------------------
# H1 Case B1 / B2 / B3: SQL Hydration priority & preservation
# ---------------------------------------------------------------------------


def test_h1_case_b1_manual_edited_skips_raw_srt_and_preserves_typo_edits(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    _patch_sqlite_now(monkeypatch)
    sf = _make_sqlite_session_factory()
    _seed_video_with_media(sf, tmp_path)
    ws, blob_store = _make_workspace(sf, tmp_path)

    summarizer = _RecordingSummarizer("首版总结")
    use_case = GenerateVideoSummary(
        media_processor=_UnexpectedMediaProcessor(),
        transcriber=_UnexpectedTranscriber(),
        transcript_enhancer=None,
        summarizer=summarizer,
        artifact_store=TemporaryGenerationArtifactStore(),
        subtitle_provider=_UnexpectedSubtitleProvider(),
        manual_transcript_provider=ManualSrtTranscriptProvider(),
        saved_transcript_provider=CleanedTranscriptProvider(),
        chapter_screenshots_enabled=False,
    )
    hydrated_files_seen: list[tuple[bool, bool]] = []

    def _inspect_output_dir(output_dir: Path, _kwargs: dict) -> None:
        hydrated_files_seen.append(
            (
                (output_dir / "transcript.manual.srt").is_file(),
                (output_dir / "transcript.cleaned.json").is_file(),
            )
        )

    gen = SqlBackedVideoSummaryGenerator(
        workspace=ws,
        workflow=_UseCaseWorkflowAdapter(use_case, pre_run_hook=_inspect_output_dir),
        temp_root=tmp_path / "tmp",
    )

    # 1. Upload manual SRT
    asyncio.run(gen.run(series_id="series-1", video_id="video-1", manual_transcript=_manual_input(_SRT_V1)))
    with sf() as session:
        original_art_id = session.get(Transcript, "video-1").raw_srt_artifact_id
        assert original_art_id is not None

    # 2. User edits a typo in transcript -> source_type becomes "manual_edited", raw_srt_artifact_id preserved
    edited_md = "# Test Video 转写稿\n\n## 原文转写\n\n### 00:00 - 00:03\n修正后的精确文本\n"
    ws.update_video_transcript("series-1", "video-1", markdown=edited_md)

    # 3. Regenerate summary with use_saved_manual_transcript=True -> MUST skip raw_srt and hydrate cleaned.json!
    hydrated_files_seen.clear()
    summarizer.seen_transcripts.clear()
    asyncio.run(gen.run(series_id="series-1", video_id="video-1", processing_mode="summary", use_saved_manual_transcript=True))

    assert hydrated_files_seen == [(False, True)]
    assert len(summarizer.seen_transcripts) == 1
    assert summarizer.seen_transcripts[0].full_text == "修正后的精确文本"

    with sf() as session:
        tr = session.get(Transcript, "video-1")
        assert tr is not None
        assert tr.source_type == "manual_edited"
        assert tr.raw_srt_artifact_id == original_art_id
        assert session.get(Artifact, original_art_id) is not None
        segs = session.scalars(
            select(TranscriptSegment).where(TranscriptSegment.video_id == "video-1").order_by(TranscriptSegment.ordinal)
        ).all()
        assert [s.text for s in segs] == ["修正后的精确文本"]


def test_h1_case_b2_saved_manual_srt_hydrates_from_blob_store_and_skips_asr(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    _patch_sqlite_now(monkeypatch)
    sf = _make_sqlite_session_factory()
    _seed_video_with_media(sf, tmp_path)
    ws, _blob_store = _make_workspace(sf, tmp_path)

    summarizer = _RecordingSummarizer("重跑总结")
    use_case = GenerateVideoSummary(
        media_processor=_UnexpectedMediaProcessor(),
        transcriber=_UnexpectedTranscriber(),
        transcript_enhancer=None,
        summarizer=summarizer,
        artifact_store=TemporaryGenerationArtifactStore(),
        subtitle_provider=_UnexpectedSubtitleProvider(),
        manual_transcript_provider=ManualSrtTranscriptProvider(),
        saved_transcript_provider=CleanedTranscriptProvider(),
        chapter_screenshots_enabled=False,
    )
    hydrated_files_seen: list[tuple[bool, bool]] = []

    def _inspect_output_dir(output_dir: Path, _kwargs: dict) -> None:
        hydrated_files_seen.append(
            (
                (output_dir / "transcript.manual.srt").is_file(),
                (output_dir / "transcript.cleaned.json").is_file(),
            )
        )

    gen = SqlBackedVideoSummaryGenerator(
        workspace=ws,
        workflow=_UseCaseWorkflowAdapter(use_case, pre_run_hook=_inspect_output_dir),
        temp_root=tmp_path / "tmp",
    )

    # Initial upload
    asyncio.run(gen.run(series_id="series-1", video_id="video-1", manual_transcript=_manual_input(_SRT_V1)))
    with sf() as session:
        art_id = session.get(Transcript, "video-1").raw_srt_artifact_id
        assert art_id is not None

    # Regenerate without uploading new SRT -> hydrates transcript.manual.srt from BlobStore!
    hydrated_files_seen.clear()
    summarizer.seen_transcripts.clear()
    asyncio.run(gen.run(series_id="series-1", video_id="video-1", processing_mode="summary", use_saved_manual_transcript=True))

    assert hydrated_files_seen == [(True, False)]
    assert len(summarizer.seen_transcripts) == 1
    assert summarizer.seen_transcripts[0].full_text == "第一版人工字幕第一句\n第一版人工字幕第二句"

    with sf() as session:
        tr = session.get(Transcript, "video-1")
        assert tr is not None
        assert tr.source_type == "manual_srt"
        assert tr.raw_srt_artifact_id == art_id


@pytest.mark.parametrize("initial_source_type", ["generated", "legacy"])
def test_h1_case_b3_existing_generated_or_legacy_hydrates_for_summary_but_not_transcript_mode(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, initial_source_type: str
) -> None:
    _patch_sqlite_now(monkeypatch)
    sf = _make_sqlite_session_factory()
    _seed_video_with_media(sf, tmp_path, content_version=1)
    with sf.begin() as session:
        session.add(
            Transcript(
                video_id="video-1",
                content_version=1,
                language="zh",
                source_type=initial_source_type,
                duration_ms=5000,
                raw_srt_artifact_id=None,
            )
        )
        session.add(
            TranscriptSegment(
                id=new_ulid(),
                video_id="video-1",
                content_version=1,
                ordinal=0,
                start_ms=0,
                end_ms=5000,
                text="已有转写段落内容足够长以通过语音检查",
            )
        )
    ws, _ = _make_workspace(sf, tmp_path)

    # 1. processing_mode="summary" -> hydrates transcript.cleaned.json and skips ASR
    summarizer = _RecordingSummarizer("复用转写总结")
    summary_use_case = GenerateVideoSummary(
        media_processor=_UnexpectedMediaProcessor(),
        transcriber=_UnexpectedTranscriber(),
        transcript_enhancer=None,
        summarizer=summarizer,
        artifact_store=TemporaryGenerationArtifactStore(),
        subtitle_provider=_UnexpectedSubtitleProvider(),
        manual_transcript_provider=ManualSrtTranscriptProvider(),
        saved_transcript_provider=CleanedTranscriptProvider(),
        chapter_screenshots_enabled=False,
    )
    gen_summary = SqlBackedVideoSummaryGenerator(
        workspace=ws,
        workflow=_UseCaseWorkflowAdapter(summary_use_case),
        temp_root=tmp_path / "tmp-summary",
    )
    asyncio.run(gen_summary.run(series_id="series-1", video_id="video-1", processing_mode="summary"))

    assert len(summarizer.seen_transcripts) == 1
    assert summarizer.seen_transcripts[0].full_text == "已有转写段落内容足够长以通过语音检查"
    with sf() as session:
        tr = session.get(Transcript, "video-1")
        assert tr is not None
        assert tr.source_type == initial_source_type
        assert tr.raw_srt_artifact_id is None

    # 2. processing_mode="transcript" -> does NOT hydrate cleaned.json; re-runs ASR and stores "generated"
    asr = _SequenceTranscriber(
        [DomainTranscript(language="zh", segments=[DomainTranscriptSegment(0.0, 5.0, "重新识别的全新人声转写文字内容")])]
    )
    retranscribe_use_case = GenerateVideoSummary(
        media_processor=_AutoMediaProcessor(duration=5.0),
        transcriber=asr,
        transcript_enhancer=None,
        summarizer=_RecordingSummarizer(),
        artifact_store=TemporaryGenerationArtifactStore(),
        manual_transcript_provider=ManualSrtTranscriptProvider(),
        saved_transcript_provider=CleanedTranscriptProvider(),
        chapter_screenshots_enabled=False,
    )
    hydrated_in_transcript_mode: list[bool] = []
    gen_transcript = SqlBackedVideoSummaryGenerator(
        workspace=ws,
        workflow=_UseCaseWorkflowAdapter(
            retranscribe_use_case,
            pre_run_hook=lambda out_dir, _kw: hydrated_in_transcript_mode.append(
                (out_dir / "transcript.cleaned.json").is_file()
            ),
        ),
        temp_root=tmp_path / "tmp-tr",
    )
    asyncio.run(gen_transcript.run(series_id="series-1", video_id="video-1", processing_mode="transcript"))

    assert hydrated_in_transcript_mode == [False]
    assert asr.calls == 1
    with sf() as session:
        tr = session.get(Transcript, "video-1")
        assert tr is not None
        assert tr.source_type == "generated"
        assert tr.raw_srt_artifact_id is None
        segs = session.scalars(select(TranscriptSegment).where(TranscriptSegment.video_id == "video-1")).all()
        assert [s.text for s in segs] == ["重新识别的全新人声转写文字内容"]


# ---------------------------------------------------------------------------
# H1 Case C: restore-auto-and-generate (use_saved_manual_transcript=False)
# ---------------------------------------------------------------------------


def test_h1_case_c_restore_auto_skips_hydration_and_deletes_old_manual_srt_artifact(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    _patch_sqlite_now(monkeypatch)
    sf = _make_sqlite_session_factory()
    _seed_video_with_media(sf, tmp_path)
    ws, blob_store = _make_workspace(sf, tmp_path)

    # First upload manual SRT, then edit it so both manual_edited + raw_srt_artifact_id exist
    initial_use_case = GenerateVideoSummary(
        media_processor=_UnexpectedMediaProcessor(),
        transcriber=_UnexpectedTranscriber(),
        transcript_enhancer=None,
        summarizer=_RecordingSummarizer("人工总结"),
        artifact_store=TemporaryGenerationArtifactStore(),
        subtitle_provider=_UnexpectedSubtitleProvider(),
        manual_transcript_provider=ManualSrtTranscriptProvider(),
        saved_transcript_provider=CleanedTranscriptProvider(),
        chapter_screenshots_enabled=False,
    )
    gen_initial = SqlBackedVideoSummaryGenerator(
        workspace=ws,
        workflow=_UseCaseWorkflowAdapter(initial_use_case),
        temp_root=tmp_path / "tmp-init",
    )
    asyncio.run(gen_initial.run(series_id="series-1", video_id="video-1", manual_transcript=_manual_input(_SRT_V1)))
    ws.update_video_transcript(
        "series-1",
        "video-1",
        markdown="# Test Video 转写稿\n\n## 原文转写\n\n### 00:00 - 00:03\n手工编辑过的句子\n",
    )
    with sf() as session:
        tr = session.get(Transcript, "video-1")
        old_art_id = tr.raw_srt_artifact_id
        assert old_art_id is not None
        old_art = session.get(Artifact, old_art_id)
        old_blob_path = blob_store._object_path(old_art.blob_key)
        assert old_blob_path.is_file()

    # Now restore-auto-and-generate (use_saved_manual_transcript=False)
    asr = _SequenceTranscriber(
        [DomainTranscript(language="zh", segments=[DomainTranscriptSegment(0.0, 6.0, "自动语音识别生成的全新逐字稿内容")])]
    )
    summarizer = _RecordingSummarizer("自动重建总结")
    restore_use_case = GenerateVideoSummary(
        media_processor=_AutoMediaProcessor(duration=6.0),
        transcriber=asr,
        transcript_enhancer=None,
        summarizer=summarizer,
        artifact_store=TemporaryGenerationArtifactStore(),
        manual_transcript_provider=ManualSrtTranscriptProvider(),
        saved_transcript_provider=CleanedTranscriptProvider(),
        chapter_screenshots_enabled=False,
    )
    hydrated_files: list[tuple[bool, bool]] = []
    gen_restore = SqlBackedVideoSummaryGenerator(
        workspace=ws,
        workflow=_UseCaseWorkflowAdapter(
            restore_use_case,
            pre_run_hook=lambda out_dir, _kw: hydrated_files.append(
                (
                    (out_dir / "transcript.manual.srt").is_file(),
                    (out_dir / "transcript.cleaned.json").is_file(),
                )
            ),
        ),
        temp_root=tmp_path / "tmp-restore",
    )
    asyncio.run(gen_restore.run(series_id="series-1", video_id="video-1", use_saved_manual_transcript=False))

    assert hydrated_files == [(False, False)]
    assert asr.calls == 1
    assert summarizer.seen_transcripts[0].full_text == "自动语音识别生成的全新逐字稿内容"

    with sf() as session:
        tr = session.get(Transcript, "video-1")
        assert tr is not None
        assert tr.source_type == "generated"
        assert tr.raw_srt_artifact_id is None
        assert session.get(Artifact, old_art_id) is None
    assert not old_blob_path.exists()
    assert ws.has_manual_transcript("series-1", "video-1") is False


# ---------------------------------------------------------------------------
# H5: save_video_ai_summary content_version guard & RAG cleanup on transcript-only
# ---------------------------------------------------------------------------


def test_h5_ai_summary_and_visual_evidence_guard_blocks_stale_overwrite_on_concurrent_drift(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    _patch_sqlite_now(monkeypatch)
    sf = _make_sqlite_session_factory()
    _seed_video_with_media(sf, tmp_path)
    ws, _ = _make_workspace(sf, tmp_path)

    # 1. Worker-owned job: simulate concurrent edit bumping content_version & writing newer AI summary right after publish
    job_repo = SqlJobRepository(sf)
    submitted = job_repo.submit(
        workspace_id="ws-1",
        resource_type="video",
        resource_id="video-1",
        operation="generate_summary",
        request_payload={"series_id": "series-1", "processing_mode": "summary"},
        active_key="video:video-1:content_write",
        idempotency_scope_id=None,
        idempotency_key=None,
    )
    claim = job_repo.claim(worker_id="w-1", lease_seconds=60)
    assert claim is not None and claim.id == submitted.id

    original_publish = ws.publish_generated_content

    def _publish_then_concurrent_drift(**kwargs):
        original_publish(**kwargs)
        # Simulate another edit/regen bumping content_version and writing a newer AI summary & evidence
        with sf.begin() as session:
            session.execute(text("UPDATE videos SET content_version = content_version + 1 WHERE id = 'video-1'"))
            now = datetime.now(timezone.utc)
            session.execute(
                text(
                    """INSERT INTO ai_summaries (video_id, title, content, citations, template, status, created_at, updated_at)
                    VALUES ('video-1', 'Newer AI Title', 'Newer AI Content', '[]', 'general', 'ready', :now, :now)"""
                ),
                {"now": now},
            )
            session.execute(
                text(
                    """INSERT INTO ai_summary_visual_evidence (id, video_id, ordinal, timestamp_ms, text)
                    VALUES (:id, 'video-1', 0, 2000, 'Newer Slide Text')"""
                ),
                {"id": new_ulid()},
            )

    monkeypatch.setattr(ws, "publish_generated_content", _publish_then_concurrent_drift)

    use_case = GenerateVideoSummary(
        media_processor=_UnexpectedMediaProcessor(),
        transcriber=_UnexpectedTranscriber(),
        transcript_enhancer=None,
        summarizer=_RecordingSummarizer("旧任务总结"),
        artifact_store=TemporaryGenerationArtifactStore(),
        subtitle_provider=_UnexpectedSubtitleProvider(),
        chapter_screenshots_enabled=False,
    )
    gen = SqlBackedVideoSummaryGenerator(
        workspace=ws,
        workflow=_UseCaseWorkflowAdapter(
            use_case,
            write_ai_summary={"title": "Stale AI Title", "content": "Stale AI Content", "citations": []},
            write_visual_evidence=[{"timestamp_seconds": 1.0, "text": "Stale Slide"}],
        ),
        temp_root=tmp_path / "tmp-h5-worker",
    )

    with bind_execution_claim(claim):
        asyncio.run(
            gen.run(
                series_id="series-1",
                video_id="video-1",
                manual_transcript=_manual_input(_SRT_V1),
                job_id=claim.id,
                worker_id=claim.worker_id,
                lease_token=claim.lease_token,
            )
        )

    ai_summary = ws.get_video_ai_summary("series-1", "video-1")
    assert ai_summary is not None
    assert ai_summary.title == "Newer AI Title"
    assert ai_summary.content == "Newer AI Content"
    evidence = ws.get_video_ai_summary_visual_evidence("series-1", "video-1")
    assert evidence is not None
    assert [f.text for f in evidence.frames] == ["Newer Slide Text"]

    job_repo.succeed(claim, detail="done")

    # 2. Direct/manual call (job_id=None, no ExecutionScope): drift between save_video_ai_summary and visual evidence
    monkeypatch.undo()
    _patch_sqlite_now(monkeypatch)
    orig_save_ai = ws.save_video_ai_summary

    def _save_ai_then_drift(*args, **kwargs):
        result = orig_save_ai(*args, **kwargs)
        with sf.begin() as session:
            session.execute(text("UPDATE videos SET content_version = content_version + 1 WHERE id = 'video-1'"))
            session.execute(text("DELETE FROM ai_summary_visual_evidence WHERE video_id = 'video-1'"))
            session.execute(
                text(
                    """INSERT INTO ai_summary_visual_evidence (id, video_id, ordinal, timestamp_ms, text)
                    VALUES (:id, 'video-1', 0, 5000, 'Concurrent Evidence')"""
                ),
                {"id": new_ulid()},
            )
        return result

    monkeypatch.setattr(ws, "save_video_ai_summary", _save_ai_then_drift)
    gen_direct = SqlBackedVideoSummaryGenerator(
        workspace=ws,
        workflow=_UseCaseWorkflowAdapter(
            use_case,
            write_ai_summary={"title": "Fresh Direct AI", "content": "Fresh Body", "citations": []},
            write_visual_evidence=[{"timestamp_seconds": 1.0, "text": "Stale Evidence Should Skip"}],
        ),
        temp_root=tmp_path / "tmp-h5-direct",
    )
    asyncio.run(gen_direct.run(series_id="series-1", video_id="video-1", manual_transcript=_manual_input(_SRT_V2)))

    ai_summary2 = ws.get_video_ai_summary("series-1", "video-1")
    assert ai_summary2 is not None and ai_summary2.title == "Fresh Direct AI"
    evidence2 = ws.get_video_ai_summary_visual_evidence("series-1", "video-1")
    assert evidence2 is not None
    assert [f.text for f in evidence2.frames] == ["Concurrent Evidence"]


def test_h5_rag_source_clears_summary_and_ai_summary_on_transcript_only_run(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    _patch_sqlite_now(monkeypatch)
    sf = _make_sqlite_session_factory()
    _seed_video_with_media(sf, tmp_path)
    ws, _ = _make_workspace(sf, tmp_path)
    rag_repo = SqlRagSourceRepository(sf)

    # 1. Full summary + AI summary run
    use_case = GenerateVideoSummary(
        media_processor=_UnexpectedMediaProcessor(),
        transcriber=_UnexpectedTranscriber(),
        transcript_enhancer=None,
        summarizer=_RecordingSummarizer("完整总结"),
        artifact_store=TemporaryGenerationArtifactStore(),
        subtitle_provider=_UnexpectedSubtitleProvider(),
        chapter_screenshots_enabled=False,
    )
    gen_full = SqlBackedVideoSummaryGenerator(
        workspace=ws,
        workflow=_UseCaseWorkflowAdapter(
            use_case,
            write_ai_summary={"title": "AI 概括", "content": "AI 概括正文内容", "citations": []},
            write_visual_evidence=[{"timestamp_seconds": 1.0, "text": "画面文字"}],
        ),
        temp_root=tmp_path / "tmp-rag-full",
    )
    asyncio.run(gen_full.run(series_id="series-1", video_id="video-1", manual_transcript=_manual_input(_SRT_V1)))
    rag_repo.refresh_video(workspace_id="ws-1", series_id="series-1", video_id="video-1")

    chunks_before = rag_repo.current_chunks(workspace_id="ws-1", series_id="series-1")
    source_types_before = {c["source_type"] for c in chunks_before}
    assert source_types_before == {"summary", "transcript", "ai_summary"}

    # 2. Transcript-only run clears summaries & ai_summaries -> RAG drops summary & ai_summary cleanly
    asr = _SequenceTranscriber(
        [DomainTranscript(language="zh", segments=[DomainTranscriptSegment(0.0, 6.0, "仅转写模式生成的全新语音内容")])]
    )
    tr_only_use_case = GenerateVideoSummary(
        media_processor=_AutoMediaProcessor(duration=6.0),
        transcriber=asr,
        transcript_enhancer=None,
        summarizer=_RecordingSummarizer(),
        artifact_store=TemporaryGenerationArtifactStore(),
        chapter_screenshots_enabled=False,
    )
    gen_tr_only = SqlBackedVideoSummaryGenerator(
        workspace=ws,
        workflow=_UseCaseWorkflowAdapter(
            tr_only_use_case,
            # Even if a stray ai_summary.json were present, transcript mode must not save it
            write_ai_summary={"title": "Should Not Save", "content": "Stray", "citations": []},
        ),
        temp_root=tmp_path / "tmp-rag-tr",
    )
    asyncio.run(
        gen_tr_only.run(
            series_id="series-1",
            video_id="video-1",
            processing_mode="transcript",
            use_saved_manual_transcript=False,
        )
    )
    rag_repo.refresh_video(workspace_id="ws-1", series_id="series-1", video_id="video-1")

    assert ws.get_video_summary("series-1", "video-1") is None
    assert ws.get_video_ai_summary("series-1", "video-1") is None
    chunks_after = rag_repo.current_chunks(workspace_id="ws-1", series_id="series-1")
    assert {c["source_type"] for c in chunks_after} == {"transcript"}
    assert [c["text"] for c in chunks_after] == ["仅转写模式生成的全新语音内容"]


# ---------------------------------------------------------------------------
# M6: _require_speech BEFORE stage_cache.store_transcript("whisper", ...)
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    "bad_transcript",
    [
        DomainTranscript(language="zh", segments=[]),
        DomainTranscript(language="zh", segments=[DomainTranscriptSegment(0.0, 12.0, "无明显人声")]),
    ],
)
def test_m6_require_speech_runs_before_stage_cache_store_and_allows_retry_recovery(
    tmp_path: Path, bad_transcript: DomainTranscript
) -> None:
    video_path = tmp_path / "clip.mp4"
    video_path.write_bytes(b"mp4-content")
    cache_dir = tmp_path / "stage-cache"

    good_transcript = DomainTranscript(
        language="zh",
        segments=[DomainTranscriptSegment(0.0, 12.0, "这是一段包含足够多有效人声内容的正常转写结果")],
    )
    transcriber = _SequenceTranscriber([bad_transcript, good_transcript])
    media = _AutoMediaProcessor(duration=12.0)
    summarizer = _RecordingSummarizer("重试后成功总结")

    use_case = GenerateVideoSummary(
        media_processor=media,
        transcriber=transcriber,
        transcript_enhancer=None,
        summarizer=summarizer,
        artifact_store=TemporaryGenerationArtifactStore(),
        chapter_screenshots_enabled=False,
    )

    # 1. First attempt fails _require_speech -> MUST NOT poison stage_cache
    with pytest.raises(UserVisibleError) as exc_info:
        asyncio.run(use_case.run(video_path, tmp_path / "out-1", cache_dir=cache_dir))
    assert exc_info.value.code == "no_speech"
    assert transcriber.calls == 1

    stage_cache = GenerationStageCache(cache_dir, video_path)
    assert stage_cache.load_transcript("whisper", identity=transcriber.cache_identity) is None

    # 2. Retry invokes transcriber again (audio reused from cache, ASR NOT poisoned) and succeeds
    doc = asyncio.run(use_case.run(video_path, tmp_path / "out-2", cache_dir=cache_dir))
    assert doc is not None
    assert transcriber.calls == 2
    assert media.extract_calls == 1
    assert summarizer.seen_transcripts[0].full_text == good_transcript.full_text
    cached = stage_cache.load_transcript("whisper", identity=transcriber.cache_identity)
    assert cached is not None
    assert cached.full_text == good_transcript.full_text


def test_m6_legacy_poisoned_whisper_cache_is_ignored_and_retranscribed(tmp_path: Path) -> None:
    video_path = tmp_path / "clip.mp4"
    video_path.write_bytes(b"mp4-content")
    cache_dir = tmp_path / "stage-cache"

    good_transcript = DomainTranscript(
        language="zh",
        segments=[DomainTranscriptSegment(0.0, 12.0, "重新识别得到的有效人声字幕内容")],
    )
    transcriber = _SequenceTranscriber([good_transcript])

    # Pre-seed a poisoned cache entry simulating pre-fix state
    stage_cache = GenerationStageCache(cache_dir, video_path)
    stage_cache.store_transcript(
        "whisper",
        DomainTranscript(language="zh", segments=[DomainTranscriptSegment(0.0, 12.0, "无明显人声")]),
        identity=transcriber.cache_identity,
    )

    use_case = GenerateVideoSummary(
        media_processor=_AutoMediaProcessor(duration=12.0),
        transcriber=transcriber,
        transcript_enhancer=None,
        summarizer=_RecordingSummarizer(),
        artifact_store=TemporaryGenerationArtifactStore(),
        chapter_screenshots_enabled=False,
    )
    doc = asyncio.run(use_case.run(video_path, tmp_path / "out", cache_dir=cache_dir))
    assert doc is not None
    assert transcriber.calls == 1
    assert stage_cache.load_transcript("whisper", identity=transcriber.cache_identity).full_text == good_transcript.full_text
