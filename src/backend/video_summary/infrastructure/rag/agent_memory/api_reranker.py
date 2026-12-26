"""轻量级 HTTP Rerank 适配器与共享模型 API 请求工具（零 `llama_index` 依赖）。

供云端 Rerank 连接测试与检索重排序复用，避免纯 Rerank 路径触发重型
`llama_index.core` 依赖树加载或与后台索引刷新线程产生首次导入竞态。
"""

from __future__ import annotations

import logging
import math

import httpx

from backend.core.concurrency import request_slot
from backend.core.metering import ResourceUsage, resource_budget_enabled, resource_call, response_usage
from backend.video_summary.infrastructure.rag.agent_memory.model_api_types import (
    ModelApiError,
    ModelApiSettings,
)
from backend.video_summary.infrastructure.rag.agent_memory.pinpoint import (
    SemanticScorer,
)

LOGGER = logging.getLogger(__name__)
_MAX_ERROR_BODY_PREVIEW_CHARS = 300


def _summarize_response_body(response: httpx.Response, *, limit: int = _MAX_ERROR_BODY_PREVIEW_CHARS) -> str:
    """将非 2xx 响应体压平空白并截断到固定长度，供日志与错误诊断使用。"""
    try:
        raw = response.text
    except Exception:
        return ""
    flattened = " ".join(raw.split())
    if len(flattened) <= limit:
        return flattened
    return flattened[: max(0, limit - 3)].rstrip() + "..."


def _request(
    settings: ModelApiSettings, resource: str, payload: dict, client: httpx.Client
) -> dict:
    if resource_budget_enabled():
        texts = (
            payload.get("input")
            if resource == "embedding"
            else [str(payload.get("query", "")) + text for text in payload["documents"]]
        )
        estimate = sum(len(text.encode("utf-8")) for text in texts)
        with resource_call(ResourceUsage(resource, settings.model, input_tokens=estimate, output_tokens=0)) as measurement:
            result = _send_request(settings, resource, payload, client)
            incoming, outgoing = response_usage(result)
            measurement.complete(input_tokens=incoming, output_tokens=outgoing)
            return result
    return _send_request(settings, resource, payload, client)


def _send_request(settings: ModelApiSettings, resource: str, payload: dict, client: httpx.Client) -> dict:
    with request_slot(resource):
        try:
            response = client.post(
                settings.endpoint,
                json=payload,
                headers={"Authorization": f"Bearer {settings.api_key}"},
                timeout=settings.timeout_seconds,
            )
        except (httpx.TimeoutException, httpx.NetworkError) as error:
            raise ModelApiError("provider_unavailable", retryable=True) from error
    if response.status_code == 429 or response.status_code >= 500:
        value = response.headers.get("Retry-After")
        delay = float(value) if value and value.isdecimal() else None
        raise ModelApiError(
            "provider_rate_limited"
            if response.status_code == 429
            else "provider_unavailable",
            retryable=True,
            retry_after=delay,
            status_code=response.status_code,
            detail=_summarize_response_body(response) or None,
        )
    if not response.is_success:
        raise ModelApiError(
            "provider_request_rejected",
            retryable=False,
            status_code=response.status_code,
            detail=_summarize_response_body(response) or None,
        )
    try:
        result = response.json()
    except ValueError as error:
        raise ModelApiError("provider_invalid_response", retryable=False) from error
    if not isinstance(result, dict):
        raise ModelApiError("provider_invalid_response", retryable=False)
    return result


class ApiReranker(SemanticScorer):
    """Indexed /rerank protocol; every document must have a finite score."""

    def __init__(
        self, settings: ModelApiSettings, *, client: httpx.Client | None = None
    ):
        self.settings = settings
        self._owns_client = client is None
        self.client = client or httpx.Client()

    def close(self):
        if self._owns_client:
            self.client.close()

    def __del__(self):
        try:
            if getattr(self, "_owns_client", False) and getattr(self, "client", None) is not None:
                self.client.close()
        except Exception:
            pass

    def score(self, *, query: str, texts: list[str]) -> list[float]:
        if not texts:
            return []
        try:
            result = _request(
                self.settings,
                "rerank",
                {
                    "model": self.settings.model,
                    "query": query,
                    "documents": texts,
                    "top_n": len(texts),
                },
                self.client,
            ).get("results")
        except ModelApiError as error:
            LOGGER.warning(
                "Cloud rerank request failed (endpoint=%s, model=%s, code=%s, status=%s, detail=%s)",
                self.settings.endpoint,
                self.settings.model,
                error.code,
                error.status_code,
                error.detail or "",
            )
            raise
        try:
            if not isinstance(result, list) or len(result) != len(texts):
                raise ValueError("rerank count")
            scores = {}
            for item in result:
                index, score = item["index"], item["relevance_score"]
                if (
                    type(index) is not int
                    or index in scores
                    or index not in range(len(texts))
                ):
                    raise ValueError("rerank index")
                if type(score) not in (int, float) or not math.isfinite(score):
                    raise ValueError("rerank score")
                scores[index] = float(score)
            return [scores[index] for index in range(len(texts))]
        except (KeyError, TypeError, ValueError) as error:
            raise ModelApiError("provider_invalid_rerank", retryable=False) from error
