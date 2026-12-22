from __future__ import annotations

import json
import os
from pathlib import Path
import subprocess
from types import SimpleNamespace
from unittest.mock import patch

import pytest

from backend.local import application_update
from updater import apply_and_restart, update


def test_updater_protects_vsummary_and_is_case_insensitive() -> None:
    assert update._is_protected_path(".vsummary/mysql/data/ibdata1") is True
    assert update._is_protected_path(".VSummary/blobs/objects/x.mp4") is True
    assert update._is_protected_path(".ENV") is True
    assert update._is_protected_path("CONFIG/Settings.toml") is True
    assert update._is_protected_path("src/backend/app.py") is False


def test_rollback_transaction_restores_remaining_files_when_one_is_locked(tmp_path: Path) -> None:
    root = tmp_path
    (root / "updater" / "transaction" / "backup" / "a.txt").parent.mkdir(parents=True, exist_ok=True)
    (root / "updater" / "transaction" / "backup" / "a.txt").write_text("orig-a", encoding="utf-8")
    (root / "updater" / "transaction" / "backup" / "b.txt").write_text("orig-b", encoding="utf-8")
    (root / "a.txt").write_text("mutated-a", encoding="utf-8")
    (root / "b.txt").write_text("mutated-b", encoding="utf-8")
    (root / "updater" / "installed.json").write_text(json.dumps({"app_version": "v0.6.7"}), encoding="utf-8")
    (root / "updater" / "transaction" / "transaction.json").write_text(
        json.dumps(
            {
                "state": "applying",
                "installed": {"app_version": "v0.6.6"},
                "backups": ["a.txt", "b.txt"],
                "created": [],
            }
        ),
        encoding="utf-8",
    )

    real_copy2 = update.shutil.copy2

    def flaky_copy2(src, dst, *args, **kwargs):
        if Path(dst).name == "b.txt":
            raise PermissionError("locked file")
        return real_copy2(src, dst, *args, **kwargs)

    with patch.object(update.shutil, "copy2", side_effect=flaky_copy2):
        update._rollback_transaction(root)

    # Even though b.txt was locked, a.txt and installed.json MUST still be rolled back.
    assert (root / "a.txt").read_text(encoding="utf-8") == "orig-a"
    assert json.loads((root / "updater" / "installed.json").read_text(encoding="utf-8")) == {"app_version": "v0.6.6"}


def test_background_process_flags_break_away_from_desktop_job_on_windows() -> None:
    if os.name != "nt":
        return
    for flags in (application_update._background_process_flags(), apply_and_restart._background_process_flags()):
        assert flags & application_update.CREATE_BREAKAWAY_FROM_JOB
        assert flags & getattr(subprocess, "CREATE_NO_WINDOW", 0)
        assert flags & getattr(subprocess, "CREATE_NEW_PROCESS_GROUP", 0)
        assert not (flags & getattr(subprocess, "DETACHED_PROCESS", 0))


def test_spawn_background_process_falls_back_when_breakaway_is_denied(tmp_path: Path) -> None:
    if os.name != "nt":
        return
    seen_flags: list[int] = []

    def fake_popen(_argv, **kwargs):
        seen_flags.append(kwargs["creationflags"])
        if kwargs["creationflags"] & application_update.CREATE_BREAKAWAY_FROM_JOB:
            raise PermissionError(5, "Access is denied")
        return SimpleNamespace()

    with patch.object(application_update.subprocess, "Popen", side_effect=fake_popen):
        application_update._spawn_background_process(
            ["python.exe", "-V"],
            cwd=tmp_path,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.STDOUT,
        )
    assert len(seen_flags) == 2
    assert seen_flags[0] & application_update.CREATE_BREAKAWAY_FROM_JOB
    assert not (seen_flags[1] & application_update.CREATE_BREAKAWAY_FROM_JOB)

    seen_flags.clear()
    with patch.object(apply_and_restart.subprocess, "Popen", side_effect=fake_popen):
        apply_and_restart._spawn_background_process(["app.exe"], cwd=tmp_path)
    assert len(seen_flags) == 2
    assert seen_flags[0] & apply_and_restart.CREATE_BREAKAWAY_FROM_JOB
    assert not (seen_flags[1] & apply_and_restart.CREATE_BREAKAWAY_FROM_JOB)


def test_has_active_tasks_detects_active_durable_jobs() -> None:
    fake_repo = SimpleNamespace(
        job_statistics=lambda *, workspace_id=None, user_tasks=False: {"running": 1, "queued": 0},
    )
    container = SimpleNamespace(job_repository=fake_repo, workspace_id="ws-1")
    assert application_update._has_active_tasks(container) is True

    idle_repo = SimpleNamespace(
        job_statistics=lambda *, workspace_id=None, user_tasks=False: {"running": 0, "succeeded": 3},
    )
    assert application_update._has_active_tasks(SimpleNamespace(job_repository=idle_repo, workspace_id="ws-1")) is False


def test_run_update_does_not_downgrade_or_request_full_package_when_installed_is_newer(tmp_path: Path) -> None:
    root = tmp_path
    (root / "VERSION").write_text("v0.7.0\n", encoding="utf-8")
    manifest_path = root / "manifest.json"
    manifest_path.write_text(
        json.dumps(
            {
                "version": "v0.6.8",
                "app": {"version": "v0.6.8"},
                "full": {"cpu": {"url": "https://example.test/vsummary-full-cpu-v0.6.8.7z"}},
            }
        ),
        encoding="utf-8",
    )

    result = update.run_update(root=root, manifest_url=str(manifest_path), variant="cpu")

    assert result.changed is False
    assert result.requires_full_package is False
    assert "Already on the latest available version." in result.messages


def test_prepare_and_apply_update_fall_back_to_version_file_when_installed_json_missing(tmp_path: Path) -> None:
    import hashlib
    import zipfile

    root = tmp_path
    (root / "VERSION").write_text("v0.6.8\n", encoding="utf-8")
    (root / "RUNTIME").write_text("cpu\n", encoding="utf-8")
    target = root / "src" / "app.py"
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_text("old", encoding="utf-8")

    delta_path = root / "release" / "delta.zip"
    delta_path.parent.mkdir(parents=True, exist_ok=True)
    new_bytes = b"new"
    changes = {
        "from": "v0.6.8",
        "to": "v0.6.9",
        "added": [],
        "modified": ["src/app.py"],
        "deleted": [],
        "files": {"src/app.py": hashlib.sha256(new_bytes).hexdigest()},
    }
    with zipfile.ZipFile(delta_path, "w") as archive:
        archive.writestr("src/app.py", new_bytes)
        archive.writestr("changes.json", json.dumps(changes))

    delta_bytes = delta_path.read_bytes()
    manifest_path = root / "manifest.json"
    manifest_path.write_text(
        json.dumps(
            {
                "version": "v0.6.9",
                "app": {"version": "v0.6.9"},
                "deltas": {
                    "cpu": {
                        "v0.6.8": {
                            "from": "v0.6.8",
                            "to": "v0.6.9",
                            "url": str(delta_path),
                            "sha256": hashlib.sha256(delta_bytes).hexdigest(),
                            "size": len(delta_bytes),
                        }
                    }
                },
            }
        ),
        encoding="utf-8",
    )

    prepared = update.prepare_update(root=root, manifest_url=str(manifest_path))
    assert prepared.target_version == "v0.6.9"

    applied = update.apply_prepared_update(root)
    assert applied.changed is True
    assert applied.app_updated is True
    assert target.read_text(encoding="utf-8") == "new"
    assert json.loads((root / "updater" / "installed.json").read_text(encoding="utf-8"))["app_version"] == "v0.6.9"
