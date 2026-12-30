from __future__ import annotations

import asyncio
from dataclasses import replace
from datetime import datetime, timezone
from hashlib import sha256
import json
from pathlib import Path
import subprocess
import sys
from types import SimpleNamespace
from unittest.mock import Mock, patch

from fastapi import FastAPI
from fastapi.testclient import TestClient
import pytest
from sqlalchemy import create_engine, select
from sqlalchemy.orm import sessionmaker

from backend.api.dependencies import get_job_repository, get_workspace_context
from backend.api.routes.jobs import router as jobs_router, stream_job_events
from backend.core.context import WorkspaceContext
from backend.local.persistence.legacy_workspace_importer import (
    LegacyWorkspaceImporter,
    _legacy_transcript_payload,
    _to_current_content,
)
from backend.video_summary.domain.models import Transcript as DomainTranscript, TranscriptSegment as DomainSegment
from backend.video_summary.generation.stage_cache import (
    GenerationStageCache,
    _transcript_from_payload,
    video_fingerprint,
)
from backend.video_summary.generation.usecases.generate_summary import GenerateCancelledError, _cache_identity
from backend.video_summary.infrastructure.asr.aliyun_bailian_transcriber import _parse_transcript_payload
from backend.video_summary.infrastructure.asr.whisper_cpp_transcriber import WhisperCppTranscriber
from backend.video_summary.infrastructure.config.settings import load_settings
from backend.video_summary.infrastructure.persistence.job_repository import JobEventSnapshot
from backend.video_summary.infrastructure.persistence.models import (
    Base,
    Job,
    JobContentStaging,
    Transcript as SqlTranscript,
    TranscriptSegment as SqlTranscriptSegment,
    Video,
    VideoContentState,
)
from backend.video_summary.infrastructure.rag.agent_memory.retrieval import _build_transcript_documents
from backend.video_summary.infrastructure.video_summary_runtime import (
    _UnavailableTranscriber,
    build_video_summary_runtime,
)
from tests._job_fixtures import job_snapshot


# ---------------------------------------------------------------------------
# M6: Aliyun Bailian transcriber timestamp sanitization
# ---------------------------------------------------------------------------


def test_aliyun_bailian_parse_clamps_missing_negative_and_inverted_timestamps() -> None:
    payload = {
        "transcripts": [
            {
                "sentences": [
                    {"begin_time": 5000, "end_time": None, "text": "missing end"},
                    {"begin_time": 5000, "text": "absent end"},
                    {"begin_time": 5000, "end_time": "bad", "text": "invalid end"},
                    {"begin_time": -2000, "end_time": 1500, "text": "negative start"},
                    {"begin_time": 8000, "end_time": 3000, "text": "inverted range"},
                    {"begin_time": True, "end_time": float("nan"), "text": "bool and nan"},
                    {"begin_time": 1000, "end_time": 2000, "text": "   "},
                    {"begin_time": 1000, "end_time": 2000, "text": None},
                ]
            }
        ]
    }

    transcript = _parse_transcript_payload(payload, language="zh")

    assert [(s.start_seconds, s.end_seconds, s.text) for s in transcript.segments] == [
        (5.0, 5.0, "missing end"),
        (5.0, 5.0, "absent end"),
        (5.0, 5.0, "invalid end"),
        (0.0, 1.5, "negative start"),
        (8.0, 8.0, "inverted range"),
        (0.0, 0.0, "bool and nan"),
    ]


# ---------------------------------------------------------------------------
# M6: whisper.cpp Popen cancellation, timeout, segment validation & cache_identity
# ---------------------------------------------------------------------------


def test_whisper_cpp_cache_identity_resolves_model_path(tmp_path: Path) -> None:
    binary = tmp_path / "whisper-cli"
    binary.write_text("", encoding="utf-8")
    models_dir = tmp_path / "models" / "sub"
    models_dir.mkdir(parents=True)
    model = models_dir / "ggml.bin"
    model.write_bytes(b"ggml")
    unnormalized = tmp_path / "models" / "sub" / ".." / "sub" / "ggml.bin"

    first = WhisperCppTranscriber(binary_path=str(binary), model_path=model, language="zh")
    second = WhisperCppTranscriber(binary_path=str(binary), model_path=unnormalized, language="zh")

    assert first.cache_identity == second.cache_identity
    assert ".." not in first.cache_identity
    assert str(model.resolve()) in first.cache_identity


def test_whisper_cpp_parses_and_sanitizes_segments_via_popen(tmp_path: Path) -> None:
    binary = tmp_path / "whisper-cli"
    binary.write_text("", encoding="utf-8")
    model = tmp_path / "ggml.bin"
    model.write_bytes(b"ggml")
    output_stem = tmp_path / "out" / "transcript"

    class FakePopen:
        def __init__(self, command, **kwargs) -> None:
            del kwargs
            assert command[command.index("-l") + 1] == "auto"
            output_base = Path(command[command.index("-of") + 1])
            Path(f"{output_base}.json").write_text(
                json.dumps(
                    {
                        "result": {"language": "zh"},
                        "transcription": [
                            {"offsets": {"from": 1200, "to": 3400}, "text": "  正常片段  "},
                            {"offsets": {"from": 4000}, "text": "缺少 to"},
                            {"offsets": {"from": -500, "to": 2000}, "text": "负起点"},
                            {"offsets": {"from": 5000, "to": 1000}, "text": "反转时间"},
                            {"offsets": {}, "text": "缺少全部时间"},
                            {"offsets": {"from": True, "to": False}, "text": "布尔时间"},
                            {"offsets": {"from": 6000, "to": 7000}, "text": "   "},
                            {"offsets": {"from": 6000, "to": 7000}, "text": None},
                        ],
                    }
                ),
                encoding="utf-8",
            )
            self.returncode = 0

        def poll(self):
            return self.returncode

        def wait(self, timeout=None):
            del timeout
            return self.returncode

    transcriber = WhisperCppTranscriber(binary_path=str(binary), model_path=model)
    with patch("backend.video_summary.infrastructure.asr.whisper_cpp_transcriber.subprocess.Popen", FakePopen):
        transcript = transcriber.transcribe(tmp_path / "audio.wav", output_stem)

    assert transcript.language == "zh"
    assert [(s.start_seconds, s.end_seconds, s.text) for s in transcript.segments] == [
        (1.2, 3.4, "正常片段"),
        (4.0, 4.0, "缺少 to"),
        (0.0, 2.0, "负起点"),
        (5.0, 5.0, "反转时间"),
    ]


def test_whisper_cpp_cancels_and_terminates_child_process(tmp_path: Path) -> None:
    binary = tmp_path / "whisper-cli"
    binary.write_text("", encoding="utf-8")
    model = tmp_path / "ggml.bin"
    model.write_bytes(b"ggml")
    terminated = False
    killed = False

    class HangingPopen:
        def __init__(self, command, **kwargs) -> None:
            del command, kwargs
            self.returncode = None

        def poll(self):
            return self.returncode

        def wait(self, timeout=None):
            del timeout
            if self.returncode is not None:
                return self.returncode
            raise subprocess.TimeoutExpired(cmd="whisper-cli", timeout=0.01)

        def terminate(self):
            nonlocal terminated
            terminated = True
            self.returncode = -15

        def kill(self):
            nonlocal killed
            killed = True
            self.returncode = -9

    progress_calls = 0

    def on_progress(_ratio: float) -> None:
        nonlocal progress_calls
        progress_calls += 1
        if progress_calls >= 2:
            raise GenerateCancelledError("cancelled during whisper.cpp")

    transcriber = WhisperCppTranscriber(
        binary_path=str(binary),
        model_path=model,
        poll_interval_seconds=0.01,
        max_wait_seconds=5.0,
    )
    with patch("backend.video_summary.infrastructure.asr.whisper_cpp_transcriber.subprocess.Popen", HangingPopen):
        with pytest.raises(GenerateCancelledError, match="cancelled"):
            transcriber.transcribe(tmp_path / "audio.wav", tmp_path / "out" / "transcript", on_progress=on_progress)

    assert terminated is True
    assert killed is False


def test_whisper_cpp_timeout_terminates_and_kills_stubborn_child(tmp_path: Path) -> None:
    binary = tmp_path / "whisper-cli"
    binary.write_text("", encoding="utf-8")
    model = tmp_path / "ggml.bin"
    model.write_bytes(b"ggml")
    events: list[str] = []

    class StubbornPopen:
        def __init__(self, command, **kwargs) -> None:
            del command, kwargs
            self.returncode = None

        def poll(self):
            return self.returncode

        def wait(self, timeout=None):
            del timeout
            if self.returncode == -9:
                return self.returncode
            raise subprocess.TimeoutExpired(cmd="whisper-cli", timeout=0.01)

        def terminate(self):
            events.append("terminate")

        def kill(self):
            events.append("kill")
            self.returncode = -9

    transcriber = WhisperCppTranscriber(
        binary_path=str(binary),
        model_path=model,
        poll_interval_seconds=0.01,
        max_wait_seconds=0.03,
    )
    with patch("backend.video_summary.infrastructure.asr.whisper_cpp_transcriber.subprocess.Popen", StubbornPopen):
        with pytest.raises(TimeoutError, match="超时"):
            transcriber.transcribe(tmp_path / "audio.wav", tmp_path / "out" / "transcript")

    assert events == ["terminate", "kill"]


def test_whisper_cpp_real_subprocess_timeout_terminates_os_process(tmp_path: Path) -> None:
    """Verify real subprocess.Popen terminates an actual sleeping child on timeout."""
    model = tmp_path / "ggml.bin"
    model.write_bytes(b"ggml")
    binary = tmp_path / "whisper-cli"
    binary.write_text("", encoding="utf-8")
    transcriber = WhisperCppTranscriber(
        binary_path=str(binary),
        model_path=model,
        poll_interval_seconds=0.02,
        max_wait_seconds=0.08,
    )
    real_popen = subprocess.Popen

    def spawn_sleeper(_cmd, **kwargs):
        return real_popen([sys.executable, "-c", "import time; time.sleep(30)"], **kwargs)

    with patch("backend.video_summary.infrastructure.asr.whisper_cpp_transcriber.subprocess.Popen", spawn_sleeper):
        with pytest.raises(TimeoutError, match="超时"):
            transcriber.transcribe(tmp_path / "audio.wav", tmp_path / "out" / "transcript")


# ---------------------------------------------------------------------------
# M6: _UnavailableTranscriber.cache_identity consistency before/after download
# ---------------------------------------------------------------------------


def test_unavailable_transcriber_cache_identity_matches_whisper_cpp_before_and_after_download(tmp_path: Path) -> None:
    binary = tmp_path / "whisper-cli"
    binary.write_text("", encoding="utf-8")
    models_dir = tmp_path / "data" / "models" / "whisper-cpp"
    settings = load_settings(Path("config/settings.toml.example"), tmp_path)
    settings = replace(
        settings,
        asr=replace(
            settings.asr,
            provider="whisper_cpp",
            language="zh",
            whisper_cpp=replace(
                settings.asr.whisper_cpp,
                binary_path=str(binary),
                models_dir=models_dir,
                model="small",
            ),
        ),
        openai=replace(settings.openai, provider="openai", model="test", base_url="http://127.0.0.1:1", api_key="k"),
    )

    runtime = build_video_summary_runtime(settings)
    assert isinstance(runtime.transcriber, _UnavailableTranscriber)
    identity_before = _cache_identity(runtime.transcriber)
    assert "_UnavailableTranscriber" not in identity_before
    assert "WhisperCppTranscriber" in identity_before

    # Simulate lazy model download after runtime construction.
    model_file = models_dir / "small" / "ggml-small.bin"
    model_file.parent.mkdir(parents=True, exist_ok=True)
    model_file.write_bytes(b"ggml")

    identity_after_lazy_resolve = _cache_identity(runtime.transcriber)
    fresh_runtime = build_video_summary_runtime(settings)
    assert isinstance(fresh_runtime.transcriber, WhisperCppTranscriber)
    assert identity_before == identity_after_lazy_resolve == _cache_identity(fresh_runtime.transcriber)


def test_unavailable_transcriber_cache_identity_matches_faster_whisper_before_and_after_download(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    import types
    from backend.video_summary.infrastructure import video_summary_runtime as runtime_module
    from backend.video_summary.infrastructure.asr.faster_whisper_transcriber import FasterWhisperTranscriber

    models_dir = tmp_path / "data" / "models" / "faster-whisper"

    class FakeWhisperModel:
        def __init__(self, model_size, *, device, compute_type) -> None:
            self.model_size = model_size
            self.device = device
            self.compute_type = compute_type

    fake_module = types.ModuleType("faster_whisper")
    fake_module.WhisperModel = FakeWhisperModel  # type: ignore[attr-defined]
    monkeypatch.setitem(sys.modules, "faster_whisper", fake_module)
    runtime_module._clear_transcriber_cache()

    settings = load_settings(Path("config/settings.toml.example"), tmp_path)
    settings = replace(
        settings,
        asr=replace(
            settings.asr,
            provider="faster_whisper",
            language="zh",
            faster_whisper=replace(
                settings.asr.faster_whisper,
                models_dir=models_dir,
                model_size="small",
                device="cpu",
                compute_type="int8",
                transcription_mode="fast",
                initial_prompt="",
            ),
        ),
        openai=replace(settings.openai, provider="openai", model="test", base_url="http://127.0.0.1:1", api_key="k"),
    )

    runtime = build_video_summary_runtime(settings)
    assert isinstance(runtime.transcriber, _UnavailableTranscriber)
    identity_before = _cache_identity(runtime.transcriber)
    assert "_UnavailableTranscriber" not in identity_before
    assert "FasterWhisperTranscriber" in identity_before

    # Place required faster-whisper files to trigger lazy resolution.
    model_dir = models_dir / "small"
    model_dir.mkdir(parents=True, exist_ok=True)
    (model_dir / "model.bin").write_bytes(b"bin")
    (model_dir / "config.json").write_text("{}", encoding="utf-8")

    identity_after = _cache_identity(runtime.transcriber)
    fresh_runtime = build_video_summary_runtime(settings)
    assert isinstance(fresh_runtime.transcriber, FasterWhisperTranscriber)
    assert identity_before == identity_after == _cache_identity(fresh_runtime.transcriber)
    runtime_module._clear_transcriber_cache()


# ---------------------------------------------------------------------------
# M6: stage_cache hardening & video_fingerprint delimiters
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    "bad_payload",
    [
        {"language": "zh", "segments": [{"start_seconds": True, "end_seconds": 2.0, "text": "a"}]},
        {"language": "zh", "segments": [{"start_seconds": 0.0, "end_seconds": False, "text": "a"}]},
        {"language": "zh", "segments": [{"start_seconds": float("nan"), "end_seconds": 2.0, "text": "a"}]},
        {"language": "zh", "segments": [{"start_seconds": 0.0, "end_seconds": float("inf"), "text": "a"}]},
        {"language": "zh", "segments": [{"start_seconds": float("-inf"), "end_seconds": 2.0, "text": "a"}]},
        {"language": "zh", "segments": [{"start_seconds": -0.1, "end_seconds": 2.0, "text": "a"}]},
        {"language": "zh", "segments": [{"start_seconds": 5.0, "end_seconds": 2.0, "text": "a"}]},
        {"language": "zh", "segments": "not-a-list"},
        ["not-a-dict"],
    ],
)
def test_stage_cache_rejects_corrupt_cached_transcript_timestamps(bad_payload, tmp_path: Path) -> None:
    with pytest.raises(ValueError):
        _transcript_from_payload(bad_payload)  # type: ignore[arg-type]

    video = tmp_path / "video.mp4"
    video.write_bytes(b"video-data")
    cache = GenerationStageCache(tmp_path / "cache", video)
    cache.store_transcript(
        "whisper",
        DomainTranscript(language="zh", segments=[DomainSegment(0.0, 1.0, "ok")]),
        identity="asr-v1",
    )
    # Overwrite cached JSON with invalid payload (NaN/inf allowed via json.dumps allow_nan=True)
    transcript_file = tmp_path / "cache" / "whisper" / "transcript.raw.json"
    transcript_file.write_text(json.dumps(bad_payload, allow_nan=True), encoding="utf-8")

    assert cache.load_transcript("whisper", identity="asr-v1") is None


def test_video_fingerprint_uses_nul_delimiters(tmp_path: Path) -> None:
    video = tmp_path / "sample.mp4"
    video.write_bytes(b"hello world")
    stat = video.stat()

    expected = sha256(
        b"\0".join(
            [
                str(video.resolve()).encode("utf-8"),
                str(stat.st_size).encode("ascii"),
                str(stat.st_mtime_ns).encode("ascii"),
            ]
        )
    ).hexdigest()
    legacy_concat = sha256(
        str(video.resolve()).encode("utf-8")
        + str(stat.st_size).encode("ascii")
        + str(stat.st_mtime_ns).encode("ascii")
    ).hexdigest()

    actual = video_fingerprint(video)
    assert actual == expected
    assert actual != legacy_concat


# ---------------------------------------------------------------------------
# M5: LegacyWorkspaceImporter sanitization, retry recovery, transcript-only publish
# ---------------------------------------------------------------------------


def _sqlite_session_factory():
    engine = create_engine("sqlite:///:memory:")
    Base.metadata.create_all(engine)
    return sessionmaker(bind=engine, expire_on_commit=False)


def test_legacy_transcript_sanitization_unified_across_both_converters() -> None:
    raw_transcript = {
        "language": "x" * 64,
        "duration_seconds": -5.0,
        "segments": [
            {"start_seconds": -2.0, "end_seconds": 1.5, "text": "  第一句  "},
            {"start_seconds": 5.0, "end_seconds": 2.0, "text": "反转时间"},
            {"start_seconds": 6.0, "end_seconds": 7.0, "text": "   "},
            {"start_seconds": 7.0, "end_seconds": 8.0, "text": None},
        ],
    }
    raw_summary = {
        "title": "T" * 2000,
        "chapters": [
            {"title": "C" * 1500, "start_seconds": -1.0, "end_seconds": 3.0, "summary": "body"},
            {"title": "  ", "start_seconds": 5.0, "end_seconds": 2.0, "summary": "inverted"},
        ],
    }

    transcript_only = _legacy_transcript_payload(raw_transcript)
    full_content = _to_current_content(raw_transcript, raw_summary)

    assert len(transcript_only["language"]) == 32
    assert transcript_only["language"] == full_content["transcript"]["language"]
    assert transcript_only["duration_ms"] == 0
    assert full_content["transcript"]["duration_ms"] == 0
    assert transcript_only["segments"] == [
        {"start": 0, "end": 1500, "text": "第一句"},
        {"start": 5000, "end": 5000, "text": "反转时间"},
    ]
    assert full_content["transcript"]["segments"] == [
        {"start_ms": 0, "end_ms": 1500, "text": "第一句"},
        {"start_ms": 5000, "end_ms": 5000, "text": "反转时间"},
    ]
    assert len(full_content["summary"]["title"]) == 1024
    assert len(full_content["summary"]["chapters"][0]["title"]) == 1024
    assert full_content["summary"]["chapters"][0]["start_ms"] == 0
    assert full_content["summary"]["chapters"][1]["title"] == "Untitled"
    assert full_content["summary"]["chapters"][1]["end_ms"] == 5000

    # None lists handled safely
    empty = _to_current_content({"language": None, "segments": None}, {"title": None, "chapters": None})
    assert empty["transcript"]["language"] == "und"
    assert empty["transcript"]["segments"] == []
    assert empty["summary"]["title"] == "Untitled"
    assert empty["summary"]["chapters"] == []
    assert _legacy_transcript_payload({"segments": None})["segments"] == []


@pytest.mark.parametrize(
    "bad_transcript",
    [
        {"segments": [{"start_seconds": True, "end_seconds": 1.0, "text": "hi"}]},
        {"segments": [{"start_seconds": 0.0, "end_seconds": False, "text": "hi"}]},
        {"segments": [{"start_seconds": float("nan"), "end_seconds": 1.0, "text": "hi"}]},
        {"segments": [{"start_seconds": 0.0, "end_seconds": float("inf"), "text": "hi"}]},
        {"duration_seconds": True, "segments": []},
        {"duration_seconds": float("inf"), "segments": []},
    ],
)
def test_legacy_transcript_sanitization_rejects_bool_and_non_finite(bad_transcript) -> None:
    with pytest.raises(ValueError):
        _legacy_transcript_payload(bad_transcript)
    with pytest.raises(ValueError):
        _to_current_content(bad_transcript, None)


def test_legacy_import_content_marks_job_failed_and_clears_active_key_on_error(tmp_path: Path) -> None:
    sessions = _sqlite_session_factory()
    importer = LegacyWorkspaceImporter(root_dir=tmp_path, session_factory=sessions, blob_store=Mock())
    workspace_id = importer._control.create_workspace(owner_scope_id="local-installation", title="VSummary")
    series_id = importer._control.create_series(workspace_id=workspace_id, title="S1", position=0)
    video_id = importer._control.create_video(series_id=series_id, title="V1", source_kind="local")

    video_dir = tmp_path / "workspace" / "s1" / "v1"
    video_dir.mkdir(parents=True)
    (video_dir / "transcript.cleaned.json").write_text(
        json.dumps({"language": "zh", "segments": [{"start_seconds": 0, "end_seconds": 2, "text": "hello"}]}),
        encoding="utf-8",
    )
    (video_dir / "summary.json").write_text(
        json.dumps({"title": "Summary Title", "chapters": []}),
        encoding="utf-8",
    )

    real_publish = importer._content.publish
    with patch.object(importer._content, "publish", side_effect=RuntimeError("boom during publish")):
        with pytest.raises(RuntimeError, match="boom during publish"):
            importer._import_content(workspace_id, video_id, "s1", "v1")

    with sessions() as session:
        jobs = session.scalars(select(Job).where(Job.resource_id == video_id)).all()
        assert len(jobs) == 1
        assert jobs[0].status == "failed"
        assert jobs[0].active_key is None
        assert "boom during publish" in (jobs[0].failure_detail or "")
        staged = session.get(JobContentStaging, jobs[0].id)
        assert staged is not None
        assert staged.state == "failed"

    # Retry now succeeds because active_key was cleared!
    with patch.object(importer._content, "publish", side_effect=real_publish):
        assert importer._import_content(workspace_id, video_id, "s1", "v1") is True

    with sessions() as session:
        state = session.get(VideoContentState, video_id)
        assert state is not None
        assert state.content_version == 1
        assert state.transcript_version == 1
        assert state.summary_version == 1


def test_legacy_import_transcript_only_publishes_content_state_with_transcript_available(tmp_path: Path) -> None:
    sessions = _sqlite_session_factory()
    importer = LegacyWorkspaceImporter(root_dir=tmp_path, session_factory=sessions, blob_store=Mock())
    workspace_id = importer._control.create_workspace(owner_scope_id="local-installation", title="VSummary")
    series_id = importer._control.create_series(workspace_id=workspace_id, title="S1", position=0)
    video_id = importer._control.create_video(series_id=series_id, title="V1", source_kind="local")

    video_dir = tmp_path / "workspace" / "s1" / "v1"
    video_dir.mkdir(parents=True)
    (video_dir / "transcript.cleaned.json").write_text(
        json.dumps(
            {
                "language": "zh",
                "duration_seconds": 4.0,
                "segments": [
                    {"start_seconds": 0.0, "end_seconds": 2.0, "text": "第一句"},
                    {"start_seconds": 2.0, "end_seconds": 4.0, "text": "   "},
                    {"start_seconds": 3.0, "end_seconds": 1.0, "text": "第二句"},
                ],
            }
        ),
        encoding="utf-8",
    )

    imported = importer._import_transcript_only(video_id, "s1", "v1", workspace_id=workspace_id)
    assert imported is True

    with sessions() as session:
        video = session.get(Video, video_id)
        state = session.get(VideoContentState, video_id)
        transcript_row = session.get(SqlTranscript, video_id)
        segment_rows = session.scalars(
            select(SqlTranscriptSegment)
            .where(SqlTranscriptSegment.video_id == video_id)
            .order_by(SqlTranscriptSegment.ordinal)
        ).all()
        assert video is not None and video.content_version == 1
        assert state is not None
        assert state.content_version == 1
        assert state.transcript_version == 1
        assert state.summary_version == 0
        assert transcript_row is not None and transcript_row.content_version == 1
        assert [(s.start_ms, s.end_ms, s.text) for s in segment_rows] == [
            (0, 2000, "第一句"),
            (3000, 3000, "第二句"),
        ]


# ---------------------------------------------------------------------------
# L4: RAG transcript chunking doc_id uniqueness & non-shrinking chunk_end
# ---------------------------------------------------------------------------


def test_rag_transcript_chunks_have_unique_doc_ids_for_identical_timestamps() -> None:
    long_a = "甲" * 200
    long_b = "乙" * 200
    transcript = SimpleNamespace(
        series_id="s1",
        video_id="v1",
        title="课程",
        segments=[
            SimpleNamespace(start_seconds=10.0, end_seconds=15.0, text=long_a),
            SimpleNamespace(start_seconds=10.0, end_seconds=15.0, text=long_b),
        ],
    )

    docs = _build_transcript_documents(transcript)

    assert len(docs) == 2
    assert docs[0].metadata["doc_id"] == "series:s1:video:v1:transcript:0:10.0-15.0"
    assert docs[1].metadata["doc_id"] == "series:s1:video:v1:transcript:1:10.0-15.0"
    assert docs[0].metadata["doc_id"] != docs[1].metadata["doc_id"]


def test_rag_transcript_chunk_end_never_shrinks_on_overlapping_shorter_segment() -> None:
    transcript = SimpleNamespace(
        series_id="s1",
        video_id="v1",
        title="课程",
        segments=[
            SimpleNamespace(start_seconds=0.0, end_seconds=20.0, text="较长主字幕"),
            SimpleNamespace(start_seconds=5.0, end_seconds=10.0, text="重叠短字幕"),
        ],
    )

    docs = _build_transcript_documents(transcript)

    assert len(docs) == 1
    assert docs[0].metadata["start_seconds"] == 0.0
    assert docs[0].metadata["end_seconds"] == 20.0


# ---------------------------------------------------------------------------
# M9: Backend SSE Last-Event-ID / after_sequence resume
# ---------------------------------------------------------------------------


def test_stream_job_events_resumes_from_last_event_id_header_and_persists_across_polls() -> None:
    now = datetime.now(timezone.utc)
    repository = Mock()
    repository.get.side_effect = [
        job_snapshot(id="job-1", status="running"),
        job_snapshot(id="job-1", status="succeeded"),
    ]
    repository.events.side_effect = [
        [],
        [
            JobEventSnapshot(
                sequence=6,
                status="succeeded",
                stage="succeeded",
                progress=100.0,
                detail="Done",
                occurred_at=now,
                started_at=now,
            )
        ],
    ]

    class FakeRequest:
        headers = {"Last-Event-ID": "5"}

        async def is_disconnected(self) -> bool:
            return False

    async def collect():
        response = await stream_job_events(
            "job-1",
            repository,
            WorkspaceContext("workspace-1", "actor-1", "request-1"),
            after_sequence=0,
            request=FakeRequest(),  # type: ignore[arg-type]
        )
        return [chunk async for chunk in response.body_iterator]

    chunks = asyncio.run(collect())
    assert len(chunks) == 1
    assert "id: 6\n" in chunks[0]
    assert [call.kwargs["after_sequence"] for call in repository.events.call_args_list] == [5, 5]


@pytest.mark.parametrize("header_value", ["", "   ", "-1", "-42", "abc", "1.5", "1_000"])
def test_stream_job_events_ignores_malformed_or_negative_last_event_id(header_value: str) -> None:
    repository = Mock()
    repository.get.return_value = job_snapshot(id="job-1", status="succeeded")
    repository.events.return_value = []

    class FakeRequest:
        headers = {"Last-Event-ID": header_value}

        async def is_disconnected(self) -> bool:
            return False

    async def collect():
        response = await stream_job_events(
            "job-1",
            repository,
            WorkspaceContext("workspace-1", "actor-1", "request-1"),
            after_sequence=0,
            request=FakeRequest(),  # type: ignore[arg-type]
        )
        return [chunk async for chunk in response.body_iterator]

    asyncio.run(collect())
    assert repository.events.call_args.kwargs["after_sequence"] == 0


def test_stream_job_events_http_route_reads_last_event_id_and_prefers_positive_after_sequence() -> None:
    now = datetime.now(timezone.utc)
    repository = Mock()
    repository.get.return_value = job_snapshot(id="job-1", status="succeeded")
    repository.events.return_value = [
        JobEventSnapshot(
            sequence=8,
            status="succeeded",
            stage="succeeded",
            progress=100.0,
            detail="Done",
            occurred_at=now,
            started_at=now,
        )
    ]

    app = FastAPI()
    app.include_router(jobs_router)
    app.dependency_overrides[get_job_repository] = lambda: repository
    app.dependency_overrides[get_workspace_context] = lambda: WorkspaceContext("ws-1", "actor-1", "req-1")

    with TestClient(app) as client:
        res1 = client.get("/api/jobs/job-1/events", headers={"Last-Event-ID": "7"})
        assert res1.status_code == 200
        assert "id: 8\n" in res1.text
        assert repository.events.call_args.kwargs["after_sequence"] == 7

        res2 = client.get("/api/jobs/job-1/events?after_sequence=3", headers={"Last-Event-ID": "7"})
        assert res2.status_code == 200
        assert repository.events.call_args.kwargs["after_sequence"] == 7

        res3 = client.get("/api/jobs/job-1/events?after_sequence=10", headers={"Last-Event-ID": "7"})
        assert res3.status_code == 200
        assert repository.events.call_args.kwargs["after_sequence"] == 10
