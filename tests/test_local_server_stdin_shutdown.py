"""Unit tests for the desktop shell's stdin-EOF shutdown watcher.

Deliberately dependency-free: a fake server object plus ``io.StringIO``
stands in for ``uvicorn.Server`` and real stdin, so these run on a bare
Python 3.14 without uvicorn, sqlalchemy or the rest of the stack.
"""

from __future__ import annotations

import io
import os
from pathlib import Path
import subprocess
import sys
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

    def test_child_python_does_not_deadlock_when_parent_reads_stdin_pipe(self) -> None:
        """Detaching fd 0 prevents Windows child Py_Initialize deadlock on StdinPipe."""
        src_root = str(Path(__file__).resolve().parents[1] / "src")
        helper = (
            "import subprocess, sys, time\n"
            "from backend.local.http.stdin_shutdown import ENV_FLAG, install_stdin_shutdown_watcher\n"
            "class S:\n"
            "    should_exit = False\n"
            "s = S()\n"
            "t = install_stdin_shutdown_watcher(s, env={ENV_FLAG: '1'})\n"
            "assert t is not None\n"
            "time.sleep(0.1)\n"
            "child = subprocess.Popen([sys.executable, '-c', 'print(\"ok\")'], "
            "stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)\n"
            "out, _ = child.communicate(timeout=4)\n"
            "print(out.strip(), flush=True)\n"
            "t.join(timeout=4)\n"
            "print('exit=' + str(s.should_exit), flush=True)\n"
        )
        env = dict(os.environ)
        existing_pythonpath = env.get("PYTHONPATH", "")
        env["PYTHONPATH"] = f"{src_root}{os.pathsep}{existing_pythonpath}" if existing_pythonpath else src_root
        proc = subprocess.Popen(
            [sys.executable, "-c", helper],
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            text=True,
            env=env,
        )
        try:
            assert proc.stdout is not None
            first_line = proc.stdout.readline().strip()
            self.assertEqual(first_line, "ok")
            assert proc.stdin is not None
            proc.stdin.write("shutdown\n")
            proc.stdin.flush()
            proc.stdin.close()
            remaining, _ = proc.communicate(timeout=5)
            self.assertEqual(proc.returncode, 0)
            self.assertIn("exit=True", remaining)
        finally:
            if proc.poll() is None:
                proc.kill()
                proc.wait()
            if proc.stdin is not None:
                proc.stdin.close()
            if proc.stdout is not None:
                proc.stdout.close()

    def test_on_shutdown_callback_runs_before_should_exit(self) -> None:
        order: list[str] = []

        class RecordingServer:
            @property
            def should_exit(self) -> bool:
                return "should_exit" in order

            @should_exit.setter
            def should_exit(self, value: bool) -> None:
                if value:
                    order.append("should_exit")

        server = RecordingServer()
        stream = io.StringIO("shutdown\n")
        thread = install_stdin_shutdown_watcher(
            server,
            stream=stream,
            env={ENV_FLAG: "1"},
            on_shutdown=lambda: order.append("on_shutdown"),
        )
        assert thread is not None
        thread.join(timeout=5)
        self.assertEqual(order, ["on_shutdown", "should_exit"])


if __name__ == "__main__":
    unittest.main()
