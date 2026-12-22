from __future__ import annotations

import os
from pathlib import Path
import sys
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import Mock, patch

from backend.local.persistence import local_credentials as credentials
from backend.local.persistence import managed_mysql as mysql


class PlatformRuntimeTests(unittest.TestCase):
    def test_first_credential_failure_can_be_retried_on_the_next_launch(self):
        with TemporaryDirectory() as directory:
            root = Path(directory)
            runtime = mysql.ManagedLocalMySql(mysql_home=root / "runtime", data_root=root / "data")
            runtime._mysqld_path().parent.mkdir(parents=True)
            runtime._mysqld_path().write_text("test binary")

            def save_password(path, password):
                path.write_text("test credential reference")

            def initialize():
                (runtime.paths.data_dir / "auto.cnf").write_text("[auto]\n")

            with patch.object(runtime, "_initialize_data_directory", side_effect=initialize) as init, patch.object(
                mysql, "save_local_mysql_password", side_effect=credentials.LocalCredentialError("keychain denied")
            ):
                with self.assertRaisesRegex(mysql.ManagedLocalMySqlError, "keychain denied"):
                    runtime.start_and_migrate()
                init.assert_not_called()
            self.assertFalse(runtime._is_initialized())
            self.assertFalse(runtime.paths.credential_path.exists())

            # A fresh process sees the same directory after the user unlocks
            # Keychain. No database reset or removal of user files is needed.
            retried = mysql.ManagedLocalMySql(mysql_home=runtime._mysql_home, data_root=runtime.paths.root)
            with patch.object(retried, "_initialize_data_directory", side_effect=initialize), patch.object(
                mysql, "save_local_mysql_password", side_effect=save_password
            ), patch.object(retried, "_start_server"), patch.object(retried, "_wait_for_database"), patch.object(
                mysql, "upgrade_to_head"
            ) as migrate:
                try:
                    options = retried.start_and_migrate()
                    self.assertEqual(options.parsed_url.database, mysql.LOCAL_DATABASE_NAME)
                    self.assertTrue(retried._is_initialized())
                    self.assertTrue(retried.paths.runtime_state_path.is_file())
                    migrate.assert_called_once_with(options)
                finally:
                    retried.stop()

    def test_missing_credentials_do_not_reinitialize_an_existing_database(self):
        with TemporaryDirectory() as directory:
            root = Path(directory)
            runtime = mysql.ManagedLocalMySql(mysql_home=root / "runtime", data_root=root / "data")
            runtime._mysqld_path().parent.mkdir(parents=True)
            runtime._mysqld_path().write_text("test binary")
            runtime._ensure_directories()
            (runtime.paths.data_dir / "auto.cnf").write_text("existing database")
            with patch.object(runtime, "_initialize_data_directory") as init, patch.object(
                mysql, "save_local_mysql_password"
            ) as save:
                with self.assertRaisesRegex(mysql.ManagedLocalMySqlError, "credentials are unavailable"):
                    runtime.start_and_migrate()
                init.assert_not_called()
                save.assert_not_called()
            self.assertEqual((runtime.paths.data_dir / "auto.cnf").read_text(), "existing database")

    def test_macos_shutdown_reaps_its_child_instead_of_polling_a_zombie(self):
        runtime = mysql.ManagedLocalMySql(mysql_home=Path("runtime"), data_root=Path("data"))
        runtime._process = Mock(pid=123)
        with patch.object(sys, "platform", "darwin"), patch.object(mysql, "_process_is_running") as probe:
            runtime._wait_for_server_exit(123)
        runtime._process.wait.assert_called_once_with(timeout=15.0)
        probe.assert_not_called()

    def test_macos_data_root_does_not_need_localappdata(self):
        with patch.object(sys, "platform", "darwin"), patch.dict(
            os.environ, {"VSUMMARY_DATA": "", "LOCALAPPDATA": ""}
        ):
            self.assertEqual(mysql._default_data_root(), Path.home() / "Library/Application Support/VSummary")

    def test_windows_binary_names_are_preserved(self):
        runtime = mysql.ManagedLocalMySql(mysql_home=Path("runtime"), data_root=Path("data"))
        with patch.object(sys, "platform", "win32"):
            self.assertEqual(runtime._mysqld_path(), Path("runtime/bin/mysqld.exe"))
        with patch.object(sys, "platform", "darwin"):
            self.assertEqual(runtime._mysqld_path(), Path("runtime/bin/mysqld"))

    @unittest.skipIf(sys.platform == "win32", "POSIX file lock")
    def test_second_instance_cannot_lock_the_same_data_directory(self):
        with TemporaryDirectory() as directory:
            first = mysql.ManagedLocalMySql(mysql_home=Path(directory), data_root=Path(directory) / "data")
            second = mysql.ManagedLocalMySql(mysql_home=Path(directory), data_root=first.paths.root)
            first._ensure_directories()
            first._acquire_instance_lock()
            try:
                with self.assertRaisesRegex(mysql.ManagedLocalMySqlError, "Another VSummary"):
                    second._acquire_instance_lock()
            finally:
                first._release_instance_lock()
            second._acquire_instance_lock()
            second._release_instance_lock()

    def test_keychain_reference_file_does_not_contain_the_password(self):
        with TemporaryDirectory() as directory, patch.object(sys, "platform", "darwin"):
            path = Path(directory) / "credentials.keychain"
            with patch.object(credentials, "_keychain_password", return_value="private-password") as keychain:
                credentials.save_local_mysql_password(path, "private-password")
                self.assertNotIn("private-password", path.read_text())
                self.assertEqual(credentials.load_local_mysql_password(path), "private-password")
                self.assertEqual(keychain.call_count, 2)

    def test_keychain_failure_does_not_leave_a_success_reference(self):
        with TemporaryDirectory() as directory, patch.object(sys, "platform", "darwin"):
            path = Path(directory) / "credentials.keychain"
            with patch.object(credentials, "_keychain_password", side_effect=credentials.LocalCredentialError("locked")):
                with self.assertRaises(credentials.LocalCredentialError):
                    credentials.save_local_mysql_password(path, "password")
            self.assertFalse(path.exists())

    def test_managed_mysql_enforces_utc_and_disables_x_plugin_on_windows(self):
        with TemporaryDirectory() as directory, patch.object(sys, "platform", "win32"), patch.dict(
            "os.environ", {}, clear=False
        ):
            import os

            os.environ.pop("VSUMMARY_DEBUG_DB", None)
            root = Path(directory)
            runtime = mysql.ManagedLocalMySql(mysql_home=root / "mysql", data_root=root / "data")
            runtime._ensure_directories()
            with patch.object(mysql.subprocess, "Popen") as popen:
                runtime._start_server(port=33071, init_file=None)
            args = popen.call_args.args[0]
            self.assertEqual(args[1], "--no-defaults")
            self.assertIn("--default-time-zone=+00:00", args)
            self.assertIn("--mysqlx=0", args)
            self.assertIn("--bind-address=127.0.0.1", args)
            self.assertIn("--performance-schema=OFF", args)
            self.assertIn("--skip-log-bin", args)
            self.assertIn("--innodb-buffer-pool-size=64M", args)
            self.assertIn("--max-connections=64", args)
            self.assertIn("--table-open-cache=400", args)
            self.assertIn("--temptable-max-ram=64M", args)
            self.assertNotIn("--table-definition-cache=256", args)

            with patch.dict("os.environ", {"VSUMMARY_DEBUG_DB": "1"}), patch.object(
                mysql.subprocess, "Popen"
            ) as debug_popen:
                runtime._start_server(port=33071, init_file=None)
            debug_args = debug_popen.call_args.args[0]
            self.assertNotIn("--performance-schema=OFF", debug_args)

    def test_local_server_sets_openblas_default_without_overriding_user_env(self):
        import os
        import subprocess

        repo_src = str(Path(__file__).resolve().parents[4] / "src")
        base_env = {
            k: v
            for k, v in os.environ.items()
            if k.upper() not in {"OPENBLAS_NUM_THREADS", "OMP_NUM_THREADS", "MKL_NUM_THREADS"}
        }
        base_env["PYTHONPATH"] = repo_src + (os.pathsep + base_env["PYTHONPATH"] if base_env.get("PYTHONPATH") else "")
        probe = (
            "import os, backend.local.http.server; "
            "print(os.environ.get('OPENBLAS_NUM_THREADS'), os.environ.get('OMP_NUM_THREADS'), os.environ.get('MKL_NUM_THREADS'))"
        )
        default_run = subprocess.run([sys.executable, "-c", probe], env=base_env, capture_output=True, text=True, check=True)
        self.assertEqual(default_run.stdout.strip(), "1 None None")

        custom_env = {**base_env, "OPENBLAS_NUM_THREADS": "4"}
        custom_run = subprocess.run([sys.executable, "-c", probe], env=custom_env, capture_output=True, text=True, check=True)
        self.assertEqual(custom_run.stdout.strip(), "4 None None")

    def test_database_engine_sets_session_utc_time_zone(self):
        from backend.video_summary.infrastructure.persistence import database

        options = database.DatabaseOptions(url="mysql+pymysql://u:p@127.0.0.1:3306/vsummary")
        with patch.object(database, "_require_pymysql"), patch.object(database, "create_engine") as create_engine:
            database.create_database_engine(options)
        kwargs = create_engine.call_args.kwargs
        self.assertEqual(kwargs.get("connect_args"), {"init_command": "SET time_zone = '+00:00'"})

    def test_job_snapshot_and_durable_status_share_identical_utc_timestamps(self):
        from datetime import datetime, timezone
        from types import SimpleNamespace
        from backend.api.adapters.job_status import durable_status
        from backend.core.jobs import job_snapshot_payload

        # MySQL DATETIME returned by PyMySQL is naive UTC once session time_zone='+00:00'.
        naive_utc_start = datetime(2026, 12, 14, 11, 30, 32)
        naive_utc_event = datetime(2026, 12, 14, 11, 31, 2)
        expected_ts = datetime(2026, 12, 14, 11, 30, 32, tzinfo=timezone.utc).timestamp()

        job = SimpleNamespace(
            id="job-1",
            workspace_id="ws-1",
            actor_id="local-user",
            parent_job_id=None,
            resource_type="video",
            resource_id="vid-1",
            operation="generate_summary",
            status="running",
            attempt_count=1,
            max_attempts=3,
            cancel_requested=False,
            failure_code=None,
            failure_detail=None,
            result_content_version=None,
            created_at=naive_utc_start,
            started_at=naive_utc_start,
            finished_at=None,
            accounting_status="none",
        )
        event = SimpleNamespace(
            sequence=1,
            status="running",
            stage="transcribe",
            progress=40,
            detail="working",
            occurred_at=naive_utc_event,
        )

        class _Repo:
            def latest_for_resource(self, **_kwargs):
                return job

            def events(self, *_args, **_kwargs):
                return [event]

            def children(self, *_args, **_kwargs):
                return []

        payload = job_snapshot_payload(job)
        status = durable_status(_Repo(), workspace_id="ws-1", resource_id="vid-1", operations=("generate_summary",))
        self.assertEqual(payload["started_at"], expected_ts)
        self.assertEqual(status["started_at"], expected_ts)
        self.assertEqual(status["elapsed_seconds"], 30.0)
        self.assertEqual(payload["created_at"], "2026-12-14T11:30:32+00:00")


if __name__ == "__main__":
    unittest.main()
