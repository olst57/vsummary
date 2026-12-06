"""Stdin-EOF shutdown watcher for the zero-console desktop shell.

The Go desktop shell keeps the child's stdin pipe open while the backend
runs and writes ``shutdown\n`` (or just closes the pipe) when it wants the
backend to stop.  This module turns that into ``uvicorn.Server.should_exit``.

Pure standard library so it imports on a bare Python 3.14 without uvicorn,
sqlalchemy or any project dependency.
"""

from __future__ import annotations

import os
import sys
import threading
from typing import IO, Any, Mapping, Optional

#: Environment variable the desktop shell sets to enable the watcher.
ENV_FLAG = "VSUMMARY_SHUTDOWN_ON_STDIN_EOF"

#: Line the shell writes to ask for a graceful shutdown.
SHUTDOWN_LINE = "shutdown"


def _should_exit_on(line: str) -> bool:
    """Return True when a line read from stdin asks for shutdown.

    An empty string means EOF: the shell closed the pipe, so shut down.
    """
    if line == "":
        return True
    return line.strip() == SHUTDOWN_LINE


def _watch(server: Any, stream: IO[str]) -> None:
    while True:
        try:
            line = stream.readline()
        except (OSError, ValueError):
            # Raised while the interpreter tears down: nothing to do.
            return
        if _should_exit_on(line):
            try:
                server.should_exit = True
            except (AttributeError, OSError, ValueError):
                pass
            return


def install_stdin_shutdown_watcher(
    server: Any,
    *,
    stream: Optional[IO[str]] = None,
    env: Optional[Mapping[str, str]] = None,
) -> Optional[threading.Thread]:
    """Start the watcher thread when the shell asked for it.

    Returns the daemon thread, or ``None`` when ``VSUMMARY_SHUTDOWN_ON_STDIN_EOF``
    is not exactly ``"1"`` (default behaviour is therefore unchanged).
    """
    if env is None:
        env = os.environ
    if env.get(ENV_FLAG) != "1":
        return None
    if stream is None:
        stream = sys.stdin
    if stream is None:  # pythonw / detached: no stdin to watch
        return None
    thread = threading.Thread(
        target=_watch,
        args=(server, stream),
        name="vsummary-stdin-shutdown",
        daemon=True,
    )
    thread.start()
    return thread
