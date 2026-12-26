from __future__ import annotations

from types import SimpleNamespace
import unittest
from unittest.mock import Mock

from fastapi.testclient import TestClient

from backend.local.http.app import create_app
from backend.video_summary.infrastructure.persistence.job_repository import SqlJobRepository
from backend.video_summary.infrastructure.persistence.sql_video_workspace import SqlVideoWorkspace
from backend.video_summary.library.models import (
    LibrarySeriesDTO,
    LibraryVideoCardDTO,
    VideoLibraryDTO,
    VideoSummaryDTO,
    WorkspaceDTO,
)
from backend.video_summary.library.usecases import GetVideoSummary, ListVideoLibrary
from tests._api_fixtures import make_api_container, make_workspace_services, mock_service


def _build_client(*, summary_dto: VideoSummaryDTO | None = None, digest_source=None):
    submitted = SimpleNamespace(id="job-123", status="queued")
    job_repo = mock_service(SqlJobRepository, submit=submitted)
    workspace = mock_service(SqlVideoWorkspace, series_digest_source=digest_source)
    library = VideoLibraryDTO(
        WorkspaceDTO("workspace-1", "Test"),
        [LibrarySeriesDTO("s1", "Series 1", [LibraryVideoCardDTO("v1", "Video 1", "v1.mp4", True, "ready")])],
    )
    container = make_api_container(
        job_repository=job_repo,
        services=make_workspace_services(
            list_video_library=mock_service(ListVideoLibrary, run=library),
            get_video_summary=mock_service(GetVideoSummary, run=summary_dto),
            linked_series_workspace=workspace,
        ),
    )
    return TestClient(create_app(container)), job_repo


class MindmapGeneratePreconditionsTests(unittest.TestCase):
    def test_video_mindmap_generate_rejects_missing_summary_without_creating_job(self) -> None:
        client, job_repo = _build_client(summary_dto=None)

        response = client.post("/api/videos/s1/v1/mindmap/generate", json={"max_depth": 3})

        self.assertEqual(response.status_code, 400)
        self.assertIn("请先生成该视频的 AI 概括", response.json()["detail"])
        job_repo.submit.assert_not_called()

    def test_video_mindmap_generate_accepts_video_with_summary(self) -> None:
        summary = VideoSummaryDTO(
            series_id="s1",
            video_id="v1",
            title="Video 1",
            summary={"title": "Video 1", "chapters": []},
        )
        client, job_repo = _build_client(summary_dto=summary)

        response = client.post("/api/videos/s1/v1/mindmap/generate", json={"max_depth": 3})

        self.assertEqual(response.status_code, 202)
        self.assertEqual(response.json()["job_id"], "job-123")
        job_repo.submit.assert_called_once()

    def test_series_mindmap_generate_returns_404_when_series_missing(self) -> None:
        client, job_repo = _build_client(digest_source=None)

        response = client.post("/api/series/missing/mindmap/generate", json={})

        self.assertEqual(response.status_code, 404)
        job_repo.submit.assert_not_called()

    def test_series_mindmap_generate_returns_400_when_no_video_has_summary(self) -> None:
        source = SimpleNamespace(title="Series 1", content="", versions={"v1": None}, summaries=[], stale=False)
        client, job_repo = _build_client(digest_source=source)

        response = client.post("/api/series/s1/mindmap/generate", json={})

        self.assertEqual(response.status_code, 400)
        self.assertIn("请先生成至少一集的 AI 概括", response.json()["detail"])
        job_repo.submit.assert_not_called()

    def test_series_mindmap_generate_accepts_series_with_summarized_video(self) -> None:
        source = SimpleNamespace(title="Series 1", content="", versions={"v1": 1}, summaries=[], stale=False)
        client, job_repo = _build_client(digest_source=source)

        response = client.post("/api/series/s1/mindmap/generate", json={"max_depth": 4})

        self.assertEqual(response.status_code, 202)
        self.assertEqual(response.json()["job_id"], "job-123")
        job_repo.submit.assert_called_once()


if __name__ == "__main__":
    unittest.main()
