from __future__ import annotations

import unittest

from tests import _path_setup  # noqa: F401

from backend.video_summary.infrastructure.llm.litellm_web_search import LiteLLMNativeWebSearchGateway


class LiteLLMNativeWebSearchGatewayTests(unittest.TestCase):
    def test_search_passes_native_web_search_options_and_extracts_url_citations(self) -> None:
        completion = FakeSearchCompletion()
        gateway = LiteLLMNativeWebSearchGateway(
            provider="openai",
            model="gpt-5-search-api",
            base_url="https://api.example.com/v1",
            api_key="test-key",
            search_context_size="medium",
            completion_fn=completion,
        )

        results = gateway.search("查一下 LLMOps 最新情况", max_results=2, timeout_seconds=7)

        self.assertEqual(completion.last_request["model"], "gpt-5-search-api")
        self.assertEqual(completion.last_request["custom_llm_provider"], "openai")
        self.assertEqual(completion.last_request["api_base"], "https://api.example.com/v1")
        self.assertEqual(completion.last_request["api_key"], "test-key")
        self.assertEqual(completion.last_request["web_search_options"], {"search_context_size": "medium"})
        self.assertEqual(completion.last_request["timeout"], 7)
        self.assertEqual(results, [
            {
                "title": "LLMOps Article",
                "url": "https://example.com/llmops",
                "text": "LLMOps 最新情况",
                "snippet": "LLMOps 最新情况",
            }
        ])

    def test_search_preserves_slashed_model_name_and_forwards_custom_llm_provider(self) -> None:
        completion = FakeSearchCompletion()
        gateway = LiteLLMNativeWebSearchGateway(
            provider=" OpenAI ",
            model=" group/ds-v4.1-flash-1017 ",
            base_url="https://proxy.example.com/v1/chat/completions",
            api_key="test-key",
            search_context_size="low",
            completion_fn=completion,
        )

        gateway.search("查一下最新模型发布", max_results=3, timeout_seconds=9)

        self.assertEqual(completion.last_request["model"], "group/ds-v4.1-flash-1017")
        self.assertEqual(completion.last_request["custom_llm_provider"], "openai")
        self.assertEqual(completion.last_request["api_base"], "https://proxy.example.com/v1")
        self.assertEqual(completion.last_request["web_search_options"], {"search_context_size": "low"})

    def test_search_omits_api_base_when_empty_and_allows_loopback_keyless_endpoint(self) -> None:
        completion = FakeSearchCompletion()
        gateway = LiteLLMNativeWebSearchGateway(
            provider="openai",
            model="gpt-5-search-api",
            base_url="",
            api_key="test-key",
            search_context_size="medium",
            completion_fn=completion,
        )
        gateway.search("查一下最新动态", max_results=1, timeout_seconds=5)
        self.assertNotIn("api_base", completion.last_request)

        loopback_completion = FakeSearchCompletion()
        loopback_gateway = LiteLLMNativeWebSearchGateway(
            provider="openai",
            model="group/local-model",
            base_url="http://127.0.0.1:8000",
            api_key="",
            search_context_size="medium",
            completion_fn=loopback_completion,
        )
        loopback_gateway.search("查一下本地搜索", max_results=1, timeout_seconds=5)
        self.assertEqual(loopback_completion.last_request["model"], "group/local-model")
        self.assertEqual(loopback_completion.last_request["custom_llm_provider"], "openai")
        self.assertEqual(loopback_completion.last_request["api_base"], "http://127.0.0.1:8000/v1")
        self.assertEqual(loopback_completion.last_request["api_key"], "local-no-key")

    def test_init_validates_required_connection_fields(self) -> None:
        with self.assertRaisesRegex(RuntimeError, "缺少 API Key，无法调用联网搜索"):
            LiteLLMNativeWebSearchGateway(
                provider="openai",
                model="group/ds-v4.1-flash-1017",
                base_url="https://api.example.com/v1",
                api_key="",
                search_context_size="medium",
                completion_fn=FakeSearchCompletion(),
            )
        with self.assertRaisesRegex(RuntimeError, "缺少模型名称，无法调用联网搜索"):
            LiteLLMNativeWebSearchGateway(
                provider="openai",
                model=" ",
                base_url="https://api.example.com/v1",
                api_key="test-key",
                search_context_size="medium",
                completion_fn=FakeSearchCompletion(),
            )
        with self.assertRaisesRegex(RuntimeError, "缺少模型类型，无法调用联网搜索"):
            LiteLLMNativeWebSearchGateway(
                provider=" ",
                model="group/ds-v4.1-flash-1017",
                base_url="https://api.example.com/v1",
                api_key="test-key",
                search_context_size="medium",
                completion_fn=FakeSearchCompletion(),
            )

    def test_search_fails_when_provider_returns_no_citable_sources(self) -> None:
        gateway = LiteLLMNativeWebSearchGateway(
            provider="openai",
            model="gpt-5-search-api",
            base_url="https://api.example.com/v1",
            api_key="test-key",
            search_context_size="medium",
            completion_fn=FakeNoCitationCompletion(),
        )

        with self.assertRaisesRegex(RuntimeError, "未返回可引用来源"):
            gateway.search("查一下", max_results=2, timeout_seconds=7)


class FakeSearchCompletion:
    def __init__(self) -> None:
        self.last_request: dict[str, object] = {}

    def __call__(self, **kwargs):
        self.last_request = dict(kwargs)
        return {
            "choices": [
                {
                    "message": {
                        "content": "LLMOps 最新情况：供应商正在加强评测。",
                        "annotations": [
                            {
                                "url_citation": {
                                    "url": "https://example.com/llmops",
                                    "title": "LLMOps Article",
                                    "start_index": 0,
                                    "end_index": 11,
                                }
                            }
                        ],
                    }
                }
            ]
        }


class FakeNoCitationCompletion:
    def __call__(self, **kwargs):
        del kwargs
        return {
            "choices": [
                {
                    "message": {
                        "content": "没有来源",
                        "annotations": [],
                    }
                }
            ]
        }


if __name__ == "__main__":
    unittest.main()
