"""Lightweight error and settings types for HTTP embedding/reranking model APIs."""

from __future__ import annotations

from dataclasses import dataclass, field
from urllib.parse import urlsplit


class ModelApiError(RuntimeError):
    def __init__(
        self,
        code: str,
        *,
        retryable: bool,
        retry_after: float | None = None,
        status_code: int | None = None,
        detail: str | None = None,
    ):
        super().__init__(code)
        self.code = code
        self.retryable = retryable
        self.retry_after = retry_after
        self.status_code = status_code
        self.detail = detail


@dataclass(frozen=True)
class ModelApiSettings:
    endpoint: str
    model: str
    api_key: str = field(repr=False)
    timeout_seconds: float = 60
    dimensions: int | None = None

    def __post_init__(self):
        uri = urlsplit(self.endpoint)
        if (
            uri.scheme not in {"http", "https"}
            or not uri.netloc
            or uri.query
            or uri.fragment
        ):
            raise ValueError(
                "Model API endpoint must be an absolute HTTP URL without query or fragment."
            )
        if (
            not self.model.strip()
            or not self.api_key.strip()
            or self.timeout_seconds <= 0
        ):
            raise ValueError("Model API requires model, key and positive timeout.")
        if self.dimensions is not None and self.dimensions < 1:
            raise ValueError("Embedding dimensions must be positive.")
