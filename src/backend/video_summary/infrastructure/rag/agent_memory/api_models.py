"""HTTP embedding and reranking adapters using existing LlamaIndex ports."""

from __future__ import annotations

import asyncio
import logging
import math
from typing import Any

import httpx
from pydantic import PrivateAttr

from backend.video_summary.infrastructure.rag.agent_memory._llama_index_import import (
    ensure_llama_index_core_imported,
)
from backend.video_summary.infrastructure.rag.agent_memory.api_reranker import (
    ApiReranker,
    _request,
    _send_request,
)
from backend.video_summary.infrastructure.rag.agent_memory.model_api_types import (
    ModelApiError,
    ModelApiSettings,
)
from backend.video_summary.infrastructure.rag.agent_memory.pinpoint import (
    SemanticScorer,
)

ensure_llama_index_core_imported()
from llama_index.core.embeddings import BaseEmbedding  # noqa: E402


LOGGER = logging.getLogger(__name__)

# Process-wide cache of (endpoint, model) pairs whose upstream API rejects the
# optional `dimensions` body field (e.g. fixed-dimension models like BAAI/bge-m3).
_MODELS_OMITTING_DIMENSIONS: set[tuple[str, str]] = set()


class ApiEmbedding(BaseEmbedding):
    """OpenAI-compatible /embeddings, indexed responses restored to input order."""

    _settings: ModelApiSettings = PrivateAttr()
    _client: httpx.Client = PrivateAttr()
    _owns_client: bool = PrivateAttr(default=False)
    _dimensions: int | None = PrivateAttr()
    _omit_dimensions: bool = PrivateAttr(default=False)

    def __init__(
        self,
        settings: ModelApiSettings,
        *,
        batch_size: int,
        client: httpx.Client | None = None,
    ):
        super().__init__(model_name=settings.model, embed_batch_size=batch_size)
        self._settings = settings
        self._owns_client = client is None
        self._client = client or httpx.Client()
        self._dimensions = settings.dimensions
        self._omit_dimensions = (settings.endpoint, settings.model) in _MODELS_OMITTING_DIMENSIONS

    def close(self):
        if self._owns_client:
            self._client.close()

    def __del__(self):
        try:
            if getattr(self, "_owns_client", False) and getattr(self, "_client", None) is not None:
                self._client.close()
        except Exception:
            pass

    def _get_query_embedding(self, query: str) -> list[float]:
        return self._get_text_embedding(query)

    async def _aget_query_embedding(self, query: str) -> list[float]:
        return await asyncio.to_thread(self._get_query_embedding, query)

    def _get_text_embedding(self, text: str) -> list[float]:
        return self._get_text_embeddings([text])[0]

    def _get_text_embeddings(self, texts: list[str]) -> list[list[float]]:
        if not texts:
            return []
        payload: dict[str, Any] = {"model": self.model_name, "input": texts}
        sent_dimensions = self._settings.dimensions is not None and not self._omit_dimensions
        if sent_dimensions:
            payload["dimensions"] = self._settings.dimensions
        try:
            data = _request(self._settings, "embedding", payload, self._client).get("data")
        except ModelApiError as error:
            if (
                sent_dimensions
                and error.code == "provider_request_rejected"
                and error.status_code in {400, 422}
            ):
                fallback_payload = {"model": self.model_name, "input": texts}
                try:
                    data = _request(
                        self._settings, "embedding", fallback_payload, self._client
                    ).get("data")
                except ModelApiError as retry_error:
                    LOGGER.warning(
                        "Cloud embedding request failed even after omitting 'dimensions' "
                        "(endpoint=%s, model=%s, code=%s, status=%s, detail=%s)",
                        self._settings.endpoint,
                        self._settings.model,
                        retry_error.code,
                        retry_error.status_code,
                        retry_error.detail or "",
                    )
                    raise
                self._omit_dimensions = True
                _MODELS_OMITTING_DIMENSIONS.add((self._settings.endpoint, self._settings.model))
                LOGGER.info(
                    "Cloud embedding endpoint rejected 'dimensions' parameter; retry without 'dimensions' "
                    "succeeded and omission is now cached for this process "
                    "(endpoint=%s, model=%s, status=%s, detail=%s)",
                    self._settings.endpoint,
                    self._settings.model,
                    error.status_code,
                    error.detail or "",
                )
            else:
                LOGGER.warning(
                    "Cloud embedding request failed (endpoint=%s, model=%s, code=%s, status=%s, detail=%s)",
                    self._settings.endpoint,
                    self._settings.model,
                    error.code,
                    error.status_code,
                    error.detail or "",
                )
                raise
        try:
            if not isinstance(data, list) or len(data) != len(texts):
                raise ValueError("embedding count")
            ordered: dict[int, list[float]] = {}
            for item in data:
                index = item["index"]
                vector = item["embedding"]
                if (
                    type(index) is not int
                    or index in ordered
                    or index not in range(len(texts))
                ):
                    raise ValueError("embedding index")
                if not isinstance(vector, list) or not vector:
                    raise ValueError("embedding vector")
                if any(
                    type(value) not in (int, float) or not math.isfinite(value)
                    for value in vector
                ):
                    raise ValueError("embedding values")
                dimension = self._dimensions or len(vector)
                if len(vector) != dimension:
                    raise ValueError("embedding dimension")
                self._dimensions = dimension
                ordered[index] = [float(value) for value in vector]
            return [ordered[index] for index in range(len(texts))]
        except (KeyError, TypeError, ValueError) as error:
            raise ModelApiError(
                "provider_invalid_embedding", retryable=False
            ) from error


__all__ = [
    "ApiEmbedding",
    "ApiReranker",
    "ModelApiError",
    "ModelApiSettings",
    "SemanticScorer",
    "_request",
    "_send_request",
]
