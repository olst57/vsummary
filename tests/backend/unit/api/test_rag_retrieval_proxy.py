from __future__ import annotations

import unittest
from pathlib import Path
from tempfile import gettempdir
from dataclasses import replace
from backend.video_summary.infrastructure.config.settings import load_settings

from tests import _path_setup  # noqa: F401

from backend.api.adapters.rag_retrieval_proxy import _RagModelAwareRetrievalService


class RagRetrievalProxyTests(unittest.TestCase):
    def test_invalidate_discards_cached_service_instance(self) -> None:
        created_services: list[FakeSeriesRetrievalService] = []

        def factory() -> FakeSeriesRetrievalService:
            service = FakeSeriesRetrievalService()
            created_services.append(service)
            return service

        settings = load_settings(_path_setup.REPO_ROOT / "config/settings.toml.example", Path(gettempdir()))
        proxy = _RagModelAwareRetrievalService(
            rag_model_manager=FakeRagModelManager(),
            factory=factory,
            settings_loader=lambda: replace(
                settings, agent_retrieval=replace(settings.agent_retrieval, embedding_device="cpu", max_hits=5),
            ),
        )

        proxy.search(query="first")
        proxy.invalidate()
        proxy.search(query="second")

        self.assertEqual(len(created_services), 2)
        self.assertEqual(created_services[0].invalidate_calls, 1)

    def test_invalidate_index_keeps_loaded_service_alive_while_invalidate_runtime_rebuilds(self) -> None:
        created_services: list[FakeSeriesRetrievalService] = []

        def factory() -> FakeSeriesRetrievalService:
            service = FakeSeriesRetrievalService()
            created_services.append(service)
            return service

        settings = load_settings(_path_setup.REPO_ROOT / "config/settings.toml.example", Path(gettempdir()))
        proxy = _RagModelAwareRetrievalService(
            rag_model_manager=FakeRagModelManager(),
            factory=factory,
            settings_loader=lambda: replace(
                settings, agent_retrieval=replace(settings.agent_retrieval, embedding_device="cpu", max_hits=5),
            ),
        )

        proxy.search(query="first")
        proxy.invalidate_index()
        proxy.search(query="second")
        self.assertEqual(len(created_services), 1)
        self.assertEqual(created_services[0].invalidate_calls, 1)

        proxy.invalidate_runtime()
        proxy.search(query="third")
        self.assertEqual(len(created_services), 2)
        self.assertEqual(created_services[0].invalidate_calls, 2)

    def test_proxy_allows_cloud_without_local_model_and_rebuilds_on_rag_or_hf_changes(self) -> None:
        from types import SimpleNamespace

        created_services: list[FakeSeriesRetrievalService] = []

        def factory() -> FakeSeriesRetrievalService:
            service = FakeSeriesRetrievalService()
            created_services.append(service)
            return service

        base = load_settings(_path_setup.REPO_ROOT / "config/settings.toml.example", Path(gettempdir()))
        state = {
            "settings": replace(
                base,
                agent_retrieval=replace(
                    base.agent_retrieval,
                    embedding_provider="openai_compatible",
                    embedding_endpoint="https://api.siliconflow.cn/v1/embeddings",
                    embedding_model="BAAI/bge-m3",
                    embedding_dimensions=1024,
                    embedding_api_key="sk-1",
                    rerank_enabled=False,
                    max_hits=5,
                ),
            ),
            "hf_endpoint": "https://huggingface.co",
        }
        manager = ToggleRagModelManager(embedding=False, reranker=False)
        proxy = _RagModelAwareRetrievalService(
            rag_model_manager=manager,
            factory=factory,
            settings_loader=lambda: state["settings"],
            env_loader=lambda: SimpleNamespace(hf_endpoint=state["hf_endpoint"]),
        )

        # 云端模式不要求本地模型已下载
        proxy.search(query="q1")
        self.assertEqual(len(created_services), 1)

        # 仅改 max_hits 不重建底层模型
        state["settings"] = replace(
            state["settings"],
            agent_retrieval=replace(state["settings"].agent_retrieval, max_hits=12),
        )
        proxy.search(query="q2")
        self.assertEqual(len(created_services), 1)
        self.assertEqual(proxy.default_max_hits(), 12)

        # 改云端 API key / 维度 / Rerank 均会触发热重建
        state["settings"] = replace(
            state["settings"],
            agent_retrieval=replace(state["settings"].agent_retrieval, embedding_api_key="sk-2"),
        )
        proxy.search(query="q3")
        self.assertEqual(len(created_services), 2)

        state["settings"] = replace(
            state["settings"],
            agent_retrieval=replace(
                state["settings"].agent_retrieval,
                rerank_enabled=True,
                rerank_provider="api",
                rerank_endpoint="https://api.siliconflow.cn/v1/rerank",
                rerank_model="BAAI/bge-reranker-v2-m3",
                rerank_api_key="rk-1",
            ),
        )
        proxy.search(query="q4")
        self.assertEqual(len(created_services), 3)

        # 热切回 fastembed 但未下载模型时应阻断
        state["settings"] = replace(
            state["settings"],
            agent_retrieval=replace(state["settings"].agent_retrieval, embedding_provider="fastembed"),
        )
        with self.assertRaises(RuntimeError):
            proxy.search(query="q5")

        # 下载本地模型后恢复并重建
        manager.embedding = True
        proxy.search(query="q6")
        self.assertEqual(len(created_services), 4)

        # fastembed 模式下修改无关云端字段不触发重载，但修改 hf_endpoint 会触发
        state["settings"] = replace(
            state["settings"],
            agent_retrieval=replace(
                state["settings"].agent_retrieval,
                embedding_model="other/cloud-model",
                embedding_dimensions=768,
            ),
        )
        proxy.search(query="q7")
        self.assertEqual(len(created_services), 4)

        state["hf_endpoint"] = "https://hf-mirror.com"
        proxy.search(query="q8")
        self.assertEqual(len(created_services), 5)

    def test_proxy_blocks_incomplete_cloud_embedding_before_constructing_service(self) -> None:
        from backend.video_summary.infrastructure.rag.rag_models import RAG_CLOUD_EMBEDDING_REQUIRED_MESSAGE

        factory_calls = 0

        def factory() -> FakeSeriesRetrievalService:
            nonlocal factory_calls
            factory_calls += 1
            return FakeSeriesRetrievalService()

        base = load_settings(_path_setup.REPO_ROOT / "config/settings.toml.example", Path(gettempdir()))
        incomplete_settings = replace(
            base,
            agent_retrieval=replace(
                base.agent_retrieval,
                embedding_provider="openai_compatible",
                embedding_endpoint="",
                embedding_model="",
                embedding_api_key="",
            ),
        )
        proxy = _RagModelAwareRetrievalService(
            rag_model_manager=ToggleRagModelManager(embedding=False, reranker=False),
            factory=factory,
            settings_loader=lambda: incomplete_settings,
        )

        with self.assertRaises(RuntimeError) as ctx:
            proxy.search(query="long video fallback")
        self.assertEqual(str(ctx.exception), RAG_CLOUD_EMBEDDING_REQUIRED_MESSAGE)
        self.assertEqual(factory_calls, 0)


class ToggleRagModelManager:
    def __init__(self, *, embedding: bool, reranker: bool) -> None:
        self.embedding = embedding
        self.reranker = reranker

    def is_downloaded(self, key: str) -> bool:
        return self.embedding if key == "embedding" else self.reranker


class FakeSeriesRetrievalService:
    def __init__(self) -> None:
        self.invalidate_calls = 0

    def search(self, **kwargs):
        return kwargs

    def invalidate(self) -> None:
        self.invalidate_calls += 1


class FakeRagModelManager:
    def is_downloaded(self, key: str) -> bool:
        return key in {"embedding", "reranker"}


if __name__ == "__main__":
    unittest.main()
