"""面向 KV Prompt Cache 的消息排布与确定性序列化工具。

业务意图：主流 LLM 供应商（OpenAI / DeepSeek / Gemini / 兼容网关）的自动
前缀缓存依赖严格的 token 前缀一致。本模块提供：
1. `stable_json_dumps`：带 `sort_keys=True` 的确定性 JSON 序列化；
2. `sanitize_static_series_catalog`：剥离 `updated_at` 等易变时间戳，确保
   静态目录前缀跨轮逐字节一致；
3. `split_static_and_dynamic_evidence`：严格区分跨轮不变的静态资料
   （`summary_global` / `visual_evidence_full` / `transcript_full`）与按轮变化的
   动态证据（RAG 片段、联网结果等）；
4. `build_prefix_cached_chat_messages`：按「system → 静态资料 user → 固定占位
   assistant → 规范化多轮 memory → 动态 user」拼装严格角色交替的消息序列，
   绝不出现连续同角色或对话中间插入 `system` 消息。
"""

from __future__ import annotations

import json

from backend.agent.schemas.messages import AgentChatMessage

STATIC_CONTEXT_ACK = "已了解资料，请提问。"
COMPACTED_MEMORY_ACK = "已了解历史摘要，请继续。"
MISSING_ASSISTANT_REPLY_BRIDGE = "（上一条消息未生成回复）"
CONTINUATION_USER_BRIDGE = "（延续前文）"

STATIC_EVIDENCE_SOURCE_TYPES = frozenset(
    {
        "summary_global",
        "visual_evidence_full",
        "transcript_full",
    }
)
_VOLATILE_CATALOG_KEYS = frozenset({"updated_at"})


def stable_json_dumps(value: object) -> str:
    """以确定性键顺序序列化为可读 JSON，避免字典键序漂移击穿前缀缓存。"""
    return json.dumps(value, ensure_ascii=False, indent=2, sort_keys=True)


def sanitize_static_series_catalog(series_catalog: dict[str, object]) -> dict[str, object]:
    """生成不含易变时间戳的稳定系列目录快照。"""
    if not isinstance(series_catalog, dict):
        return {}
    return {
        key: value
        for key, value in series_catalog.items()
        if key not in _VOLATILE_CATALOG_KEYS
    }


def split_static_and_dynamic_evidence(
    evidence_items: list[dict[str, object]],
) -> tuple[list[dict[str, object]], list[dict[str, object]]]:
    """将证据列表拆分为「跨轮静态资料」与「本轮动态证据」。

    只有非联网且 `source_type` 属于全量静态类型（概括 / 视觉证据 / 完整转写）
    的条目进入静态区；RAG 检索片段与联网搜索结果一律归入动态区。
    """
    static_items: list[dict[str, object]] = []
    dynamic_items: list[dict[str, object]] = []
    for item in evidence_items:
        if not isinstance(item, dict):
            continue
        source_family = str(item.get("source_family", "")).strip()
        source_type = str(item.get("source_type", "")).strip()
        if source_family != "web" and source_type in STATIC_EVIDENCE_SOURCE_TYPES:
            static_items.append(item)
        else:
            dynamic_items.append(item)
    return static_items, dynamic_items


def format_history_lines(memory_messages: list[dict[str, object]]) -> str:
    """把历史消息格式化为追加式 `role: content` 文本块（供单 user 结构化调用使用）。"""
    lines: list[str] = []
    for item in memory_messages:
        if not isinstance(item, dict):
            continue
        content = str(item.get("content", "")).strip()
        if not content:
            continue
        role = str(item.get("role", "")).strip().lower() or "user"
        lines.append(f"{role}: {content}")
    return "\n".join(lines).strip() or "(none)"


def build_web_search_fallback_notice(web_search_error: object) -> str:
    """构造联网搜索降级提示文本，仅允许写入动态 user 消息末尾（禁止进入静态前缀）。"""
    cleaned = str(web_search_error).strip() if isinstance(web_search_error, str) else ""
    if not cleaned:
        return ""
    return (
        "web_search_fallback:\n"
        f"本次尝试联网搜索未成功（{cleaned}），已自动降级为仅基于本地视频资料回答。\n"
        "请在回答中用一两句简洁自然的中文说明本次未能联网获取外部信息、以下回答仅基于本地资料；"
        "如本地资料不足以回答外部或最新信息，请如实说明，不要编造联网来源或外部引用。"
    )


def build_prefix_cached_chat_messages(
    *,
    system_content: str,
    static_context_content: str,
    memory_messages: list[dict[str, object]],
    dynamic_user_content: str,
) -> list[AgentChatMessage]:
    """构造前缀缓存友好且角色严格交替的多轮消息序列。

    关键不变式：
    - `messages[0]` 永远是 `system`；
    - 静态上下文非空时，`messages[1]` 为静态 `user`、`messages[2]` 为固定占位
      `assistant`（`STATIC_CONTEXT_ACK`），且绝不会被后续历史消息修改或合并；
    - `memory_messages` 中的压缩摘要（`role="system"`）转为 `user + assistant`
      对安置在静态前缀之后，避免 mid-conversation `system` 引发 400 且不破坏静态前缀；
    - 历史中连续同角色消息自动合并，尾随孤立 `user` 补固定占位 `assistant`，
      保证从索引 1 到末尾严格 `user -> assistant -> ... -> user` 交替。
    """
    messages: list[AgentChatMessage] = [
        AgentChatMessage(role="system", content=system_content),
    ]
    protected_prefix_len = 1
    cleaned_static = static_context_content.strip()
    if cleaned_static:
        messages.append(AgentChatMessage(role="user", content=cleaned_static))
        messages.append(AgentChatMessage(role="assistant", content=STATIC_CONTEXT_ACK))
        protected_prefix_len = len(messages)

    def _append_history_turn(role: str, content: str) -> None:
        nonlocal messages
        if not content:
            return
        last_role = messages[-1].role if len(messages) > 1 else None
        if last_role is None:
            if role == "assistant":
                messages.append(AgentChatMessage(role="user", content=CONTINUATION_USER_BRIDGE))
            messages.append(AgentChatMessage(role=role, content=content))
            return
        if last_role == role:
            if len(messages) == protected_prefix_len:
                # 绝不修改静态前缀占位回复，先补最小桥接消息保持前缀逐字节不变。
                bridge_role = "user" if role == "assistant" else "assistant"
                bridge_text = (
                    CONTINUATION_USER_BRIDGE
                    if bridge_role == "user"
                    else MISSING_ASSISTANT_REPLY_BRIDGE
                )
                messages.append(AgentChatMessage(role=bridge_role, content=bridge_text))
                messages.append(AgentChatMessage(role=role, content=content))
                return
            merged = f"{messages[-1].content}\n\n{content}"
            messages[-1] = AgentChatMessage(role=role, content=merged)
            return
        messages.append(AgentChatMessage(role=role, content=content))

    for item in memory_messages:
        if not isinstance(item, dict):
            continue
        content = str(item.get("content", "")).strip()
        if not content:
            continue
        raw_role = str(item.get("role", "")).strip().lower()
        if raw_role == "system":
            _append_history_turn("user", f"历史对话摘要：\n{content}")
            _append_history_turn("assistant", COMPACTED_MEMORY_ACK)
        elif raw_role == "assistant":
            _append_history_turn("assistant", content)
        else:
            _append_history_turn("user", content)

    if len(messages) > 1 and messages[-1].role == "user":
        messages.append(AgentChatMessage(role="assistant", content=MISSING_ASSISTANT_REPLY_BRIDGE))

    messages.append(AgentChatMessage(role="user", content=dynamic_user_content.strip()))
    return messages
