from __future__ import annotations

from pathlib import Path
from dataclasses import replace
from backend.video_summary.infrastructure.config.settings import load_settings

import pytest

from backend.video_summary.infrastructure.video_summary_runtime import AsrModelNotReadyError, build_video_summary_runtime


def test_missing_faster_whisper_model_is_deferred_until_asr_is_needed(tmp_path: Path) -> None:
    settings = load_settings(Path("config/settings.toml.example"), tmp_path)
    settings = replace(
        settings,
        asr=replace(settings.asr, provider="faster_whisper", language="auto", faster_whisper=replace(
            settings.asr.faster_whisper, models_dir=tmp_path / "models", model_size="small",
            device="cpu", compute_type="int8", transcription_mode="fast", initial_prompt="",
        )),
        openai=replace(settings.openai, provider="openai", model="test", base_url="http://127.0.0.1:1", api_key="test"),
        agent_context=replace(settings.agent_context, reasoning_effort="none", window_tokens=8192, reserved_output_tokens=512, direct_summary_threshold_ratio=0.9),
        generation=replace(settings.generation, summary_chunk_concurrency=1),
    )

    runtime = build_video_summary_runtime(settings)

    with pytest.raises(AsrModelNotReadyError, match="尚未下载"):
        runtime.transcriber.transcribe(tmp_path / "audio.wav", tmp_path / "transcript")


def test_build_video_summary_runtime_forwards_summary_temperature(tmp_path: Path) -> None:
    settings = load_settings(Path("config/settings.toml.example"), tmp_path)
    settings = replace(
        settings,
        asr=replace(settings.asr, provider="faster_whisper", language="auto", faster_whisper=replace(
            settings.asr.faster_whisper, models_dir=tmp_path / "models", model_size="small",
            device="cpu", compute_type="int8", transcription_mode="fast", initial_prompt="",
        )),
        openai=replace(settings.openai, provider="openai", model="test", base_url="http://127.0.0.1:1", api_key="test"),
        generation=replace(settings.generation, summary_temperature=0.35),
    )

    runtime = build_video_summary_runtime(settings)

    assert runtime.summarizer._summary_temperature == 0.35


def test_faster_whisper_transcriber_is_reused_across_unrelated_settings_changes(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from backend.video_summary.infrastructure import video_summary_runtime as runtime_module

    created: list[dict[str, object]] = []

    class FakeFasterWhisperTranscriber:
        def __init__(self, **kwargs: object) -> None:
            created.append(kwargs)

    monkeypatch.setattr(runtime_module, "FasterWhisperTranscriber", FakeFasterWhisperTranscriber)
    monkeypatch.setattr(runtime_module.FasterWhisperModelManager, "is_downloaded", lambda self, model_size: True)
    monkeypatch.setattr(runtime_module.FasterWhisperModelManager, "resolve_model_source", lambda self, model_size: f"/models/{model_size}")
    runtime_module._clear_transcriber_cache()

    base = load_settings(Path("config/settings.toml.example"), tmp_path)
    base = replace(
        base,
        asr=replace(base.asr, provider="faster_whisper", language="auto", faster_whisper=replace(
            base.asr.faster_whisper, models_dir=tmp_path / "models", model_size="small",
            device="cpu", compute_type="int8", transcription_mode="fast", initial_prompt="",
        )),
        openai=replace(base.openai, provider="openai", model="gpt-4o-mini", base_url="http://127.0.0.1:1", api_key="test"),
        generation=replace(base.generation, summary_temperature=0.2),
    )

    first = build_video_summary_runtime(base)
    # Changing unrelated LLM/generation settings must NOT recreate FasterWhisperTranscriber.
    second = build_video_summary_runtime(
        replace(
            base,
            openai=replace(base.openai, model="gpt-4o"),
            generation=replace(base.generation, summary_temperature=0.8),
        )
    )
    assert second.transcriber is first.transcriber
    assert len(created) == 1

    # Changing ASR settings must create a new FasterWhisperTranscriber instance.
    third = build_video_summary_runtime(
        replace(
            base,
            asr=replace(base.asr, faster_whisper=replace(base.asr.faster_whisper, model_size="medium")),
        )
    )
    assert third.transcriber is not first.transcriber
    assert len(created) == 2
    runtime_module._clear_transcriber_cache()
