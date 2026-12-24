from __future__ import annotations

import asyncio
import json
import sys
from pathlib import Path
import unittest


from pydantic import BaseModel, model_validator

from backend.shared.llm.litellm_gateway import (
    LOCAL_KEYLESS_API_KEY_PLACEHOLDER,
    LiteLLMCompletionGateway,
    allows_empty_api_key,
    clear_reasoning_effort_cache,
    clear_structured_mode_cache,
    resolve_effective_api_key,
)
from backend.shared.llm.usage import LlmUsageCategory
from backend.agent_graph.query.models import SeriesAnswerPayload
from backend.video_summary.generation import SummaryPayload


def test_worker_cleanup_closes_only_the_current_loops_clients():
    from litellm import in_memory_llm_clients_cache as cache
    from openai import AsyncOpenAI
    from backend.shared.llm.litellm_gateway import close_loop_clients

    async def register():
        client = AsyncOpenAI(api_key="unused")
        cache.set_cache("worker-client", client)
        return client

    with asyncio.Runner() as first, asyncio.Runner() as second:
        a = first.run(register())
        b = second.run(register())
        first.run(close_loop_clients())
        assert a.is_closed() and a not in cache.cache_dict.values()
        assert not b.is_closed() and b in cache.cache_dict.values()
        second.run(close_loop_clients())
        assert b.is_closed() and b not in cache.cache_dict.values()


class LiteLLMCompletionGatewayStructuredModeTests(unittest.TestCase):
    def setUp(self) -> None:
        clear_structured_mode_cache()
        clear_reasoning_effort_cache()

    def test_uses_litellm_pydantic_schema_first_for_openai_models(self) -> None:
        completion = CapturingCompletion(
            '{"answer": "ok", "citations": ["e1"], "used_source_types": ["transcript"]}'
        )
        gateway = LiteLLMCompletionGateway(
            provider="openai",
            model="test-model",
            base_url="https://example.invalid/v1",
            api_key="test-key",
            completion_fn=completion,
            acompletion_fn=unused_async_completion,
        )

        result = gateway.complete_structured(
            [{"role": "user", "content": "回答问题"}],
            response_model=SeriesAnswerPayload,
        )

        self.assertEqual(result.citations, ["e1"])
        self.assertIs(completion.response_formats[0], SeriesAnswerPayload)
        prompt = "\n".join(str(message["content"]) for message in completion.messages[0])
        self.assertNotIn("JSON Schema", prompt)

    def test_adds_v1_suffix_to_root_base_url_for_requests(self) -> None:
        completion = CapturingCompletion("ok")
        gateway = LiteLLMCompletionGateway(
            provider="openai",
            model="test-model",
            base_url="https://jiuuij.de5.net",
            api_key="test-key",
            completion_fn=completion,
            acompletion_fn=unused_async_completion,
        )

        result = gateway.complete_text([{"role": "user", "content": "ping"}])

        self.assertEqual(result, "ok")
        self.assertEqual(completion.api_bases, ["https://jiuuij.de5.net/v1"])

    def test_keeps_existing_v1_suffix_for_requests(self) -> None:
        completion = CapturingCompletion("ok")
        gateway = LiteLLMCompletionGateway(
            provider="openai",
            model="test-model",
            base_url="https://jiuuij.de5.net/v1/",
            api_key="test-key",
            completion_fn=completion,
            acompletion_fn=unused_async_completion,
        )

        gateway.complete_text([{"role": "user", "content": "ping"}])

        self.assertEqual(completion.api_bases, ["https://jiuuij.de5.net/v1"])

    def test_connection_uses_a_45_second_timeout(self) -> None:
        completion = CapturingCompletion("ok")
        gateway = LiteLLMCompletionGateway(
            provider="openai",
            model="test-model",
            base_url="https://example.invalid/v1",
            api_key="test-key",
            completion_fn=completion,
            acompletion_fn=unused_async_completion,
        )

        gateway.test_connection()

        self.assertEqual(completion.timeouts, [45])

    def test_passes_reasoning_effort_to_litellm_requests(self) -> None:
        completion = CapturingCompletion("ok")
        gateway = LiteLLMCompletionGateway(
            provider="openai",
            model="test-model",
            base_url="https://example.invalid/v1",
            api_key="test-key",
            reasoning_effort="high",
            completion_fn=completion,
            acompletion_fn=unused_async_completion,
        )

        gateway.complete_text([{"role": "user", "content": "ping"}])

        self.assertEqual(completion.reasoning_efforts, ["high"])

    def test_allows_reasoning_effort_for_openai_compatible_custom_models(self) -> None:
        completion = CapturingCompletion("ok")
        gateway = LiteLLMCompletionGateway(
            provider="openai",
            model="deepseek-v4-pro",
            base_url="https://example.invalid/v1",
            api_key="test-key",
            reasoning_effort="medium",
            completion_fn=completion,
            acompletion_fn=unused_async_completion,
        )

        gateway.complete_text([{"role": "user", "content": "ping"}])

        self.assertEqual(completion.allowed_openai_params, [["reasoning_effort"]])

    def test_omits_reasoning_effort_when_unset_or_empty(self) -> None:
        for raw_value in (None, "", "   "):
            with self.subTest(raw_value=raw_value):
                completion = CapturingCompletion("ok")
                gateway = LiteLLMCompletionGateway(
                    provider="openai",
                    model="test-model",
                    base_url="https://example.invalid/v1",
                    api_key="test-key",
                    reasoning_effort=raw_value,
                    completion_fn=completion,
                    acompletion_fn=unused_async_completion,
                )

                gateway.complete_text([{"role": "user", "content": "ping"}])

                self.assertEqual(completion.reasoning_efforts, [None])
                self.assertEqual(completion.allowed_openai_params, [None])

    def test_passes_explicit_none_reasoning_effort_to_litellm_requests(self) -> None:
        completion = CapturingCompletion("ok")
        gateway = LiteLLMCompletionGateway(
            provider="openai",
            model="test-model",
            base_url="https://example.invalid/v1",
            api_key="test-key",
            reasoning_effort="none",
            completion_fn=completion,
            acompletion_fn=unused_async_completion,
        )

        gateway.complete_text([{"role": "user", "content": "ping"}])

        self.assertEqual(completion.reasoning_efforts, ["none"])
        self.assertEqual(completion.allowed_openai_params, [["reasoning_effort"]])

    def test_none_reasoning_effort_auto_falls_back_to_omit_and_caches_with_key_hash(self) -> None:
        seen_efforts: list[object] = []

        def reject_none_completion(**kwargs):
            effort = kwargs.get("reasoning_effort")
            seen_efforts.append(effort)
            if effort == "none":
                raise RuntimeError("Invalid value for reasoning_effort: 'none'. Supported values are: 'low', 'medium', 'high'.")
            return {"choices": [{"message": {"content": "ok"}}]}

        gateway_a = LiteLLMCompletionGateway(
            provider="openai",
            model="strict-model",
            base_url="https://example.invalid/v1",
            api_key="key-a",
            reasoning_effort="none",
            completion_fn=reject_none_completion,
            acompletion_fn=unused_async_completion,
        )

        # 首次调用：先试显式 "none"，被拒后自动回退省略并缓存
        self.assertEqual(gateway_a.complete_text([{"role": "user", "content": "1"}]), "ok")
        self.assertEqual(seen_efforts, ["none", None])

        # 第二次调用（相同 key-a）：命中能力缓存，直接省略 reasoning_effort，不再白撞
        self.assertEqual(gateway_a.complete_text([{"role": "user", "content": "2"}]), "ok")
        self.assertEqual(seen_efforts, ["none", None, None])

        # 不同 API Key（key-b）：缓存键含 key_hash，不会误用 key-a 的降级缓存
        gateway_b = LiteLLMCompletionGateway(
            provider="openai",
            model="strict-model",
            base_url="https://example.invalid/v1",
            api_key="key-b",
            reasoning_effort="none",
            completion_fn=reject_none_completion,
            acompletion_fn=unused_async_completion,
        )
        self.assertEqual(gateway_b.complete_text([{"role": "user", "content": "3"}]), "ok")
        self.assertEqual(seen_efforts, ["none", None, None, "none", None])

    def test_unrelated_bad_request_does_not_trigger_none_fallback_or_poison_cache(self) -> None:
        calls: list[object] = []

        def failing_completion(**kwargs):
            calls.append(kwargs.get("reasoning_effort"))
            raise RuntimeError("Invalid value: 'bad-param' for parameter 'temperature'")

        gateway = LiteLLMCompletionGateway(
            provider="openai",
            model="unrelated-err-model",
            base_url="https://example.invalid/v1",
            api_key="test-key",
            reasoning_effort="none",
            completion_fn=failing_completion,
            acompletion_fn=unused_async_completion,
        )

        with self.assertRaisesRegex(RuntimeError, "temperature"):
            gateway.complete_text([{"role": "user", "content": "1"}])
        self.assertEqual(calls, ["none"])

        # 第二次仍应尝试显式 "none"，说明未被无关错误污染缓存
        with self.assertRaisesRegex(RuntimeError, "temperature"):
            gateway.complete_text([{"role": "user", "content": "2"}])
        self.assertEqual(calls, ["none", "none"])

    def test_async_and_stream_none_reasoning_effort_auto_fallback(self) -> None:
        async_seen: list[object] = []

        async def reject_none_async(**kwargs):
            effort = kwargs.get("reasoning_effort")
            async_seen.append(effort)
            if effort == "none":
                raise RuntimeError("reasoning_effort must be one of low, medium, high")
            return {"choices": [{"message": {"content": "async-ok"}}]}

        gateway = LiteLLMCompletionGateway(
            provider="openai",
            model="async-strict-model",
            base_url="https://example.invalid/v1",
            api_key="test-key",
            reasoning_effort="none",
            completion_fn=CapturingCompletion("unused"),
            acompletion_fn=reject_none_async,
        )
        self.assertEqual(asyncio.run(gateway.acomplete_text([{"role": "user", "content": "1"}])), "async-ok")
        self.assertEqual(asyncio.run(gateway.acomplete_text([{"role": "user", "content": "2"}])), "async-ok")
        self.assertEqual(async_seen, ["none", None, None])

        stream_seen: list[object] = []

        def reject_none_stream(**kwargs):
            effort = kwargs.get("reasoning_effort")
            stream_seen.append(effort)
            if effort == "none":
                raise RuntimeError("openai does not support parameters: ['reasoning_effort']")
            return iter([{"choices": [{"delta": {"content": "stream-ok"}}]}])

        stream_gateway = LiteLLMCompletionGateway(
            provider="openai",
            model="stream-strict-model",
            base_url="https://example.invalid/v1",
            api_key="test-key",
            reasoning_effort="none",
            completion_fn=reject_none_stream,
            acompletion_fn=unused_async_completion,
        )
        self.assertEqual("".join(stream_gateway.stream_text([{"role": "user", "content": "1"}])), "stream-ok")
        self.assertEqual("".join(stream_gateway.stream_text([{"role": "user", "content": "2"}])), "stream-ok")
        self.assertEqual(stream_seen, ["none", None, None])

        meta_seen: list[object] = []

        def reject_none_meta_stream(**kwargs):
            effort = kwargs.get("reasoning_effort")
            meta_seen.append(effort)
            if effort == "none":
                raise RuntimeError("Invalid value for reasoning_effort: 'none'")
            return iter(
                [
                    {"choices": [{"delta": {"content": "chat-ok"}}]},
                    {"choices": [{"delta": {}}], "usage": {"prompt_tokens": 4, "completion_tokens": 2, "total_tokens": 6}},
                ]
            )

        meta_gateway = LiteLLMCompletionGateway(
            provider="openai",
            model="chat-meta-strict-model",
            base_url="https://example.invalid/v1",
            api_key="test-key",
            reasoning_effort="none",
            completion_fn=reject_none_meta_stream,
            acompletion_fn=unused_async_completion,
        )
        first_chunks = list(meta_gateway.stream_text_with_metadata([{"role": "user", "content": "1"}]))
        second_chunks = list(meta_gateway.stream_text_with_metadata([{"role": "user", "content": "2"}]))
        self.assertEqual("".join(c.delta for c in first_chunks if c.delta), "chat-ok")
        self.assertEqual("".join(c.delta for c in second_chunks if c.delta), "chat-ok")
        self.assertEqual(meta_seen, ["none", None, None])

    def test_step_down_reasoning_effort_low_to_none_and_none_stays_none(self) -> None:
        calls: list[dict[str, object]] = []
        responses = iter([
            {"choices": [{"message": {"content": '{"answer": "cut-1'}, "finish_reason": "length"}]},
            {"choices": [{"message": {"content": '{"answer": "cut-2'}, "finish_reason": "length"}]},
            {
                "choices": [
                    {
                        "message": {"content": '{"answer": "ok", "citations": [], "used_source_types": []}'},
                        "finish_reason": "stop",
                    }
                ]
            },
        ])

        def fake_completion(**kwargs):
            calls.append(dict(kwargs))
            return next(responses)

        gateway = LiteLLMCompletionGateway(
            provider="openai",
            model="stepdown-low-model",
            base_url="https://example.invalid/v1",
            api_key="test-key",
            reasoning_effort="low",
            completion_fn=fake_completion,
            acompletion_fn=unused_async_completion,
        )
        from backend.shared.llm.litellm_gateway import bind_reasoning_stepdown_listener

        stepdowns: list[tuple] = []
        with bind_reasoning_stepdown_listener(lambda prev, nxt, model, reason: stepdowns.append((prev, nxt, model, reason))):
            result = gateway.complete_structured(
                [{"role": "user", "content": "hi"}],
                response_model=SeriesAnswerPayload,
                retries=2,
            )

        self.assertEqual(result.answer, "ok")
        # Round 1: low -> Round 2: none (1 次降档通知) -> Round 3: 仍为 none（不退回 None 省略，不发重复降档通知）
        self.assertEqual([call.get("reasoning_effort") for call in calls], ["low", "none", "none"])
        self.assertEqual(stepdowns, [("low", "none", "SeriesAnswerPayload", "length")])

    def test_llm_call_completed_logs_reasoning_tokens_visible_tokens_and_content_chars(self) -> None:
        import logging

        records: list[dict[str, object]] = []

        class _CaptureHandler(logging.Handler):
            def emit(self, record: logging.LogRecord) -> None:
                try:
                    records.append(json.loads(record.getMessage()))
                except Exception:
                    pass

        diag_logger = logging.getLogger("backend.shared.llm.diagnostics")
        handler = _CaptureHandler()
        diag_logger.addHandler(handler)
        prev_level = diag_logger.level
        diag_logger.setLevel(logging.INFO)
        try:
            usage_payload = {
                "prompt_tokens": 100,
                "completion_tokens": 500,
                "total_tokens": 600,
                "completion_tokens_details": {"reasoning_tokens": 420},
            }
            gateway = LiteLLMCompletionGateway(
                provider="openai",
                model="diag-model",
                base_url="https://example.invalid/v1",
                api_key="test-key",
                completion_fn=CapturingCompletionWithUsage("hello world", usage_payload),
                acompletion_fn=unused_async_completion,
            )
            gateway.complete_text([{"role": "user", "content": "ping"}])
        finally:
            diag_logger.removeHandler(handler)
            diag_logger.setLevel(prev_level)

        completed = [item for item in records if item.get("event") == "llm_call_completed"]
        self.assertEqual(len(completed), 1)
        self.assertEqual(completed[0]["prompt_tokens"], 100)
        self.assertEqual(completed[0]["completion_tokens"], 500)
        self.assertEqual(completed[0]["reasoning_tokens"], 420)
        self.assertEqual(completed[0]["visible_tokens"], 80)
        self.assertEqual(completed[0]["content_chars"], len("hello world"))

    def test_raises_clear_error_when_reasoning_effort_is_not_supported(self) -> None:
        gateway = LiteLLMCompletionGateway(
            provider="openai",
            model="test-model",
            base_url="https://example.invalid/v1",
            api_key="test-key",
            reasoning_effort="high",
            completion_fn=RejectingReasoningEffortCompletion(),
            acompletion_fn=unused_async_completion,
        )

        with self.assertRaisesRegex(RuntimeError, "此模型不支持思考强度"):
            gateway.complete_text([{"role": "user", "content": "ping"}])

    def test_preserves_bare_model_names(self) -> None:
        completion = CapturingCompletion("ok")
        gateway = LiteLLMCompletionGateway(
            provider="deepseek",
            model="deepseek-v4-pro",
            base_url="https://example.invalid/v1",
            api_key="test-key",
            completion_fn=completion,
            acompletion_fn=unused_async_completion,
        )

        gateway.complete_text([{"role": "user", "content": "ping"}])

        self.assertEqual(completion.models, ["deepseek-v4-pro"])

    def test_stream_text_wraps_reasoning_content_as_think_block(self) -> None:
        gateway = LiteLLMCompletionGateway(
            provider="deepseek",
            model="deepseek-reasoner",
            base_url="https://example.invalid/v1",
            api_key="test-key",
            completion_fn=ReasoningStreamCompletion(),
            acompletion_fn=unused_async_completion,
        )

        chunks = list(gateway.stream_text([{"role": "user", "content": "ping"}]))

        self.assertEqual(chunks, ["<think>", "先分析。", "</think>", "最终答案。"])

    def test_allows_ollama_without_api_key(self) -> None:
        completion = CapturingCompletion("ok")
        gateway = LiteLLMCompletionGateway(
            provider="ollama",
            model="qwen2.5:7b",
            base_url="http://127.0.0.1:11434",
            api_key="",
            completion_fn=completion,
            acompletion_fn=unused_async_completion,
        )

        gateway.complete_text([{"role": "user", "content": "ping"}])

        self.assertEqual(completion.models, ["qwen2.5:7b"])
        self.assertEqual(completion.api_keys, [None])
        self.assertEqual(completion.api_bases, ["http://127.0.0.1:11434"])

    def test_records_completion_usage_with_provider_endpoint_and_model(self) -> None:
        recorder = CapturingUsageRecorder()
        gateway = LiteLLMCompletionGateway(
            provider="openai",
            model="gpt-test",
            base_url="https://api.example.test",
            api_key="test-key",
            completion_fn=CapturingCompletionWithUsage(
                "ok",
                {"prompt_tokens": 12, "completion_tokens": 5, "total_tokens": 17},
            ),
            acompletion_fn=unused_async_completion,
            usage_recorder=recorder,
            usage_category=LlmUsageCategory.CHAT,
        )

        gateway.complete_text([{"role": "user", "content": "ping"}])

        self.assertEqual(len(recorder.records), 1)
        record = recorder.records[0]
        self.assertEqual(record.category, "chat")
        self.assertEqual(record.provider, "openai")
        self.assertEqual(record.base_url, "https://api.example.test/v1")
        self.assertEqual(record.model, "gpt-test")
        self.assertEqual(record.prompt_tokens, 12)
        self.assertEqual(record.completion_tokens, 5)
        self.assertEqual(record.total_tokens, 17)

    def test_records_stream_metadata_usage(self) -> None:
        recorder = CapturingUsageRecorder()
        gateway = LiteLLMCompletionGateway(
            provider="openai",
            model="gpt-test",
            base_url="https://api.example.test/v1",
            api_key="test-key",
            completion_fn=UsageStreamCompletion(),
            acompletion_fn=unused_async_completion,
            usage_recorder=recorder,
            usage_category=LlmUsageCategory.CHAT,
        )

        chunks = list(gateway.stream_text_with_metadata([{"role": "user", "content": "ping"}]))

        self.assertEqual([chunk.delta for chunk in chunks], ["hello", ""])
        self.assertEqual(chunks[-1].usage, {"prompt_tokens": 8, "completion_tokens": 3, "total_tokens": 11})
        self.assertEqual(len(recorder.records), 1)
        self.assertEqual(recorder.records[0].total_tokens, 11)

    def test_keeps_api_key_required_for_openai_provider(self) -> None:
        with self.assertRaisesRegex(RuntimeError, "缺少 API Key"):
            LiteLLMCompletionGateway(
                provider="openai",
                model="test-model",
                base_url="https://example.invalid/v1",
                api_key="",
                completion_fn=CapturingCompletion("ok"),
                acompletion_fn=unused_async_completion,
            )

    def test_falls_back_to_json_object_when_schema_is_rejected(self) -> None:
        completion = RejectingFirstResponseFormatCompletion(
            SeriesAnswerPayload,
            '{"answer": "ok", "citations": ["e1"], "used_source_types": ["transcript"]}',
        )
        gateway = LiteLLMCompletionGateway(
            provider="openai",
            model="test-model",
            base_url="https://example.invalid/v1",
            api_key="test-key",
            completion_fn=completion,
            acompletion_fn=unused_async_completion,
        )

        result = gateway.complete_structured(
            [{"role": "user", "content": "回答问题"}],
            response_model=SeriesAnswerPayload,
        )

        self.assertEqual(result.citations, ["e1"])
        self.assertEqual(completion.response_formats, [SeriesAnswerPayload, {"type": "json_object"}])

    def test_falls_back_when_lm_studio_rejects_a_circular_json_schema(self) -> None:
        completion = LmStudioCircularSchemaRejectionCompletion(
            '{"answer": "ok", "citations": [], "used_source_types": []}'
        )
        gateway = LiteLLMCompletionGateway(
            provider="openai",
            model="test-model",
            base_url="https://example.invalid/v1",
            api_key="test-key",
            completion_fn=completion,
            acompletion_fn=unused_async_completion,
        )

        result = gateway.complete_structured(
            [{"role": "user", "content": "回答问题"}],
            response_model=SeriesAnswerPayload,
        )

        self.assertEqual(result.answer, "ok")
        self.assertEqual(completion.response_formats, [SeriesAnswerPayload, {"type": "json_object"}])

    def test_caches_schema_mode_after_success_for_same_endpoint(self) -> None:
        completion = CapturingCompletion(
            '{"answer": "ok", "citations": ["e1"], "used_source_types": ["transcript"]}'
        )
        gateway = LiteLLMCompletionGateway(
            provider="openai",
            model="test-model",
            base_url="https://example.invalid/v1",
            api_key="test-key",
            completion_fn=completion,
            acompletion_fn=unused_async_completion,
        )

        gateway.complete_structured(
            [{"role": "user", "content": "第一次"}],
            response_model=SeriesAnswerPayload,
        )
        gateway.complete_structured(
            [{"role": "user", "content": "第二次"}],
            response_model=SeriesAnswerPayload,
        )

        self.assertEqual(completion.response_formats, [SeriesAnswerPayload, SeriesAnswerPayload])

    def test_cached_schema_mode_falls_back_when_later_schema_is_rejected(self) -> None:
        completion = RejectingBaseModelResponseFormatsCompletion(
            '{"answer": "ok", "citations": ["e1"], "used_source_types": ["transcript"]}'
        )
        gateway = LiteLLMCompletionGateway(
            provider="openai",
            model="test-model",
            base_url="https://example.invalid/v1",
            api_key="test-key",
            completion_fn=completion,
            acompletion_fn=unused_async_completion,
        )

        gateway.complete_structured(
            [{"role": "user", "content": "第一次"}],
            response_model=SeriesAnswerPayload,
        )
        result = gateway.complete_structured(
            [{"role": "user", "content": "第二次"}],
            response_model=SeriesAnswerPayload,
        )

        self.assertEqual(result.citations, ["e1"])
        self.assertEqual(
            completion.response_formats,
            [SeriesAnswerPayload, SeriesAnswerPayload, {"type": "json_object"}],
        )

    def test_caches_json_object_mode_after_schema_rejection_for_same_endpoint(self) -> None:
        completion = RejectingFirstResponseFormatCompletion(
            SeriesAnswerPayload,
            '{"answer": "ok", "citations": ["e1"], "used_source_types": ["transcript"]}',
        )
        gateway = LiteLLMCompletionGateway(
            provider="openai",
            model="test-model",
            base_url="https://example.invalid/v1",
            api_key="test-key",
            completion_fn=completion,
            acompletion_fn=unused_async_completion,
        )

        gateway.complete_structured(
            [{"role": "user", "content": "第一次"}],
            response_model=SeriesAnswerPayload,
        )
        gateway.complete_structured(
            [{"role": "user", "content": "第二次"}],
            response_model=SeriesAnswerPayload,
        )

        self.assertEqual(
            completion.response_formats,
            [SeriesAnswerPayload, {"type": "json_object"}, {"type": "json_object"}],
        )

    def test_cache_is_scoped_by_api_key(self) -> None:
        first_completion = RejectingFirstResponseFormatCompletion(
            SeriesAnswerPayload,
            '{"answer": "ok", "citations": ["e1"], "used_source_types": ["transcript"]}',
        )
        first_gateway = LiteLLMCompletionGateway(
            provider="openai",
            model="test-model",
            base_url="https://example.invalid/v1",
            api_key="first-key",
            completion_fn=first_completion,
            acompletion_fn=unused_async_completion,
        )
        second_completion = CapturingCompletion(
            '{"answer": "ok", "citations": ["e1"], "used_source_types": ["transcript"]}'
        )
        second_gateway = LiteLLMCompletionGateway(
            provider="openai",
            model="test-model",
            base_url="https://example.invalid/v1",
            api_key="second-key",
            completion_fn=second_completion,
            acompletion_fn=unused_async_completion,
        )

        first_gateway.complete_structured(
            [{"role": "user", "content": "第一次"}],
            response_model=SeriesAnswerPayload,
        )
        second_gateway.complete_structured(
            [{"role": "user", "content": "第二次"}],
            response_model=SeriesAnswerPayload,
        )

        self.assertEqual(first_completion.response_formats, [SeriesAnswerPayload, {"type": "json_object"}])
        self.assertEqual(second_completion.response_formats, [SeriesAnswerPayload])

    def test_falls_back_to_prompt_schema_when_response_format_is_rejected(self) -> None:
        completion = RejectingResponseFormatsCompletion(
            '{"answer": "ok", "citations": ["e1"], "used_source_types": ["transcript"]}'
        )
        gateway = LiteLLMCompletionGateway(
            provider="openai",
            model="test-model",
            base_url="https://example.invalid/v1",
            api_key="test-key",
            completion_fn=completion,
            acompletion_fn=unused_async_completion,
        )

        result = gateway.complete_structured(
            [{"role": "user", "content": "回答问题"}],
            response_model=SeriesAnswerPayload,
        )

        self.assertEqual(result.citations, ["e1"])
        self.assertEqual(completion.response_formats, [SeriesAnswerPayload, {"type": "json_object"}, None])
        prompt = "\n".join(str(message["content"]) for message in completion.messages[2])
        self.assertIn("只输出一个 JSON 对象", prompt)
        self.assertIn("不要输出 Markdown", prompt)
        self.assertIn('"SeriesAnswerPayload"', prompt)
        self.assertIn('"citations"', prompt)

    def test_async_acomplete_structured_forwards_timeout_to_acompletion(self) -> None:
        # T1: explicit timeout reaches the litellm layer.
        #
        # Uses SeriesAnswerPayload (already imported at top of file) instead of
        # MindmapNodePayload: the timeout-forwarding logic is independent of the
        # response_model type (acomplete_structured is generic over
        # type[StructuredResponseT] and does not dispatch on it). Keeping
        # SeriesAnswerPayload avoids pulling video_summary.generation into this
        # shared-layer test.
        recorded_timeouts: list[object] = []

        async def recording_acompletion(**kwargs):
            recorded_timeouts.append(kwargs.get("timeout"))
            return {"choices": [{"message": {"content": '{"answer": "ok", "citations": [], "used_source_types": []}'}}]}

        gateway = LiteLLMCompletionGateway(
            provider="openai",
            model="test-model",
            base_url="https://example.invalid/v1",
            api_key="test-key",
            acompletion_fn=recording_acompletion,
        )

        result = asyncio.run(
            gateway.acomplete_structured(
                [{"role": "user", "content": "生成思维导图"}],
                response_model=SeriesAnswerPayload,
                timeout=120,
            )
        )

        self.assertEqual(result.answer, "ok")
        self.assertEqual(recorded_timeouts, [120])

    def test_async_acomplete_structured_default_timeout_is_none(self) -> None:
        # T2: when timeout is omitted, inner acomplete_text sees None.
        recorded_timeouts: list[object] = []

        async def recording_acompletion(**kwargs):
            recorded_timeouts.append(kwargs.get("timeout"))
            return {"choices": [{"message": {"content": '{"answer": "ok", "citations": [], "used_source_types": []}'}}]}

        gateway = LiteLLMCompletionGateway(
            provider="openai",
            model="test-model",
            base_url="https://example.invalid/v1",
            api_key="test-key",
            acompletion_fn=recording_acompletion,
        )

        asyncio.run(
            gateway.acomplete_structured(
                [{"role": "user", "content": "生成思维导图"}],
                response_model=SeriesAnswerPayload,
            )
        )

        self.assertEqual(recorded_timeouts, [None])

    def test_async_structured_validation_error_retries_after_serializing_value_error(self) -> None:
        responses = iter(
            [
                '{"value": "bad"}',
                '{"value": "ok"}',
            ]
        )
        calls = 0

        async def retrying_acompletion(**kwargs):
            nonlocal calls
            calls += 1
            return {"choices": [{"message": {"content": next(responses)}}]}

        gateway = LiteLLMCompletionGateway(
            provider="openai",
            model="test-model",
            base_url="https://example.invalid/v1",
            api_key="test-key",
            acompletion_fn=retrying_acompletion,
        )

        result = asyncio.run(
            gateway.acomplete_structured(
                [{"role": "user", "content": "生成结构化结果"}],
                response_model=ValueCheckedPayload,
                retries=1,
            )
        )

        self.assertEqual(result.value, "ok")
        self.assertEqual(calls, 2)

    def test_async_structured_retry_repairs_overlapping_summary_chapters(self) -> None:
        chapters = [
            {"id": "chapter-1", "title": "第一章", "start_seconds": 0, "end_seconds": 10},
            {"id": "chapter-2", "title": "第二章", "start_seconds": 9, "end_seconds": 20},
        ]
        invalid = json.dumps({"title": "概况", "chapters": chapters})
        repaired = json.dumps({"title": "概况", "chapters": [chapters[0], {**chapters[1], "start_seconds": 10}]})
        responses = iter([invalid, repaired])
        calls = []

        async def completion(**kwargs):
            calls.append(kwargs["messages"])
            return {"choices": [{"message": {"content": next(responses)}}]}

        gateway = LiteLLMCompletionGateway(
            provider="openai", model="test-model", base_url="https://example.invalid/v1",
            api_key="test-key", acompletion_fn=completion,
        )
        result = asyncio.run(gateway.acomplete_structured(
            [{"role": "user", "content": "生成视频概况"}], response_model=SummaryPayload, retries=1,
        ))
        self.assertEqual(len(calls), 2)
        self.assertEqual(result.chapters[1].start_seconds, result.chapters[0].end_seconds)

    def test_async_structured_retry_repairs_a_reversed_summary_chapter_range(self) -> None:
        responses = iter(
            [
                '{"title":"概况","chapters":[{"id":"chapter-2","title":"第二章","start_seconds":37,"end_seconds":27}]}',
                '{"title":"概况","chapters":[{"id":"chapter-2","title":"第二章","start_seconds":37,"end_seconds":71}]}',
            ]
        )
        messages: list[list[dict[str, object]]] = []

        async def retrying_acompletion(**kwargs):
            messages.append(list(kwargs["messages"]))
            return {"choices": [{"message": {"content": next(responses)}}]}

        gateway = LiteLLMCompletionGateway(
            provider="openai",
            model="test-model",
            base_url="https://example.invalid/v1",
            api_key="test-key",
            acompletion_fn=retrying_acompletion,
        )

        result = asyncio.run(
            gateway.acomplete_structured(
                [{"role": "user", "content": "生成视频概况"}],
                response_model=SummaryPayload,
                retries=1,
            )
        )

        self.assertEqual(result.chapters[0].start_seconds, 37)
        self.assertEqual(result.chapters[0].end_seconds, 71)
        retry_prompt = "\n".join(str(message["content"]) for message in messages[1])
        self.assertIn("end_seconds 必须严格大于 start_seconds", retry_prompt)


class LocalKeylessProviderPolicyTests(unittest.TestCase):
    def test_ollama_allows_an_empty_api_key(self) -> None:
        self.assertTrue(allows_empty_api_key("ollama"))

    def test_local_providers_allow_an_empty_api_key(self) -> None:
        for provider in ("lm_studio", "hosted_vllm", "xinference", "oobabooga"):
            with self.subTest(provider=provider):
                self.assertTrue(allows_empty_api_key(provider))

    def test_loopback_openai_compatible_urls_allow_an_empty_api_key(self) -> None:
        for base_url in (
            "http://127.0.0.1:1234/v1",
            "http://localhost:8000/v1",
            "http://[::1]:8000/v1",
            "https://127.0.0.1/v1",
        ):
            with self.subTest(base_url=base_url):
                self.assertTrue(allows_empty_api_key("openai", base_url))

    def test_remote_providers_still_require_an_api_key(self) -> None:
        for provider, base_url in (
            ("openai", "https://api.openai.com/v1"),
            ("deepseek", "https://api.deepseek.com/v1"),
            ("openai", ""),
            # A loopback-looking prefix on a public hostname is not loopback.
            ("openai", "http://127.0.0.1.evil.example/v1"),
            # Only http(s) schemed URLs qualify.
            ("openai", "ftp://127.0.0.1/v1"),
        ):
            with self.subTest(provider=provider, base_url=base_url):
                self.assertFalse(allows_empty_api_key(provider, base_url))

    def test_resolve_effective_api_key(self) -> None:
        self.assertEqual(resolve_effective_api_key("openai", "", "  sk-real  "), "sk-real")
        self.assertIsNone(resolve_effective_api_key("ollama", "http://127.0.0.1:11434", ""))
        self.assertEqual(
            resolve_effective_api_key("lm_studio", "http://127.0.0.1:1234/v1", ""),
            LOCAL_KEYLESS_API_KEY_PLACEHOLDER,
        )
        self.assertEqual(
            resolve_effective_api_key("openai", "http://localhost:8000/v1", ""),
            LOCAL_KEYLESS_API_KEY_PLACEHOLDER,
        )
        self.assertIsNone(resolve_effective_api_key("openai", "https://api.openai.com/v1", ""))
        self.assertIsNone(resolve_effective_api_key("deepseek", "", "   "))

    def test_gateway_allows_lm_studio_without_a_key_and_sends_a_placeholder(self) -> None:
        completion = CapturingCompletion("ok")
        gateway = LiteLLMCompletionGateway(
            provider="lm_studio",
            model="qwen2.5-7b",
            base_url="http://127.0.0.1:1234/v1",
            api_key="",
            completion_fn=completion,
            acompletion_fn=unused_async_completion,
        )

        gateway.complete_text([{"role": "user", "content": "ping"}])

        self.assertEqual(completion.models, ["qwen2.5-7b"])
        self.assertEqual(completion.api_keys, [LOCAL_KEYLESS_API_KEY_PLACEHOLDER])
        self.assertEqual(completion.api_bases, ["http://127.0.0.1:1234/v1"])

    def test_gateway_allows_loopback_openai_without_a_key(self) -> None:
        completion = CapturingCompletion("ok")
        gateway = LiteLLMCompletionGateway(
            provider="openai",
            model="local-model",
            base_url="http://localhost:8000/v1",
            api_key="   ",
            completion_fn=completion,
            acompletion_fn=unused_async_completion,
        )

        gateway.complete_text([{"role": "user", "content": "ping"}])

        self.assertEqual(completion.api_keys, [LOCAL_KEYLESS_API_KEY_PLACEHOLDER])

    def test_gateway_still_rejects_remote_providers_without_a_key(self) -> None:
        with self.assertRaisesRegex(RuntimeError, "缺少 API Key"):
            LiteLLMCompletionGateway(
                provider="openai",
                model="gpt-4o-mini",
                base_url="https://api.openai.com/v1",
                api_key="",
                completion_fn=CapturingCompletion("ok"),
                acompletion_fn=unused_async_completion,
            )
        with self.assertRaisesRegex(RuntimeError, "缺少 API Key"):
            LiteLLMCompletionGateway(
                provider="deepseek",
                model="deepseek-chat",
                base_url="https://api.deepseek.com/v1",
                api_key="   ",
                completion_fn=CapturingCompletion("ok"),
                acompletion_fn=unused_async_completion,
            )

    def test_structured_length_truncation_drops_previous_output_and_steps_down_reasoning(self) -> None:
        calls: list[dict[str, object]] = []
        responses = iter([
            {
                "choices": [
                    {
                        "message": {"content": '{"answer": "被截断的超大内容' + ('x' * 5000)},
                        "finish_reason": "length",
                    }
                ]
            },
            {
                "choices": [
                    {
                        "message": {"content": '{"answer": "精简后完整答案", "citations": ["e1"], "used_source_types": ["transcript"]}'},
                        "finish_reason": "stop",
                    }
                ]
            },
        ])

        def fake_completion(**kwargs):
            calls.append(dict(kwargs))
            return next(responses)

        gateway = LiteLLMCompletionGateway(
            provider="openai",
            model="test-model",
            base_url="https://example.invalid/v1",
            api_key="test-key",
            reasoning_effort="high",
            completion_fn=fake_completion,
            acompletion_fn=unused_async_completion,
        )

        from backend.shared.llm.litellm_gateway import bind_reasoning_stepdown_listener

        stepdowns: list[tuple] = []
        with bind_reasoning_stepdown_listener(lambda prev, nxt, model, reason: stepdowns.append((prev, nxt, model, reason))):
            result = gateway.complete_structured(
                [{"role": "user", "content": "请总结视频"}],
                response_model=SeriesAnswerPayload,
            )

        self.assertEqual(result.answer, "精简后完整答案")
        self.assertEqual(stepdowns, [("high", "medium", "SeriesAnswerPayload", "length")])
        self.assertEqual(len(calls), 2)
        self.assertEqual(calls[0].get("reasoning_effort"), "high")
        self.assertEqual(calls[1].get("reasoning_effort"), "medium")
        # 第二轮不能把截断的超大原文以 assistant 消息回塞进上下文
        retry_roles = [msg["role"] for msg in calls[1]["messages"]]
        self.assertNotIn("assistant", retry_roles)
        self.assertIn("finish_reason=length", str(calls[1]["messages"][-1]["content"]))

    def test_async_structured_length_truncation_steps_down_reasoning_twice(self) -> None:
        calls: list[dict[str, object]] = []
        responses = iter([
            {"choices": [{"message": {"content": '{"answer": "truncated-1'}, "finish_reason": "length"}]},
            {"choices": [{"message": {"content": '{"answer": "truncated-2'}, "finish_reason": "length"}]},
            {
                "choices": [
                    {
                        "message": {"content": '{"answer": "final-ok", "citations": [], "used_source_types": []}'},
                        "finish_reason": "stop",
                    }
                ]
            },
        ])

        async def fake_acompletion(**kwargs):
            calls.append(dict(kwargs))
            return next(responses)

        gateway = LiteLLMCompletionGateway(
            provider="openai",
            model="test-model",
            base_url="https://example.invalid/v1",
            api_key="test-key",
            reasoning_effort="high",
            completion_fn=CapturingCompletion("unused"),
            acompletion_fn=fake_acompletion,
        )

        from backend.shared.llm.litellm_gateway import bind_reasoning_stepdown_listener

        stepdowns: list[tuple] = []

        async def _run_with_listener():
            with bind_reasoning_stepdown_listener(lambda prev, nxt, model, reason: stepdowns.append((prev, nxt, model, reason))):
                return await gateway.acomplete_structured(
                    [{"role": "user", "content": "请总结视频"}],
                    response_model=SeriesAnswerPayload,
                )

        result = asyncio.run(_run_with_listener())

        self.assertEqual(result.answer, "final-ok")
        self.assertEqual(
            stepdowns,
            [
                ("high", "medium", "SeriesAnswerPayload", "length"),
                ("medium", "low", "SeriesAnswerPayload", "length"),
            ],
        )
        self.assertEqual([call.get("reasoning_effort") for call in calls], ["high", "medium", "low"])
        for retry_call in calls[1:]:
            self.assertNotIn("assistant", [msg["role"] for msg in retry_call["messages"]])

    def test_sync_and_async_structured_stop_retry_on_records_attempts_and_stops_early(self) -> None:
        from backend.shared.llm import StructuredValidationError

        sync_calls = 0

        def fake_sync(**_kwargs):
            nonlocal sync_calls
            sync_calls += 1
            return {"choices": [{"message": {"content": '{"value": "bad"}'}, "finish_reason": "stop"}]}

        async_calls = 0

        async def fake_async(**_kwargs):
            nonlocal async_calls
            async_calls += 1
            return {"choices": [{"message": {"content": '{"value": "bad"}'}, "finish_reason": "stop"}]}

        gateway = LiteLLMCompletionGateway(
            provider="openai",
            model="test-model",
            base_url="https://example.invalid/v1",
            api_key="test-key",
            completion_fn=fake_sync,
            acompletion_fn=fake_async,
        )

        with self.assertRaises(StructuredValidationError) as sync_ctx:
            gateway.complete_structured(
                [{"role": "user", "content": "hi"}],
                response_model=ValueCheckedPayload,
                retries=2,
                stop_retry_on=lambda _err: True,
            )
        self.assertEqual(sync_calls, 1)
        self.assertEqual(sync_ctx.exception.attempts, 1)

        with self.assertRaises(StructuredValidationError) as async_ctx:
            asyncio.run(
                gateway.acomplete_structured(
                    [{"role": "user", "content": "hi"}],
                    response_model=ValueCheckedPayload,
                    retries=2,
                    stop_retry_on=lambda _err: True,
                )
            )
        self.assertEqual(async_calls, 1)
        self.assertEqual(async_ctx.exception.attempts, 1)

    def test_structured_fallback_mode_caches_per_response_model_after_validation_passes(self) -> None:
        from backend.shared.llm import StructuredValidationError

        for is_async in (False, True):
            with self.subTest(is_async=is_async):
                calls: list[dict[str, object]] = []
                responses = iter([
                    {"choices": [{"message": {"content": '{"value": "bad"}'}, "finish_reason": "stop"}]},
                    {"choices": [{"message": {"content": '{"value": "ok"}'}, "finish_reason": "stop"}]},
                    {"choices": [{"message": {"content": '{"value": "ok-next"}'}, "finish_reason": "stop"}]},
                    {
                        "choices": [
                            {
                                "message": {
                                    "content": '{"answer": "isolated", "citations": [], "used_source_types": []}'
                                },
                                "finish_reason": "stop",
                            }
                        ]
                    },
                ])

                def fake_sync(**kwargs):
                    calls.append(dict(kwargs))
                    return next(responses)

                async def fake_async(**kwargs):
                    calls.append(dict(kwargs))
                    return next(responses)

                gateway = LiteLLMCompletionGateway(
                    provider="openai",
                    model=f"mode-fallback-model-{is_async}",
                    base_url="https://example.invalid/v1",
                    api_key="test-key",
                    completion_fn=fake_sync,
                    acompletion_fn=fake_async,
                )

                if is_async:
                    result = asyncio.run(
                        gateway.acomplete_structured(
                            [{"role": "user", "content": "hi"}],
                            response_model=ValueCheckedPayload,
                            retries=2,
                            fallback_mode_on=lambda _err: True,
                            drop_previous_output_on=lambda _err: True,
                        )
                    )
                    followup_same_model = asyncio.run(
                        gateway.acomplete_structured(
                            [{"role": "user", "content": "next"}],
                            response_model=ValueCheckedPayload,
                        )
                    )
                    followup_other_model = asyncio.run(
                        gateway.acomplete_structured(
                            [{"role": "user", "content": "other"}],
                            response_model=SeriesAnswerPayload,
                        )
                    )
                else:
                    result = gateway.complete_structured(
                        [{"role": "user", "content": "hi"}],
                        response_model=ValueCheckedPayload,
                        retries=2,
                        fallback_mode_on=lambda _err: True,
                        drop_previous_output_on=lambda _err: True,
                    )
                    followup_same_model = gateway.complete_structured(
                        [{"role": "user", "content": "next"}],
                        response_model=ValueCheckedPayload,
                    )
                    followup_other_model = gateway.complete_structured(
                        [{"role": "user", "content": "other"}],
                        response_model=SeriesAnswerPayload,
                    )

                self.assertEqual(result.value, "ok")
                self.assertEqual(followup_same_model.value, "ok-next")
                self.assertEqual(followup_other_model.answer, "isolated")
                # Round 1 (schema) 业务校验失败未写缓存，Round 2 (json_object) 校验通过后写入 ValueCheckedPayload 缓存
                self.assertEqual(
                    [call["response_format"] for call in calls[:2]],
                    [ValueCheckedPayload, {"type": "json_object"}],
                )
                # 第二轮未回塞坏的 assistant 输出
                self.assertNotIn("assistant", [msg["role"] for msg in calls[1]["messages"]])
                # 后续同 response_model 直接复用 json_object，避免重复白跑失败的 schema Round 1
                self.assertEqual(calls[2]["response_format"], {"type": "json_object"})
                # 另一个 response_model 不受影响，仍优先走 schema
                self.assertEqual(calls[3]["response_format"], SeriesAnswerPayload)

        # 验证所有失败轮次均记录在 validation_failures 中
        fail_responses = iter([
            {"choices": [{"message": {"content": '{"value": "bad"}'}, "finish_reason": "stop"}]},
            {"choices": [{"message": {"content": '{"value": "bad"}'}, "finish_reason": "stop"}]},
        ])
        gateway_fail = LiteLLMCompletionGateway(
            provider="openai",
            model="history-model",
            base_url="https://example.invalid/v1",
            api_key="test-key",
            completion_fn=lambda **_kw: next(fail_responses),
            acompletion_fn=unused_async_completion,
        )
        with self.assertRaises(StructuredValidationError) as ctx:
            gateway_fail.complete_structured(
                [{"role": "user", "content": "hi"}],
                response_model=ValueCheckedPayload,
                retries=1,
            )
        self.assertEqual(len(ctx.exception.validation_failures), 2)
        self.assertEqual(
            [raw for raw, _err in ctx.exception.validation_failures],
            ['{"value": "bad"}', '{"value": "bad"}'],
        )

    def test_empty_length_truncation_skips_stream_fallback_and_steps_down_directly(self) -> None:
        for is_async in (False, True):
            with self.subTest(is_async=is_async):
                calls: list[dict[str, object]] = []
                responses = iter([
                    {"choices": [{"message": {"content": ""}, "finish_reason": "length"}]},
                    {
                        "choices": [
                            {
                                "message": {
                                    "content": '{"answer": "stepped-down-ok", "citations": [], "used_source_types": []}'
                                },
                                "finish_reason": "stop",
                            }
                        ]
                    },
                ])

                def fake_sync(**kwargs):
                    calls.append(dict(kwargs))
                    return next(responses)

                async def fake_async(**kwargs):
                    calls.append(dict(kwargs))
                    return next(responses)

                gateway = LiteLLMCompletionGateway(
                    provider="openai",
                    model=f"empty-length-model-{is_async}",
                    base_url="https://example.invalid/v1",
                    api_key="test-key",
                    reasoning_effort="low",
                    completion_fn=fake_sync,
                    acompletion_fn=fake_async,
                )

                if is_async:
                    result = asyncio.run(
                        gateway.acomplete_structured(
                            [{"role": "user", "content": "总结"}],
                            response_model=SeriesAnswerPayload,
                        )
                    )
                else:
                    result = gateway.complete_structured(
                        [{"role": "user", "content": "总结"}],
                        response_model=SeriesAnswerPayload,
                    )

                self.assertEqual(result.answer, "stepped-down-ok")
                # 仅发生 2 次请求：Round 1 (low, length+empty) 直接降档到 Round 2 (none)，不浪费同档流式回退
                self.assertEqual(len(calls), 2)
                self.assertTrue(all(not call.get("stream") for call in calls))
                self.assertEqual([call.get("reasoning_effort") for call in calls], ["low", "none"])

    def test_concurrent_mixed_mode_structured_cache_isolation_across_cold_and_warm_rounds(self) -> None:
        from backend.shared.llm.litellm_gateway import clear_structured_mode_cache

        clear_structured_mode_cache()
        calls: list[tuple[str, object]] = []

        async def fake_async(**kwargs):
            rf = kwargs.get("response_format")
            all_text = " ".join(str(m["content"]) for m in kwargs["messages"])
            task_key = "value_task" if "value_task" in all_text else "answer_task"
            calls.append((task_key, rf))
            await asyncio.sleep(0.01)
            if task_key == "value_task":
                # schema 模式返回坏值触发 fallback_mode_on -> json_object；json_object 模式成功
                if rf == ValueCheckedPayload:
                    return {"choices": [{"message": {"content": '{"value": "bad"}'}, "finish_reason": "stop"}]}
                return {"choices": [{"message": {"content": '{"value": "ok"}'}, "finish_reason": "stop"}]}
            return {
                "choices": [
                    {
                        "message": {
                            "content": '{"answer": "ok", "citations": [], "used_source_types": []}'
                        },
                        "finish_reason": "stop",
                    }
                ]
            }

        gateway = LiteLLMCompletionGateway(
            provider="openai",
            model="concurrent-isolation-model",
            base_url="https://example.invalid/v1",
            api_key="test-key",
            completion_fn=CapturingCompletion("unused"),
            acompletion_fn=fake_async,
        )

        async def run_round(tag: str):
            return await asyncio.gather(
                gateway.acomplete_structured(
                    [{"role": "user", "content": f"value_task_{tag}"}],
                    response_model=ValueCheckedPayload,
                    retries=2,
                    fallback_mode_on=lambda _err: True,
                    drop_previous_output_on=lambda _err: True,
                ),
                gateway.acomplete_structured(
                    [{"role": "user", "content": f"answer_task_{tag}"}],
                    response_model=SeriesAnswerPayload,
                ),
            )

        v1, a1 = asyncio.run(run_round("cold"))
        cold_calls = list(calls)
        calls.clear()
        v2, a2 = asyncio.run(run_round("warm"))
        warm_calls = list(calls)

        self.assertEqual((v1.value, a1.answer), ("ok", "ok"))
        self.assertEqual((v2.value, a2.answer), ("ok", "ok"))
        # 冷缓存：ValueCheckedPayload 经历了 schema -> json_object（2 次），SeriesAnswerPayload 1 次 schema
        self.assertEqual(len(cold_calls), 3)
        # 热缓存：共 2 次调用零废跑，且彼此缓存零串台
        self.assertEqual(len(warm_calls), 2)
        warm_map = {task_key: rf for task_key, rf in warm_calls}
        self.assertEqual(warm_map["value_task"], {"type": "json_object"})
        self.assertEqual(warm_map["answer_task"], SeriesAnswerPayload)

    def test_chat_gateway_stream_reasoning_tokens_and_none_fallback_cache(self) -> None:
        from backend.agent.infrastructure.chat_gateway import LiteLLMChatGateway
        from backend.agent.schemas.messages import AgentChatMessage
        from backend.shared.llm.litellm_gateway import clear_reasoning_effort_cache

        clear_reasoning_effort_cache()
        seen_efforts: list[object] = []

        def fake_stream_completion(**kwargs):
            effort = kwargs.get("reasoning_effort")
            seen_efforts.append(effort)
            if effort == "none":
                raise RuntimeError("Unsupported value: 'none' is not supported for reasoning_effort")
            return iter(
                [
                    {"choices": [{"delta": {"content": "你好"}}]},
                    {
                        "choices": [],
                        "usage": {
                            "prompt_tokens": 10,
                            "completion_tokens": 30,
                            "total_tokens": 40,
                            "completion_tokens_details": {"reasoning_tokens": 22},
                        },
                    },
                ]
            )

        chat_gateway = LiteLLMChatGateway(
            provider="openai",
            model="chat-stream-fallback-model",
            base_url="https://example.invalid/v1",
            api_key="test-key",
            reasoning_effort="none",
            completion_fn=fake_stream_completion,
            acompletion_fn=unused_async_completion,
        )
        msg = [AgentChatMessage(role="user", content="hi")]
        chunks_1 = list(chat_gateway.create_text_completion_stream_with_metadata(msg))
        chunks_2 = list(chat_gateway.create_text_completion_stream_with_metadata(msg))

        self.assertEqual("".join(c.delta for c in chunks_1 if c.delta), "你好")
        self.assertEqual([c.usage for c in chunks_1 if c.usage][-1]["reasoning_tokens"], 22)
        self.assertEqual("".join(c.delta for c in chunks_2 if c.delta), "你好")
        # 第一次先试 none 后回退省略并缓存；第二次直接省略
        self.assertEqual(seen_efforts, ["none", None, None])


class ValueCheckedPayload(BaseModel):
    value: str

    @model_validator(mode="after")
    def reject_bad_value(self) -> "ValueCheckedPayload":
        if self.value == "bad":
            raise ValueError("value 不能为 bad")
        return self


class CapturingCompletion:
    def __init__(self, content: str) -> None:
        self._content = content
        self.messages: list[list[dict[str, object]]] = []
        self.response_formats: list[object] = []
        self.api_bases: list[str] = []
        self.reasoning_efforts: list[object] = []
        self.allowed_openai_params: list[object] = []
        self.models: list[str] = []
        self.api_keys: list[object] = []
        self.timeouts: list[object] = []

    def __call__(self, **kwargs):
        self.messages.append(list(kwargs["messages"]))
        self.response_formats.append(kwargs.get("response_format"))
        self.api_bases.append(kwargs["api_base"])
        self.reasoning_efforts.append(kwargs.get("reasoning_effort"))
        self.allowed_openai_params.append(kwargs.get("allowed_openai_params"))
        self.models.append(kwargs["model"])
        self.api_keys.append(kwargs.get("api_key"))
        self.timeouts.append(kwargs.get("timeout"))
        return {"choices": [{"message": {"content": self._content}}]}


class CapturingCompletionWithUsage(CapturingCompletion):
    def __init__(self, content: str, usage: dict[str, int]) -> None:
        super().__init__(content)
        self._usage = usage

    def __call__(self, **kwargs):
        super().__call__(**kwargs)
        return {
            "choices": [{"message": {"content": self._content}}],
            "usage": self._usage,
        }


class CapturingUsageRecorder:
    def __init__(self) -> None:
        self.records = []

    def record(self, record) -> None:
        self.records.append(record)


class RejectingFirstResponseFormatCompletion(CapturingCompletion):
    def __init__(self, rejected_format: object, content: str) -> None:
        super().__init__(content)
        self._rejected_format = rejected_format

    def __call__(self, **kwargs):
        self.messages.append(list(kwargs["messages"]))
        response_format = kwargs.get("response_format")
        self.response_formats.append(response_format)
        if response_format is self._rejected_format:
            raise RuntimeError("response_format json_schema is not supported")
        return {"choices": [{"message": {"content": self._content}}]}


class LmStudioCircularSchemaRejectionCompletion(CapturingCompletion):
    def __call__(self, **kwargs):
        self.messages.append(list(kwargs["messages"]))
        response_format = kwargs.get("response_format")
        self.response_formats.append(response_format)
        if isinstance(response_format, type) and issubclass(response_format, BaseModel):
            raise RuntimeError(
                "Invalid JSON Schema: Converting circular structure to JSON"
            )
        return {"choices": [{"message": {"content": self._content}}]}


class RejectingResponseFormatsCompletion(CapturingCompletion):
    def __call__(self, **kwargs):
        self.messages.append(list(kwargs["messages"]))
        response_format = kwargs.get("response_format")
        self.response_formats.append(response_format)
        if response_format is not None:
            raise RuntimeError("response_format is not supported")
        return {"choices": [{"message": {"content": self._content}}]}


class RejectingBaseModelResponseFormatsCompletion(CapturingCompletion):
    def __init__(self, content: str) -> None:
        super().__init__(content)
        self._has_seen_schema_success = False

    def __call__(self, **kwargs):
        self.messages.append(list(kwargs["messages"]))
        response_format = kwargs.get("response_format")
        self.response_formats.append(response_format)
        if isinstance(response_format, type) and issubclass(response_format, BaseModel):
            if self._has_seen_schema_success:
                raise RuntimeError("response_format json_schema is not supported")
            self._has_seen_schema_success = True
        return {"choices": [{"message": {"content": self._content}}]}


class RejectingReasoningEffortCompletion:
    def __call__(self, **kwargs):
        del kwargs
        raise RuntimeError("openai does not support parameters: ['reasoning_effort']")


class ReasoningStreamCompletion:
    def __call__(self, **kwargs):
        self.kwargs = kwargs
        return iter(
            [
                {"choices": [{"delta": {"reasoning_content": "先分析。"}}]},
                {"choices": [{"delta": {"content": "最终答案。"}}]},
            ]
        )


class UsageStreamCompletion:
    def __call__(self, **kwargs):
        self.kwargs = kwargs
        return iter(
            [
                {"choices": [{"delta": {"content": "hello"}}]},
                {
                    "choices": [{"delta": {}}],
                    "usage": {"prompt_tokens": 8, "completion_tokens": 3, "total_tokens": 11},
                },
            ]
        )


async def unused_async_completion(**kwargs):
    del kwargs
    raise AssertionError("async completion should not be called")


if __name__ == "__main__":
    unittest.main()
