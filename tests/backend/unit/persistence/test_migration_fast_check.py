from __future__ import annotations

from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import MagicMock, patch

from alembic.script import ScriptDirectory

from backend.local.persistence import managed_mysql as mysql
from backend.video_summary.infrastructure.persistence.database import DatabaseDriverError, DatabaseOptions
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


def _write_migration(versions_dir: Path, filename: str, revision: str, down_revision: object) -> None:
    (versions_dir / filename).write_text(
        f"revision = {revision!r}\ndown_revision = {down_revision!r}\n",
        encoding="utf-8",
    )


class MigrationFastCheckTests(unittest.TestCase):
    def test_expected_head_revisions_matches_alembic_script_directory(self) -> None:
        heads = expected_head_revisions()
        self.assertIsNotNone(heads)
        config = build_alembic_config(DatabaseOptions(url="mysql+pymysql://u:p@127.0.0.1:3306/vsummary"))
        alembic_heads_list = list(ScriptDirectory.from_config(config).get_heads())
        self.assertEqual(len(alembic_heads_list), len(set(alembic_heads_list)))
        self.assertEqual(heads, frozenset(alembic_heads_list))

    def test_expected_head_revisions_rejects_malformed_migration_graphs(self) -> None:
        # 1. Duplicate revision id
        with TemporaryDirectory() as directory:
            versions = Path(directory) / "versions"
            versions.mkdir()
            _write_migration(versions, "0001_a.py", "rev1", None)
            _write_migration(versions, "0001_dup.py", "rev1", None)
            _write_migration(versions, "0002_b.py", "rev2", "rev1")
            self.assertIsNone(expected_head_revisions(Path(directory)))

        # 2. Disconnected 2-node cycle alongside a valid linear chain
        with TemporaryDirectory() as directory:
            versions = Path(directory) / "versions"
            versions.mkdir()
            _write_migration(versions, "0001_a.py", "rev1", None)
            _write_migration(versions, "0002_b.py", "rev2", "rev1")
            _write_migration(versions, "0003_x.py", "rev_x", "rev_y")
            _write_migration(versions, "0004_y.py", "rev_y", "rev_x")
            self.assertIsNone(expected_head_revisions(Path(directory)))

        # 3. Self-cycle
        with TemporaryDirectory() as directory:
            versions = Path(directory) / "versions"
            versions.mkdir()
            _write_migration(versions, "0001_a.py", "rev1", None)
            _write_migration(versions, "0002_self.py", "rev_self", "rev_self")
            self.assertIsNone(expected_head_revisions(Path(directory)))

        # 4. Missing parent revision
        with TemporaryDirectory() as directory:
            versions = Path(directory) / "versions"
            versions.mkdir()
            _write_migration(versions, "0002_b.py", "rev2", "missing_root")
            self.assertIsNone(expected_head_revisions(Path(directory)))

        # 5. Valid merge graph (2 branches merged into 1 head)
        with TemporaryDirectory() as directory:
            versions = Path(directory) / "versions"
            versions.mkdir()
            _write_migration(versions, "0001_root.py", "r1", None)
            _write_migration(versions, "0002_left.py", "r2a", "r1")
            _write_migration(versions, "0002_right.py", "r2b", "r1")
            _write_migration(versions, "0003_merge.py", "r3", ("r2a", "r2b"))
            self.assertEqual(expected_head_revisions(Path(directory)), frozenset({"r3"}))

        # 6. Dynamic / unparseable revision expression
        with TemporaryDirectory() as directory:
            versions = Path(directory) / "versions"
            versions.mkdir()
            (versions / "0001_dynamic.py").write_text("revision = get_rev()\ndown_revision = None\n", encoding="utf-8")
            self.assertIsNone(expected_head_revisions(Path(directory)))

    def test_iterative_dag_check_handles_deep_linear_chains_without_recursion_error(self) -> None:
        from backend.video_summary.infrastructure.persistence.migrate import _is_valid_acyclic_migration_graph

        depth = 1500
        parents_by_rev: dict[str, tuple[str, ...]] = {"r0": ()}
        for i in range(1, depth):
            parents_by_rev[f"r{i}"] = (f"r{i - 1}",)
        self.assertTrue(_is_valid_acyclic_migration_graph(parents_by_rev, frozenset({f"r{depth - 1}"})))

    def test_is_database_at_head_handles_all_migration_and_malformed_row_scenarios(self) -> None:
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
        # 6. Malformed rows: duplicates, whitespace padding, blanks, non-strings
        self.assertFalse(is_database_at_head(_FakeConnection([head, head])))
        self.assertFalse(is_database_at_head(_FakeConnection([head, ""])))
        self.assertFalse(is_database_at_head(_FakeConnection([head, "   "])))
        self.assertFalse(is_database_at_head(_FakeConnection([head, None])))
        self.assertFalse(is_database_at_head(_FakeConnection([head, 123])))
        self.assertFalse(is_database_at_head(_FakeConnection([f" {head}"])))
        self.assertFalse(is_database_at_head(_FakeConnection([f"{head} "])))

    def test_wait_for_database_checks_head_disposes_engine_and_handles_timeout(self) -> None:
        with TemporaryDirectory() as directory:
            root = Path(directory)
            runtime = mysql.ManagedLocalMySql(mysql_home=root / "mysql", data_root=root / "data")
            options = DatabaseOptions(url="mysql+pymysql://vsummary_app:secret@127.0.0.1:25331/vsummary")

            fake_conn = _FakeConnection()
            fake_engine = MagicMock()
            fake_engine.connect.return_value.__enter__.return_value = fake_conn

            with (
                patch.object(mysql, "create_database_engine", return_value=fake_engine),
                patch.object(mysql, "_is_database_at_head", return_value=True) as check_head,
            ):
                self.assertTrue(runtime._wait_for_database(options, check_schema_head=True))
                check_head.assert_called_once_with(fake_conn)
                fake_engine.dispose.assert_called_once()

            # Error on first attempt still disposes engine, retries, and succeeds on second attempt
            failing_engine = MagicMock()
            failing_engine.connect.side_effect = RuntimeError("not ready yet")
            ok_engine = MagicMock()
            ok_engine.connect.return_value.__enter__.return_value = fake_conn
            with (
                patch.object(mysql, "create_database_engine", side_effect=[failing_engine, ok_engine]),
                patch.object(mysql, "_is_database_at_head", return_value=False),
                patch.object(mysql.time, "sleep") as sleep_mock,
            ):
                self.assertFalse(runtime._wait_for_database(options, check_schema_head=True))
                failing_engine.dispose.assert_called_once()
                ok_engine.dispose.assert_called_once()
                sleep_mock.assert_called_once_with(0.05)

            # Timeout raises ManagedLocalMySqlError
            with (
                patch.object(mysql, "STARTUP_TIMEOUT_SECONDS", 0.0),
                self.assertRaisesRegex(mysql.ManagedLocalMySqlError, "did not become healthy"),
            ):
                runtime._wait_for_database(options, check_schema_head=False)

    def test_start_and_migrate_skips_alembic_when_existing_db_is_at_head_and_writes_new_port(self) -> None:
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
            self.assertEqual(runtime._read_runtime_state()["port"], 25332)

    def test_start_and_migrate_runs_alembic_when_existing_db_is_behind_head_and_skips_callback_when_adopted(self) -> None:
        with TemporaryDirectory() as directory:
            root = Path(directory)
            mysql_home = root / "mysql-runtime"
            (mysql_home / "bin").mkdir(parents=True)
            (mysql_home / "bin" / "mysqld.exe").write_text("stub", encoding="utf-8")
            runtime = mysql.ManagedLocalMySql(mysql_home=mysql_home, data_root=root / "data")
            runtime._ensure_directories()
            runtime._write_runtime_state(25331)

            existing = DatabaseOptions(url="mysql+pymysql://vsummary_app:secret@127.0.0.1:25331/vsummary")
            started_calls: list[str] = []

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
                runtime.start_and_migrate(on_server_started=lambda: started_calls.append("called"))

            upgrade.assert_called_once_with(existing)
            self.assertEqual(started_calls, [])

    def test_on_server_started_failure_shuts_down_active_port_and_preserves_original_exception(self) -> None:
        with TemporaryDirectory() as directory:
            root = Path(directory)
            mysql_home = root / "mysql-runtime"
            (mysql_home / "bin").mkdir(parents=True)
            (mysql_home / "bin" / "mysqld.exe").write_text("stub", encoding="utf-8")
            runtime = mysql.ManagedLocalMySql(mysql_home=mysql_home, data_root=root / "data")
            runtime._ensure_directories()
            runtime._write_runtime_state(25331)

            restarted = DatabaseOptions(url="mysql+pymysql://vsummary_app:secret@127.0.0.1:25399/vsummary")

            def _fake_start(_opts):
                runtime._owns_server = True
                return restarted, True

            def _broken_preload() -> None:
                raise ImportError("missing fastapi")

            with (
                patch.object(runtime, "_require_database_driver"),
                patch.object(runtime, "_validate_runtime_binary"),
                patch.object(runtime, "_acquire_instance_lock"),
                patch.object(runtime, "_release_instance_lock"),
                patch.object(runtime, "_options_from_state", return_value=restarted),
                patch.object(runtime, "_start_existing_instance", side_effect=_fake_start),
                patch.object(runtime, "_shutdown_server") as shutdown_server,
                patch.object(runtime, "_wait_for_port_to_close") as wait_close,
                patch.object(runtime, "_wait_for_server_exit"),
            ):
                with self.assertRaisesRegex(ImportError, "missing fastapi"):
                    runtime.start_and_migrate(on_server_started=_broken_preload)

            shutdown_server.assert_called_once_with(restarted)
            wait_close.assert_called_once_with(25399)

    def test_fresh_bootstrap_triggers_on_server_started_once(self) -> None:
        with TemporaryDirectory() as directory:
            root = Path(directory)
            mysql_home = root / "mysql-runtime"
            (mysql_home / "bin").mkdir(parents=True)
            (mysql_home / "bin" / "mysqld.exe").write_text("stub", encoding="utf-8")
            runtime = mysql.ManagedLocalMySql(mysql_home=mysql_home, data_root=root / "data")
            calls: list[str] = []

            with (
                patch.object(runtime, "_require_database_driver"),
                patch.object(runtime, "_validate_runtime_binary"),
                patch.object(runtime, "_acquire_instance_lock"),
                patch.object(runtime, "_release_instance_lock"),
                patch.object(mysql, "save_local_mysql_password"),
                patch.object(runtime, "_initialize_data_directory"),
                patch.object(runtime, "_start_server"),
                patch.object(runtime, "_wait_for_database"),
                patch.object(mysql, "upgrade_to_head") as upgrade,
            ):
                runtime.start_and_migrate(on_server_started=lambda: calls.append("started"))

            self.assertEqual(calls, ["started"])
            upgrade.assert_called_once()

    def test_missing_pymysql_driver_is_wrapped_as_managed_mysql_error(self) -> None:
        with patch.object(mysql, "_require_pymysql", side_effect=DatabaseDriverError("PyMySQL missing")):
            with self.assertRaisesRegex(mysql.ManagedLocalMySqlError, "PyMySQL missing"):
                mysql.ManagedLocalMySql._require_database_driver()


if __name__ == "__main__":
    unittest.main()
