"""Minimal stand-in backend for the Job Object test.

It serves GET /api/health, ignores the supervisor's extra arguments, and
spawns a child and grandchild so that killing the POC can be checked for
orphan reaping. Standard library only.

Shutdown protocol (mirrors src/backend/local/http/server.py):

* VSUMMARY_SHUTDOWN_ON_STDIN_EOF=1: watch stdin; a "shutdown" line or EOF
  prints ``fake_backend graceful_shutdown_start``, stops the child tree,
  closes the HTTP server, prints ``fake_backend graceful_shutdown_done`` and
  exits 0 within two seconds.
* FAKE_BACKEND_IGNORE_SHUTDOWN=1: ignore stdin completely (no watcher, no
  exit) so the Go supervisor's grace timeout and Job Object tree kill can be
  exercised.
* Neither set: the original behaviour, keep serving until interrupted.

The grandchild PID is handed back through a pidfile created by this process
(under TMP/TEMP, which the supervisor points at <DataRoot>\temp) and passed to
the child in argv, so the shutdown path can reap the tree even when taskkill
is unavailable or refused on a restricted desktop.
"""

import argparse
import ctypes
import http.server
import os
import signal
import subprocess
import sys
import tempfile
import threading
import time

CREATE_NO_WINDOW = 0x08000000
PROCESS_TERMINATE = 0x0001
SYNCHRONIZE = 0x00100000
WAIT_OBJECT_0 = 0
ERROR_INVALID_PARAMETER = 87
ERROR_NOT_FOUND = 1168
STOP_BUDGET_SECONDS = 2.0


def create_pidfile():
    """Create the empty pidfile the child fills with the grandchild PID.

    TMP/TEMP point at <DataRoot>\temp when launched by the supervisor; create
    that directory instead of letting tempfile silently fall back to the
    system temp dir.
    """
    tmpdir = os.environ.get("TMP") or os.environ.get("TEMP") or tempfile.gettempdir()
    try:
        os.makedirs(tmpdir, exist_ok=True)
    except OSError:
        tmpdir = tempfile.gettempdir()
    fd, path = tempfile.mkstemp(
        prefix="vsummary-fake-backend-grandchild-", suffix=".pid", dir=tmpdir
    )
    os.close(fd)
    return path


def remove_pidfile(path):
    if not path:
        return
    try:
        os.unlink(path)
    except OSError:
        pass


def read_grandchild_pid(path, deadline):
    """Return the PID the child wrote, waiting briefly for the write."""
    if not path:
        return None
    while True:
        try:
            with open(path, "r", encoding="ascii") as pidfile:
                text = pidfile.read().strip()
            if text:
                return int(text)
        except (OSError, ValueError):
            pass
        if time.monotonic() >= deadline:
            return None
        time.sleep(0.05)


def terminate_pids(pids):
    """Terminate PIDs with Win32 TerminateProcess (os.kill elsewhere).

    This is the fallback for taskkill being missing, refused or failing on a
    restricted desktop: it needs no console and no user32.dll. Errors for
    processes that are already gone are ignored.
    """
    failures = []
    if os.name == "nt":
        kernel32 = ctypes.windll.kernel32
        kernel32.OpenProcess.restype = ctypes.c_void_p
        kernel32.OpenProcess.argtypes = (
            ctypes.c_uint32,
            ctypes.c_int,
            ctypes.c_uint32,
        )
        kernel32.TerminateProcess.restype = ctypes.c_int
        kernel32.TerminateProcess.argtypes = (ctypes.c_void_p, ctypes.c_uint)
        kernel32.CloseHandle.restype = ctypes.c_int
        kernel32.CloseHandle.argtypes = (ctypes.c_void_p,)
        kernel32.WaitForSingleObject.restype = ctypes.c_uint32
        kernel32.WaitForSingleObject.argtypes = (ctypes.c_void_p, ctypes.c_uint32)
        kernel32.GetLastError.restype = ctypes.c_uint32
        for pid in pids:
            handle = kernel32.OpenProcess(PROCESS_TERMINATE | SYNCHRONIZE, False, pid)
            if not handle:
                code = kernel32.GetLastError()
                if code not in (ERROR_INVALID_PARAMETER, ERROR_NOT_FOUND):
                    failures.append(f"pid {pid}: OpenProcess error {code}")
                continue
            try:
                # taskkill may have just terminated it; terminating an exiting
                # process fails with ERROR_ACCESS_DENIED, which is not a fault.
                if kernel32.WaitForSingleObject(handle, 100) == WAIT_OBJECT_0:
                    continue
                if not kernel32.TerminateProcess(handle, 1):
                    failures.append(
                        f"pid {pid}: TerminateProcess error {kernel32.GetLastError()}"
                    )
            finally:
                kernel32.CloseHandle(handle)
    else:
        for pid in pids:
            try:
                os.kill(pid, signal.SIGKILL)
            except ProcessLookupError:
                pass
            except Exception as exc:
                failures.append(f"pid {pid}: {exc}")
    return failures


class Handler(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        if self.path.split("?", 1)[0] == "/api/health":
            body = b'{"status":"ok"}'
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return
        self.send_error(404)

    def log_message(self, fmt, *args):
        print("fake_backend:", fmt % args, flush=True)


def stop_process_tree(proc, pidfile=None):
    """Kill proc and every descendant, then reap proc within ~2 seconds.

    taskkill /T is tried first, but its exit code is checked: on a restricted
    desktop it can fail while the grandchild keeps running and holds an
    inherited stdout handle. Whatever the outcome, the grandchild PID is read
    from the pidfile and both PIDs are terminated through the Win32 API.
    Cleanup failures only print one diagnostic line; they never delay the
    graceful exit beyond the budget.
    """
    if proc is None:
        remove_pidfile(pidfile)
        return
    deadline = time.monotonic() + STOP_BUDGET_SECONDS
    try:
        if os.name == "nt":
            try:
                result = subprocess.run(
                    ["taskkill", "/F", "/T", "/PID", str(proc.pid)],
                    stdout=subprocess.DEVNULL,
                    stderr=subprocess.DEVNULL,
                    creationflags=CREATE_NO_WINDOW,
                    timeout=max(0.2, min(1.0, deadline - time.monotonic())),
                )
                if result.returncode != 0:
                    print(
                        f"fake_backend taskkill exit={result.returncode};"
                        " terminating through Win32 fallback",
                        flush=True,
                    )
            except Exception as exc:  # e.g. taskkill unavailable or timed out
                print(
                    f"fake_backend taskkill failed: {exc};"
                    " terminating through Win32 fallback",
                    flush=True,
                )

        pids = [proc.pid]
        grandchild = read_grandchild_pid(
            pidfile, min(deadline, time.monotonic() + 0.5)
        )
        if grandchild and grandchild not in pids:
            pids.append(grandchild)
        failures = terminate_pids(pids)
        if failures:
            print("fake_backend terminate fallback: " + "; ".join(failures), flush=True)

        try:
            proc.kill()
        except Exception:
            pass
        try:
            proc.wait(timeout=max(0.1, deadline - time.monotonic()))
        except Exception:
            pass
    finally:
        remove_pidfile(pidfile)


def watch_stdin(server, serving, child, pidfile):
    """Gracefully shut down on a "shutdown" line or stdin EOF."""
    # serve_forever must be running before BaseServer.shutdown() is safe.
    if not serving.wait(30):
        return
    try:
        while True:
            line = sys.stdin.readline()
            if line == "" or line.strip() == "shutdown":
                break
    except (OSError, ValueError):
        pass

    print("fake_backend graceful_shutdown_start", flush=True)
    stop_process_tree(child, pidfile)
    try:
        server.shutdown()
    except Exception as exc:
        print(f"fake_backend server.shutdown failed: {exc}", flush=True)
    try:
        server.server_close()
    except Exception as exc:
        print(f"fake_backend server.server_close failed: {exc}", flush=True)
    print("fake_backend graceful_shutdown_done", flush=True)
    os._exit(0)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=4173)
    args, _unknown = parser.parse_known_args()

    print(f"fake_backend LOCALAPPDATA={os.environ.get('LOCALAPPDATA', '')!r}", flush=True)

    pidfile = None
    try:
        pidfile = create_pidfile()
    except OSError as exc:
        print(f"fake_backend pidfile unavailable: {exc}", flush=True)
    try:
        serve(args, pidfile)
    finally:
        remove_pidfile(pidfile)


def serve(args, pidfile):
    child_code = (
        "import subprocess, sys, time\n"
        "g = subprocess.Popen([sys.executable, '-c', 'import time; time.sleep(600)'],\n"
        "                     stdin=subprocess.DEVNULL)\n"
        "print('fake_backend grandchild_pid=' + str(g.pid), flush=True)\n"
        "if sys.argv[1]:\n"
        "    with open(sys.argv[1], 'w') as fh:\n"
        "        fh.write(str(g.pid))\n"
        "time.sleep(600)\n"
    )
    # stdin must not stay on the shutdown control pipe: helper processes that
    # inherit it while the supervisor's watcher blocks on a read can stall
    # inside CreateProcess. stdout/stderr stay inherited so child_pid and
    # grandchild_pid still land in backend.log.
    child = subprocess.Popen(
        [sys.executable, "-c", child_code, pidfile or ""], stdin=subprocess.DEVNULL
    )
    print(f"fake_backend child_pid={child.pid}", flush=True)

    http.server.ThreadingHTTPServer.allow_reuse_address = True
    server = http.server.ThreadingHTTPServer((args.host, args.port), Handler)
    bound_port = server.server_address[1]
    print(f"fake_backend listening on http://{args.host}:{bound_port}", flush=True)

    serving = threading.Event()
    watcher = None
    if (
        os.environ.get("VSUMMARY_SHUTDOWN_ON_STDIN_EOF") == "1"
        and os.environ.get("FAKE_BACKEND_IGNORE_SHUTDOWN") != "1"
    ):
        watcher = threading.Thread(
            target=watch_stdin,
            args=(server, serving, child, pidfile),
            name="fake-backend-stdin",
            daemon=True,
        )
        watcher.start()

    try:
        serving.set()
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        # serve_forever() returning is what server.shutdown() waits for, but the
        # watcher is a daemon thread: without joining it the interpreter could
        # exit before it prints "graceful_shutdown_done" (observed race).
        if watcher is not None:
            watcher.join(timeout=5)
        server.server_close()


if __name__ == "__main__":
    main()
