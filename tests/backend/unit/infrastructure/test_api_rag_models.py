import httpx
import pytest

from backend.video_summary.infrastructure.rag.agent_memory.api_models import ApiEmbedding, ApiReranker, ModelApiError, ModelApiSettings


def test_embedding_restores_input_order_and_checks_dimensions():
    with httpx.Client(transport=httpx.MockTransport(lambda request: httpx.Response(200, json={"data": [
        {"index": 1, "embedding": [3, 4]}, {"index": 0, "embedding": [1, 2]}]}))) as client:
        model = ApiEmbedding(ModelApiSettings("https://model.example/v1/embeddings", "embed", "key", dimensions=2),
            batch_size=2, client=client)
        assert model.get_text_embedding_batch(["a", "b"]) == [[1.0, 2.0], [3.0, 4.0]]


@pytest.mark.parametrize("data", [
    [{"index": 0, "embedding": [1]}],
    [{"index": 0, "embedding": [1, 2]}, {"index": 0, "embedding": [3, 4]}],
    [{"index": 0, "embedding": [1, 2]}],
])
def test_invalid_embedding_fails_without_publishing_partial_vectors(data):
    with httpx.Client(transport=httpx.MockTransport(lambda _: httpx.Response(200, json={"data": data}))) as client:
        model = ApiEmbedding(ModelApiSettings("https://model.example/embeddings", "embed", "key", dimensions=2), batch_size=2, client=client)
        with pytest.raises(ModelApiError) as error:
            model.get_text_embedding_batch(["a", "b"])
        assert not error.value.retryable


def test_reranking_preserves_document_association():
    with httpx.Client(transport=httpx.MockTransport(lambda _: httpx.Response(200, json={"results": [
        {"index": 1, "relevance_score": 0.9}, {"index": 0, "relevance_score": 0.1}]}))) as client:
        model = ApiReranker(ModelApiSettings("https://model.example/rerank", "rank", "key"), client=client)
        assert model.score(query="q", texts=["a", "b"]) == [0.1, 0.9]


def test_rate_limit_is_a_retryable_job_error():
    with httpx.Client(transport=httpx.MockTransport(lambda _: httpx.Response(429, headers={"Retry-After": "12"}))) as client:
        model = ApiEmbedding(ModelApiSettings("https://model.example/embeddings", "embed", "key", dimensions=2), batch_size=2, client=client)
        with pytest.raises(ModelApiError) as error:
            model.get_text_embedding("a")
        assert error.value.retryable and error.value.retry_after == 12


def test_embedding_omits_dimensions_when_provider_rejects_parameter_with_400():
    from backend.video_summary.infrastructure.rag.agent_memory.api_models import _MODELS_OMITTING_DIMENSIONS

    _MODELS_OMITTING_DIMENSIONS.clear()
    seen_payloads = []

    def handler(request: httpx.Request) -> httpx.Response:
        import json
        body = json.loads(request.content.decode("utf-8"))
        seen_payloads.append(body)
        if "dimensions" in body:
            return httpx.Response(
                400,
                json={"code": 20015, "message": "The parameter is invalid. Please check again."},
            )
        return httpx.Response(
            200,
            json={"data": [{"index": i, "embedding": [0.1, 0.2]} for i in range(len(body["input"]))]},
        )

    with httpx.Client(transport=httpx.MockTransport(handler)) as client:
        model = ApiEmbedding(
            ModelApiSettings("https://api.siliconflow.cn/v1/embeddings", "BAAI/bge-m3", "key", dimensions=2),
            batch_size=2,
            client=client,
        )
        # First call sends dimensions -> gets 400 -> retries without dimensions -> succeeds.
        assert model.get_text_embedding_batch(["a", "b"]) == [[0.1, 0.2], [0.1, 0.2]]
        # A brand-new ApiEmbedding instance for the same (endpoint, model) reuses the
        # process-level cache and omits dimensions immediately without triggering any 400.
        model2 = ApiEmbedding(
            ModelApiSettings("https://api.siliconflow.cn/v1/embeddings", "BAAI/bge-m3", "key", dimensions=2),
            batch_size=2,
            client=client,
        )
        assert model2.get_text_embedding("c") == [0.1, 0.2]

    assert len(seen_payloads) == 3
    assert "dimensions" in seen_payloads[0]
    assert "dimensions" not in seen_payloads[1]
    assert "dimensions" not in seen_payloads[2]


def test_embedding_fallback_still_rejects_mismatched_native_dimensions():
    from backend.video_summary.infrastructure.rag.agent_memory.api_models import _MODELS_OMITTING_DIMENSIONS

    _MODELS_OMITTING_DIMENSIONS.clear()

    def handler(request: httpx.Request) -> httpx.Response:
        import json
        body = json.loads(request.content.decode("utf-8"))
        if "dimensions" in body:
            return httpx.Response(400, json={"code": 20015, "message": "invalid parameter"})
        return httpx.Response(200, json={"data": [{"index": 0, "embedding": [0.1, 0.2, 0.3, 0.4]}]})

    with httpx.Client(transport=httpx.MockTransport(handler)) as client:
        model = ApiEmbedding(
            ModelApiSettings("https://api.siliconflow.cn/v1/embeddings", "BAAI/bge-m3", "key", dimensions=2),
            batch_size=2,
            client=client,
        )
        with pytest.raises(ModelApiError) as error:
            model.get_text_embedding("a")
        assert error.value.code == "provider_invalid_embedding"
        assert not error.value.retryable


def test_embedding_dimensions_fallback_logs_info_and_does_not_cache_unrecovered_400(caplog):
    import logging
    from backend.video_summary.infrastructure.rag.agent_memory.api_models import _MODELS_OMITTING_DIMENSIONS

    _MODELS_OMITTING_DIMENSIONS.clear()

    # 1) 400 -> retry without dimensions succeeds -> INFO log with truncated body & cached
    def recover_handler(request: httpx.Request) -> httpx.Response:
        import json
        body = json.loads(request.content.decode("utf-8"))
        if "dimensions" in body:
            return httpx.Response(
                400,
                text='{"code":20015,\n  "message":"The parameter is invalid."}',
            )
        return httpx.Response(200, json={"data": [{"index": 0, "embedding": [0.1, 0.2]}]})

    with caplog.at_level(logging.INFO, logger="backend.video_summary.infrastructure.rag.agent_memory.api_models"):
        with httpx.Client(transport=httpx.MockTransport(recover_handler)) as client:
            model = ApiEmbedding(
                ModelApiSettings("https://api.siliconflow.cn/v1/embeddings", "BAAI/bge-m3", "key", dimensions=2),
                batch_size=2,
                client=client,
            )
            assert model.get_text_embedding("a") == [0.1, 0.2]

    info_messages = [r.getMessage() for r in caplog.records if r.levelno == logging.INFO]
    assert any(
        "https://api.siliconflow.cn/v1/embeddings" in msg
        and "BAAI/bge-m3" in msg
        and "status=400" in msg
        and "The parameter is invalid." in msg
        and "\n" not in msg
        for msg in info_messages
    )
    assert ("https://api.siliconflow.cn/v1/embeddings", "BAAI/bge-m3") in _MODELS_OMITTING_DIMENSIONS

    # 2) Unrecovered 400 (both initial & retry fail) -> NEVER caches omission, preserves truncated detail & logs WARNING
    _MODELS_OMITTING_DIMENSIONS.clear()
    caplog.clear()
    huge_error_body = "line1\n  line2 " + ("X" * 500)

    def fail_handler(_request: httpx.Request) -> httpx.Response:
        return httpx.Response(400, text=huge_error_body)

    with caplog.at_level(logging.WARNING, logger="backend.video_summary.infrastructure.rag.agent_memory.api_models"):
        with httpx.Client(transport=httpx.MockTransport(fail_handler)) as client:
            model = ApiEmbedding(
                ModelApiSettings("https://api.siliconflow.cn/v1/embeddings", "BAAI/bge-m3", "key", dimensions=2),
                batch_size=2,
                client=client,
            )
            with pytest.raises(ModelApiError) as error:
                model.get_text_embedding("a")

    assert ("https://api.siliconflow.cn/v1/embeddings", "BAAI/bge-m3") not in _MODELS_OMITTING_DIMENSIONS
    assert error.value.status_code == 400
    assert error.value.detail is not None
    assert "\n" not in error.value.detail
    assert len(error.value.detail) <= 300
    assert error.value.detail.endswith("...")
    assert any(r.levelno == logging.WARNING and "status=400" in r.getMessage() for r in caplog.records)


def test_reranker_non_2xx_attaches_truncated_detail_and_logs_warning(caplog):
    import logging

    long_body = "error\n  detail " + ("Y" * 400)
    with caplog.at_level(logging.WARNING, logger="backend.video_summary.infrastructure.rag.agent_memory.api_reranker"):
        with httpx.Client(transport=httpx.MockTransport(lambda _: httpx.Response(403, text=long_body))) as client:
            reranker = ApiReranker(
                ModelApiSettings("https://api.siliconflow.cn/v1/rerank", "BAAI/bge-reranker-v2-m3", "key"),
                client=client,
            )
            with pytest.raises(ModelApiError) as error:
                reranker.score(query="q", texts=["a"])

    assert error.value.code == "provider_request_rejected"
    assert error.value.status_code == 403
    assert error.value.detail is not None
    assert "\n" not in error.value.detail
    assert len(error.value.detail) <= 300
    assert error.value.detail.endswith("...")
    assert any(r.levelno == logging.WARNING and "status=403" in r.getMessage() for r in caplog.records)
