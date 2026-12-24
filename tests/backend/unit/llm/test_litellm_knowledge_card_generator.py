from __future__ import annotations

import asyncio
import json

import pytest

from backend.shared.llm import LiteLLMCompletionGateway, StructuredValidationError
from backend.shared.llm.litellm_gateway import clear_reasoning_effort_cache, clear_structured_mode_cache
from backend.video_summary.infrastructure.llm.litellm_knowledge_card_generator import (
    KnowledgeCardCollectionPayload,
    LiteLLMKnowledgeCardGenerator,
)


@pytest.fixture(autouse=True)
def _reset_gateway_caches():
    clear_structured_mode_cache()
    clear_reasoning_effort_cache()
    yield
    clear_structured_mode_cache()
    clear_reasoning_effort_cache()


@pytest.mark.parametrize("asynchronous", [False, True])
def test_knowledge_cards_empty_details_falls_back_to_json_object_and_caches(asynchronous: bool) -> None:
    calls: list[dict] = []
    empty_details_json = json.dumps(
        {
            "cards": [
                {
                    "id": "kc-1",
                    "title": "内存原地解压",
                    "kind": "concept",
                    "summary": "在软盘受限环境下把解压与运行合并到同一块内存。",
                    "details": "",
                    "tags": ["压缩工具"],
                    "keywords": ["LZEXE"],
                },
                {
                    "id": "kc-2",
                    "title": "贝拉公式",
                    "kind": "insight",
                    "summary": "允许跳过前面所有位数直接抽算圆周率指定位。",
                    "details": "   ",
                    "tags": ["数学"],
                    "keywords": ["圆周率"],
                },
            ]
        },
        ensure_ascii=False,
    )
    valid_cards_json = json.dumps(
        {
            "cards": [
                {
                    "id": "kc-1",
                    "title": "内存原地解压",
                    "kind": "concept",
                    "summary": "在软盘受限环境下把解压与运行合并到同一块内存。",
                    "details": "LZEXE 将解压代码与压缩数据打包进同一可执行文件，运行时在内存中原地展开，避免需要第二张软盘。",
                    "tags": ["压缩工具", "资源约束"],
                    "keywords": ["LZEXE", "原地解压"],
                },
                {
                    "id": "kc-2",
                    "title": "贝拉公式",
                    "kind": "insight",
                    "summary": "允许跳过前面所有位数直接抽算圆周率指定位。",
                    "details": "该公式把圆周率校验从超算拉回普通电脑，只需抽查末尾若干十六进制位即可验证主计算是否正确。",
                    "tags": ["数学", "资源约束"],
                    "keywords": ["贝拉公式", "圆周率"],
                },
            ]
        },
        ensure_ascii=False,
    )
    responses = iter(
        [
            {"choices": [{"message": {"content": empty_details_json}, "finish_reason": "stop"}]},
            {"choices": [{"message": {"content": valid_cards_json}, "finish_reason": "stop"}]},
            {"choices": [{"message": {"content": valid_cards_json}, "finish_reason": "stop"}]},
        ]
    )

    def fake_sync(**kwargs):
        calls.append(dict(kwargs))
        return next(responses)

    async def fake_async(**kwargs):
        calls.append(dict(kwargs))
        return next(responses)

    gateway = LiteLLMCompletionGateway(
        provider="openai",
        model="group/hy4-flash",
        base_url="http://127.0.0.1:3425/v1",
        api_key="test-key",
        reasoning_effort="none",
        completion_fn=fake_sync,
        acompletion_fn=fake_async,
    )
    generator = LiteLLMKnowledgeCardGenerator(gateway)
    summary_data = {"title": "贝拉传奇", "chapters": []}

    if asynchronous:
        first_cards = asyncio.run(generator.arun(title="贝拉传奇", summary_data=summary_data))
        second_cards = asyncio.run(generator.arun(title="贝拉传奇", summary_data=summary_data))
    else:
        first_cards = generator.run(title="贝拉传奇", summary_data=summary_data)
        second_cards = generator.run(title="贝拉传奇", summary_data=summary_data)

    assert len(first_cards) == 2
    assert all(card.details.strip() for card in first_cards)
    assert first_cards[0].related_card_ids == ["kc-2"]
    assert len(second_cards) == 2

    # 首次调用：Round 1 (schema) 因 details 全空触发校验失败，不回塞坏输出，降级 json_object 通过并缓存
    assert calls[0]["response_format"] is KnowledgeCardCollectionPayload
    assert calls[1]["response_format"] == {"type": "json_object"}
    assert "assistant" not in [msg["role"] for msg in calls[1]["messages"]]
    # 降级 json_object 时网关自动注入 JSON 关键词与完整 KnowledgeCardCollectionPayload Schema
    json_mode_instruction = str(calls[1]["messages"][0]["content"])
    assert "JSON" in json_mode_instruction
    assert "KnowledgeCardCollectionPayload" in json_mode_instruction
    assert '"details"' in json_mode_instruction
    # 第二次调用（热缓存）：直接走 json_object，跳过失败的 schema Round 1
    assert calls[2]["response_format"] == {"type": "json_object"}


def test_knowledge_cards_rejects_persistent_empty_list() -> None:
    empty_list_json = json.dumps({"cards": []})
    gateway = LiteLLMCompletionGateway(
        provider="openai",
        model="empty-cards-model",
        base_url="http://127.0.0.1:3425/v1",
        api_key="test-key",
        completion_fn=lambda **_kw: {"choices": [{"message": {"content": empty_list_json}, "finish_reason": "stop"}]},
        acompletion_fn=lambda **_kw: None,  # type: ignore[arg-type]
    )
    generator = LiteLLMKnowledgeCardGenerator(gateway)

    with pytest.raises(StructuredValidationError):
        generator.run(title="贝拉传奇", summary_data={"title": "贝拉传奇", "chapters": []})
