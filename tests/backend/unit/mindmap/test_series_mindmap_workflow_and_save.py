from __future__ import annotations

import shutil
import tempfile
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

from backend.agent.memory.context import AgentContext
from backend.agent.schemas.tool_calls import OpenMindmapCall
from backend.video_summary.infrastructure.persistence.sql_video_workspace import SqlVideoWorkspace
from backend.video_summary.infrastructure.series_mindmap_workflow import ConfiguredSeriesMindmapWorkflow
from backend.video_summary.tools.mindmap import execute_open_mindmap


class SeriesMindmapWorkflowAndPersistenceTests(unittest.TestCase):
    def test_series_mindmap_workflow_ensures_settings_file_from_example(self) -> None:
        repo_example = Path(__file__).resolve().parents[4] / "config" / "settings.toml.example"
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            config_dir = root / "config"
            config_dir.mkdir(parents=True)
            shutil.copy2(repo_example, config_dir / "settings.toml.example")

            workflow = ConfiguredSeriesMindmapWorkflow(root)
            self.assertFalse((config_dir / "settings.toml").exists())

            sentinel_app = object()
            with patch(
                "backend.video_summary.infrastructure.series_mindmap_workflow.build_series_mindmap_application",
                return_value=sentinel_app,
            ) as build_mock:
                resolved = workflow._get_application()

            self.assertIs(resolved, sentinel_app)
            self.assertTrue((config_dir / "settings.toml").exists())
            build_mock.assert_called_once()

    def test_save_series_mindmap_raises_lookup_error_when_series_missing(self) -> None:
        class _ScalarNone:
            def scalar(self):
                return None

        class _FakeSession:
            def __enter__(self):
                return self

            def __exit__(self, *_args):
                return None

            def execute(self, *_args, **_kwargs):
                return _ScalarNone()

        class _FakeSessions:
            def begin(self):
                return _FakeSession()

        with tempfile.TemporaryDirectory() as tmp:
            workspace = SqlVideoWorkspace(
                session_factory=_FakeSessions(),
                blob_store=Mock(),
                cache_root=Path(tmp),
                workspace_id="ws-1",
            )
            with patch(
                "backend.video_summary.infrastructure.persistence.sql_video_workspace.require_execution_lease"
            ):
                with self.assertRaisesRegex(LookupError, "Series does not exist"):
                    workspace.save_series_mindmap("missing-series", mindmap={"id": "root", "title": "R", "children": []})

    def test_execute_open_mindmap_returns_open_mindmap_action_payload(self) -> None:
        result = execute_open_mindmap(
            OpenMindmapCall(),
            AgentContext(session_id="video|s1|v1", scope_type="video", series_id="s1", video_id="v1"),
        )
        self.assertEqual(result.status, "ok")
        self.assertEqual(result.payload, {"action": "open_mindmap"})


if __name__ == "__main__":
    unittest.main()
