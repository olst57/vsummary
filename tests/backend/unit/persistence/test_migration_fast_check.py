from __future__ import annotations

from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import MagicMock, patch

from alembic.script import ScriptDirectory

from backend.local.persistence import managed_mysql as mysql
from backend.video_summary.infrastructure.persistence.database import DatabaseOptions
from backend.video_summary.infrastructure.persistence.migrate import (
    build_alembic_config,
    expected_head_revisions,
    is_database_at_head,
)


class _FakeResult:
    def __init__(self, values: list[object]) -> None:
        self._values = values

    def scalars(self) -> "_FakeResult":
        return self

    def all(self) -> list[object]:
        return list(self._values)


class _FakeConnection:
    def __init__(self, rows: list[object] | None = None, *, error: Exception | None = None) -> None:
        self._rows = rows or []
        self._error = error

    def execute(self, _statement):
        if self._error is not None:
            raise self._error
        return _FakeResult(self._rows)


class MigrationFastCheckTests(unittest.TestCase):
    def test_expected_head_revisions_matches_alembic_script_directory(self) -> None:
        heads = expected_head_revisions()
        self.assertIsNotNone(heads)
        config = build_alembic_config(DatabaseOptions(url="mysql+pymysql://u:p@127.0.0.1:3306/vsummary"))
        alembic_heads = frozenset(ScriptDirectory.from_config(config).get_heads())
        self.assertEqual(heads, alembic_heads)

    def test_is_database_at_head_handles_all_five_migration_scenarios(self) -> None:
        heads = expected_head_revisions()
        assert heads is not None and len(heads) == 1
        head = next(iter(heads))

        # 1. Fresh DB: alembic_version table missing
        self.assertFalse(is_database_at_head(_FakeConnection(error=RuntimeError("Table 'alembic_version' doesn't exist"))))
        # 2. Existing DB at head
        self.assertTrue(is_database_at_head(_FakeConnection([head])))
        # 3. Backup restore (older revision)
        self.assertFalse(is_database_at_head(_FakeConnection(["0018_workspace_index_revisions"])))
        # 4. Downgrade (newer/unknown revision in DB)
        self.assertFalse(is_database_at_head(_FakeConnection(["0099_future_schema"])))
        # 5. Empty or multi-head drifted alembic_version
        self.assertFalse(is_database_at_head(_FakeConnection([])))
        self.assertFalse(is_database_at_head(_FakeConnection([head, "0099_extra_head"])))

    def test_expected_head_revisions_returns_none_when_migration_is_unparseable(self) -> None:
        with TemporaryDirectory() as directory:
            versions = Path(directory) / "versions"
            versions.mkdir(parents=True)
            (versions / "0001_dynamic.py").write_text("revision = get_rev()\ndown_revision = None\n", encoding="utf-8")
            self.assertIsNone(expected_head_revisions(Path(directory)))

    def test_start_and_migrate_skips_alembic_when_existing_db_is_at_head_and_runs_hooks(self) -> None:
        with TemporaryDirectory() as directory:
            root = Path(directory)
            mysql_home = root / "mysql-runtime"
            (mysql_home / "bin").mkdir(parents=True)
            (mysql_home / "bin" / "mysqld.exe").write_text("stub", encoding="utf-8")
            runtime = mysql.ManagedLocalMySql(mysql_home=mysql_home, data_root=root / "data")
            runtime._ensure_directories()
            runtime._write_runtime_state(25331)

            events: list[str] = []
            restarted = DatabaseOptions(url="mysql+pymysql://vsummary_app:secret@127.0.0.1:25332/vsummary")

            with (
                patch.object(runtime, "_require_database_driver"),
                patch.object(runtime, "_validate_runtime_binary"),
                patch.object(runtime, "_acquire_instance_lock"),
                patch.object(runtime, "_release_instance_lock"),
                patch.object(runtime, "_options_from_state", return_value=restarted),
                patch.object(runtime, "_start_existing_instance", return_value=(restarted, True)),
                patch.object(runtime, "_wait_for_database", return_value=True) as wait_db,
                patch.object(mysql, "upgrade_to_head") as upgrade,
            ):
                options = runtime.start_and_migrate(
                    before_migrate=lambda _opts: events.append("before_migrate"),
                    on_server_started=lambda: events.append("on_server_started"),
                )

            self.assertEqual(options, restarted)
            self.assertEqual(events, ["on_server_started", "before_migrate"])
            wait_db.assert_called_once_with(restarted, check_schema_head=True)
            upgrade.assert_not_called()

    def test_start_and_migrate_runs_alembic_when_existing_db_is_behind_head(self) -> None:
        with TemporaryDirectory() as directory:
            root = Path(directory)
            mysql_home = root / "mysql-runtime"
            (mysql_home / "bin").mkdir(parents=True)
            (mysql_home / "bin" / "mysqld.exe").write_text("stub", encoding="utf-8")
            runtime = mysql.ManagedLocalMySql(mysql_home=mysql_home, data_root=root / "data")
            runtime._ensure_directories()
            runtime._write_runtime_state(25331)

            existing = DatabaseOptions(url="mysql+pymysql://vsummary_app:secret@127.0.0.1:25331/vsummary")

            with (
                patch.object(runtime, "_require_database_driver"),
                patch.object(runtime, "_validate_runtime_binary"),
                patch.object(runtime, "_acquire_instance_lock"),
                patch.object(runtime, "_release_instance_lock"),
                patch.object(runtime, "_options_from_state", return_value=existing),
                patch.object(runtime, "_start_existing_instance", return_value=(existing, False)),
                patch.object(runtime, "_wait_for_database", return_value=False),
                patch.object(mysql, "upgrade_to_head") as upgrade,
            ):
                runtime.start_and_migrate()

            upgrade.assert_called_once_with(existing)


if __name__ == "__main__":
    unittest.main()
