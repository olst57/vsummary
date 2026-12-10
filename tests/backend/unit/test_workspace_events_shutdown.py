"""Tests that /api/workspace/events SSE streams exit cleanly on server shutdown or client disconnect."""

from __future__ import annotations

import asyncio
from types import SimpleNamespace

from backend.api.routes.jobs import stream_workspace_events
from backend.core.workspace_events import WORKSPACE_EVENTS, WorkspaceChangeNotifier
from backend.local.http.server import GRACEFUL_SHUTDOWN_TIMEOUT_SECONDS


class _FakeJobRepo:
    def workspace_watch_snapshot(self, *, workspace_id: str, actor_id: str) -> dict[str, object]:
        return {"library_version": 1, "jobs_version": 1, "active_jobs": []}


def test_workspace_events_begin_shutdown_wakes_all_subscribers_immediately() -> None:
    notifier = WorkspaceChangeNotifier()

    async def _run() -> bool:
        with notifier.subscribe("ws-a") as ev_a, notifier.subscribe("ws-b") as ev_b:
            assert notifier.is_shutting_down is False
            notifier.begin_shutdown()
            await asyncio.wait_for(ev_a.wait(), timeout=1.0)
            await asyncio.wait_for(ev_b.wait(), timeout=1.0)
            return notifier.is_shutting_down

    assert asyncio.run(_run()) is True
    notifier.reset_shutdown()
    assert notifier.is_shutting_down is False


def test_sse_stream_exits_promptly_on_workspace_shutdown() -> None:
    class FakeRequest:
        async def is_disconnected(self) -> bool:
            return False

    async def _consume() -> list[str]:
        WORKSPACE_EVENTS.reset_shutdown()
        response = await stream_workspace_events(
            request=FakeRequest(),
            job_repository=_FakeJobRepo(),
            context=SimpleNamespace(workspace_id="ws-1", actor_id="local"),
        )
        chunks: list[str] = []

        async def _trigger_shutdown() -> None:
            await asyncio.sleep(0.05)
            WORKSPACE_EVENTS.begin_shutdown()

        trigger = asyncio.create_task(_trigger_shutdown())
        try:
            async for chunk in response.body_iterator:
                chunks.append(chunk if isinstance(chunk, str) else chunk.decode("utf-8"))
        finally:
            await trigger
            WORKSPACE_EVENTS.reset_shutdown()
        return chunks

    chunks = asyncio.run(asyncio.wait_for(_consume(), timeout=1.5))
    assert len(chunks) == 1
    assert "event: workspace" in chunks[0]


def test_sse_stream_exits_promptly_on_client_disconnect() -> None:
    class DisconnectingRequest:
        def __init__(self) -> None:
            self.calls = 0

        async def is_disconnected(self) -> bool:
            self.calls += 1
            return self.calls > 2

    async def _consume() -> list[str]:
        WORKSPACE_EVENTS.reset_shutdown()
        response = await stream_workspace_events(
            request=DisconnectingRequest(),
            job_repository=_FakeJobRepo(),
            context=SimpleNamespace(workspace_id="ws-1", actor_id="local"),
        )
        chunks: list[str] = []
        async for chunk in response.body_iterator:
            chunks.append(chunk if isinstance(chunk, str) else chunk.decode("utf-8"))
        return chunks

    chunks = asyncio.run(asyncio.wait_for(_consume(), timeout=2.0))
    assert len(chunks) == 1
    assert "event: workspace" in chunks[0]


def test_local_server_graceful_shutdown_timeout_fits_inside_desktop_grace() -> None:
    assert 1 <= GRACEFUL_SHUTDOWN_TIMEOUT_SECONDS <= 5
