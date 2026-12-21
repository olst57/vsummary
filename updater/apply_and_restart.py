"""在应用进程退出后应用 Pack delta 并启动新版本。"""

from __future__ import annotations

import argparse
from collections.abc import Mapping
import ctypes
import os
from pathlib import Path
import subprocess
import time

if __package__:
    from .update import apply_prepared_update, run_update
else:
    from update import apply_prepared_update, run_update


#: Desktop-shell executable shipped at the pack root by the release pipeline
#: (mirrored by ``tools.release_packaging.DESKTOP_EXECUTABLE_NAME``).
DESKTOP_EXECUTABLE_NAME = "VSummary.exe"
#: Legacy troubleshooting fallback kept next to the shell executable.
PACK_START_SCRIPT_NAME = "start.bat"
#: Environment marker written by the desktop shell so the updater can restart
#: the shell instead of the browser entry point.
DESKTOP_EXE_ENV = "VSUMMARY_DESKTOP_EXE"

#: Windows keeps an image lock on a running ``.exe`` for a short while after
#: the process object is signalled; poll for at most this long before giving up.
FILE_LOCK_RELEASE_TIMEOUT_SECONDS = 2.0
FILE_LOCK_RELEASE_POLL_SECONDS = 0.1


def resolve_restart_target(
    root: Path,
    restart_exe: Path | None = None,
    env: Mapping[str, str] | None = None,
) -> tuple[str, Path]:
    """按冻结的四级优先级解析「更新完成后该启动什么」。

    1. 显式传入的 ``restart_exe``（存在且是文件）——来自
       ``--restart-exe``，即桌面模式；
    2. 环境变量 ``VSUMMARY_DESKTOP_EXE``（非空、存在且是文件）；
    3. ``<root>/VSummary.exe``（整合包内置桌面壳）；
    4. ``<root>/start.bat``（历史浏览器入口，保留为排障回退）。

    返回 ``("exe", path)`` 或 ``("bat", path)``；全部缺失时抛
    ``RuntimeError``，避免静默地更新成功后不再启动任何应用。
    """
    if restart_exe is not None:
        explicit = Path(restart_exe)
        if explicit.is_file():
            return "exe", explicit

    source = os.environ if env is None else env
    raw_exe = source.get(DESKTOP_EXE_ENV)
    if isinstance(raw_exe, str) and raw_exe.strip():
        from_env = Path(raw_exe.strip())
        if from_env.is_file():
            return "exe", from_env

    exe_candidate = Path(root) / DESKTOP_EXECUTABLE_NAME
    if exe_candidate.is_file():
        return "exe", exe_candidate

    bat_candidate = Path(root) / PACK_START_SCRIPT_NAME
    if bat_candidate.is_file():
        return "bat", bat_candidate

    raise RuntimeError(f"Pack launch target not found under: {root}")


def apply_and_restart(
    *,
    root: Path,
    wait_for_pid: int,
    variant: str | None = None,
    prepared: bool = False,
    restart_exe: Path | None = None,
) -> int:
    """等待旧服务退出，复用事务更新器应用 delta，成功后启动 Pack。"""
    try:
        if not _wait_for_process_exit(wait_for_pid, timeout_seconds=180):
            raise RuntimeError("Timed out waiting for the running application to exit.")
        _wait_for_launch_target_lock_release(root, restart_exe=restart_exe)
        result = apply_prepared_update(root) if prepared else run_update(root=root, variant=variant)
        for message in result.messages:
            print(message, flush=True)
        return 2 if result.requires_full_package else 0
    finally:
        # Compatibility red line: with no explicit target the historical
        # single-positional-argument call must be preserved verbatim
        # (tests/backend/unit/api/test_application_update_launcher.py asserts
        # `_restart_pack` was called with `root` only).
        if restart_exe is None:
            _restart_pack(root)
        else:
            _restart_pack(root, restart_exe=restart_exe)


def _wait_for_process_exit(pid: int, *, timeout_seconds: int) -> bool:
    deadline = time.monotonic() + timeout_seconds
    while time.monotonic() < deadline:
        if not _is_process_running(pid):
            return True
        time.sleep(0.25)
    return False


def _is_process_running(pid: int) -> bool:
    if os.name != "nt":
        try:
            os.kill(pid, 0)
        except ProcessLookupError:
            return False
        except PermissionError:
            return True
        return True

    from ctypes import wintypes

    kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel32.OpenProcess.argtypes = [wintypes.DWORD, wintypes.BOOL, wintypes.DWORD]
    kernel32.OpenProcess.restype = wintypes.HANDLE
    kernel32.WaitForSingleObject.argtypes = [wintypes.HANDLE, wintypes.DWORD]
    kernel32.WaitForSingleObject.restype = wintypes.DWORD
    kernel32.CloseHandle.argtypes = [wintypes.HANDLE]
    kernel32.CloseHandle.restype = wintypes.BOOL

    process = kernel32.OpenProcess(0x00100000, False, pid)  # SYNCHRONIZE
    if not process:
        # ERROR_ACCESS_DENIED (5) means the process exists with higher privileges.
        return ctypes.get_last_error() == 5
    try:
        return kernel32.WaitForSingleObject(process, 0) == 258  # WAIT_TIMEOUT
    finally:
        kernel32.CloseHandle(process)


def _wait_for_launch_target_lock_release(root: Path, *, restart_exe: Path | None = None) -> None:
    """Best-effort wait for the OS to drop its image lock on the shell ``.exe``.

    Windows unloads a process image slightly after the process object is
    signalled, so replacing ``VSummary.exe`` immediately can hit a sharing
    violation. Only a ``.exe`` target is polled, only on Windows, and only for
    ``FILE_LOCK_RELEASE_TIMEOUT_SECONDS``: a missing target or a ``start.bat``
    fallback returns without sleeping at all.
    """
    if os.name != "nt":
        return
    try:
        kind, target = resolve_restart_target(root, restart_exe=restart_exe)
    except RuntimeError:
        return
    if kind != "exe":
        return
    deadline = time.monotonic() + FILE_LOCK_RELEASE_TIMEOUT_SECONDS
    while time.monotonic() < deadline:
        if _is_file_unlocked(target):
            return
        time.sleep(FILE_LOCK_RELEASE_POLL_SECONDS)


def _is_file_unlocked(path: Path) -> bool:
    try:
        with path.open("r+b"):
            return True
    except FileNotFoundError:
        return True
    except OSError:
        return False


def _restart_pack(root: Path, *, restart_exe: Path | None = None) -> None:
    kind, target = resolve_restart_target(root, restart_exe=restart_exe)
    argv = [str(target)] if kind == "exe" else ["cmd.exe", "/c", "start", "", str(target)]
    _spawn_background_process(argv, cwd=root)


CREATE_BREAKAWAY_FROM_JOB = 0x01000000


def _background_process_flags(*, breakaway: bool = True) -> int:
    if os.name != "nt":
        return 0
    flags = (
        getattr(subprocess, "CREATE_NEW_PROCESS_GROUP", 0)
        | getattr(subprocess, "CREATE_NO_WINDOW", 0)
    )
    if breakaway:
        flags |= getattr(subprocess, "CREATE_BREAKAWAY_FROM_JOB", CREATE_BREAKAWAY_FROM_JOB)
    return flags


def _spawn_background_process(argv: list[str], *, cwd: Path) -> None:
    """Launch restarted app detached; retry without BREAKAWAY if caller Job forbids it."""
    try:
        subprocess.Popen(
            argv,
            cwd=cwd,
            close_fds=True,
            creationflags=_background_process_flags(breakaway=True),
            stdin=subprocess.DEVNULL,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
    except PermissionError:
        if os.name != "nt":
            raise
        subprocess.Popen(
            argv,
            cwd=cwd,
            close_fds=True,
            creationflags=_background_process_flags(breakaway=False),
            stdin=subprocess.DEVNULL,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )


def main() -> int:
    parser = argparse.ArgumentParser(description="Apply a pending vsummary Pack update and restart.")
    parser.add_argument("--root", type=Path, required=True)
    parser.add_argument("--wait-for-pid", type=int, required=True)
    parser.add_argument("--variant", choices=("cpu", "gpu"), default=None)
    parser.add_argument("--prepared", action="store_true")
    parser.add_argument(
        "--restart-exe",
        type=Path,
        default=None,
        help="Desktop shell executable to relaunch after the update (desktop mode only).",
    )
    args = parser.parse_args()
    try:
        return apply_and_restart(
            root=args.root.resolve(),
            wait_for_pid=args.wait_for_pid,
            variant=args.variant,
            prepared=args.prepared,
            restart_exe=args.restart_exe,
        )
    except KeyboardInterrupt:
        print("Update interrupted before completion.", flush=True)
        return 130
    except Exception as error:
        print(f"Update failed: {error}", flush=True)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
