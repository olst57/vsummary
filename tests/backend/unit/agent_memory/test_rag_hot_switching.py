from __future__ import annotations

import asyncio
from dataclasses import replace
from pathlib import Path
import shutil
from types import SimpleNamespace
from unittest.mock import Mock, patch

import pytest

from backend.api.adapters.agent_runtime_provider import LazyAgentRuntimeProvider
from backend.api.schemas.contracts import UpdateWorkspaceSettingsRequest
from backend.core.errors import UserVisibleError
from backend.local.routes.settings import update_workspace_settings
from backend.video_summary.domain.models import Transcript, TranscriptSegment
from backend.video_summary.infrastructure.config.settings import load_settings
from backend.video_summary.infrastructure.config.settings_service import WorkspaceSettings
from backend.video_summary.infrastructure.persistence.job_worker import _failure_code, _public_failure_detail
from backend.video_summary.infrastructure.rag.agent_memory.fastembed_adapter import _create_text_embedding
from backend.video_summary.infrastructure.rag.agent_memory.index_metadata import (
    EMBEDDING_TEXT_FORMAT,
    MANAGED_FASTEMBED_EMBEDDING_MODEL,
    build_embedding_profile,
    embedding_profiles_equivalent,
    resolve_effective_embedding_model,
)
from backend.video_summary.infrastructure.rag.agent_memory.retrieval import _build_embed_model_from_settings
from backend.video_summary.infrastructure.rag.rag_models import RAG_MODEL_SPECS
from backend.video_summary.infrastructure.video_summary_runtime import AsrModelNotReadyError, _UnavailableTranscriber


_REPO_ROOT = Path(__file__).resolve().parents[4]


def _copy_example_settings(target_path: Path) -> Path:
    target_path.parent.mkdir(parents=True, exist_ok=True)
    shutil.copyfile(_REPO_ROOT / "config" / "settings.toml.example", target_path)
    return target_path


def test_fastembed_resolves_managed_model_and_isolates_profile_from_cloud_fields(tmp_path: Path) -> None:
    assert MANAGED_FASTEMBED_EMBEDDING_MODEL == RAG_MODEL_SPECS["embedding"].model_name

    base = load_settings(_copy_example_settings(tmp_path / "settings.toml"), tmp_path)
    local_with_cloud_leftovers = replace(
        base.agent_retrieval,
        embedding_provider="fastembed",
        embedding_model="BAAI/bge-m3",
        embedding_endpoint="https://api.siliconflow.cn/v1/embeddings",
        embedding_dimensions=1024,
        embedding_device="cpu",
    )
    assert resolve_effective_embedding_model(local_with_cloud_leftovers) == MANAGED_FASTEMBED_EMBEDDING_MODEL
    local_profile = build_embedding_profile(local_with_cloud_leftovers)
    assert local_profile == {
        "provider": "fastembed",
        "model": MANAGED_FASTEMBED_EMBEDDING_MODEL,
        "text_format": EMBEDDING_TEXT_FORMAT,
    }
    assert "endpoint" not in local_profile
    assert "dimensions" not in local_profile

    with patch(
        "backend.video_summary.infrastructure.rag.agent_memory.retrieval.build_fastembed_embedding"
    ) as build_mock:
        _build_embed_model_from_settings(retrieval_settings=local_with_cloud_leftovers)
    build_mock.assert_called_once()
    assert build_mock.call_args.kwargs["model_name"] == MANAGED_FASTEMBED_EMBEDDING_MODEL

    cloud_settings = replace(
        local_with_cloud_leftovers,
        embedding_provider="openai_compatible",
        embedding_api_key="sk-test",
    )
    assert resolve_effective_embedding_model(cloud_settings) == "BAAI/bge-m3"
    assert build_embedding_profile(cloud_settings) == {
        "provider": "openai_compatible",
        "model": "BAAI/bge-m3",
        "endpoint": "https://api.siliconflow.cn/v1/embeddings",
        "dimensions": 1024,
        "text_format": EMBEDDING_TEXT_FORMAT,
    }


def test_embedding_profiles_equivalent_supports_legacy_local_profile() -> None:
    legacy_local = {
        "provider": "fastembed",
        "model": MANAGED_FASTEMBED_EMBEDDING_MODEL,
        "endpoint": "",
        "dimensions": None,
        "text_format": EMBEDDING_TEXT_FORMAT,
    }
    legacy_local_with_cloud_draft = {
        "provider": "fastembed",
        "model": MANAGED_FASTEMBED_EMBEDDING_MODEL,
        "endpoint": "https://api.siliconflow.cn/v1/embeddings",
        "dimensions": 1024,
        "text_format": EMBEDDING_TEXT_FORMAT,
    }
    new_local = {
        "provider": "fastembed",
        "model": MANAGED_FASTEMBED_EMBEDDING_MODEL,
        "text_format": EMBEDDING_TEXT_FORMAT,
    }
    broken_local = {
        "provider": "fastembed",
        "model": "BAAI/bge-m3",
        "text_format": EMBEDDING_TEXT_FORMAT,
    }

    assert embedding_profiles_equivalent(legacy_local, new_local) is True
    assert embedding_profiles_equivalent(legacy_local_with_cloud_draft, new_local) is True
    assert embedding_profiles_equivalent(broken_local, new_local) is False


def test_fastembed_unsupported_model_becomes_user_visible_error_not_invalid_request() -> None:
    class FakeTextEmbedding:
        def __init__(self, **_kwargs):
            raise ValueError(
                "Model BAAI/bge-m3 is not supported in TextEmbedding. "
                "Please check the supported models using `TextEmbedding.list_supported_models()`"
            )

    with patch(
        "backend.video_summary.infrastructure.rag.agent_memory.fastembed_adapter._load_text_embedding_cls",
        return_value=FakeTextEmbedding,
    ):
        with pytest.raises(UserVisibleError) as caught:
            _create_text_embedding(model_name="BAAI/bge-m3", device="cpu", cache_dir=None)

    assert caught.value.code == "rag_embedding_model_unsupported"
    assert _failure_code(caught.value) == "rag_embedding_model_unsupported"
    detail = _public_failure_detail(caught.value)
    assert "任务内容已失效" not in detail
    assert "BAAI/bge-m3" in detail


def _workspace_settings(**overrides) -> WorkspaceSettings:
    defaults = dict(
        theme="light",
        show_takeaways=True,
        transcript_enhancement_enabled=False,
        asr_provider="faster_whisper",
        asr_model_quality="large-v3-turbo",
        transcription_mode="accurate",
        asr_cloud_model="paraformer-v2",
        asr_base_url="https://dashscope.aliyuncs.com",
        has_asr_api_key=False,
        asr_api_key_masked="",
        rag_embedding_device="cpu",
        rag_max_hits=5,
        rag_rerank_enabled=False,
        window_tokens=128000,
        answer_detail_level="medium",
        reasoning_effort="medium",
        talk_custom_prompt="",
        video_generation_concurrency=3,
        chapter_visual_mode="screenshots",
        max_visual_input_images=10,
        note_visual_mode="screenshots",
        ai_summary_multimodal_enabled=False,
        mindmap_visual_input="none",
        cards_visual_input="none",
        note_max_images=10,
        auto_generate_artifacts=(),
        web_search_enabled=False,
        chaoxing_request_delay_seconds=0.2,
        chaoxing_init_course_delay_seconds=0.3,
        output_language="auto",
        rag_embedding_provider="openai_compatible",
        rag_embedding_endpoint="https://api.siliconflow.cn/v1/embeddings",
        rag_embedding_model="BAAI/bge-m3",
        rag_embedding_dimensions=1024,
        rag_rerank_provider="api",
        rag_rerank_endpoint="https://api.siliconflow.cn/v1/rerank",
        rag_rerank_model="BAAI/bge-reranker-v2-m3",
    )
    defaults.update(overrides)
    return WorkspaceSettings(**defaults)


def test_put_workspace_settings_queues_refresh_only_on_profile_change_when_ready() -> None:
    def _run_update(previous: WorkspaceSettings, updated: WorkspaceSettings, *, local_downloaded: bool):
        container = SimpleNamespace(
            settings_service=Mock(
                get_workspace_settings=Mock(return_value=previous),
                update_workspace_settings=Mock(return_value=updated),
            ),
            rag_model_manager=Mock(is_downloaded=Mock(return_value=local_downloaded)),
            job_repository=Mock(),
            job_worker=Mock(),
            chaoxing_importer=Mock(),
        )
        services = SimpleNamespace(
            workspace_id="ws-1",
            invalidate_agent_graph_service=Mock(),
            invalidate_agent_workspace_indexes=Mock(),
            invalidate_agent_retrieval_runtime=Mock(),
        )
        request = UpdateWorkspaceSettingsRequest(
            theme=updated.theme,
            show_takeaways=updated.show_takeaways,
            transcript_enhancement_enabled=updated.transcript_enhancement_enabled,
            asr_provider=updated.asr_provider,
            asr_model_quality=updated.asr_model_quality,
            transcription_mode=updated.transcription_mode,
            rag_embedding_device=updated.rag_embedding_device,
            rag_max_hits=updated.rag_max_hits,
            rag_rerank_enabled=updated.rag_rerank_enabled,
            window_tokens=updated.window_tokens,
            answer_detail_level=updated.answer_detail_level,
            reasoning_effort=updated.reasoning_effort,
            video_generation_concurrency=updated.video_generation_concurrency,
            web_search_enabled=updated.web_search_enabled,
            rag_embedding_provider=updated.rag_embedding_provider,
            rag_embedding_endpoint=updated.rag_embedding_endpoint,
            rag_embedding_model=updated.rag_embedding_model,
            rag_embedding_dimensions=updated.rag_embedding_dimensions,
            rag_rerank_provider=updated.rag_rerank_provider,
            rag_rerank_endpoint=updated.rag_rerank_endpoint,
            rag_rerank_model=updated.rag_rerank_model,
        )
        asyncio.run(update_workspace_settings(request, container, services))
        return container, services

    cloud = _workspace_settings()
    local_with_leftover = _workspace_settings(rag_embedding_provider="fastembed")

    # 1. 云端 -> 本地且本地模型已下载：重建检索运行时并自动排队 refresh_all
    container, services = _run_update(cloud, local_with_leftover, local_downloaded=True)
    services.invalidate_agent_retrieval_runtime.assert_called_once()
    container.job_repository.request_index_refresh.assert_called_once_with("ws-1", action="refresh_all")

    # 2. 云端 -> 本地但本地模型未下载：重建检索运行时但不排队
    container, services = _run_update(cloud, local_with_leftover, local_downloaded=False)
    services.invalidate_agent_retrieval_runtime.assert_called_once()
    container.job_repository.request_index_refresh.assert_not_called()

    # 3. 仅修改 rerank_enabled：重建检索运行时，但不触发全量索引重建
    rerank_changed = replace(cloud, rag_rerank_enabled=True)
    container, services = _run_update(cloud, rerank_changed, local_downloaded=True)
    services.invalidate_agent_retrieval_runtime.assert_called_once()
    container.job_repository.request_index_refresh.assert_not_called()

    # 4. 仅修改 theme / rag_max_hits：既不卸载检索模型，也不排队重建索引
    ui_only = replace(cloud, theme="dark", rag_max_hits=8)
    container, services = _run_update(cloud, ui_only, local_downloaded=True)
    services.invalidate_agent_retrieval_runtime.assert_not_called()
    container.job_repository.request_index_refresh.assert_not_called()


def test_context_budget_service_hot_reloads_when_settings_file_changes(tmp_path: Path) -> None:
    import re

    config_path = _copy_example_settings(tmp_path / "config" / "settings.toml")
    original = config_path.read_text(encoding="utf-8")
    config_path.write_text(
        re.sub(r"window_tokens\s*=\s*\d+", "window_tokens = 64000", original, count=1),
        encoding="utf-8",
    )

    provider = LazyAgentRuntimeProvider(
        root_dir=tmp_path,
        workspace=Mock(),
        session_store=Mock(),
    )
    first = provider.get_context_budget_service()
    assert first._window_tokens == 64000

    # 直接改写磁盘上的 settings.toml，无需手工 invalidate 也应热生效
    config_path.write_text(
        re.sub(r"window_tokens\s*=\s*\d+", "window_tokens = 256000", original, count=1),
        encoding="utf-8",
    )
    second = provider.get_context_budget_service()
    assert second is not first
    assert second._window_tokens == 256000


def test_unavailable_transcriber_hot_recovers_after_asr_model_download(tmp_path: Path) -> None:
    downloaded = {"ready": False}
    expected = Transcript(
        language="zh",
        segments=[TranscriptSegment(0.0, 2.0, "你好")],
    )

    class FakeTranscriber:
        def __init__(self) -> None:
            self.calls = 0

        def transcribe(self, audio_path: Path, output_stem: Path, on_progress=None) -> Transcript:
            del audio_path, output_stem, on_progress
            self.calls += 1
            return expected

    created: list[FakeTranscriber] = []

    def resolver():
        if not downloaded["ready"]:
            return None
        instance = FakeTranscriber()
        created.append(instance)
        return instance

    transcriber = _UnavailableTranscriber("模型未下载", resolver=resolver)
    with pytest.raises(AsrModelNotReadyError, match="模型未下载"):
        transcriber.transcribe(tmp_path / "a.wav", tmp_path / "out")

    downloaded["ready"] = True
    first_result = transcriber.transcribe(tmp_path / "a.wav", tmp_path / "out")
    second_result = transcriber.transcribe(tmp_path / "a.wav", tmp_path / "out")
    assert first_result == expected
    assert second_result == expected
    assert len(created) == 1
    assert created[0].calls == 2
