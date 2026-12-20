"""Agent 单次会话的上下文快照。

`AgentContext` 与 `ToolAvailability` 定义于 `backend.core.agent_session`，
此处保留兼容重导出。
"""

from __future__ import annotations

from backend.core.agent_session import AgentContext, ToolAvailability

__all__ = ["AgentContext", "ToolAvailability"]
