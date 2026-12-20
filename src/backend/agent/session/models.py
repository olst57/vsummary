"""Agent 会话持久化的数据模型。

权威定义已下沉至 `backend.core.agent_session`，此处保留兼容重导出。
"""

from __future__ import annotations

from backend.core.agent_session import (
    AgentSessionMessageEntry,
    AgentSessionSnapshot,
    utc_now_iso,
)

__all__ = ["AgentSessionMessageEntry", "AgentSessionSnapshot", "utc_now_iso"]
