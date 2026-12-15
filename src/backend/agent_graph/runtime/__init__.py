from __future__ import annotations

from typing import TYPE_CHECKING

if TYPE_CHECKING:
    from backend.agent_graph.runtime.graph import build_agent_graph
    from backend.agent_graph.runtime.service import AgentGraphService
    from backend.agent_graph.runtime.state import AgentGraphState

__all__ = [
    "AgentGraphService",
    "AgentGraphState",
    "build_agent_graph",
]

_LAZY_EXPORTS: dict[str, tuple[str, str]] = {
    "build_agent_graph": ("backend.agent_graph.runtime.graph", "build_agent_graph"),
    "AgentGraphService": ("backend.agent_graph.runtime.service", "AgentGraphService"),
    "AgentGraphState": ("backend.agent_graph.runtime.state", "AgentGraphState"),
}


def __getattr__(name: str):
    target = _LAZY_EXPORTS.get(name)
    if target is None:
        raise AttributeError(f"module {__name__!r} has no attribute {name!r}")
    from importlib import import_module

    module_name, attr_name = target
    value = getattr(import_module(module_name), attr_name)
    globals()[name] = value
    return value


def __dir__() -> list[str]:
    return sorted(set(globals()) | set(__all__))
