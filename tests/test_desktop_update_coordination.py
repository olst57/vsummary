"""桌面壳 M3 更新协同的跨层契约测试（纯标准库 + pytest）。

覆盖三段真实源码，全部走「可注入 seam + mock」：

* ``backend.local.application_update`` —— 桌面模式下等待壳层 PID、追加
  ``--restart-exe``、且不再 3 秒 ``os._exit(0)``；
* ``updater.apply_and_restart`` —— 四级重启目标优先级、``.exe`` 无黑框直启、
  以及 ``_restart_pack(root)`` 的单参数兼容红线；
* ``tools.release_packaging`` —— 与 ``scripts/build_release.ps1`` 的
  ``Test-DeltaProtectedPath`` 对齐的增量保护规则。

浏览器/源码模式的所有断言都要求「与历史行为逐字一致」，这样桌面协同即使
全面回退也不会破坏既有 Pack 更新路径。
"""

from __future__ import annotations

import os
from pathlib import Path
import shutil
import subprocess
import sys
from unittest.mock import MagicMock, patch
import uuid

import pytest

from tests import _path_setup  # noqa: F401

from backend.local import application_update
from tools import release_packaging
from updater import apply_and_restart


DESKTOP_PID_ENV = "VSUMMARY_DESKTOP_PID"
DESKTOP_EXE_ENV = "VSUMMARY_DESKTOP_EXE"

#: 数据零污染：所有测试目录都落在仓库 ``.vsummary/`` 内，绝不写系统 TEMP
#: 或 ``vsummary-POC`` / ``VSummary`` 安装路径。
TEST_TMP_ROOT = _path_setup.REPO_ROOT / ".vsummary" / "test-tmp" / "desktop-update-coordination"


@pytest.fixture
def pack_tmp():
    """仓库内临时目录（不使用 pytest 的系统临时目录工厂）。

    刻意用普通 ``mkdir`` 而非 ``tempfile.mkdtemp``：后者在 Windows 上会写入
    0o700 的受限 ACL，导致后续子目录创建失败。
    """
    TEST_TMP_ROOT.mkdir(parents=True, exist_ok=True)
    path = TEST_TMP_ROOT / f"case-{uuid.uuid4().hex[:12]}"
    path.mkdir()
    try:
        yield path
    finally:
        shutil.rmtree(path, ignore_errors=True)


@pytest.fixture(autouse=True)
def reset_restart_scheduled():
    """``schedule_update`` 的状态是模块级全局量，逐测试复位。"""
    application_update._restart_scheduled = False
    yield
    application_update._restart_scheduled = False


class FakeUpdateResult:
    """``updater.update`` 的结果对象最小替身。"""

    def __init__(self, messages=(), requires_full_package=False) -> None:
        self.messages = list(messages)
        self.requires_full_package = requires_full_package


def make_pack_root(pack_tmp: Path) -> Path:
    """造一个「可调度更新」的最小 Pack 根目录。"""
    root = pack_tmp / "pack"
    updater_dir = root / "updater"
    updater_dir.mkdir(parents=True)
    (updater_dir / "apply_and_restart.py").write_text("", encoding="utf-8")
    return root


# --------------------------------------------------------------------------- #
# application_update.resolve_desktop_update_target
# --------------------------------------------------------------------------- #


def test_resolve_desktop_update_target_reads_both_markers() -> None:
    pid, exe = application_update.resolve_desktop_update_target(
        {
            DESKTOP_PID_ENV: " 4242 ",
            DESKTOP_EXE_ENV: "  C:\\Pack\\VSummary.exe  ",
        }
    )

    assert pid == 4242
    assert isinstance(pid, int)
    assert exe == Path("C:\\Pack\\VSummary.exe")


def test_resolve_desktop_update_target_defaults_to_none_when_absent() -> None:
    assert application_update.resolve_desktop_update_target({}) == (None, None)


def test_resolve_desktop_update_target_falls_back_to_os_environ() -> None:
    with patch.dict(
        os.environ,
        {DESKTOP_PID_ENV: "777", DESKTOP_EXE_ENV: "D:\\Pack\\VSummary.exe"},
        clear=False,
    ):
        assert application_update.resolve_desktop_update_target() == (
            777,
            Path("D:\\Pack\\VSummary.exe"),
        )


@pytest.mark.parametrize(
    "raw",
    ["0", "-1", "-4242", "", "   ", "abc", "4.2", "0x10", "1e3", True, 4242, None],
)
def test_resolve_desktop_update_target_rejects_non_positive_pids(raw: object) -> None:
    pid, exe = application_update.resolve_desktop_update_target({DESKTOP_PID_ENV: raw})

    assert pid is None
    assert exe is None


@pytest.mark.parametrize("raw", ["", "   ", "\t\n", None, 42, Path("C:\\x\\VSummary.exe")])
def test_resolve_desktop_update_target_rejects_blank_or_non_string_exe(raw: object) -> None:
    pid, exe = application_update.resolve_desktop_update_target({DESKTOP_EXE_ENV: raw})

    assert pid is None
    assert exe is None


# --------------------------------------------------------------------------- #
# application_update.schedule_update
# --------------------------------------------------------------------------- #


def test_schedule_update_browser_mode_waits_for_own_pid_and_forces_exit(pack_tmp: Path) -> None:
    root = make_pack_root(pack_tmp)
    prepare = MagicMock()
    popen = MagicMock()

    with (
        patch.dict(os.environ, {}, clear=False),
        patch.object(application_update, "_load_pack_updater", return_value=MagicMock(prepare_update=prepare)),
        patch.object(application_update.subprocess, "Popen", popen),
        patch.object(application_update, "Thread") as thread,
        patch.object(application_update, "_exit_after_delay") as exit_after_delay,
    ):
        os.environ.pop(DESKTOP_PID_ENV, None)
        os.environ.pop(DESKTOP_EXE_ENV, None)

        delay = application_update.schedule_update(root=root, variant="cpu", container=object())

    assert delay == application_update.RESTART_DELAY_SECONDS
    assert delay == 3

    prepare.assert_called_once_with(root, variant="cpu")
    popen.assert_called_once()
    argv = popen.call_args.args[0]
    assert argv[0] == application_update.sys.executable
    assert argv[1] == str(root / "updater" / "apply_and_restart.py")
    assert argv[2:4] == ["--root", str(root)]
    assert argv[4] == "--wait-for-pid"
    assert argv[5] == str(os.getpid())
    assert argv[6:] == ["--variant", "cpu", "--prepared"]
    assert "--restart-exe" not in argv

    thread.assert_called_once_with(target=exit_after_delay, daemon=True)
    thread.return_value.start.assert_called_once_with()
    assert application_update._restart_scheduled is True


def test_schedule_update_desktop_mode_targets_shell_pid_and_skips_forced_exit(pack_tmp: Path) -> None:
    root = make_pack_root(pack_tmp)
    popen = MagicMock()
    desktop_exe = Path("D:\\Pack\\VSummary.exe")

    with (
        patch.dict(
            os.environ,
            {DESKTOP_PID_ENV: "918273", DESKTOP_EXE_ENV: str(desktop_exe)},
            clear=False,
        ),
        patch.object(application_update, "_load_pack_updater", return_value=MagicMock(prepare_update=MagicMock())),
        patch.object(application_update.subprocess, "Popen", popen),
        patch.object(application_update, "Thread") as thread,
        patch.object(application_update, "_exit_after_delay") as exit_after_delay,
    ):
        delay = application_update.schedule_update(root=root, variant="gpu", container=object())

    assert delay == application_update.RESTART_DELAY_SECONDS

    argv = popen.call_args.args[0]
    assert argv[5] == "918273"
    assert argv[5] != str(os.getpid())
    assert argv[-2:] == ["--restart-exe", str(desktop_exe)]
    assert argv[6:-2] == ["--variant", "gpu", "--prepared"]

    # 桌面模式不再由后端强行 os._exit(0)：优雅退出由壳层 QuitForUpdate 负责。
    thread.assert_not_called()
    exit_after_delay.assert_not_called()
    assert application_update._restart_scheduled is True


def test_schedule_update_desktop_mode_without_exe_still_waits_for_shell_pid(pack_tmp: Path) -> None:
    root = make_pack_root(pack_tmp)
    popen = MagicMock()

    with (
        patch.dict(os.environ, {DESKTOP_PID_ENV: "555"}, clear=False),
        patch.object(application_update, "_load_pack_updater", return_value=MagicMock(prepare_update=MagicMock())),
        patch.object(application_update.subprocess, "Popen", popen),
        patch.object(application_update, "Thread") as thread,
    ):
        os.environ.pop(DESKTOP_EXE_ENV, None)

        application_update.schedule_update(root=root, variant="cpu", container=object())

    argv = popen.call_args.args[0]
    assert argv[5] == "555"
    assert "--restart-exe" not in argv
    thread.assert_not_called()


def test_schedule_update_rejects_a_second_schedule(pack_tmp: Path) -> None:
    root = make_pack_root(pack_tmp)

    with (
        patch.dict(os.environ, {}, clear=False),
        patch.object(application_update, "_load_pack_updater", return_value=MagicMock(prepare_update=MagicMock())),
        patch.object(application_update.subprocess, "Popen", MagicMock()),
        patch.object(application_update, "Thread"),
    ):
        os.environ.pop(DESKTOP_PID_ENV, None)
        os.environ.pop(DESKTOP_EXE_ENV, None)

        application_update.schedule_update(root=root, variant="cpu", container=object())

        with pytest.raises(application_update.ApplicationUpdateError, match="已经安排"):
            application_update.schedule_update(root=root, variant="cpu", container=object())


def test_schedule_update_still_refuses_active_tasks(pack_tmp: Path) -> None:
    root = make_pack_root(pack_tmp)
    tracker = MagicMock()
    tracker.has_active_tasks.return_value = True
    container = MagicMock()
    container.generation_progress_tracker = tracker

    with pytest.raises(application_update.ApplicationUpdateError, match="正在处理的任务"):
        application_update.schedule_update(root=root, variant="cpu", container=container)


# --------------------------------------------------------------------------- #
# apply_and_restart.resolve_restart_target —— 四级优先级
# --------------------------------------------------------------------------- #


def test_resolve_restart_target_prefers_the_explicit_restart_exe(pack_tmp: Path) -> None:
    root = pack_tmp / "pack"
    root.mkdir()
    (root / "VSummary.exe").write_text("", encoding="utf-8")
    (root / "start.bat").write_text("", encoding="utf-8")
    explicit = pack_tmp / "Custom" / "VSummary-Preview.exe"
    explicit.parent.mkdir()
    explicit.write_text("", encoding="utf-8")

    assert apply_and_restart.resolve_restart_target(root, restart_exe=explicit, env={}) == (
        "exe",
        explicit,
    )


def test_resolve_restart_target_prefers_env_exe_over_the_pack_candidates(pack_tmp: Path) -> None:
    root = pack_tmp / "pack"
    root.mkdir()
    (root / "VSummary.exe").write_text("", encoding="utf-8")
    (root / "start.bat").write_text("", encoding="utf-8")
    env_exe = pack_tmp / "Elsewhere" / "VSummary.exe"
    env_exe.parent.mkdir()
    env_exe.write_text("", encoding="utf-8")

    kind, target = apply_and_restart.resolve_restart_target(
        root, env={DESKTOP_EXE_ENV: f"  {env_exe}  "}
    )

    assert (kind, target) == ("exe", env_exe)


def test_resolve_restart_target_falls_back_from_a_missing_explicit_exe(pack_tmp: Path) -> None:
    root = pack_tmp / "pack"
    root.mkdir()
    (root / "VSummary.exe").write_text("", encoding="utf-8")

    kind, target = apply_and_restart.resolve_restart_target(
        root, restart_exe=pack_tmp / "missing.exe", env={DESKTOP_EXE_ENV: "   "}
    )

    assert (kind, target) == ("exe", root / "VSummary.exe")


def test_resolve_restart_target_uses_the_pack_start_bat_as_last_resort(pack_tmp: Path) -> None:
    root = pack_tmp / "pack"
    root.mkdir()
    (root / "start.bat").write_text("", encoding="utf-8")

    assert apply_and_restart.resolve_restart_target(root, env={}) == ("bat", root / "start.bat")


def test_resolve_restart_target_reads_os_environ_when_env_is_omitted(pack_tmp: Path) -> None:
    root = pack_tmp / "pack"
    root.mkdir()
    (root / "start.bat").write_text("", encoding="utf-8")
    env_exe = pack_tmp / "Shell" / "VSummary.exe"
    env_exe.parent.mkdir()
    env_exe.write_text("", encoding="utf-8")

    with patch.dict(os.environ, {DESKTOP_EXE_ENV: str(env_exe)}, clear=False):
        assert apply_and_restart.resolve_restart_target(root)[0] == "exe"
        assert apply_and_restart.resolve_restart_target(root)[1] == env_exe


def test_resolve_restart_target_raises_when_the_pack_has_no_launcher(pack_tmp: Path) -> None:
    root = pack_tmp / "empty-pack"
    root.mkdir()

    with pytest.raises(RuntimeError, match="Pack launch target not found under"):
        apply_and_restart.resolve_restart_target(root, env={})


def test_resolve_restart_target_ignores_directories_with_the_launcher_name(pack_tmp: Path) -> None:
    root = pack_tmp / "pack"
    (root / "VSummary.exe").mkdir(parents=True)

    with pytest.raises(RuntimeError):
        apply_and_restart.resolve_restart_target(root, env={})


# --------------------------------------------------------------------------- #
# apply_and_restart._restart_pack —— exe 直启 vs bat 走 cmd start
# --------------------------------------------------------------------------- #


def test_restart_pack_launches_the_desktop_shell_directly_without_a_console(pack_tmp: Path) -> None:
    root = pack_tmp / "pack"
    root.mkdir()
    exe = root / "VSummary.exe"
    exe.write_text("", encoding="utf-8")
    popen = MagicMock()

    with patch.object(apply_and_restart.subprocess, "Popen", popen):
        apply_and_restart._restart_pack(root)

    popen.assert_called_once_with(
        [str(exe)],
        cwd=root,
        close_fds=True,
        creationflags=apply_and_restart._background_process_flags(),
        stdin=subprocess.DEVNULL,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )


def test_restart_pack_keeps_cmd_start_for_the_bat_fallback(pack_tmp: Path) -> None:
    root = pack_tmp / "pack"
    root.mkdir()
    bat = root / "start.bat"
    bat.write_text("", encoding="utf-8")
    popen = MagicMock()

    with patch.object(apply_and_restart.subprocess, "Popen", popen):
        apply_and_restart._restart_pack(root)

    popen.assert_called_once_with(
        ["cmd.exe", "/c", "start", "", str(bat)],
        cwd=root,
        close_fds=True,
        creationflags=apply_and_restart._background_process_flags(),
        stdin=subprocess.DEVNULL,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )


def test_restart_pack_honours_an_explicit_restart_exe(pack_tmp: Path) -> None:
    root = pack_tmp / "pack"
    root.mkdir()
    (root / "VSummary.exe").write_text("", encoding="utf-8")
    explicit = pack_tmp / "Custom" / "VSummary.exe"
    explicit.parent.mkdir()
    explicit.write_text("", encoding="utf-8")
    popen = MagicMock()

    with patch.object(apply_and_restart.subprocess, "Popen", popen):
        apply_and_restart._restart_pack(root, restart_exe=explicit)

    assert popen.call_args.args[0] == [str(explicit)]


def test_restart_pack_raises_when_nothing_can_be_launched(pack_tmp: Path) -> None:
    root = pack_tmp / "pack"
    root.mkdir()

    with patch.object(apply_and_restart.subprocess, "Popen", MagicMock()) as popen:
        with pytest.raises(RuntimeError, match="Pack launch target not found under"):
            apply_and_restart._restart_pack(root)

    popen.assert_not_called()


# --------------------------------------------------------------------------- #
# apply_and_restart.apply_and_restart —— 既有单测兼容红线
# --------------------------------------------------------------------------- #


def test_apply_and_restart_keeps_the_single_argument_restart_call(pack_tmp: Path) -> None:
    """与 tests/backend/unit/api/test_application_update_launcher.py 逐字一致。"""
    root = pack_tmp / "pack"
    root.mkdir()
    (root / "start.bat").write_text("", encoding="utf-8")

    with (
        patch.object(apply_and_restart, "_wait_for_process_exit", return_value=False),
        patch.object(apply_and_restart, "_restart_pack") as restart,
    ):
        with pytest.raises(RuntimeError, match="Timed out"):
            apply_and_restart.apply_and_restart(root=root, wait_for_pid=123, variant="cpu")

    restart.assert_called_once_with(root)


def test_apply_and_restart_applies_the_delta_and_restarts_the_pack(pack_tmp: Path) -> None:
    root = pack_tmp / "pack"
    root.mkdir()
    (root / "start.bat").write_text("", encoding="utf-8")

    with (
        patch.object(apply_and_restart, "_wait_for_process_exit", return_value=True),
        patch.object(apply_and_restart, "_wait_for_launch_target_lock_release") as lock_wait,
        patch.object(
            apply_and_restart,
            "apply_prepared_update",
            return_value=FakeUpdateResult(messages=["applied"], requires_full_package=False),
        ) as apply_prepared,
        patch.object(apply_and_restart, "_restart_pack") as restart,
    ):
        code = apply_and_restart.apply_and_restart(
            root=root, wait_for_pid=321, prepared=True
        )

    assert code == 0
    apply_prepared.assert_called_once_with(root)
    lock_wait.assert_called_once_with(root, restart_exe=None)
    restart.assert_called_once_with(root)


def test_apply_and_restart_forwards_the_explicit_restart_exe(pack_tmp: Path) -> None:
    root = pack_tmp / "pack"
    root.mkdir()
    (root / "VSummary.exe").write_text("", encoding="utf-8")
    explicit = root / "VSummary.exe"

    with (
        patch.object(apply_and_restart, "_wait_for_process_exit", return_value=True),
        patch.object(apply_and_restart, "_wait_for_launch_target_lock_release") as lock_wait,
        patch.object(
            apply_and_restart,
            "apply_prepared_update",
            return_value=FakeUpdateResult(requires_full_package=True),
        ),
        patch.object(apply_and_restart, "_restart_pack") as restart,
    ):
        code = apply_and_restart.apply_and_restart(
            root=root, wait_for_pid=321, prepared=True, restart_exe=explicit
        )

    assert code == 2, "requires_full_package must keep mapping to exit code 2"
    lock_wait.assert_called_once_with(root, restart_exe=explicit)
    restart.assert_called_once_with(root, restart_exe=explicit)


def test_apply_and_restart_uses_run_update_when_not_prepared(pack_tmp: Path) -> None:
    root = pack_tmp / "pack"
    root.mkdir()
    (root / "start.bat").write_text("", encoding="utf-8")

    with (
        patch.object(apply_and_restart, "_wait_for_process_exit", return_value=True),
        patch.object(apply_and_restart, "_wait_for_launch_target_lock_release"),
        patch.object(
            apply_and_restart,
            "run_update",
            return_value=FakeUpdateResult(messages=["checked"]),
        ) as run_update,
        patch.object(apply_and_restart, "_restart_pack"),
    ):
        assert apply_and_restart.apply_and_restart(root=root, wait_for_pid=9, variant="gpu") == 0

    run_update.assert_called_once_with(root=root, variant="gpu")


def test_wait_for_launch_target_lock_release_is_a_noop_off_windows(pack_tmp: Path) -> None:
    root = pack_tmp / "pack"
    root.mkdir()
    (root / "VSummary.exe").write_text("", encoding="utf-8")

    with patch.object(apply_and_restart.os, "name", "posix"):
        with patch.object(apply_and_restart.time, "sleep") as sleep:
            apply_and_restart._wait_for_launch_target_lock_release(root, restart_exe=None)

    sleep.assert_not_called()


def test_wait_for_launch_target_lock_release_polls_then_gives_up(pack_tmp: Path) -> None:
    root = pack_tmp / "pack"
    root.mkdir()
    (root / "VSummary.exe").write_text("", encoding="utf-8")
    clock = {"now": 0.0}
    sleeps: list[float] = []

    def fake_monotonic() -> float:
        return clock["now"]

    def fake_sleep(seconds: float) -> None:
        sleeps.append(seconds)
        clock["now"] += seconds

    with (
        patch.object(apply_and_restart.os, "name", "nt"),
        patch.object(apply_and_restart, "_is_file_unlocked", return_value=False) as unlocked,
        patch.object(apply_and_restart.time, "monotonic", fake_monotonic),
        patch.object(apply_and_restart.time, "sleep", fake_sleep),
    ):
        apply_and_restart._wait_for_launch_target_lock_release(root, restart_exe=None)

    assert unlocked.call_count >= 1
    assert sleeps, "a locked target must be polled, never busy-spun"
    assert sum(sleeps) == pytest.approx(
        apply_and_restart.FILE_LOCK_RELEASE_TIMEOUT_SECONDS
    ), "the poll must stop exactly at the documented 2 second budget"
    assert max(sleeps) <= 0.5, "polling must stay responsive"


def test_wait_for_launch_target_lock_release_skips_locked_bat_targets(pack_tmp: Path) -> None:
    root = pack_tmp / "pack"
    root.mkdir()
    (root / "start.bat").write_text("", encoding="utf-8")

    with (
        patch.object(apply_and_restart.os, "name", "nt"),
        patch.object(apply_and_restart, "_is_file_unlocked") as unlocked,
        patch.object(apply_and_restart.time, "sleep") as sleep,
    ):
        apply_and_restart._wait_for_launch_target_lock_release(root, restart_exe=None)

    unlocked.assert_not_called()
    sleep.assert_not_called()


def test_cli_parses_restart_exe_and_forwards_it(pack_tmp: Path) -> None:
    root = pack_tmp / "pack"
    root.mkdir()
    exe = pack_tmp / "VSummary.exe"
    exe.write_text("", encoding="utf-8")

    with (
        patch.object(
            sys,
            "argv",
            [
                "apply_and_restart.py",
                "--root",
                str(root),
                "--wait-for-pid",
                "1234",
                "--variant",
                "cpu",
                "--restart-exe",
                str(exe),
            ],
        ),
        patch.object(apply_and_restart, "apply_and_restart", return_value=0) as forwarded,
    ):
        assert apply_and_restart.main() == 0

    forwarded.assert_called_once_with(
        root=root.resolve(),
        wait_for_pid=1234,
        variant="cpu",
        prepared=False,
        restart_exe=exe,
    )


# --------------------------------------------------------------------------- #
# tools.release_packaging —— 增量保护路径
# --------------------------------------------------------------------------- #


def test_desktop_executable_name_matches_the_updater_contract() -> None:
    assert release_packaging.DESKTOP_EXECUTABLE_NAME == "VSummary.exe"
    assert release_packaging.DESKTOP_EXECUTABLE_NAME == apply_and_restart.DESKTOP_EXECUTABLE_NAME


@pytest.mark.parametrize(
    "path",
    [
        ".vsummary/logs/desktop.log",
        ".vsummary/config.json",
        ".vsummary\\logs\\desktop.log",
        ".vsummary/",
        ".env",
        ".ENV",
        "config/settings.toml",
        "updater/config.json",
        "updater/installed.json",
        "workspace/series/a.json",
        "workspace\\series\\a.json",
        "videos/a.mp4",
        "data/db/app.db",
    ],
)
def test_is_delta_protected_path_protects_user_data(path: str) -> None:
    assert release_packaging.is_delta_protected_path(path) is True


@pytest.mark.parametrize(
    "path",
    [
        "VSummary.exe",
        "vsummary.exe",
        "start.bat",
        "src/backend/local/application_update.py",
        "src\\frontend\\src\\local-features\\desktop\\desktopBridge.js",
        "runtime/python.exe",
        "updater/app-files.json",
        "updater/apply_and_restart.py",
        "VERSION",
        ".env.example",
        "config/settings.cpu.toml",
        "workspace",
        "videos",
        "data",
        ".vsummary",
    ],
)
def test_is_delta_protected_path_allows_program_files(path: str) -> None:
    assert release_packaging.is_delta_protected_path(path) is False


def test_is_delta_protected_path_tolerates_non_string_input() -> None:
    assert release_packaging.is_delta_protected_path(None) is False  # type: ignore[arg-type]
    assert release_packaging.is_delta_protected_path(42) is False  # type: ignore[arg-type]


def test_existing_release_packaging_exports_are_untouched() -> None:
    for name in (
        "PackageVariant",
        "ReleaseLayout",
        "ReleaseArtifact",
        "PACKAGE_VARIANTS",
        "build_release_manifest",
        "build_release_layout",
        "render_start_bat",
    ):
        assert hasattr(release_packaging, name), f"{name} must stay exported"


def test_render_start_bat_keeps_the_browser_fallback_intact() -> None:
    rendered = release_packaging.render_start_bat()

    assert "start.bat" not in rendered  # it *is* start.bat, never re-launches itself
    assert "http://127.0.0.1:4173" in rendered
    assert "runtime\\python.exe" in rendered


if __name__ == "__main__":  # pragma: no cover - convenience only
    raise SystemExit(pytest.main([__file__, "-q"]))
