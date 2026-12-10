"""In-process workspace event bus for SSE wakeups across desktop and extension clients."""

from __future__ import annotations

import asyncio
from collections.abc import Iterator
from contextlib import contextmanager
import threading


class WorkspaceChangeNotifier:
    """Thread-safe pub/sub wakeup hub keyed by workspace_id."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._subscribers: dict[str, set[tuple[asyncio.AbstractEventLoop, asyncio.Event]]] = {}
        self._shutting_down = False

    @property
    def is_shutting_down(self) -> bool:
        with self._lock:
            return self._shutting_down

    def reset_shutdown(self) -> None:
        """Clear shutdown state when a server lifecycle starts."""
        with self._lock:
            self._shutting_down = False

    def begin_shutdown(self) -> None:
        """Mark the process as shutting down and immediately wake all SSE streams."""
        with self._lock:
            self._shutting_down = True
            targets = [entry for bucket in self._subscribers.values() for entry in bucket]
        for loop, event in targets:
            if not loop.is_closed():
                try:
                    loop.call_soon_threadsafe(event.set)
                except RuntimeError:
                    pass

    def notify(self, workspace_id: str | None) -> None:
        """Wake any active SSE streams watching ``workspace_id``."""
        if not workspace_id:
            return
        with self._lock:
            targets = list(self._subscribers.get(workspace_id, ()))
        for loop, event in targets:
            if not loop.is_closed():
                try:
                    loop.call_soon_threadsafe(event.set)
                except RuntimeError:
                    pass

    @contextmanager
    def subscribe(self, workspace_id: str) -> Iterator[asyncio.Event]:
        """Yield an ``asyncio.Event`` bound to the caller's running event loop."""
        loop = asyncio.get_running_loop()
        event = asyncio.Event()
        entry = (loop, event)
        with self._lock:
            self._subscribers.setdefault(workspace_id, set()).add(entry)
        try:
            yield event
        finally:
            with self._lock:
                bucket = self._subscribers.get(workspace_id)
                if bucket is not None:
                    bucket.discard(entry)
                    if not bucket:
                        self._subscribers.pop(workspace_id, None)


WORKSPACE_EVENTS = WorkspaceChangeNotifier()
