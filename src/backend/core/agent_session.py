"""Core agent session and context snapshot models shared across layers.

Placed in ``backend.core`` so both ``backend.agent`` and persistence
adapters under ``backend.video_summary.infrastructure`` can share the
canonical Pydantic schemas without violating ``.importlinter`` boundaries.
"""

from __future__ import annotations

from datetime import datetime, timezone

from pydantic import BaseModel, Field

from backend.core.citations import CitationReference


class ToolAvailability(BaseModel):
    """Readiness state for a single workspace tool artifact."""

    available: bool = False
    generated: bool = False
    status: str = "idle"


class AgentContext(BaseModel):
    """Read-only snapshot of target workspace scope and tool readiness."""

    session_id: str
    workspace_title: str = "Video Include"
    scope_type: str = "series"
    series_id: str | None = None
    series_title: str | None = None
    video_id: str | None = None
    video_title: str | None = None
    overview: ToolAvailability = Field(default_factory=ToolAvailability)
    mindmap: ToolAvailability = Field(default_factory=ToolAvailability)
    knowledge_cards: ToolAvailability = Field(default_factory=ToolAvailability)
    notes: ToolAvailability = Field(default_factory=ToolAvailability)
    preview: ToolAvailability = Field(default_factory=ToolAvailability)
    chapter_titles: list[str] = Field(default_factory=list)


class AgentSessionMessageEntry(BaseModel):
    """A single persisted chat turn message entry."""

    role: str
    content: str
    created_at: str
    citations: list[CitationReference] = Field(default_factory=list)


class AgentSessionSnapshot(BaseModel):
    """Full recoverable snapshot of an agent conversation session."""

    session_id: str
    memory_key: str
    context: AgentContext
    messages: list[AgentSessionMessageEntry] = Field(default_factory=list)
    updated_at: str

    @property
    def message_count(self) -> int:
        return len(self.messages)


def utc_now_iso() -> str:
    """Return the current UTC timestamp as an ISO-8601 string."""
    return datetime.now(timezone.utc).isoformat()
