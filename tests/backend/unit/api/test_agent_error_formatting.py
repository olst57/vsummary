from __future__ import annotations

from types import SimpleNamespace
import unittest

from tests import _path_setup  # noqa: F401

from backend.agent_graph.runtime.nodes import build_optional_web_search_node
from backend.api.routes.agent import _format_agent_error


class AgentErrorFormattingTests(unittest.TestCase):
    def test_deduplicates_web_search_failure_prefix(self) -> None:
        message = _format_agent_error(
            RuntimeError("联网搜索失败：联网搜索未返回可引用来源。")
        )
        self.assertEqual(message, "联网搜索失败：联网搜索未返回可引用来源。")
        self.assertNotIn("联网搜索失败：联网搜索失败：", message)

        nested = _format_agent_error(
            RuntimeError("联网搜索失败：联网搜索失败: 上游返回空响应")
        )
        self.assertEqual(nested, "联网搜索失败：上游返回空响应")

    def test_formats_missing_llm_provider_web_search_error_without_docs_url(self) -> None:
        raw_error = RuntimeError(
            "联网搜索失败：litellm.BadRequestError: LLM Provider NOT provided. "
            "Pass in the LLM provider you are trying to call. "
            "You passed model=group/ds-v4.1-flash-1017 "
            "Pass model as E.g. For 'Huggingface' inference endpoints pass in "
            "`completion(model='huggingface/starcoder',..)` "
            "Learn more: https://docs.litellm.ai/docs/providers"
        )

        formatted = _format_agent_error(raw_error)

        self.assertEqual(
            formatted,
            "联网搜索失败：模型供应商配置无效，请检查模型设置或关闭联网搜索。",
        )
        self.assertNotIn("docs.litellm.ai", formatted)
        self.assertNotIn("联网搜索失败：联网搜索失败：", formatted)

    def test_strips_litellm_docs_tail_and_class_prefix_in_web_search_errors(self) -> None:
        raw_error = RuntimeError(
            "联网搜索失败：litellm.BadRequestError: OpenAIException - Invalid search request. "
            "Learn more: https://docs.litellm.ai/docs/exception_mapping"
        )

        formatted = _format_agent_error(raw_error)

        self.assertEqual(formatted, "联网搜索失败：OpenAIException - Invalid search request")
        self.assertNotIn("docs.litellm.ai", formatted)
        self.assertNotIn("litellm.BadRequestError:", formatted)

    def test_detects_litellm_unsupported_params_error_for_web_search(self) -> None:
        raw_error = RuntimeError(
            "联网搜索失败：litellm.UnsupportedParamsError: OpenAI does not support parameters: "
            "['web_search_options']. To drop unsupported params set litellm.drop_params=True. "
            "Learn more: https://docs.litellm.ai/docs/completion/drop_params"
        )

        formatted = _format_agent_error(raw_error)

        self.assertEqual(
            formatted,
            "联网搜索失败：当前模型或供应商不支持联网搜索，请关闭联网搜索或更换支持搜索的模型。",
        )

    def test_strips_litellm_docs_url_from_general_model_errors(self) -> None:
        raw_error = RuntimeError(
            "litellm.APIError: OpenAIException - Upstream rejected payload. "
            "Learn more: https://docs.litellm.ai/docs/exception_mapping"
        )

        formatted = _format_agent_error(raw_error)

        self.assertEqual(
            formatted,
            "模型服务调用失败：OpenAIException - Upstream rejected payload",
        )
        self.assertNotIn("docs.litellm.ai", formatted)

    def test_optional_web_search_node_degrades_gracefully_with_deduplicated_single_layer_reason(self) -> None:
        class PrefixedFailingGateway:
            def search(self, query: str, *, max_results: int, timeout_seconds: int):
                del query, max_results, timeout_seconds
                raise RuntimeError("联网搜索失败：上游网关拒绝")

        class PlainTimeoutGateway:
            def search(self, query: str, *, max_results: int, timeout_seconds: int):
                del query, max_results, timeout_seconds
                raise TimeoutError("Request timed out")

        class DocsErrorGateway:
            def search(self, query: str, *, max_results: int, timeout_seconds: int):
                del query, max_results, timeout_seconds
                raise RuntimeError(
                    "litellm.BadRequestError: OpenAIException - Bad gateway. "
                    "Learn more: https://docs.litellm.ai/docs/exception_mapping"
                )

        class EmptyResultGateway:
            def search(self, query: str, *, max_results: int, timeout_seconds: int):
                del query, max_results, timeout_seconds
                return []

        settings = SimpleNamespace(enabled=True, max_results=3, timeout_seconds=5)
        state = {
            "session_id": "series|s1",
            "scope_type": "series",
            "user_message": "请联网查一下最新进展",
            "retrieval_results": [],
        }

        with self.assertLogs("backend.agent_graph.runtime.nodes", level="WARNING") as logs:
            node_prefixed = build_optional_web_search_node(
                web_search_gateway=PrefixedFailingGateway(),
                web_search_settings=settings,
            )
            out_prefixed = node_prefixed(state)

            node_timeout = build_optional_web_search_node(
                web_search_gateway=PlainTimeoutGateway(),
                web_search_settings=settings,
            )
            out_timeout = node_timeout(state)

            node_docs = build_optional_web_search_node(
                web_search_gateway=DocsErrorGateway(),
                web_search_settings=settings,
            )
            out_docs = node_docs(state)

            node_empty = build_optional_web_search_node(
                web_search_gateway=EmptyResultGateway(),
                web_search_settings=settings,
            )
            out_empty = node_empty(state)

        self.assertGreaterEqual(len(logs.output), 4)
        for out in (out_prefixed, out_timeout, out_docs, out_empty):
            self.assertEqual(out["web_search_results"], [])
            self.assertFalse(out["web_search_used"])
            self.assertNotIn("联网搜索失败：联网搜索失败：", out["web_search_error"])
            self.assertNotIn("docs.litellm.ai", out["web_search_error"])

        self.assertEqual(out_prefixed["web_search_error"], "联网搜索失败：上游网关拒绝")
        self.assertEqual(
            out_timeout["web_search_error"],
            "联网搜索失败：请求超时，请稍后重试或关闭联网搜索。",
        )
        self.assertEqual(out_docs["web_search_error"], "联网搜索失败：OpenAIException - Bad gateway")
        self.assertEqual(out_empty["web_search_error"], "联网搜索失败：联网搜索未返回可引用来源。")


if __name__ == "__main__":
    unittest.main()
