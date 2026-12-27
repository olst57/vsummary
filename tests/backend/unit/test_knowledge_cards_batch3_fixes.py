"""Regression tests for Knowledge Cards Batch 3 fixes (BUG-09 open_knowledge_cards parity)."""

from __future__ import annotations

from backend.agent.memory.context import AgentContext
from backend.agent.schemas.tool_calls import OpenKnowledgeCardsCall, ToolName
from backend.agent_graph.actions.action_dispatcher import _default_action_response
from backend.agent_graph.actions.video_action_planner import ALLOWED_VIDEO_ACTIONS
from backend.video_summary.tools.notes import execute_open_knowledge_cards


def test_bug09_open_knowledge_cards_matches_open_mindmap_parity_without_planner_allowlist() -> None:
    result = execute_open_knowledge_cards(
        OpenKnowledgeCardsCall(),
        AgentContext(session_id="video|s1|v1", scope_type="video", series_id="s1", video_id="v1"),
    )
    assert result.tool_name == ToolName.OPEN_KNOWLEDGE_CARDS
    assert result.status == "ok"
    assert result.payload == {"action": "open_knowledge_cards"}
    assert _default_action_response("open_knowledge_cards") == "我已经帮你打开知识卡片工具。"
    assert ToolName.OPEN_KNOWLEDGE_CARDS not in ALLOWED_VIDEO_ACTIONS
