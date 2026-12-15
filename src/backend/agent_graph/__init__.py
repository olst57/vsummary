from __future__ import annotations

from typing import TYPE_CHECKING

if TYPE_CHECKING:
    from backend.agent_graph.runtime.graph import build_agent_graph
    from backend.agent_graph.runtime.state import AgentGraphState

__all__ = [
    "AgentGraphState",
    "build_agent_graph",
]


def __getattr__(name: str):
    if name == "build_agent_graph":
        from backend.agent_graph.runtime.graph import build_agent_graph

        globals()[name] = build_agent_graph
        return build_agent_graph
    if name == "AgentGraphState":
        from backend.agent_graph.runtime.state import AgentGraphState

        globals()[name] = AgentGraphState
        return AgentGraphState
    raise AttributeError(f"module {__name__!r} has no attribute {name!r}")
