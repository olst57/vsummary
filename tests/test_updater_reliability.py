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
