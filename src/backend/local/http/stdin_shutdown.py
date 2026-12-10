"""Stdin-EOF shutdown watcher for the zero-console desktop shell.

The Go desktop shell keeps the child's stdin pipe open while the backend
runs and writes ``shutdown\n`` (or just closes the pipe) when it wants the
backend to stop.  This module turns that into ``uvicorn.Server.should_exit``.

Pure standard library so it imports on a bare Python 3.14 without uvicorn,
sqlalchemy or any project dependency.
"""

from __future__ import annotations

import io
import os
import sys
import threading
from typing import IO, Any, Callable, Mapping, Optional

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


def _watch(server: Any, stream: IO[str], on_shutdown: Optional[Callable[[], None]] = None) -> None:
    while True:
        try:
            line = stream.readline()
        except (OSError, ValueError):
            # Raised while the interpreter tears down: nothing to do.
            return
        if _should_exit_on(line):
            if on_shutdown is not None:
                try:
                    on_shutdown()
                except Exception:
                    pass
            try:
                server.should_exit = True
            except (AttributeError, OSError, ValueError):
                pass
            return


def _detach_process_stdin(fallback: IO[str]) -> IO[str]:
    """Move the inherited stdin pipe off fd 0 so child processes inherit DEVNULL.

    On Windows, Go's ``StdinPipe`` creates a synchronous pipe handle. While
    ``_watch`` blocks in ``ReadFile`` on that handle, any child Python process
    that inherits fd 0 stalls inside ``Py_Initialize`` -> ``NtQueryInformationFile``.
    Duplicating fd 0 into a non-inheritable descriptor and redirecting fd 0 to
    ``os.devnull`` keeps the shutdown channel private to the watcher thread.
    """
    try:
        stdin_fd = fallback.fileno()
        dup_fd = os.dup(stdin_fd)
    except (AttributeError, OSError, ValueError, io.UnsupportedOperation):
        return fallback
    try:
        devnull_fd = os.open(os.devnull, os.O_RDONLY)
        try:
            os.dup2(devnull_fd, stdin_fd)
        finally:
            os.close(devnull_fd)
    except OSError:
        os.close(dup_fd)
        return fallback
    encoding = getattr(fallback, "encoding", None) or "utf-8"
    errors = getattr(fallback, "errors", None) or "replace"
    return os.fdopen(dup_fd, "r", encoding=encoding, errors=errors)


def install_stdin_shutdown_watcher(
    server: Any,
    *,
    stream: Optional[IO[str]] = None,
    env: Optional[Mapping[str, str]] = None,
    on_shutdown: Optional[Callable[[], None]] = None,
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
        if sys.stdin is None:  # pythonw / detached: no stdin to watch
            return None
        stream = _detach_process_stdin(sys.stdin)
    thread = threading.Thread(
        target=_watch,
        args=(server, stream, on_shutdown),
        name="vsummary-stdin-shutdown",
        daemon=True,
    )
    thread.start()
    return thread
