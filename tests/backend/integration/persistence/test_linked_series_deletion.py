from concurrent.futures import ThreadPoolExecutor
from dataclasses import replace
import json

import pytest
from sqlalchemy import text

from backend.core.ids import new_ulid
from backend.video_summary.infrastructure.persistence.control_plane_repository import SqlControlPlaneRepository
from backend.video_summary.infrastructure.persistence.file_blob_store import FileBlobStore
from backend.video_summary.infrastructure.persistence.sql_video_workspace import SqlVideoWorkspace
from backend.video_summary.library.linked_models import LinkedSeries, LinkedVideo


def _linked_video(source_id: str, title: str, *, item_index: int = 1) -> LinkedVideo:
    return LinkedVideo(
        source_id=source_id,
        item_index=item_index,
        title=title,
        cover_url="",
        duration_seconds=60,
        source_url=f"https://www.bilibili.com/video/{source_id}" + (f"?p={item_index}" if item_index > 1 else ""),
    )


def _workspace(sessions, root):
    control = SqlControlPlaneRepository(sessions)
    workspace_id = control.create_workspace(owner_scope_id=f"inbox-{new_ulid()}", title="Inbox workspace")
    series_id = control.create_series(workspace_id=workspace_id, title="B站导入", position=0)
    workspace = SqlVideoWorkspace(
        session_factory=sessions,
        blob_store=FileBlobStore(root / "blobs"),
        cache_root=root / "cache",
        workspace_id=workspace_id,
    )
    return workspace, series_id


def test_deleting_a_link_keeps_it_out_of_the_next_import(mysql_sessions, tmp_path):
    """Deleting an inbox item must also drop it from the linked-series manifest.

    The manifest is what the next browser-extension import replays; a stale entry
    recreates the row the user just deleted (the reported "deleted videos come
    back after importing a new one" bug).
    """

    workspace, series_id = _workspace(mysql_sessions, tmp_path)
    workspace.save_linked_series(
        LinkedSeries(
            series_id=series_id,
            title="B站导入",
            cover_url="",
            source_url="",
            videos=[
                _linked_video("BV1deletedA", "Delete me"),
                _linked_video("BV1keptB", "Keep me"),
            ],
        )
    )
    cards = next(series for series in workspace.list_series() if series.id == series_id).videos
    deleted = next(card for card in cards if card.title == "Delete me")

    assert workspace.delete_video(series_id, deleted.id) is True

    current = workspace.get_linked_series(series_id)
    assert [video.title for video in current.videos] == ["Keep me"]

    # The extension importing one more video re-saves the manifest it just read.
    workspace.save_linked_series(
        replace(current, videos=[*current.videos, _linked_video("BV1newC", "New import")])
    )

    titles = [video.title for series in workspace.list_series() if series.id == series_id for video in series.videos]
    assert titles == ["Keep me", "New import"]


def test_deleting_a_plain_video_leaves_linked_manifests_untouched(mysql_sessions, tmp_path):
    """A video without a platform id never matches a manifest entry."""

    workspace, series_id = _workspace(mysql_sessions, tmp_path)
    workspace.save_linked_series(
        LinkedSeries(
            series_id=series_id,
            title="B站导入",
            cover_url="",
            source_url="",
            videos=[_linked_video("BV1keptB", "Keep me")],
        )
    )
    control = SqlControlPlaneRepository(mysql_sessions)
    local_video_id = control.create_video(series_id=series_id, title="Local file", source_kind="local")

    assert workspace.delete_video(series_id, local_video_id) is True
    assert [video.title for video in workspace.get_linked_series(series_id).videos] == ["Keep me"]


def test_upsert_linked_video_supports_reimport_and_preserves_custom_titles(mysql_sessions, tmp_path):
    workspace, series_id = _workspace(mysql_sessions, tmp_path)
    inbox_id = workspace.ensure_bilibili_inbox_series()
    assert workspace.rename_series(inbox_id, "我的自定义收件箱") is True

    first = _linked_video("BV1firstA", "Original A")
    second = _linked_video("BV1secondB", "Original B")
    assert workspace.upsert_linked_video(series_id=inbox_id, video=first) is True
    assert workspace.upsert_linked_video(series_id=inbox_id, video=second) is True

    inbox = next(item for item in workspace.list_series() if item.id == inbox_id)
    assert inbox.title == "我的自定义收件箱"
    assert inbox.kind == "bilibili_inbox"
    first_card = next(card for card in inbox.videos if card.source_id == "BV1firstA")
    assert workspace.rename_video(inbox_id, first_card.id, "自定义视频标题") is True

    # Duplicate upsert is idempotent and must preserve both series and video custom titles.
    assert workspace.upsert_linked_video(series_id=inbox_id, video=_linked_video("BV1firstA", "New Remote Title")) is False
    inbox_after_dup = next(item for item in workspace.list_series() if item.id == inbox_id)
    assert inbox_after_dup.title == "我的自定义收件箱"
    assert next(card for card in inbox_after_dup.videos if card.id == first_card.id).title == "自定义视频标题"

    # Deleting second video and importing a third via upsert_linked_video keeps second deleted.
    second_card = next(card for card in inbox_after_dup.videos if card.source_id == "BV1secondB")
    assert workspace.delete_video(inbox_id, second_card.id) is True
    assert workspace.upsert_linked_video(series_id=inbox_id, video=_linked_video("BV1thirdC", "Import C")) is True
    titles = {card.title for card in next(item for item in workspace.list_series() if item.id == inbox_id).videos}
    assert titles == {"自定义视频标题", "Import C"}

    # Explicitly re-importing the previously deleted video restores it cleanly.
    assert workspace.upsert_linked_video(series_id=inbox_id, video=_linked_video("BV1secondB", "Reimported B")) is True
    titles_after_reimport = {card.title for card in next(item for item in workspace.list_series() if item.id == inbox_id).videos}
    assert titles_after_reimport == {"自定义视频标题", "Import C", "Reimported B"}

    with pytest.raises(LookupError):
        workspace.upsert_linked_video(series_id="missing-series", video=first)
    assert series_id


def test_deleting_multipart_bilibili_video_only_drops_matching_part(mysql_sessions, tmp_path):
    workspace, series_id = _workspace(mysql_sessions, tmp_path)
    p1 = _linked_video("BV1multi", "Part 1", item_index=1)
    p2 = _linked_video("BV1multi", "Part 2", item_index=2)
    assert workspace.upsert_linked_video(series_id=series_id, video=p1) is True
    assert workspace.upsert_linked_video(series_id=series_id, video=p2) is True

    cards = next(item for item in workspace.list_series() if item.id == series_id).videos
    p2_card = next(card for card in cards if card.title == "Part 2")
    assert workspace.delete_video(series_id, p2_card.id) is True

    assert workspace.upsert_linked_video(series_id=series_id, video=_linked_video("BV1other", "Other")) is True
    remaining = next(item for item in workspace.list_series() if item.id == series_id).videos
    assert {card.title for card in remaining} == {"Part 1", "Other"}
    assert [video.video_id for video in workspace.get_linked_series(series_id).videos] == ["BV1multi", "BV1other"]


def test_malformed_manifest_entries_do_not_block_delete_or_upsert(mysql_sessions, tmp_path):
    workspace, series_id = _workspace(mysql_sessions, tmp_path)
    assert workspace.upsert_linked_video(series_id=series_id, video=_linked_video("BV1validA", "Valid A")) is True

    with mysql_sessions.begin() as session:
        raw = session.execute(
            text("SELECT payload FROM linked_series_metadata WHERE series_id=:series"),
            {"series": series_id},
        ).scalar()
        payload = json.loads(raw) if isinstance(raw, str) else dict(raw)
        payload["videos"].extend(["corrupt-string-entry", {"source_id": "BV1broken", "item_index": "not-an-int"}])
        session.execute(
            text("UPDATE linked_series_metadata SET payload=CAST(:payload AS JSON) WHERE series_id=:series"),
            {"series": series_id, "payload": json.dumps(payload, ensure_ascii=False)},
        )

    assert workspace.upsert_linked_video(series_id=series_id, video=_linked_video("BV1validB", "Valid B")) is True
    cards = next(item for item in workspace.list_series() if item.id == series_id).videos
    valid_a = next(card for card in cards if card.source_id == "BV1validA")
    assert workspace.delete_video(series_id, valid_a.id) is True
    remaining = next(item for item in workspace.list_series() if item.id == series_id).videos
    assert [card.title for card in remaining] == ["Valid B"]


def test_upsert_linked_video_restores_soft_deleted_row_and_heals_manifest(mysql_sessions, tmp_path):
    workspace, series_id = _workspace(mysql_sessions, tmp_path)
    video = _linked_video("BV1softdel", "Soft Deleted")
    assert workspace.upsert_linked_video(series_id=series_id, video=video) is True

    with mysql_sessions.begin() as session:
        session.execute(
            text("UPDATE videos SET deleted_at=NOW() WHERE series_id=:series AND external_source_id=:ext"),
            {"series": series_id, "ext": video.video_id},
        )
        session.execute(text("DELETE FROM linked_series_metadata WHERE series_id=:series"), {"series": series_id})

    assert workspace.upsert_linked_video(series_id=series_id, video=replace(video, title="Restored Title")) is True
    cards = next(item for item in workspace.list_series() if item.id == series_id).videos
    assert [card.title for card in cards] == ["Restored Title"]

    # Removing metadata row while video is active heals manifest on duplicate upsert without marking changed.
    with mysql_sessions.begin() as session:
        session.execute(text("DELETE FROM linked_series_metadata WHERE series_id=:series"), {"series": series_id})
    assert workspace.upsert_linked_video(series_id=series_id, video=replace(video, title="Healed Title")) is False
    assert [item.video_id for item in workspace.get_linked_series(series_id).videos] == ["BV1softdel"]


def test_concurrent_upsert_linked_video_does_not_lose_entries(mysql_sessions, tmp_path):
    workspace, series_id = _workspace(mysql_sessions, tmp_path)
    videos = [_linked_video(f"BV1conc{idx:02d}", f"Concurrent {idx}") for idx in range(6)]

    def _insert(video: LinkedVideo) -> bool:
        return workspace.upsert_linked_video(series_id=series_id, video=video)

    with ThreadPoolExecutor(max_workers=4) as pool:
        results = list(pool.map(_insert, videos))

    assert all(results)
    cards = next(item for item in workspace.list_series() if item.id == series_id).videos
    assert {card.source_id for card in cards} == {video.source_id for video in videos}
    assert {video.video_id for video in workspace.get_linked_series(series_id).videos} == {
        video.video_id for video in videos
    }
