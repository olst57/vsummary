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


def test_generation_reasoning_effort_is_independent_of_agent_context(tmp_path: Path) -> None:
    from backend.video_summary.infrastructure.config.settings import (
        replace_generation_reasoning_effort,
        save_settings,
    )
    from backend.video_summary.infrastructure.video_summary_runtime import build_litellm_completion_gateway

    config_path = tmp_path / "settings.toml"
    base = load_settings(Path("config/settings.toml.example"), tmp_path)
    base = replace(
        base,
        openai=replace(base.openai, provider="openai", model="test", base_url="http://127.0.0.1:1", api_key="test"),
        agent_context=replace(base.agent_context, reasoning_effort="high"),
    )

    # 内容生成思考强度默认独立为 "none"，不再继承 agent_context.reasoning_effort
    assert base.generation.reasoning_effort == "none"
    default_gateway = build_litellm_completion_gateway(base)
    assert default_gateway._reasoning_effort == "none"

    # 独立配置 generation.reasoning_effort = "medium" 时仅影响生成管线，不影响 agent_context
    updated = replace_generation_reasoning_effort(base, "medium")
    assert updated.generation.reasoning_effort == "medium"
    assert updated.agent_context.reasoning_effort == "high"
    save_settings(config_path, updated)
    reloaded = load_settings(config_path, tmp_path)
    assert reloaded.generation.reasoning_effort == "medium"
    assert reloaded.agent_context.reasoning_effort == "high"

    reloaded_with_key = replace(reloaded, openai=base.openai)
    updated_gateway = build_litellm_completion_gateway(reloaded_with_key)
    assert updated_gateway._reasoning_effort == "medium"

    # 旧版值 "follow" 与缺省项均向后兼容归一为 "none" 并显式落盘
    legacy_follow = replace_generation_reasoning_effort(updated, "follow")
    assert legacy_follow.generation.reasoning_effort == "none"
    save_settings(config_path, legacy_follow)
    rendered = config_path.read_text(encoding="utf-8")
    generation_section = rendered.split("[generation]", 1)[1].split("[web_search]", 1)[0]
    assert 'reasoning_effort = "none"' in generation_section

    # 旧版 settings.toml 缺少 [generation].reasoning_effort 时也默认 "none"
    without_gen_effort = rendered.replace('reasoning_effort = "none"\n', "")
    config_path.write_text(without_gen_effort, encoding="utf-8")
    assert load_settings(config_path, tmp_path).generation.reasoning_effort == "none"


def test_connection_probe_uses_explicit_none_reasoning_effort(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from backend.video_summary.infrastructure.config import settings_service as settings_service_module
    from backend.video_summary.infrastructure.config.settings_service import SettingsService

    captured: list[dict[str, object]] = []

    class FakeGateway:
        def __init__(self, **kwargs: object) -> None:
            captured.append(dict(kwargs))

        def test_connection(self) -> str:
            return "ok"

    monkeypatch.setattr(settings_service_module, "LiteLLMCompletionGateway", FakeGateway)
    service = SettingsService(
        config_path=tmp_path / "config" / "settings.toml",
        root_dir=tmp_path,
        faster_whisper_model_manager=object(),  # type: ignore[arg-type]
    )
    result = service.test_provider_settings(
        llm_provider="openai",
        openai_base_url="http://127.0.0.1:3425/v1",
        openai_model="group/hy4-flash",
        openai_api_key="sk-test",
        hf_endpoint="",
    )

    assert result == "ok"
    assert len(captured) == 1
    assert captured[0]["reasoning_effort"] == "none"


def test_settings_service_persists_and_validates_generation_reasoning_effort(tmp_path: Path) -> None:
    import shutil
    from backend.video_summary.infrastructure.config.settings_service import SettingsService, SettingsValidationError

    class _StubAsrManager:
        def is_supported(self, _name: str) -> bool:
            return True

    config_path = tmp_path / "config" / "settings.toml"
    config_path.parent.mkdir(parents=True, exist_ok=True)
    shutil.copyfile(Path("config/settings.toml.example"), config_path)
    service = SettingsService(
        config_path=config_path,
        root_dir=tmp_path,
        faster_whisper_model_manager=_StubAsrManager(),  # type: ignore[arg-type]
    )
    initial = service.get_workspace_settings()
    assert initial.generation_reasoning_effort == "none"

    common = dict(
        theme=initial.theme,
        show_takeaways=initial.show_takeaways,
        transcript_enhancement_enabled=initial.transcript_enhancement_enabled,
        asr_provider="aliyun_bailian",
        asr_model_quality=initial.asr_model_quality,
        transcription_mode=initial.transcription_mode,
        rag_embedding_device="cpu",
        rag_max_hits=initial.rag_max_hits,
        rag_rerank_enabled=False,
        window_tokens=initial.window_tokens,
        answer_detail_level=initial.answer_detail_level,
        reasoning_effort="high",
        video_generation_concurrency=initial.video_generation_concurrency,
        web_search_enabled=initial.web_search_enabled,
    )
    updated = service.update_workspace_settings(**common, generation_reasoning_effort="medium")
    assert updated.reasoning_effort == "high"
    assert updated.generation_reasoning_effort == "medium"
    assert service.get_workspace_settings().generation_reasoning_effort == "medium"

    # 旧客户端省略该字段（None）时保持已保存值不丢失
    preserved = service.update_workspace_settings(**common, generation_reasoning_effort=None)
    assert preserved.generation_reasoning_effort == "medium"

    # 旧客户端提交 "follow" 兼容归一为 "none"
    legacy_follow = service.update_workspace_settings(**common, generation_reasoning_effort="follow")
    assert legacy_follow.generation_reasoning_effort == "none"

    with pytest.raises(SettingsValidationError, match="generation_reasoning_effort"):
        service.update_workspace_settings(**common, generation_reasoning_effort="minimal")
