"""Unit tests for the desktop shell's stdin-EOF shutdown watcher.

Deliberately dependency-free: a fake server object plus ``io.StringIO``
stands in for ``uvicorn.Server`` and real stdin, so these run on a bare
Python 3.14 without uvicorn, sqlalchemy or the rest of the stack.
"""

from __future__ import annotations

import io
import threading
import unittest

from tests import _path_setup  # noqa: F401

from backend.local.http.stdin_shutdown import (
    ENV_FLAG,
    install_stdin_shutdown_watcher,
)


class FakeServer:
    """Stand-in for ``uvicorn.Server``: only ``should_exit`` is used."""

    def __init__(self) -> None:
        self.should_exit = False


class StdinShutdownWatcherTests(unittest.TestCase):
    def test_no_env_var_starts_no_thread(self) -> None:
        server = FakeServer()
        stream = io.StringIO("shutdown\n")

        thread = install_stdin_shutdown_watcher(server, stream=stream, env={})

        self.assertIsNone(thread)
        self.assertFalse(server.should_exit)
        # Nothing consumed stdin, so the line is still pending.
        self.assertEqual(stream.readline(), "shutdown\n")
        self.assertEqual(threading.active_count() > 0, True)

    def test_env_value_other_than_one_starts_no_thread(self) -> None:
        for value in ("0", "", "true", "yes", " 1"):
            with self.subTest(value=value):
                server = FakeServer()
                stream = io.StringIO("shutdown\n")

                thread = install_stdin_shutdown_watcher(
                    server, stream=stream, env={ENV_FLAG: value}
                )

                self.assertIsNone(thread)
                self.assertFalse(server.should_exit)

    def test_shutdown_line_sets_should_exit_and_thread_ends(self) -> None:
        server = FakeServer()
        stream = io.StringIO("shutdown\nnever read\n")

        thread = install_stdin_shutdown_watcher(
            server, stream=stream, env={ENV_FLAG: "1"}
        )

        self.assertIsNotNone(thread)
        assert thread is not None
        self.assertTrue(thread.daemon)
        thread.join(timeout=5)
        self.assertFalse(thread.is_alive(), "watcher thread should exit after shutdown")
        self.assertTrue(server.should_exit)
        # It stopped after the first line instead of draining the stream.
        self.assertEqual(stream.readline(), "never read\n")

    def test_shutdown_line_tolerates_whitespace(self) -> None:
        server = FakeServer()
        stream = io.StringIO("  shutdown  \n")

        thread = install_stdin_shutdown_watcher(
            server, stream=stream, env={ENV_FLAG: "1"}
        )

        assert thread is not None
        thread.join(timeout=5)
        self.assertFalse(thread.is_alive())
        self.assertTrue(server.should_exit)

    def test_eof_sets_should_exit_and_thread_ends(self) -> None:
        server = FakeServer()
        stream = io.StringIO("")  # readline() returns "" at once

        thread = install_stdin_shutdown_watcher(
            server, stream=stream, env={ENV_FLAG: "1"}
        )

        assert thread is not None
        thread.join(timeout=5)
        self.assertFalse(thread.is_alive(), "watcher thread should exit on EOF")
        self.assertTrue(server.should_exit)

    def test_unrelated_line_does_not_exit(self) -> None:
        server = FakeServer()
        stream = io.StringIO("ping\n")

        thread = install_stdin_shutdown_watcher(
            server, stream=stream, env={ENV_FLAG: "1"}
        )

        assert thread is not None
        # Stream is exhausted afterwards, so the loop reaches EOF and exits.
        thread.join(timeout=5)
        self.assertFalse(thread.is_alive())
        self.assertTrue(server.should_exit)

    def test_oserror_and_valueerror_are_swallowed(self) -> None:
        for error in (OSError("stdin closed"), ValueError("I/O operation on closed file")):
            with self.subTest(error=type(error).__name__):
                server = FakeServer()

                class ExplodingStream:
                    def readline(self) -> str:
                        raise error

                thread = install_stdin_shutdown_watcher(
                    server, stream=ExplodingStream(), env={ENV_FLAG: "1"}
                )

                assert thread is not None
                thread.join(timeout=5)
                self.assertFalse(thread.is_alive())
                self.assertFalse(server.should_exit)


if __name__ == "__main__":
    unittest.main()
