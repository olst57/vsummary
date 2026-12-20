from __future__ import annotations

import asyncio
import json
from pathlib import Path
from types import SimpleNamespace

import pytest

from backend.video_summary.infrastructure.persistence.sql_generation_adapters import (
    SqlBackedVideoSummaryGenerator,
)


class _FakeWorkspace:
    def __init__(self, root: Path, source_path: Path) -> None:
        self.cache_root = root / "cache"
        self._source_path = source_path
        self.saved_generated_artifacts: list[tuple[str, str, Path, str]] = []
        self.published_manual: list[tuple[str, str, dict[str, object], str]] = []

    def get_video_source(self, series_id: str, video_id: str) -> SimpleNamespace:
        return SimpleNamespace(
            source_path=self._source_path,
            source_url="",
            title="Demo Video",
        )

    def _publish_manual_content(self, series_id: str, video_id: str, payload: dict[str, object], reason: str) -> None:
        self.published_manual.append((series_id, video_id, payload, reason))

    def save_binary_artifact(self, *, video_id: str, kind: str, source_path: Path) -> None:
        pass

    def save_generated_artifact(self, *, video_id: str, kind: str, source_path: Path, media_type: str) -> str:
        assert source_path.is_file(), f"Missing artifact file: {source_path}"
        self.saved_generated_artifacts.append((video_id, kind, source_path, media_type))
        return source_path.name


class _FakeWorkflow:
    def __init__(self, *, write_grids_to_cache: bool = True) -> None:
        self._write_grids_to_cache = write_grids_to_cache

    async def run(self, source_path: Path, output_dir: Path, *, cache_dir: Path, **kwargs: object) -> None:
        output_dir.mkdir(parents=True, exist_ok=True)
        (output_dir / "transcript.cleaned.json").write_text(
            json.dumps({"language": "zh", "duration_seconds": 30, "segments": []}),
            encoding="utf-8",
        )
        (output_dir / "summary.json").write_text(
            json.dumps({"title": "Demo", "chapters": []}),
            encoding="utf-8",
        )
        if self._write_grids_to_cache:
            pool_dir = cache_dir / "visual_frame_pool" / "grid-6"
            grids_dir = pool_dir / "grids"
            grids_dir.mkdir(parents=True, exist_ok=True)
            (grids_dir / "grid-01.jpg").write_bytes(b"\xff\xd8\xff\xd9")
            (grids_dir / "grid-02.jpg").write_bytes(b"\xff\xd8\xff\xd9")
            (pool_dir / "manifest.json").write_text(
                json.dumps(
                    {
                        "max_input_images": 6,
                        "images": ["grid-01.jpg", "grid-02.jpg"],
                        "timestamps": [[1.0], [15.0]],
                    }
                ),
                encoding="utf-8",
            )


def test_persists_visual_frame_pool_from_cache_dir_grids_subdir(tmp_path: Path) -> None:
    source_path = tmp_path / "video.mp4"
    source_path.write_bytes(b"mp4")
    workspace = _FakeWorkspace(tmp_path, source_path)
    generator = SqlBackedVideoSummaryGenerator(
        workspace=workspace,
        workflow=_FakeWorkflow(write_grids_to_cache=True),
        temp_root=tmp_path / "temp",
    )

    asyncio.run(generator.run(series_id="series-1", video_id="video-1"))

    saved_kinds = [(kind, path.name, media_type) for _, kind, path, media_type in workspace.saved_generated_artifacts]
    assert saved_kinds == [
        ("visual_frame", "grid-01.jpg", "image/jpeg"),
        ("visual_frame", "grid-02.jpg", "image/jpeg"),
        ("visual_frame_manifest", "manifest.json", "application/json"),
    ]


def test_rejects_traversal_filename_in_visual_frame_pool_manifest(tmp_path: Path) -> None:
    source_path = tmp_path / "video.mp4"
    source_path.write_bytes(b"mp4")
    workspace = _FakeWorkspace(tmp_path, source_path)
    bad_pool_dir = workspace.cache_root / "generation-stages" / "video-1" / "visual_frame_pool" / "grid-6"
    bad_pool_dir.mkdir(parents=True, exist_ok=True)
    (bad_pool_dir / "manifest.json").write_text(
        json.dumps({"images": ["../escape.jpg"]}),
        encoding="utf-8",
    )
    generator = SqlBackedVideoSummaryGenerator(
        workspace=workspace,
        workflow=_FakeWorkflow(write_grids_to_cache=False),
        temp_root=tmp_path / "temp",
    )

    with pytest.raises(ValueError, match="Invalid visual frame-pool filename"):
        asyncio.run(generator.run(series_id="series-1", video_id="video-1"))
