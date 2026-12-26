from __future__ import annotations

import hashlib
from threading import Lock
from typing import TYPE_CHECKING, Callable

from backend.video_summary.infrastructure.config.settings import is_cloud_embedding_configured
from backend.video_summary.infrastructure.rag.agent_memory.index_metadata import resolve_effective_embedding_model
from backend.video_summary.infrastructure.rag.rag_models import (
    RAG_CLOUD_EMBEDDING_REQUIRED_MESSAGE,
    RAG_EMBEDDING_REQUIRED_MESSAGE,
    RagModelManager,
)

if TYPE_CHECKING:
    from backend.video_summary.infrastructure.rag.agent_memory import SeriesRetrievalService


def _hash_secret(value: str) -> str:
    if not value:
        return ""
    return hashlib.sha256(value.encode("utf-8")).hexdigest()[:16]


class _RagModelAwareRetrievalService:
    def __init__(
        self,
        *,
        rag_model_manager: RagModelManager | None,
        factory: Callable[[], SeriesRetrievalService],
        settings_loader: Callable[[], object],
        env_loader: Callable[[], object] | None = None,
    ) -> None:
        self._rag_model_manager = rag_model_manager
        self._factory = factory
        self._settings_loader = settings_loader
        self._env_loader = env_loader
        self._service: SeriesRetrievalService | None = None
        self._signature: tuple[object, ...] | None = None
        self._lock = Lock()

    def search(self, **kwargs):
        return self._require_service().search(**kwargs)

    def default_max_hits(self) -> int:
        return self._settings_loader().agent_retrieval.max_hits

    def refresh(self) -> None:
        self._require_service().refresh()

    def refresh_all(self) -> None:
        self._require_service().refresh_all()

    def upsert_video(self, series_id: str, video_id: str) -> None:
        self._require_service().upsert_video(series_id, video_id)

    def delete_video(self, series_id: str, video_id: str) -> None:
        self._require_service().delete_video(series_id, video_id)

    def delete_series(self, series_id: str) -> None:
        self._require_service().delete_series(series_id)

    def invalidate_index(self) -> None:
        """Invalidate only the in-memory index cache while keeping loaded models alive."""
        with self._lock:
            if self._service is not None:
                self._service.invalidate()

    def invalidate_runtime(self) -> None:
        """Drop the cached retrieval service so embedder/reranker rebuild on next access."""
        with self._lock:
            if self._service is not None:
                self._service.invalidate()
            self._service = None
            self._signature = None

    def invalidate(self) -> None:
        self.invalidate_runtime()

    def _require_service(self) -> SeriesRetrievalService:
        with self._lock:
            settings = self._settings_loader()
            retrieval = settings.agent_retrieval
            if (
                retrieval.embedding_provider == "fastembed"
                and self._rag_model_manager is not None
                and not self._rag_model_manager.is_downloaded("embedding")
            ):
                raise RuntimeError(RAG_EMBEDDING_REQUIRED_MESSAGE)
            if (
                retrieval.embedding_provider == "openai_compatible"
                and not is_cloud_embedding_configured(retrieval)
            ):
                raise RuntimeError(RAG_CLOUD_EMBEDDING_REQUIRED_MESSAGE)
            signature = self._build_signature(settings)
            if self._service is None or self._signature != signature:
                self._service = self._factory()
                self._signature = signature
            return self._service

    def _build_signature(self, settings: object | None = None) -> tuple[object, ...]:
        active = settings if settings is not None else self._settings_loader()
        retrieval = active.agent_retrieval
        provider = retrieval.embedding_provider
        rerank_enabled = bool(retrieval.rerank_enabled)
        rerank_provider = retrieval.rerank_provider
        uses_local_embedding = provider == "fastembed"
        uses_local_rerank = rerank_enabled and rerank_provider == "fastembed"
        uses_cloud_embedding = provider != "fastembed"
        uses_cloud_rerank = rerank_enabled and rerank_provider == "api"

        embedding_downloaded = (
            self._rag_model_manager.is_downloaded("embedding")
            if self._rag_model_manager is not None and uses_local_embedding
            else False
        )
        reranker_downloaded = (
            self._rag_model_manager.is_downloaded("reranker")
            if self._rag_model_manager is not None and uses_local_rerank
            else False
        )
        hf_endpoint = ""
        if self._env_loader is not None and (uses_local_embedding or uses_local_rerank):
            hf_endpoint = str(getattr(self._env_loader(), "hf_endpoint", "") or "")

        return (
            provider,
            resolve_effective_embedding_model(retrieval),
            retrieval.embedding_endpoint if uses_cloud_embedding else "",
            retrieval.embedding_dimensions if uses_cloud_embedding else None,
            _hash_secret(retrieval.embedding_api_key) if uses_cloud_embedding else "",
            retrieval.embedding_device if (uses_local_embedding or uses_local_rerank) else "",
            retrieval.embedding_batch_size,
            retrieval.api_timeout_seconds if (uses_cloud_embedding or uses_cloud_rerank) else 0.0,
            rerank_enabled,
            rerank_provider if rerank_enabled else "",
            retrieval.rerank_endpoint if uses_cloud_rerank else "",
            retrieval.rerank_model if uses_cloud_rerank else "",
            _hash_secret(retrieval.rerank_api_key) if uses_cloud_rerank else "",
            embedding_downloaded,
            reranker_downloaded,
            hf_endpoint,
        )
