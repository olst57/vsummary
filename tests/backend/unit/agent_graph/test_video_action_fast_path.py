"""Unit tests for the single-video pure-Q&A fast path and action intent classifier."""

from __future__ import annotations

from dataclasses import dataclass, field

import pytest

from backend.agent.memory.context import AgentContext
from backend.agent.schemas.chat_stream import ChatCompletionStreamChunk
from backend.agent.schemas.tool_calls import ToolName
from backend.agent_graph.actions.video_action_planner import (
    PlannedVideoToolCall,
    VideoActionPlanner,
    VideoActionPlannerPayload,
    should_plan_video_actions,
)
from backend.agent_graph.runtime.graph import build_agent_graph
from backend.agent_graph.runtime.service import AgentGraphService
from backend.video_summary.tool_executor import RegistryAgentToolExecutor
from backend.video_summary.tools.notes import execute_open_notes
from backend.video_summary.tools.video import execute_video_seek


# ---------------------------------------------------------------------------
# Minimal test doubles for compiled graph execution
# ---------------------------------------------------------------------------


@dataclass
class _FakeSummaryDTO:
    series_id: str
    video_id: str
    title: str
    summary: dict[str, object]


@dataclass
class _FakeTranscriptSegment:
    start_seconds: float
    end_seconds: float
    text: str


@dataclass
class _FakeTranscriptDTO:
    series_id: str
    video_id: str
    title: str
    segments: list[_FakeTranscriptSegment]


class _FakeVideoWorkspace:
    def __init__(self, *, transcript_text: str = "本段重点介绍 RAG 检索增强生成与注意力机制。") -> None:
        self._transcript_text = transcript_text

    def get_video_summary(self, series_id: str, video_id: str):
        return _FakeSummaryDTO(
            series_id=series_id,
            video_id=video_id,
            title="RAG 实战课",
            summary={
                "one_sentence_summary": "本视频系统介绍 RAG 架构与工程实践。",
                "core_problem": "如何让大模型结合外部知识稳定回答问题。",
                "key_takeaways": ["先检索再生成", "控制上下文窗口"],
            },
        )

    def get_video_transcript(self, series_id: str, video_id: str):
        return _FakeTranscriptDTO(
            series_id=series_id,
            video_id=video_id,
            title="RAG 实战课",
            segments=[
                _FakeTranscriptSegment(0.0, 12.0, "开场介绍课程目标。"),
                _FakeTranscriptSegment(12.0, 28.0, self._transcript_text),
            ],
        )


class _ExplodingRetriever:
    def search(self, **_kwargs):
        raise AssertionError("full-transcript video fast path should not invoke RAG retrieval")


class _RecordingAnswerProgram:
    def __init__(self, answer_text: str = "这是基于视频内容生成的回答。") -> None:
        self.answer_text = answer_text
        self.run_calls: list[dict[str, object]] = []
        self.stream_message_calls: list[dict[str, object]] = []

    def run(
        self,
        *,
        user_message: str,
        memory_messages=None,
        retrieval_results=None,
        evidence_items=None,
        meta_state=None,
    ) -> str:
        self.run_calls.append(
            {
                "user_message": user_message,
                "memory_messages": list(memory_messages or []),
                "retrieval_results": list(retrieval_results or []),
                "evidence_items": list(evidence_items or []),
                "meta_state": dict(meta_state or {}),
            }
        )
        return self.answer_text

    def build_text_messages(
        self,
        *,
        user_message: str,
        memory_messages=None,
        retrieval_results=None,
        evidence_items=None,
        meta_state=None,
    ):
        from backend.agent.schemas.messages import AgentChatMessage

        self.stream_message_calls.append(
            {
                "user_message": user_message,
                "memory_messages": list(memory_messages or []),
                "evidence_items": list(evidence_items or []),
                "meta_state": dict(meta_state or {}),
            }
        )
        return [
            AgentChatMessage(role="system", content="system"),
            AgentChatMessage(role="user", content=user_message),
        ]


class _RecordingPlannerGateway:
    def __init__(self, payload: VideoActionPlannerPayload | None = None) -> None:
        self.payload = payload or VideoActionPlannerPayload(tool_calls=[], action_summary="")
        self.calls: list[dict[str, object]] = []

    def create_structured_completion(self, messages, *, response_model):
        self.calls.append({"messages": messages, "response_model": response_model})
        return self.payload


class _RecordingToolExecutor:
    def __init__(self) -> None:
        self._delegate = RegistryAgentToolExecutor(
            registry={
                ToolName.OPEN_NOTES: execute_open_notes,
                ToolName.VIDEO_SEEK: execute_video_seek,
            }
        )
        self.executed_calls: list[object] = []

    def execute_call(self, call, context):
        self.executed_calls.append(call)
        return self._delegate.execute_call(call, context)


class _StaticContextLoader:
    def __init__(self, context: AgentContext) -> None:
        self._context = context

    def load(self, session_id: str) -> AgentContext:
        del session_id
        return self._context


@dataclass
class _InMemorySessionStore:
    appended: list[dict[str, object]] = field(default_factory=list)

    def get_snapshot(self, session_id: str):
        del session_id
        return None

    def append_turn(self, **kwargs):
        self.appended.append(kwargs)

    def clear_snapshot(self, session_id: str):
        del session_id


class _FakeStreamGateway:
    def __init__(self, deltas: list[str]) -> None:
        self._deltas = deltas
        self.stream_calls: list[list[object]] = []

    def create_text_completion_stream_with_metadata(self, messages):
        self.stream_calls.append(list(messages))
        for index, delta in enumerate(self._deltas):
            usage = {"prompt_tokens": 10, "completion_tokens": 5, "total_tokens": 15} if index == len(self._deltas) - 1 else None
            yield ChatCompletionStreamChunk(delta=delta, usage=usage)


def _video_input(
    user_message: str,
    *,
    memory_messages: list[dict[str, object]] | None = None,
) -> dict[str, object]:
    return {
        "session_id": "video|series-1|video-1",
        "scope_type": "video",
        "series_id": "series-1",
        "video_id": "video-1",
        "user_message": user_message,
        "memory_messages": memory_messages or [],
    }


# ---------------------------------------------------------------------------
# 1. Intent classifier unit tests: pure Q&A vs action intents vs short follow-ups
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    "user_message",
    [
        "",
        "   ",
        "LLMOps 是啥",
        "给我总结一下这个视频的核心结论",
        "这个视频主要讲了什么？",
        "解释一下什么是注意力机制",
        "对比一下 RAG 和微调的优缺点",
        "把核心观点翻译成英文",
        "举个具体的例子说明一下",
        "帮我梳理一下整期视频的逻辑结构",
        "注意力机制里的位置编码有什么作用？",
        "这个算法的时间复杂度是多少？",
        "用 3 分钟概括一下作者的核心思路",
        "视频播放器的解码流程是什么原理？",
        "Summarize the main takeaways of this video.",
        "Explain how transformer self-attention works.",
        "Compare LoRA and full fine-tuning mentioned by the speaker.",
        "Translate the final conclusion into English.",
        "Give me a concrete example of this architecture.",
        "Explain what a skip connection does in ResNet.",
        "What role does layer normalization play in training stability?",
        "What time complexity does self-attention have?",
    ],
)
def test_should_plan_video_actions_skips_pure_qa(user_message: str) -> None:
    assert should_plan_video_actions(user_message) is False


@pytest.mark.parametrize(
    "user_message",
    [
        # Chinese video_seek intents
        "跳到 RAG 那段",
        "帮我跳转到讲注意力机制的地方",
        "定位到 03:20",
        "定位一下讲评测方法的地方",
        "视频哪里讲了微调？",
        "哪里提到了多智能体？",
        "第几分钟开始讲架构设计？",
        "几分几秒提到这个公式？",
        "某个知识点在视频里的什么时间出现？",
        "播一下讲结论的那段",
        "从第 5 分钟开始播放",
        "3分20秒在讲什么？",
        "04:15 处作者说了啥？",
        "快进到总结部分",
        "倒回刚才那里再看一下",
        "切到第三章那段",
        "帮我找一下演示在视频什么位置",
        # English video_seek intents
        "Jump to the part about attention",
        "Seek to 04:15",
        "Take me to where he explains embeddings",
        "Play from 2:30",
        "Play the clip about evaluation",
        "Where in the video does it talk about RAG?",
        "When does the speaker mention LoRA?",
        "At what timestamp is quantization discussed?",
        "Which minute covers deployment?",
        "Locate the benchmark comparison",
        "Skip ahead to the conclusion",
        "Rewind to the previous example",
        "Go back to the start",
        "Where is RAG mentioned in this video?",
        "What time does he talk about evaluation?",
        "video_seek 120",
        # Chinese open_notes intents
        "打开笔记",
        "帮我打开笔记面板",
        "查看我的笔记",
        "切换到笔记页",
        "帮我记一下这个视频的重点",
        "把这几点记录下来",
        "帮我记录一下核心结论",
        # English open_notes intents
        "Open notes",
        "Show my notes",
        "Switch to the notes tab",
        "I want to take notes on this video",
        "Let me jot this down",
        "Save this to my notes",
        "open_notes",
        # Mixed Q&A + action intents (must conservatively enter planner)
        "帮我总结一下 RAG 并且打开笔记",
        "解释一下这个公式，顺便跳到 05:30",
        "Summarize this section and jump to the demo",
    ],
)
def test_should_plan_video_actions_detects_explicit_action_intents(user_message: str) -> None:
    assert should_plan_video_actions(user_message) is True


@pytest.mark.parametrize(
    "followup",
    [
        "下一段呢",
        "继续",
        "好的",
        "第二个呢",
        "那个呢",
        "打开吧",
        "切过去",
        "换一个",
        "next one",
        "do it",
        "yes",
        "that one",
    ],
)
def test_should_plan_video_actions_conservatively_allows_short_context_followups(followup: str) -> None:
    memory = [
        {"role": "user", "content": "这个视频讲了哪几个重点？"},
        {"role": "assistant", "content": "主要讲了三个重点，需要我帮你定位或打开笔记吗？"},
    ]
    assert should_plan_video_actions(followup, memory_messages=memory) is True


def test_should_plan_video_actions_allows_short_followup_after_recent_action_memory() -> None:
    action_memory = [
        {"role": "user", "content": "跳到讲 RAG 的地方"},
        {"role": "assistant", "content": "已为你定位到 03:20 的片段。"},
    ]
    assert should_plan_video_actions("换成讲 Agent 协作的部分", memory_messages=action_memory) is True
    assert should_plan_video_actions("再看后面讲部署的", memory_messages=action_memory) is True
    # Longer pure Q&A still takes the fast path even after a prior action turn.
    assert (
        should_plan_video_actions(
            "帮我详细对比一下视频里提到的三种检索方案在延迟和召回率上的核心区别",
            memory_messages=action_memory,
        )
        is False
    )


@pytest.mark.parametrize(
    "qa_followup",
    [
        "为什么？",
        "举个例子",
        "展开说说",
        "总结一下",
        "翻译成英文",
        "Explain more",
        "Why?",
        "Summarize it",
    ],
)
def test_should_plan_video_actions_keeps_clear_qa_followups_on_fast_path(qa_followup: str) -> None:
    memory = [
        {"role": "user", "content": "解释一下 RAG 的原理"},
        {"role": "assistant", "content": "RAG 先检索相关片段，再让模型生成回答。"},
    ]
    assert should_plan_video_actions(qa_followup, memory_messages=memory) is False


# ---------------------------------------------------------------------------
# 2. Compiled build_agent_graph(...) end-to-end fast-path behavior tests
# ---------------------------------------------------------------------------


def test_compiled_graph_pure_qa_fast_path_makes_zero_planner_gateway_calls() -> None:
    planner_gateway = _RecordingPlannerGateway(
        VideoActionPlannerPayload(tool_calls=[], action_summary="should not be called")
    )
    tool_executor = _RecordingToolExecutor()
    answer_program = _RecordingAnswerProgram("核心结论：RAG 通过检索降低幻觉。")

    graph = build_agent_graph(
        retrieval_service=_ExplodingRetriever(),
        answer_program=answer_program,
        workspace=_FakeVideoWorkspace(),
        video_action_planner=VideoActionPlanner(gateway=planner_gateway),
        tool_executor=tool_executor,
        context_window_tokens=10_000,
        reserved_output_tokens=100,
    )

    result = graph.invoke(_video_input("给我总结一下这个视频的核心结论"))

    assert len(planner_gateway.calls) == 0
    assert len(tool_executor.executed_calls) == 0
    assert result["answer"] == "核心结论：RAG 通过检索降低幻觉。"
    assert result["assistant_message"] == "核心结论：RAG 通过检索降低幻觉。"
    assert len(answer_program.run_calls) == 1
    assert answer_program.run_calls[0]["meta_state"] == {
        "tool_results": [],
        "action_summary": "",
        "web_search_used": False,
    }
    assert [item["source_type"] for item in result["evidence_items"]] == [
        "summary_global",
        "transcript_full",
    ]


def test_compiled_graph_video_seek_intent_executes_planner_and_tool_executor() -> None:
    planner_gateway = _RecordingPlannerGateway(
        VideoActionPlannerPayload(
            tool_calls=[
                PlannedVideoToolCall(
                    tool_name="video_seek",
                    seek_seconds=12.0,
                    match_end_seconds=28.0,
                    matched_text="本段重点介绍 RAG 检索增强生成与注意力机制。",
                    query="RAG",
                )
            ],
            action_summary="已定位到 RAG 讲解片段",
        )
    )
    tool_executor = _RecordingToolExecutor()
    answer_program = _RecordingAnswerProgram("已帮你跳转到 00:12 的 RAG 片段。")

    graph = build_agent_graph(
        retrieval_service=_ExplodingRetriever(),
        answer_program=answer_program,
        workspace=_FakeVideoWorkspace(),
        video_action_planner=VideoActionPlanner(gateway=planner_gateway),
        tool_executor=tool_executor,
        context_window_tokens=10_000,
        reserved_output_tokens=100,
    )

    result = graph.invoke(_video_input("跳到讲 RAG 的那一段"))

    assert len(planner_gateway.calls) == 1
    assert len(tool_executor.executed_calls) == 1
    assert result["tool_results"][0]["tool_name"] == "video_seek"
    assert result["tool_results"][0]["payload"]["seek_seconds"] == 12.0
    assert result["action_summary"] == "已定位到 RAG 讲解片段"
    assert answer_program.run_calls[0]["meta_state"]["tool_results"] == result["tool_results"]
    assert answer_program.run_calls[0]["meta_state"]["action_summary"] == "已定位到 RAG 讲解片段"
    assert result["assistant_message"] == "已帮你跳转到 00:12 的 RAG 片段。"


def test_compiled_graph_open_notes_intent_executes_planner_and_tool_executor() -> None:
    planner_gateway = _RecordingPlannerGateway(
        VideoActionPlannerPayload(
            tool_calls=[PlannedVideoToolCall(tool_name="open_notes")],
            action_summary="已打开笔记工具页",
        )
    )
    tool_executor = _RecordingToolExecutor()
    answer_program = _RecordingAnswerProgram("已为你打开笔记面板。")

    graph = build_agent_graph(
        retrieval_service=_ExplodingRetriever(),
        answer_program=answer_program,
        workspace=_FakeVideoWorkspace(),
        video_action_planner=VideoActionPlanner(gateway=planner_gateway),
        tool_executor=tool_executor,
        context_window_tokens=10_000,
        reserved_output_tokens=100,
    )

    result = graph.invoke(_video_input("帮我打开笔记"))

    assert len(planner_gateway.calls) == 1
    assert len(tool_executor.executed_calls) == 1
    assert result["tool_results"] == [
        {"tool_name": "open_notes", "status": "ok", "payload": {"action": "open_notes"}}
    ]
    assert result["assistant_message"] == "已为你打开笔记面板。"


def test_compiled_graph_fast_path_disabled_restores_always_plan_behavior() -> None:
    planner_gateway = _RecordingPlannerGateway(
        VideoActionPlannerPayload(tool_calls=[], action_summary="")
    )
    tool_executor = _RecordingToolExecutor()
    answer_program = _RecordingAnswerProgram("核心结论回答。")

    graph = build_agent_graph(
        retrieval_service=_ExplodingRetriever(),
        answer_program=answer_program,
        workspace=_FakeVideoWorkspace(),
        video_action_planner=VideoActionPlanner(gateway=planner_gateway),
        tool_executor=tool_executor,
        context_window_tokens=10_000,
        reserved_output_tokens=100,
        enable_video_action_fast_path=False,
    )

    result = graph.invoke(_video_input("给我总结一下这个视频的核心结论"))

    assert len(planner_gateway.calls) == 1
    assert len(tool_executor.executed_calls) == 0
    assert result["tool_calls"] == []
    assert result["tool_results"] == []
    assert result["action_summary"] == ""
    assert result["assistant_message"] == "核心结论回答。"


def test_compiled_graph_stream_orchestrator_compatible_on_fast_path() -> None:
    planner_gateway = _RecordingPlannerGateway(
        VideoActionPlannerPayload(tool_calls=[], action_summary="")
    )
    tool_executor = _RecordingToolExecutor()
    answer_program = _RecordingAnswerProgram()
    stream_gateway = _FakeStreamGateway(["核心结论如下：", "RAG 可以降低幻觉。[1]"])
    session_store = _InMemorySessionStore()

    graph = build_agent_graph(
        retrieval_service=_ExplodingRetriever(),
        answer_program=answer_program,
        workspace=_FakeVideoWorkspace(),
        video_action_planner=VideoActionPlanner(gateway=planner_gateway),
        tool_executor=tool_executor,
        context_window_tokens=10_000,
        reserved_output_tokens=100,
    )
    service = AgentGraphService(
        context_loader=_StaticContextLoader(
            AgentContext(
                session_id="video|series-1|video-1",
                scope_type="video",
                series_id="series-1",
                video_id="video-1",
            )
        ),
        graph=graph,
        session_store=session_store,
        answer_stream_gateway=stream_gateway,
    )

    events = list(
        service.stream_with_context(
            session_id="video|series-1|video-1",
            user_message="解释一下什么是 RAG",
        )
    )

    assert len(planner_gateway.calls) == 0
    assert len(tool_executor.executed_calls) == 0
    stage_nodes = [
        event.payload["node_id"]
        for event in events
        if event.type == "stage_started"
    ]
    assert "plan_and_execute_video_actions" not in stage_nodes
    assert "answer" in stage_nodes
    assert "finalize" in stage_nodes
    assert not any(event.type in {"tool_completed", "tool_chain_completed"} for event in events)
    completed = next(event for event in events if event.type == "answer_completed")
    assert completed.payload["message"] == "核心结论如下：RAG 可以降低幻觉。[1]"
    assert len(completed.payload["citations"]) == 1
    assert completed.payload["citations"][0]["id"] == "1"
    assert len(session_store.appended) == 1
    assert session_store.appended[0]["messages"][-1].content == "核心结论如下：RAG 可以降低幻觉。[1]"


def test_compiled_graph_short_context_followup_conservatively_invokes_planner() -> None:
    planner_gateway = _RecordingPlannerGateway(
        VideoActionPlannerPayload(
            tool_calls=[
                PlannedVideoToolCall(
                    tool_name="video_seek",
                    seek_seconds=20.0,
                    matched_text="下一段内容",
                )
            ],
            action_summary="已跳转到下一段",
        )
    )
    tool_executor = _RecordingToolExecutor()
    answer_program = _RecordingAnswerProgram("已为你切到下一段。")

    graph = build_agent_graph(
        retrieval_service=_ExplodingRetriever(),
        answer_program=answer_program,
        workspace=_FakeVideoWorkspace(),
        video_action_planner=VideoActionPlanner(gateway=planner_gateway),
        tool_executor=tool_executor,
        context_window_tokens=10_000,
        reserved_output_tokens=100,
    )

    memory = [
        {"role": "user", "content": "跳到讲 RAG 的地方"},
        {"role": "assistant", "content": "已为你定位到 00:12。"},
    ]

    result_followup = graph.invoke(_video_input("下一段呢", memory_messages=memory))
    assert len(planner_gateway.calls) == 1
    assert result_followup["tool_results"][0]["tool_name"] == "video_seek"

    result_pure_qa = graph.invoke(_video_input("举个例子", memory_messages=memory))
    assert len(planner_gateway.calls) == 1
    assert result_pure_qa["assistant_message"] == "已为你切到下一段。"


def test_execute_open_notes_returns_open_notes_action_payload() -> None:
    from backend.agent.memory.context import AgentContext
    from backend.agent.schemas.tool_calls import OpenNotesCall, ToolName
    from backend.video_summary.tools.notes import execute_open_notes

    result = execute_open_notes(
        OpenNotesCall(),
        AgentContext(
            session_id="video|series-1|video-1",
            scope_type="video",
            series_id="series-1",
            video_id="video-1",
        ),
    )

    assert result.tool_name == ToolName.OPEN_NOTES
    assert result.status == "ok"
    assert result.payload == {"action": "open_notes"}

