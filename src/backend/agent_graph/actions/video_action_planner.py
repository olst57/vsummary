"""video scope 下的动作规划器（LLM 决策 → 结构化计划）。

本模块负责在 LangGraph 的 `plan_and_execute_video_actions` 节点中调用 LLM，
让模型基于用户问题、检索证据、记忆上下文与可用工具 schema，决定本次
video scope 应该执行哪些工具调用；规划结果会被 `ActionDispatcher` 进一步
分发执行。
"""

from __future__ import annotations

import re
from typing import Literal

from pydantic import BaseModel, Field, TypeAdapter, model_validator

from backend.agent.schemas.messages import AgentChatMessage
from backend.agent.schemas.tool_calls import (
    OpenNotesCall,
    ToolCall,
    ToolName,
    VideoSeekCall,
)
from backend.agent_graph.prompts import VIDEO_ACTION_PLANNER_SYSTEM_PROMPT
from backend.agent_graph.prompts.prefix_layout import (
    format_history_lines,
    split_static_and_dynamic_evidence,
    stable_json_dumps,
)
from backend.video_summary.tools.catalog import get_tool_definition


class PlannedVideoToolCall(BaseModel):
    """LLM 输出的单条 video scope 工具调用（待校验的中间形态）。

    Attributes:
        tool_name: 目标工具名，仅允许 `open_notes` / `video_seek`。
        seek_seconds: `video_seek` 时的跳转秒数。
        match_end_seconds: `video_seek` 时命中文本的结束秒数。
        matched_text: `video_seek` 时匹配到的文本片段。
        chapter_title: `video_seek` 时命中的章节标题。
        query: `video_seek` 时附带的检索 query。
    """

    tool_name: Literal["open_notes", "video_seek"]
    seek_seconds: float | None = None
    match_end_seconds: float | None = None
    matched_text: str = ""
    chapter_title: str = ""
    query: str = ""

    @model_validator(mode="after")
    def validate_arguments_for_tool(self) -> PlannedVideoToolCall:
        """按工具名校验必填参数；缺失时抛出 `ValueError`。"""
        if self.tool_name == "video_seek" and self.seek_seconds is None:
            raise ValueError("video_seek 需要 seek_seconds。")
        return self


class VideoActionPlannerPayload(BaseModel):
    """LLM 结构化输出：`VideoActionPlanner` 的一次完整规划结果。

    Attributes:
        tool_calls: 模型决定执行的多条工具调用（最多 2 条，会在下游裁剪）。
        action_summary: 对本次规划的简短文字说明（供回答引用）。
    """

    tool_calls: list[PlannedVideoToolCall] = Field(default_factory=list)
    action_summary: str = ""


class VideoActionPlan(BaseModel):
    """经过校验与裁剪后的最终 video scope 动作计划。

    Attributes:
        tool_calls: 校验通过的工具调用列表（最多 2 条）。
        action_summary: 规划的文字说明，已 `strip`。
    """

    tool_calls: list[ToolCall] = Field(default_factory=list)
    action_summary: str = ""


VIDEO_ACTION_TOOL_MODELS = {
    ToolName.OPEN_NOTES: OpenNotesCall,
    ToolName.VIDEO_SEEK: VideoSeekCall,
}
ALLOWED_VIDEO_ACTIONS = frozenset(VIDEO_ACTION_TOOL_MODELS)
_TOOL_CALL_ADAPTER = TypeAdapter(ToolCall)

_TIMESTAMP_PATTERN = re.compile(
    r"(?<!\d)\d{1,2}:\d{2}(?::\d{2})?(?!\d)"
    r"|第\s*[\d零一二两三四五六七八九十百]+\s*(?:分钟|分|秒钟|秒)"
    r"|\d+\s*分\s*\d+\s*秒"
    r"|(?:跳到|定位到|播放到|切到|拉到|快进到|倒回到|从|到)\s*[\d零一二两三四五六七八九十百]+\s*(?:分钟|分|秒钟|秒)"
    r"|[\d零一二两三四五六七八九十百]+\s*(?:分钟|秒钟|秒)\s*(?:处|左右|附近|那里|那段|开始|讲)"
)

_ZH_SEEK_INTENT_PATTERN = re.compile(
    r"跳转|跳到|跳去|跳回|跳一下|跳过去"
    r"|定位"
    r"|播一下|放一下|播放到|开始播|重新播|继续播|帮我播|给我播|从头(?:播|看)|从.{0,12}播"
    r"|快进|倒回|拉到|切到|切换到.{0,8}(?:那段|片段|部分|章节|分钟|秒|视频)"
    r"|带我看|带我去|回到(?:开头|前面|刚才)"
    r"|往(?:前|后|回)(?:跳|拉|倒|退|进|移|看|播|一点|几秒|几分钟|\d)"
    r"|在?哪[里儿]?(?:讲|提|说|出现|演|展示)"
    r"|哪(?:一段|一节|一处|段|个片段|部分讲|个位置|个时间)"
    r"|什么(?:时间|位置)|什么时候(?:开始)?(?:讲|提|说|出现|演|展示)"
    r"|第几(?:分钟|秒|节|段)|几分几秒|几点几分"
    r"|时间点|时间戳|时间轴|进度条"
    r"|(?:找一下|找出|看下|看看).{0,10}(?:在哪|那段|那一段|片段|位置)"
)

_EN_SEEK_INTENT_PATTERN = re.compile(
    r"\bvideo_seek\b"
    r"|\b(?:seek|jump|rewind|fast[- ]?forward|scrub)\b"
    r"|\bskip\s+(?:to|ahead|forward|back|backward)\b"
    r"|\bgo\s+back\b"
    r"|\b(?:take\s+me\s+to|navigate\s+to)\b"
    r"|(?:^\s*go\s+to\b|\bgo\s+to\s+(?:the\s+)?(?:part|clip|segment|section|timestamp|minute|second|point|beginning|start|end|\d{1,2}:\d{2})\b)"
    r"|\b(?:play\s+(?:from|at|the\s+(?:part|clip|segment|section|video|moment))|start\s+playing|resume\s+playing|replay\s+(?:that|this|the\s+(?:part|clip|segment)))\b"
    r"|\b(?:timestamp|timecode|timeline|time\s+stamp)\b"
    r"|\blocate\b"
    r"|\bfind\s+(?:where\b|(?:the\s+)?(?:exact\s+)?(?:part|clip|segment|section|moment|timestamp|time|place|spot)\b)"
    r"|\b(?:where|when)\s+(?:in\s+the\s+video|does\s+(?:it|he|she|the\s+(?:video|speaker|author|presenter|lecturer))|do\s+they|did\s+(?:he|she|they|the\s+(?:video|speaker|author)))\b"
    r"|\bwhere\s+(?:is|are|was|were)\b.{0,30}\b(?:mentioned|discussed|explained|covered|shown|introduced)\b"
    r"|\bat\s+what\s+(?:time|minute|second|point)\b"
    r"|\bwhat\s+time\s+(?:does|did|is|are|in\s+the\s+video|point|stamp)\b"
    r"|\b(?:which|what)\s+(?:minute|second|timestamp)\b"
    r"|\b(?:which|what)\s+(?:part|section|segment|clip)\s+(?:of\s+the\s+video\s+)?(?:talks?|discuss(?:es)?|mentions?|explains?|covers?|shows?|starts?|is\s+about)\b",
    re.IGNORECASE,
)

_ZH_NOTES_INTENT_PATTERN = re.compile(
    r"笔记"
    r"|记一下|记录一下|帮我记|记下|记录下来|记录重点|记一笔|存到备忘|打开备忘"
)

_EN_NOTES_INTENT_PATTERN = re.compile(
    r"\bopen_notes\b"
    r"|\b(?:open|show|view|switch\s+to|go\s+to|take|make|write|add|save|jot|keep|check)\s+(?:my\s+|the\s+|some\s+|a\s+)?notes?\b"
    r"|\bnotes?\s+(?:panel|pane|tab|view|tool|page|drawer|section)\b"
    r"|\bnote[- ]?taking\b"
    r"|\b(?:jot|write)\s+(?:this|that|it)\s+down\b"
    r"|\bsave\s+(?:this|that|it)\s+to\s+(?:my\s+|the\s+)?notes?\b",
    re.IGNORECASE,
)

_PURE_QA_FOLLOWUP_PATTERN = re.compile(
    r"为什么|为啥|怎么理解|怎么回事|什么意思|是什么|是啥"
    r"|解释|总结|概括|归纳|提炼|梳理|翻译|对比|比较|区别|优缺点"
    r"|举例|例子|展开|详细|具体说说|原理|核心|结论|要点|观点|作用|意义"
    r"|\b(?:why|how|what\s+is|what\s+are|explain|summarize|summary|translate|compare|difference|pros|cons|example|elaborate|details?)\b",
    re.IGNORECASE,
)

_SHORT_CONTEXT_ACTION_CUES = re.compile(
    r"^(?:好|好的|行|可以|嗯|是的|对|对的|继续|再来|换一个|下一个|下一段|上一个|上一段|前面呢|后面呢|然后呢|还有呢|打开吧|开吧|跳吧|切过去|跳过去|那个呢|这个呢|第[一二三四五六七八九十\d]+个呢?)$"
    r"|^(?:yes|yeah|yep|ok|okay|sure|go\s+ahead|do\s+it|open\s+it|play\s+it|next|next\s+one|previous|prev|back|continue|go\s+on|that\s+one|this\s+one|the\s+(?:first|second|third)\s+one)$",
    re.IGNORECASE,
)

_RECENT_MEMORY_ACTION_CUES = re.compile(
    r"跳转|跳到|定位|播一下|播放到|时间点|时间戳|时间轴|笔记|记一下|记录一下|video_seek|open_notes"
    r"|\b(?:seek|jump|timestamp|notes?)\b",
    re.IGNORECASE,
)

_PUNCTUATION_PATTERN = re.compile(r"[\s，。！？,.!?:：;；、~～]+")


def should_plan_video_actions(
    user_message: str,
    memory_messages: list[dict[str, object]] | None = None,
) -> bool:
    """判定单视频提问是否需要进入 `VideoActionPlanner` 进行结构化动作规划。

    策略采用“纯问答直通、动作意图保守放行”原则：
    - 命中 `video_seek`（跳转/定位/播放片段/时间点询问/时间戳，中英文）或
      `open_notes`（打开/查看/记录笔记，中英文）意图时返回 `True`；
    - 存在多轮上下文且当前消息是依赖上下文的短追问（如确认、指代切换或
      承接上一轮动作的短句）时保守返回 `True`；
    - 其余纯问答请求（总结、概念解释、观点对比、翻译、举例等）返回 `False`，
      由图路由直接跳过动作规划 LLM 调用以降低首字延迟。

    Args:
        user_message: 用户当前输入文本。
        memory_messages: 可选的多轮对话历史列表（`{role, content}` 字典）。

    Returns:
        `True` 表示应进入 `plan_and_execute_video_actions`；`False` 表示可直通回答节点。
    """
    normalized = str(user_message or "").strip()
    if not normalized:
        return False

    if _matches_explicit_video_action_intent(normalized):
        return True

    if _is_context_dependent_short_followup(normalized, memory_messages):
        return True

    return False


def _matches_explicit_video_action_intent(text: str) -> bool:
    """检查文本是否包含明确的 `video_seek` 或 `open_notes` 动作线索。"""
    return bool(
        _TIMESTAMP_PATTERN.search(text)
        or _ZH_SEEK_INTENT_PATTERN.search(text)
        or _EN_SEEK_INTENT_PATTERN.search(text)
        or _ZH_NOTES_INTENT_PATTERN.search(text)
        or _EN_NOTES_INTENT_PATTERN.search(text)
    )


def _is_context_dependent_short_followup(
    text: str,
    memory_messages: list[dict[str, object]] | None,
) -> bool:
    """当存在历史会话时，对短小且依赖上下文的追问保守放行进入 planner。"""
    if not _has_non_empty_memory(memory_messages):
        return False

    compact = _PUNCTUATION_PATTERN.sub("", text)
    if not compact:
        return False
    cleaned_words = _PUNCTUATION_PATTERN.sub(" ", text).strip().split()
    cleaned_phrase = " ".join(cleaned_words)

    if _SHORT_CONTEXT_ACTION_CUES.search(compact) or (
        cleaned_phrase and _SHORT_CONTEXT_ACTION_CUES.search(cleaned_phrase)
    ):
        return True

    if _PURE_QA_FOLLOWUP_PATTERN.search(text):
        return False

    is_ascii = compact.isascii()
    if is_ascii:
        if len(cleaned_words) <= 2 and len(compact) <= 12:
            return True
    elif len(compact) <= 8:
        return True

    if _recent_memory_mentions_action(memory_messages):
        if is_ascii:
            return len(cleaned_words) <= 5
        return len(compact) <= 20

    return False


def _has_non_empty_memory(memory_messages: list[dict[str, object]] | None) -> bool:
    """判断历史记忆中是否至少包含一条非空消息。"""
    if not memory_messages:
        return False
    return any(
        isinstance(item, dict) and bool(str(item.get("content", "")).strip())
        for item in memory_messages
    )


def _recent_memory_mentions_action(
    memory_messages: list[dict[str, object]] | None,
    *,
    window: int = 2,
) -> bool:
    """检查最近几条非空历史消息是否涉及视频跳转或笔记动作上下文。"""
    if not memory_messages:
        return False
    recent_contents = [
        str(item.get("content", "")).strip()
        for item in memory_messages
        if isinstance(item, dict) and str(item.get("content", "")).strip()
    ][-window:]
    return any(
        bool(_RECENT_MEMORY_ACTION_CUES.search(content) or _TIMESTAMP_PATTERN.search(content))
        for content in recent_contents
    )


class VideoActionPlanner:
    """video scope 下的动作规划器：把 LLM 决策包装为 `VideoActionPlan`。

    业务目的：在 LangGraph 的 video scope 链路上，调用 LLM 让模型基于
    上下文决定要打开/记录/跳转哪些工具，再由 dispatcher 真正执行。

    关键不变量：
        - 只暴露 `open_notes` / `video_seek` 两类工具，
          通过 `ALLOWED_VIDEO_ACTIONS` 白名单约束；
        - 一次规划最多保留 2 条工具调用，避免一次回合操作过多；
        - 可选 `debug_trace` 入参会把"输入 + LLM 输出"完整落盘，便于排障。
    """

    def __init__(self, *, gateway) -> None:
        """注入 LLM 结构化输出网关（实现 `ChatGateway.create_structured_completion`）。"""
        self._gateway = gateway

    def run(
        self,
        *,
        user_message: str,
        retrieval_results: list[dict[str, object]],
        memory_messages: list[dict[str, object]] | None = None,
        debug_trace: dict[str, object] | None = None,
    ) -> VideoActionPlan:
        """基于用户消息、检索证据与记忆上下文，调用 LLM 产出本次 video 动作计划。

        Args:
            user_message: 用户原始提问文本。
            retrieval_results: 已收集到的检索证据列表（节点上下文中的 `evidence_items`
                或 `retrieval_results`）。
            memory_messages: 可选的会话记忆消息列表（按 `{role, content}` 字典传入）。
            debug_trace: 可选的调试追踪字典；非 `None` 时会把输入/输出完整写入。

        Returns:
            校验并裁剪后的 `VideoActionPlan`，最多包含 2 条工具调用。
        """
        messages = _build_messages(
            user_message=user_message,
            retrieval_results=retrieval_results,
            memory_messages=memory_messages or [],
        )
        payload = self._gateway.create_structured_completion(
            messages,
            response_model=VideoActionPlannerPayload,
        )
        plan = _coerce_plan(payload)
        if debug_trace is not None:
            debug_trace["video_action_planner"] = {
                "input": {
                    "user_message": user_message,
                    "tool_schemas": _build_tool_schema_specs(),
                    "retrieval_results": _render_evidence(retrieval_results),
                },
                "output": {
                    "tool_calls": [call.model_dump(mode="json") for call in plan.tool_calls],
                    "action_summary": plan.action_summary,
                },
            }
        return plan


def _coerce_plan(payload: VideoActionPlannerPayload) -> VideoActionPlan:
    """把 LLM 输出的 payload 转换为合规的 `VideoActionPlan`。

    流程：按工具名构造最小 payload → 用 `TypeAdapter` 校验 → 白名单校验 →
    截断到最多 2 条调用。

    Raises:
        ValueError: LLM 输出的工具名不在 `ALLOWED_VIDEO_ACTIONS` 白名单内。
    """
    calls: list[ToolCall] = []
    for item in payload.tool_calls:
        call_payload = _build_tool_call_payload(item)
        call = _TOOL_CALL_ADAPTER.validate_python(call_payload)
        if call.tool_name not in ALLOWED_VIDEO_ACTIONS:
            raise ValueError(f"video action 不允许工具: {call.tool_name.value}")
        calls.append(call)
    return VideoActionPlan(
        tool_calls=calls[:2],
        action_summary=payload.action_summary.strip(),
    )


def _build_tool_call_payload(item: PlannedVideoToolCall) -> dict[str, object]:
    """根据工具名将 `PlannedVideoToolCall` 投影为 `ToolCall` 校验所需的最小字典。

    `open_notes` 只需名称；`video_seek` 携带跳转相关字段。
    """
    if item.tool_name == "open_notes":
        return {"tool_name": item.tool_name}
    return {
        "tool_name": item.tool_name,
        "seek_seconds": item.seek_seconds,
        "match_end_seconds": item.match_end_seconds,
        "matched_text": item.matched_text,
        "chapter_title": item.chapter_title,
        "query": item.query,
    }


def _build_messages(
    *,
    user_message: str,
    retrieval_results: list[dict[str, object]],
    memory_messages: list[dict[str, object]],
) -> list[AgentChatMessage]:
    """构造送往 LLM 的 system + user 双轮消息。

    Args:
        user_message: 用户原始提问。
        retrieval_results: 检索证据列表；由上游根据上下文预算决定全文或 RAG 结果。
        memory_messages: 会话记忆消息列表。

    Returns:
        包含 1 条 system 提示词与 1 条 JSON 化 user 上下文的 `AgentChatMessage` 列表。
    """
    static_evidence, dynamic_evidence = split_static_and_dynamic_evidence(retrieval_results)
    sections = [
        f"allowed_tool_schemas:\n{stable_json_dumps(_build_tool_schema_specs())}",
    ]
    if static_evidence:
        sections.append(f"evidence:\n{stable_json_dumps(_render_evidence(static_evidence))}")
    sections.append(f"memory_messages:\n{format_history_lines(memory_messages)}")
    if dynamic_evidence:
        dynamic_label = "dynamic_evidence" if static_evidence else "evidence"
        sections.append(f"{dynamic_label}:\n{stable_json_dumps(_render_evidence(dynamic_evidence))}")
    sections.append(f"user_message:\n{user_message}")
    return [
        AgentChatMessage(
            role="system",
            content=f"{VIDEO_ACTION_PLANNER_SYSTEM_PROMPT}\n可用工具说明：\n{_render_tool_instructions()}",
        ),
        AgentChatMessage(
            role="user",
            content="\n\n".join(sections),
        ),
    ]


def _build_tool_schema_specs() -> list[dict[str, object]]:
    """生成 LLM 可消费的工具 schema 列表（`{tool_name, schema}` 字典数组）。"""
    return [
        {
            "tool_name": tool_name.value,
            "schema": model.model_json_schema(),
        }
        for tool_name, model in VIDEO_ACTION_TOOL_MODELS.items()
    ]


def _render_tool_instructions() -> str:
    """将当前规划器允许的工具定义渲染为模型可读的调用说明。"""
    lines: list[str] = []
    for tool_name in VIDEO_ACTION_TOOL_MODELS:
        tool = get_tool_definition(tool_name)
        description = tool.description
        lines.append(f"- `{tool.name.value}`（{tool.title}）：{description}")
        if tool.arguments:
            arguments = "；".join(f"`{name}`：{description}" for name, description in tool.arguments.items())
            lines.append(f"  参数：{arguments}")
    return "\n".join(lines)


def _render_evidence(retrieval_results: list[dict[str, object]]) -> list[dict[str, object]]:
    """把检索证据投影为 LLM 可消费的字典列表。

    上游已根据上下文预算决定提供完整转写或 RAG 结果；动作规划器必须保留
    该决定，不得二次截断证据文本。

    Args:
        retrieval_results: 原始检索 hit 字典列表，非字典项会被静默跳过。

    Returns:
        含 `index` / `source_type` / `title` / 时间戳 / 证据文本等字段的字典列表。
    """
    rendered: list[dict[str, object]] = []
    for index, item in enumerate(retrieval_results, start=1):
        if not isinstance(item, dict):
            continue
        text = str(item.get("snippet") or item.get("text") or "").strip()
        rendered.append(
            {
                "index": index,
                "source_type": str(item.get("source_type", "")).strip(),
                "source_family": str(item.get("source_family", "")).strip(),
                "title": str(item.get("title", "")).strip(),
                "start_seconds": item.get("start_seconds"),
                "end_seconds": item.get("end_seconds"),
                "chapter_title": item.get("chapter_title"),
                "text": text,
            }
        )
    return rendered
