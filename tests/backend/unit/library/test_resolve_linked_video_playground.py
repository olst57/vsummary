from __future__ import annotations

import unittest

from backend.video_summary.library.linked_models import LinkedVideo
from backend.video_summary.library.models import LibrarySeriesDTO
from backend.video_summary.library.usecases.linked_videos import ResolveBilibiliVideo, ResolveLinkedVideo


class _Resolver:
    async def resolve_single_video(self, _url):
        return LinkedVideo(
            source_id="BV1example",
            item_index=1,
            title="Example",
            cover_url="",
            duration_seconds=60,
            source_url="https://www.bilibili.com/video/BV1example",
        )


class _Workspace:
    def __init__(self, series):
        self.series = series
        self.upserts = []

    def ensure_playground_series(self):
        existing = next((item for item in self.series if item.kind == "playground"), None)
        if existing is None:
            existing = LibrarySeriesDTO(id="created-playground", title="Playground", videos=[], kind="playground")
            self.series.append(existing)
        return existing.id

    def ensure_bilibili_inbox_series(self):
        existing = next((item for item in self.series if item.kind == "bilibili_inbox"), None)
        if existing is None:
            existing = LibrarySeriesDTO(id="bilibili-inbox", title="B站导入", videos=[], kind="bilibili_inbox")
            self.series.append(existing)
        return existing.id

    def list_series(self):
        return self.series

    def get_linked_series(self, _series_id):
        return None

    def save_linked_series(self, series):
        return series

    def upsert_linked_video(self, *, series_id, video, is_agent_managed=False):
        if not any(item.id == series_id for item in self.series):
            raise LookupError(f"series not found '{series_id}'")
        self.upserts.append((series_id, video, is_agent_managed))
        return True


class _Invalidator:
    def __init__(self):
        self.count = 0

    def invalidate(self):
        self.count += 1


class ResolveLinkedVideoPlaygroundTests(unittest.IsolatedAsyncioTestCase):
    async def test_bilibili_route_creates_playground_series_for_first_video(self):
        workspace = _Workspace([])
        invalidator = _Invalidator()

        await ResolveBilibiliVideo(
            workspace,
            _Resolver(),
            invalidator,
        ).run(url="https://www.bilibili.com/video/BV1example")

        self.assertEqual(len(workspace.upserts), 1)
        self.assertEqual(workspace.upserts[0][0], "created-playground")
        self.assertEqual(workspace.series[0].title, "Playground")
        self.assertEqual(invalidator.count, 1)

    async def test_bilibili_plugin_route_creates_its_dedicated_inbox(self):
        workspace = _Workspace([])
        invalidator = _Invalidator()

        await ResolveBilibiliVideo(
            workspace,
            _Resolver(),
            invalidator,
        ).run_inbox(url="https://www.bilibili.com/video/BV1example")

        self.assertEqual(len(workspace.upserts), 1)
        self.assertEqual(workspace.upserts[0][0], "bilibili-inbox")
        self.assertEqual(workspace.series[0].title, "B站导入")
        self.assertEqual(invalidator.count, 1)

    async def test_first_external_video_creates_playground_series(self):
        workspace = _Workspace([])
        invalidator = _Invalidator()

        await ResolveLinkedVideo(workspace, {"bilibili": _Resolver()}, invalidator).run(
            provider="bilibili",
            url="https://www.bilibili.com/video/BV1example",
        )

        self.assertEqual(len(workspace.upserts), 1)
        self.assertEqual(workspace.upserts[0][0], "created-playground")
        self.assertEqual(workspace.upserts[0][1].video_id, "BV1example")
        self.assertEqual(invalidator.count, 1)

    async def test_external_video_reuses_existing_playground_series(self):
        workspace = _Workspace([
            LibrarySeriesDTO(id="existing-playground", title="Playground", videos=[], kind="playground"),
        ])

        await ResolveLinkedVideo(workspace, {"bilibili": _Resolver()}, _Invalidator()).run(
            provider="bilibili",
            url="https://www.bilibili.com/video/BV1example",
        )

        self.assertEqual(len(workspace.upserts), 1)
        self.assertEqual(workspace.upserts[0][0], "existing-playground")

    async def test_duplicate_upsert_returning_false_skips_invalidation(self):
        workspace = _Workspace([
            LibrarySeriesDTO(id="existing-playground", title="Playground", videos=[], kind="playground"),
        ])
        workspace.upsert_linked_video = lambda **_kwargs: False
        invalidator = _Invalidator()

        await ResolveBilibiliVideo(workspace, _Resolver(), invalidator).run(
            url="https://www.bilibili.com/video/BV1example",
        )

        self.assertEqual(invalidator.count, 0)


if __name__ == "__main__":
    unittest.main()
