"""Pack 更新状态与受控重启调度。"""

from __future__ import annotations

from collections.abc import Mapping
import json
import logging
import os
from pathlib import Path
import re
import subprocess
import sys
from threading import Lock, Thread
import time

from markdown_it import MarkdownIt


RESTART_DELAY_SECONDS = 3
#: Environment markers published by the desktop shell (Go) for the Python
#: backend it supervises. They are the only cross-process contract used to
#: coordinate an update restart, so both names are frozen here.
DESKTOP_PID_ENV = "VSUMMARY_DESKTOP_PID"
DESKTOP_EXE_ENV = "VSUMMARY_DESKTOP_EXE"

logger = logging.getLogger(__name__)
_schedule_lock = Lock()
_restart_scheduled = False


class ApplicationUpdateError(RuntimeError):
    """应用更新检查或调度失败。"""


def _source_notes(root: Path) -> list[dict[str, str]]:
    path = root / "CHANGELOG.md"
    if not path.is_file():
        return []
    try:
        text = path.read_text(encoding="utf-8-sig")
    except (OSError, UnicodeError) as error:
        logger.warning("Cannot read local changelog: %s", error)
        return []

    # Respect fenced code blocks and stop each release at the next top-level section.
    lines = text.splitlines()
    tokens = MarkdownIt().parse(text)
    sections = [
        (token.map[0], token.map[1], tokens[index + 1].content.strip())
        for index, token in enumerate(tokens)
        if token.type == "heading_open" and token.level == 0 and token.tag == "h2" and token.map
    ]
    notes = []
    for index, (_, start, title) in enumerate(sections):
        end = sections[index + 1][0] if index + 1 < len(sections) else len(lines)
        version = title.strip("[]")
        if version.casefold() in {"unreleased", "未发布"}:
            version = "未发布"
        elif not re.fullmatch(r"v\d+(?:\.\d+){2,3}(?:-[a-z]+(?:\.\d+)?)?", version):
            continue
        body = "\n".join(lines[start:end]).strip()
        if body:
            notes.append({"version": version, "body": body})
        if len(notes) == 20:
            break
    return notes


def get_update_status(root: Path) -> dict[str, object]:
    """读取安装形态；仅 Pack 会访问远端 manifest。"""
    if not _is_pack_installation(root):
        version_file = root / "VERSION"
        version = version_file.read_text(encoding="utf-8-sig").strip() if version_file.is_file() else ""
        return {
            "installation_kind": "source",
            "current_version": version or "源码版",
            "release_notes": _source_notes(root),
            "variant": None,
            "update_available": False,
            "can_apply": False,
            "requires_full_package": False,
            "latest_version": None,
            "full_package_url": None,
            "message": "请在仓库根目录运行 git pull 拉取更新，然后重启应用。",
        }

    updater = _load_pack_updater(root)
    try:
        check = updater.check_for_update(root)
    except (OSError, ValueError, RuntimeError) as error:
        logger.warning("Pack update check failed: %s", error)
        try:
            installed = json.loads((root / "updater" / "installed.json").read_text(encoding="utf-8-sig"))
        except (OSError, ValueError):
            logger.exception("Cannot read installed.json, using VERSION for display")
            installed = {}
        return {
            "installation_kind": "pack",
            "current_version": installed.get("app_version") or (root / "VERSION").read_text(encoding="utf-8-sig").strip(),
            "variant": installed.get("variant"),
            "check_failed": True,
            "update_available": False,
            "can_apply": False,
            "requires_full_package": False,
            "message": (
                "无法获取有效的更新清单，请检查网络或代理设置后重试。"
                if isinstance(error, updater.ManifestError)
                else "无法读取更新信息，请检查安装目录中的版本文件和更新配置后重试。"
            ),
        }
    return {
        "installation_kind": "pack",
        "current_version": check.current_version,
        "variant": check.variant,
        "update_available": check.update_available,
        "can_apply": check.can_apply,
        "requires_full_package": check.requires_full_package,
        "latest_version": check.target_version,
        "full_package_url": check.full_package_url,
        "releases_url": check.releases_url,
        "release_notes": check.release_notes,
        "message": " ".join(check.messages),
    }


def resolve_desktop_update_target(
    env: Mapping[str, str] | None = None,
) -> tuple[int | None, Path | None]:
    """读取桌面壳注入的退出/重启目标，浏览器态返回 ``(None, None)``。

    ``VSUMMARY_DESKTOP_PID`` 必须是严格正整数（strip 后再解析），
    ``VSUMMARY_DESKTOP_EXE`` 必须 strip 后非空；任何不合法的值都退化为
    ``None``，从而让调用方完全回到「浏览器 / start.bat」原有路径。
    """
    source = os.environ if env is None else env
    desktop_pid = _parse_positive_int(source.get(DESKTOP_PID_ENV))
    raw_exe = source.get(DESKTOP_EXE_ENV)
    desktop_exe = None
    if isinstance(raw_exe, str):
        stripped = raw_exe.strip()
        if stripped:
            desktop_exe = Path(stripped)
    return desktop_pid, desktop_exe


def schedule_update(*, root: Path, variant: str, container: object) -> int:
    """启动独立更新器，随后驱动当前进程（或桌面壳）退出。

    两种运行形态共用同一套「准备 delta + 交给独立更新器」逻辑，只有退出
    协调不同：

    * **浏览器 / start.bat 模式**：等待的是本进程 PID，随后由
      :func:`_exit_after_delay` 在 ``RESTART_DELAY_SECONDS`` 后 ``os._exit(0)``，
      行为与历史版本完全一致。
    * **桌面壳模式**：等待的是桌面壳 PID，并额外把 ``--restart-exe`` 传给
      更新器。此处**绝不**主动 ``os._exit(0)``：真正持有 ``VSummary.exe``
      文件锁、并且拥有 ``managed_mysql.stop()`` 优雅停服顺序的是桌面壳进程，
      所以由前端 ``scheduleApplicationUpdate`` 在 POST 成功后立即调用
      ``desktopBridge.requestUpdateExit(restartAfterSeconds)`` →
      ``DesktopBridge.RequestUpdateExit`` → 壳层 ``App.QuitForUpdate`` 来完成
      优雅退出；更新器随后在壳层 PID 消失后应用 delta 并重启桌面壳。
      若外部工具直接调用 ``POST /api/application-update/apply`` 而没有前端
      桥接参与，则桌面壳不会自行退出——这是「宁可等待也不脏关机」的取舍。
    """
    global _restart_scheduled
    if _has_active_tasks(container):
        raise ApplicationUpdateError("存在正在处理的任务，请完成或取消后再更新。")
    desktop_pid, desktop_exe = resolve_desktop_update_target()
    wait_pid = desktop_pid if desktop_pid is not None else os.getpid()
    with _schedule_lock:
        if _restart_scheduled:
            raise ApplicationUpdateError("更新重启已经安排，请等待应用退出。")
        launcher_path = root / "updater" / "apply_and_restart.py"
        if not launcher_path.is_file():
            raise ApplicationUpdateError("Pack 更新启动器缺失，请下载完整安装包。")
        log_path = root / "updater" / "update.log"
        argv = [
            sys.executable,
            str(launcher_path),
            "--root",
            str(root),
            "--wait-for-pid",
            str(wait_pid),
            "--variant",
            variant,
            "--prepared",
        ]
        if desktop_exe is not None:
            argv.extend(["--restart-exe", str(desktop_exe)])
        try:
            _load_pack_updater(root).prepare_update(root, variant=variant)
            with log_path.open("a", encoding="utf-8") as log_file:
                _spawn_background_process(
                    argv,
                    cwd=root,
                    stdout=log_file,
                    stderr=subprocess.STDOUT,
                )
        except Exception as error:
            raise ApplicationUpdateError(f"无法启动更新器：{error}") from error
        _restart_scheduled = True
    if desktop_pid is None:
        Thread(target=_exit_after_delay, daemon=True).start()
    return RESTART_DELAY_SECONDS


def _is_pack_installation(root: Path) -> bool:
    return all(
        path.is_file()
        for path in (
            root / "VERSION",
            root / "updater" / "installed.json",
            root / "updater" / "config.json",
            root / "runtime" / "python.exe",
        )
    )


CREATE_BREAKAWAY_FROM_JOB = 0x01000000


def _background_process_flags(*, breakaway: bool = True) -> int:
    """让更新器脱离桌面壳的 Job Object 与控制台，避免退出停服时一并被强杀。"""
    if os.name != "nt":
        return 0
    flags = (
        getattr(subprocess, "CREATE_NEW_PROCESS_GROUP", 0)
        | getattr(subprocess, "CREATE_NO_WINDOW", 0)
    )
    if breakaway:
        flags |= getattr(subprocess, "CREATE_BREAKAWAY_FROM_JOB", CREATE_BREAKAWAY_FROM_JOB)
    return flags


def _spawn_background_process(argv: list[str], *, cwd: Path, stdout, stderr) -> None:
    """拉起后台更新器；若当前父 Job Object 不允许 breakaway（WinError 5）则降级重试。"""
    try:
        subprocess.Popen(
            argv,
            cwd=cwd,
            close_fds=True,
            creationflags=_background_process_flags(breakaway=True),
            stdin=subprocess.DEVNULL,
            stdout=stdout,
            stderr=stderr,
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
            stdout=stdout,
            stderr=stderr,
        )


def _load_pack_updater(root: Path):
    root_text = str(root)
    if root_text not in sys.path:
        sys.path.insert(0, root_text)
    from updater import update

    return update


_ACTIVE_JOB_STATUSES = ("queued", "running", "cancelling", "retrying")


def _has_active_tasks(container: object) -> bool:
    tracker_names = (
        "generation_progress_tracker",
        "mindmap_progress_tracker",
        "video_download_progress_tracker",
        "model_download_progress_tracker",
        "chaoxing_import_progress_tracker",
        "knowledge_memory_progress_tracker",
    )
    trackers = [getattr(container, name, None) for name in tracker_names]
    rag_manager = getattr(container, "rag_model_manager", None)
    trackers.append(getattr(rag_manager, "progress_tracker", None))
    if any(getattr(tracker, "has_active_tasks", lambda: False)() for tracker in trackers if tracker is not None):
        return True

    job_repository = getattr(container, "job_repository", None)
    if job_repository is not None and hasattr(job_repository, "job_statistics"):
        try:
            workspace_id = getattr(container, "workspace_id", None)
            stats = job_repository.job_statistics(workspace_id=workspace_id, user_tasks=False)
            if isinstance(stats, Mapping) and any(int(stats.get(status, 0) or 0) > 0 for status in _ACTIVE_JOB_STATUSES):
                return True
        except Exception:
            pass
    return False


def _parse_positive_int(value: object) -> int | None:
    """把环境变量字符串解析为严格正整数，其余情况一律 ``None``。"""
    if not isinstance(value, str):
        return None
    try:
        parsed = int(value.strip())
    except ValueError:
        return None
    return parsed if parsed > 0 else None


_GRACEFUL_SHUTDOWN_CALLBACK = None
_GRACEFUL_SHUTDOWN_WAIT_SECONDS = 5.0


def register_graceful_shutdown_callback(callback) -> None:
    """Register a server shutdown hook used before falling back to ``os._exit``."""
    global _GRACEFUL_SHUTDOWN_CALLBACK
    _GRACEFUL_SHUTDOWN_CALLBACK = callback


def _exit_after_delay() -> None:
    time.sleep(RESTART_DELAY_SECONDS)
    callback = _GRACEFUL_SHUTDOWN_CALLBACK
    if callable(callback):
        try:
            callback()
        except Exception:
            pass
        else:
            time.sleep(_GRACEFUL_SHUTDOWN_WAIT_SECONDS)
    os._exit(0)
