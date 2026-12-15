from __future__ import annotations

from typing import TYPE_CHECKING

if TYPE_CHECKING:
    from backend.video_summary.infrastructure.rag.agent_memory.index_builder import AgentWorkspaceIndexBuilder
    from backend.video_summary.infrastructure.rag.agent_memory.pinpoint import BGEReranker, VideoGraphPinpointService
    from backend.video_summary.infrastructure.rag.agent_memory.retrieval import MetaStateReader, SeriesRetrievalService
    from backend.video_summary.infrastructure.rag.agent_memory.video_workflow import VideoWorkflowExtractor

__all__ = [
    "AgentWorkspaceIndexBuilder",
    "BGEReranker",
    "MetaStateReader",
    "SeriesRetrievalService",
    "VideoGraphPinpointService",
    "VideoWorkflowExtractor",
]

_LAZY_EXPORTS: dict[str, tuple[str, str]] = {
    "AgentWorkspaceIndexBuilder": ("backend.video_summary.infrastructure.rag.agent_memory.index_builder", "AgentWorkspaceIndexBuilder"),
    "BGEReranker": ("backend.video_summary.infrastructure.rag.agent_memory.pinpoint", "BGEReranker"),
    "VideoGraphPinpointService": ("backend.video_summary.infrastructure.rag.agent_memory.pinpoint", "VideoGraphPinpointService"),
    "MetaStateReader": ("backend.video_summary.infrastructure.rag.agent_memory.retrieval", "MetaStateReader"),
    "SeriesRetrievalService": ("backend.video_summary.infrastructure.rag.agent_memory.retrieval", "SeriesRetrievalService"),
    "VideoWorkflowExtractor": ("backend.video_summary.infrastructure.rag.agent_memory.video_workflow", "VideoWorkflowExtractor"),
}


def __getattr__(name: str):
    target = _LAZY_EXPORTS.get(name)
    if target is None:
        raise AttributeError(f"module {__name__!r} has no attribute {name!r}")
    module_name, attr_name = target
    from importlib import import_module

    value = getattr(import_module(module_name), attr_name)
    globals()[name] = value
    return value
