from __future__ import annotations

import asyncio
import json
import shutil
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock

from fastapi.testclient import TestClient

from backend.core.preferences import bind_user_preferences
from backend.local.http.app import create_app
from backend.video_summary.infrastructure.config.settings import load_settings
from backend.video_summary.infrastructure.config.settings_service import (
    SettingsService,
    SettingsValidationError,
)
from backend.video_summary.infrastructure.config.user_preferences import load_effective_settings
from backend.video_summary.infrastructure.persistence.job_repository import SqlJobRepository
from backend.video_summary.infrastructure.persistence.sql_generation_adapters import (
    SqlBackedVideoSummaryGenerator,
)
from backend.video_summary.infrastructure.persistence.sql_video_workspace import SqlVideoWorkspace
from backend.video_summary.library.models import (
    LibrarySeriesDTO,
    LibraryVideoCardDTO,
    VideoLibraryDTO,
    VideoSourceDTO,
    WorkspaceDTO,
)
from backend.video_summary.library.usecases import GetVideoSource, ListVideoLibrary
from tests._api_fixtures import make_api_container, make_workspace_services, mock_service


def _seed_settings_dir(tmp: str) -> tuple[Path, Path]:
    repo_example = Path(__file__).resolve().parents[4] / "config" / "settings.toml.example"
    root = Path(tmp)
    config_dir = root / "config"
    config_dir.mkdir(parents=True)
    config_path = config_dir / "settings.toml"
    shutil.copy2(repo_example, config_path)
    return root, config_path


class DefaultAiSummaryTemplateBackendTests(unittest.TestCase):
    def test_legacy_settings_missing_or_invalid_template_falls_back_to_general(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root, config_path = _seed_settings_dir(tmp)
            # Remove ai_summary_template line to simulate older settings.toml
            original = config_path.read_text(encoding="utf-8")
            without_field = "\n".join(
                line for line in original.splitlines() if not line.strip().startswith("ai_summary_template")
            )
            config_path.write_text(without_field + "\n", encoding="utf-8")
            self.assertEqual(load_settings(config_path, root).generation.ai_summary_template, "general")

            # Hand-edited invalid value falls back cleanly to "general" without crashing startup
            config_path.write_text(
                without_field.replace("[generation]", '[generation]\nai_summary_template = "unknown_custom_style"') + "\n",
                encoding="utf-8",
            )
            self.assertEqual(load_settings(config_path, root).generation.ai_summary_template, "general")

    def test_settings_service_persists_ai_summary_template_and_rejects_invalid_api_value(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root, config_path = _seed_settings_dir(tmp)
            fw_mgr = Mock()
            fw_mgr.is_supported.return_value = True
            rag_mgr = Mock()
            rag_mgr.is_downloaded.return_value = True
            service = SettingsService(
                config_path=config_path,
                root_dir=root,
                faster_whisper_model_manager=fw_mgr,
                rag_model_manager=rag_mgr,
            )
            current = service.get_workspace_settings()
            self.assertEqual(current.ai_summary_template, "general")

            updated = service.update_workspace_settings(
                theme=current.theme,
                show_takeaways=current.show_takeaways,
                transcript_enhancement_enabled=current.transcript_enhancement_enabled,
                asr_model_quality=current.asr_model_quality,
                transcription_mode=current.transcription_mode,
                rag_embedding_device=current.rag_embedding_device,
                rag_max_hits=current.rag_max_hits,
                rag_rerank_enabled=False,
                window_tokens=current.window_tokens,
                answer_detail_level=current.answer_detail_level,
                reasoning_effort=current.reasoning_effort,
                video_generation_concurrency=current.video_generation_concurrency,
                web_search_enabled=current.web_search_enabled,
                ai_summary_template="detailed",
            )
            self.assertEqual(updated.ai_summary_template, "detailed")
            self.assertEqual(load_settings(config_path, root).generation.ai_summary_template, "detailed")

            with self.assertRaises(SettingsValidationError):
                service.update_workspace_settings(
                    theme=current.theme,
                    show_takeaways=current.show_takeaways,
                    transcript_enhancement_enabled=current.transcript_enhancement_enabled,
                    asr_model_quality=current.asr_model_quality,
                    transcription_mode=current.transcription_mode,
                    rag_embedding_device=current.rag_embedding_device,
                    rag_max_hits=current.rag_max_hits,
                    rag_rerank_enabled=False,
                    window_tokens=current.window_tokens,
                    answer_detail_level=current.answer_detail_level,
                    reasoning_effort=current.reasoning_effort,
                    video_generation_concurrency=current.video_generation_concurrency,
                    web_search_enabled=current.web_search_enabled,
                    ai_summary_template="invalid_style",
                )

    def test_sql_generator_hot_reloads_local_default_and_respects_priority_chain(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root, config_path = _seed_settings_dir(tmp)
            source_file = root / "sample.mp4"
            source_file.write_bytes(b"mp4")

            seen_templates: list[str] = []

            async def fake_workflow_run(_source_path, output_dir: Path, **kwargs):
                seen_templates.append(str(kwargs["ai_summary_template"]))
                output_dir.mkdir(parents=True, exist_ok=True)
                (output_dir / "transcript.cleaned.json").write_text(
                    json.dumps({"language": "zh", "duration_seconds": 10.0, "segments": []}),
                    encoding="utf-8",
                )
                (output_dir / "summary.json").write_text(
                    json.dumps({"title": "T", "chapters": []}),
                    encoding="utf-8",
                )

            workspace = Mock()
            workspace.get_video_source.return_value = VideoSourceDTO(
                series_id="s1",
                video_id="v1",
                source_name="sample.mp4",
                source_path=source_file,
                processed=False,
                output_dir=root / "out",
                title="Sample",
            )
            workspace.cache_root = root / "cache"
            workspace.get_saved_visual_paths.return_value = []
            workspace.publish_generated_content = Mock()
            workflow = Mock()
            workflow.run = AsyncMock(side_effect=fake_workflow_run)

            generator = SqlBackedVideoSummaryGenerator(
                workspace=workspace,
                workflow=workflow,
                temp_root=root / "tmp",
                default_ai_summary_template=lambda: load_effective_settings(config_path, root).generation.ai_summary_template,
            )

            # 1. Initial local settings default ("general")
            asyncio.run(generator.run(series_id="s1", video_id="v1"))
            self.assertEqual(seen_templates[-1], "general")

            # 2. Hot-update settings.toml without recreating generator -> takes effect immediately
            updated_toml = config_path.read_text(encoding="utf-8").replace(
                'ai_summary_template = "general"',
                'ai_summary_template = "detailed"',
            )
            config_path.write_text(updated_toml, encoding="utf-8")
            asyncio.run(generator.run(series_id="s1", video_id="v1"))
            self.assertEqual(seen_templates[-1], "detailed")

            # 3. Cloud user preference overrides local settings when no explicit arg
            with bind_user_preferences({"ai_summary_template": "academic"}):
                asyncio.run(generator.run(series_id="s1", video_id="v1"))
                self.assertEqual(seen_templates[-1], "academic")

                # 4. Explicit arg (even "general") overrides both Cloud preference and local default
                asyncio.run(generator.run(series_id="s1", video_id="v1", ai_summary_template="general"))
                self.assertEqual(seen_templates[-1], "general")

            # 5. Explicit arg overrides local default
            asyncio.run(generator.run(series_id="s1", video_id="v1", ai_summary_template="tutorial"))
            self.assertEqual(seen_templates[-1], "tutorial")

    def test_video_generation_routes_omit_default_template_unless_explicitly_passed(self) -> None:
        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmp:
            root = Path(tmp)
            source_file = root / "v1.mp4"
            source_file.write_bytes(b"video")

            submitted = SimpleNamespace(id="job-1", status="queued")
            job_repo = mock_service(SqlJobRepository, submit=submitted)
            source_dto = VideoSourceDTO(
                series_id="s1",
                video_id="v1",
                source_name="v1.mp4",
                source_path=source_file,
                processed=False,
                output_dir=root / "workspace" / "s1" / "v1",
                title="V1",
            )
            library = VideoLibraryDTO(
                WorkspaceDTO("workspace-1", "Test"),
                [LibrarySeriesDTO("s1", "Series 1", [LibraryVideoCardDTO("v1", "V1", "v1.mp4", False, "ready")])],
            )
            container = make_api_container(
                job_repository=job_repo,
                services=make_workspace_services(
                    list_video_library=mock_service(ListVideoLibrary, run=library),
                    get_video_source=mock_service(GetVideoSource, run=source_dto),
                    linked_series_workspace=mock_service(SqlVideoWorkspace),
                ),
            )
            client = TestClient(create_app(container))

            # Full video generation with omitted ai_summary_template -> None (follows live default)
            resp = client.post("/api/videos/s1/v1/generate", json={})
            self.assertEqual(resp.status_code, 202)
            self.assertIsNone(job_repo.submit.call_args.kwargs["request_payload"]["ai_summary_template"])

            # Explicit "general" is preserved as explicit override
            resp = client.post("/api/videos/s1/v1/generate", json={"ai_summary_template": "general"})
            self.assertEqual(resp.status_code, 202)
            self.assertEqual(job_repo.submit.call_args.kwargs["request_payload"]["ai_summary_template"], "general")

            # Standalone AI summary generation with omitted template -> None (follows live default)
            resp = client.post("/api/videos/s1/v1/ai-summary/generate", json={})
            self.assertEqual(resp.status_code, 202)
            self.assertIsNone(job_repo.submit.call_args.kwargs["request_payload"]["template"])

            # Restore automatic transcript and generate -> None (follows live default)
            resp = client.post("/api/videos/s1/v1/transcript/restore-auto-and-generate")
            self.assertEqual(resp.status_code, 202)
            self.assertIsNone(job_repo.submit.call_args.kwargs["request_payload"]["ai_summary_template"])


if __name__ == "__main__":
    unittest.main()
