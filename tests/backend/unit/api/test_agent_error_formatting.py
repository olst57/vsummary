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

    def test_optional_web_search_node_does_not_double_prefix_existing_failure_message(self) -> None:
        class PrefixedFailingGateway:
            def search(self, query: str, *, max_results: int, timeout_seconds: int):
                del query, max_results, timeout_seconds
                raise RuntimeError("联网搜索失败：上游网关拒绝")

        class PlainFailingGateway:
            def search(self, query: str, *, max_results: int, timeout_seconds: int):
                del query, max_results, timeout_seconds
                raise RuntimeError("Request timed out")

        settings = SimpleNamespace(enabled=True, max_results=3, timeout_seconds=5)
        state = {"user_message": "请联网查一下最新进展", "retrieval_results": []}

        node_prefixed = build_optional_web_search_node(
            web_search_gateway=PrefixedFailingGateway(),
            web_search_settings=settings,
        )
        with self.assertRaises(RuntimeError) as ctx_prefixed:
            node_prefixed(state)
        self.assertEqual(str(ctx_prefixed.exception), "联网搜索失败：上游网关拒绝")

        node_plain = build_optional_web_search_node(
            web_search_gateway=PlainFailingGateway(),
            web_search_settings=settings,
        )
        with self.assertRaises(RuntimeError) as ctx_plain:
            node_plain(state)
        self.assertEqual(str(ctx_plain.exception), "联网搜索失败：Request timed out")


if __name__ == "__main__":
    unittest.main()
