"""Regression tests for Knowledge Cards Batch 2 fixes (BUG-01, BUG-05, BUG-06, BUG-11)."""

from __future__ import annotations

from contextlib import contextmanager
import json
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import MagicMock

from fastapi import HTTPException
import pytest

from backend.api.routes.video_exports import export_video_knowledge_cards_markdown
from backend.api.routes.videos import generate_video_knowledge_cards
from backend.core.errors import UserVisibleError
from backend.local.persistence.legacy_workspace_importer import (
    LegacyWorkspaceImporter,
    _legacy_knowledge_card_rows,
)
from backend.shared.llm import LiteLLMCompletionGateway
from backend.video_summary.infrastructure.llm.litellm_knowledge_card_generator import (
    LiteLLMKnowledgeCardGenerator,
)
from backend.video_summary.infrastructure.persistence.job_worker import (
    _failure_code,
    _public_failure_detail,
)
from backend.video_summary.infrastructure.persistence.sql_video_workspace import SqlVideoWorkspace
from backend.video_summary.infrastructure.persistence.sql_video_workspace_helpers import _json_list
from backend.video_summary.library.knowledge_card_normalization import (
    KNOWLEDGE_CARD_KIND_MAX_LENGTH,
    KNOWLEDGE_CARD_TITLE_MAX_LENGTH,
    normalize_knowledge_card_kind,
)
from backend.video_summary.library.markdown_exports import render_knowledge_cards_markdown
from backend.video_summary.library.models import KnowledgeCardDTO, VideoKnowledgeCardsDTO


def _make_video_container(
    *,
    summary: object = None,
    transcript: object = None,
    ai_summary: object = None,
) -> SimpleNamespace:
    video_card = SimpleNamespace(id="v1", title="Demo Video", source_name="v1.mp4", is_linked=False)
    library = SimpleNamespace(series=[SimpleNamespace(id="s1", title="S1", videos=[video_card])])
    return SimpleNamespace(
        workspace_id="ws1",
        linked_series_workspace=None,
        list_video_library=SimpleNamespace(run=lambda: library),
        get_video_summary=SimpleNamespace(run=lambda _s, _v: summary),
        get_video_transcript=SimpleNamespace(run=lambda _s, _v: transcript),
        get_video_ai_summary=SimpleNamespace(run=lambda _s, _v: ai_summary),
    )


def test_bug01_generate_knowledge_cards_rejects_missing_or_empty_summary_and_allows_fallback() -> None:
    job_repo = MagicMock()
    job_repo.submit.return_value = SimpleNamespace(id="job-kc-1", status="queued")

    # 1. No summary -> 400, no job created.
    with pytest.raises(HTTPException) as exc_missing:
        generate_video_knowledge_cards("s1", "v1", _make_video_container(summary=None), job_repo)
    assert exc_missing.value.status_code == 400
    assert exc_missing.value.detail == "请先生成该视频的 AI 概括。"
    job_repo.submit.assert_not_called()

    # 2. Empty-shell summary with neither transcript nor AI summary -> 400, no job created.
    empty_summary = SimpleNamespace(title="T", summary={"title": "T", "chapters": [], "one_sentence_summary": ""})
    with pytest.raises(HTTPException) as exc_empty:
        generate_video_knowledge_cards("s1", "v1", _make_video_container(summary=empty_summary), job_repo)
    assert exc_empty.value.status_code == 400
    job_repo.submit.assert_not_called()

    # 3. Empty-shell summary WITH valid transcript -> allowed (202), matching GenerateVideoKnowledgeCards fallback.
    transcript = SimpleNamespace(segments=[SimpleNamespace(text="真实的转写内容")])
    resp_fallback = generate_video_knowledge_cards(
        "s1",
        "v1",
        _make_video_container(summary=empty_summary, transcript=transcript),
        job_repo,
    )
    assert resp_fallback.status_code == 202
    assert job_repo.submit.call_count == 1

    # 4. Substance summary -> allowed (202).
    rich_summary = SimpleNamespace(
        title="T",
        summary={"title": "T", "chapters": [{"title": "Intro", "summary": "Body"}]},
    )
    resp_ok = generate_video_knowledge_cards("s1", "v1", _make_video_container(summary=rich_summary), job_repo)
    assert resp_ok.status_code == 202
    assert job_repo.submit.call_count == 2

    # 5. Worker UserVisibleError maps cleanly without misleading invalid_request copy.
    err = UserVisibleError("summary_required", "请先生成该视频的 AI 概括。")
    assert _failure_code(err) == "summary_required"
    assert _public_failure_detail(err) == "请先生成该视频的 AI 概括。"


def test_bug05_legacy_import_sanitizes_types_backfills_empty_and_preserves_existing_cards(tmp_path: Path) -> None:
    title, rows = _legacy_knowledge_card_rows(
        {
            "title": "旧视频\n# 注入标题",
            "cards": [
                {
                    "id": "old-1",
                    "title": "旧卡片\n## 伪造标题",
                    "kind": "K" * 100,
                    "summary": "",
                    "details": "",
                    "tags": "single-string-not-list\n- injected",
                    "keywords": [123, None, "合法关键词\n第二行", "合法关键词 第二行"],
                }
            ],
        }
    )
    assert "\n" not in title
    assert len(rows) == 1
    row = rows[0]
    assert "\n" not in str(row["title"])
    assert len(str(row["title"])) <= KNOWLEDGE_CARD_TITLE_MAX_LENGTH
    assert row["kind"] == "concept"
    assert len(str(row["kind"])) <= KNOWLEDGE_CARD_KIND_MAX_LENGTH
    assert str(row["summary"]).strip() != ""
    assert str(row["details"]).strip() != ""
    assert _json_list(row["tags"]) == ["single-string-not-list - injected"]
    assert _json_list(row["keywords"]) == ["合法关键词 第二行"]

    # Completely blank card dicts, non-dict entries, and dirty related_card_ids (null / non-list) are safely skipped/sanitized.
    _, filtered_rows = _legacy_knowledge_card_rows(
        {
            "title": "脏数据混合",
            "cards": [
                None,
                {"id": "blank-1", "title": "   ", "summary": "", "details": ""},
                {
                    "id": "valid-1",
                    "title": "有效卡",
                    "summary": "有效摘要",
                    "details": "",
                    "related_card_ids": None,
                },
                {
                    "id": "valid-2",
                    "title": "关联卡",
                    "summary": "S2",
                    "details": "D2",
                    "related_card_ids": ["blank-1", "valid-1"],
                },
            ],
        }
    )
    assert [r["ordinal"] for r in filtered_rows] == [0, 1]
    assert json.loads(str(filtered_rows[0]["related"])) == []
    assert json.loads(str(filtered_rows[1]["related"])) == [filtered_rows[0]["id"]]

    # Null cards list produces empty rows without aborting migration.
    _, null_cards_rows = _legacy_knowledge_card_rows({"title": "空集合", "cards": None})
    assert null_cards_rows == []

    # Idempotency: when knowledge_card_sets already exists, _import_structured_artifacts must not overwrite or conflict.
    kc_dir = tmp_path / "workspace" / "s-old" / "v-old"
    kc_dir.mkdir(parents=True)
    (kc_dir / "knowledge_cards.json").write_text(
        json.dumps({"title": "旧", "cards": [{"id": "c1", "title": "旧卡", "summary": "S", "details": "D"}]}),
        encoding="utf-8",
    )
    executed_sql: list[str] = []

    class FakeSession:
        def execute(self, stmt, _params=None):
            sql = str(stmt)
            executed_sql.append(sql)
            result = MagicMock()
            if "SELECT video_id FROM knowledge_card_sets" in sql:
                result.scalar.return_value = "vid-1"
            else:
                result.scalar.return_value = None
            return result

    class FakeFactory:
        @contextmanager
        def begin(self):
            yield FakeSession()

    importer = LegacyWorkspaceImporter.__new__(LegacyWorkspaceImporter)
    importer._root_dir = tmp_path
    importer._session_factory = FakeFactory()
    importer._mapped = lambda _kind, _key: None
    importer._record = MagicMock()
    importer._import_latest_agent_note_as_ai_summary = MagicMock()

    importer._import_structured_artifacts("vid-1", "s-old", "v-old")
    assert not any("INSERT INTO knowledge_card_sets" in sql for sql in executed_sql)
    assert not any("DELETE FROM knowledge_cards" in sql for sql in executed_sql)
    importer._record.assert_called_once()


def test_bug05_and_bug06_export_handles_legacy_empty_fields_and_flattens_single_line_newlines() -> None:
    video_card = SimpleNamespace(id="v1", title="Demo", source_name="v1.mp4", is_linked=False)
    library = SimpleNamespace(series=[SimpleNamespace(id="s1", title="S1", videos=[video_card])])
    export_container = SimpleNamespace(
        linked_series_workspace=None,
        list_video_library=SimpleNamespace(run=lambda: library),
        get_video_cards=SimpleNamespace(
            run=lambda s, v: VideoKnowledgeCardsDTO(
                series_id=s,
                video_id=v,
                title="视频标题\n# 伪造一级标题",
                cards=[
                    KnowledgeCardDTO(
                        id="01TESTCARD",
                        title="旧卡片\n## 伪造二级标题",
                        kind="concept\n- 注入",
                        summary="",
                        details="",
                        tags=["标签1\n- 注入项"],
                        keywords=["关键词1\n第二行"],
                        related_card_ids=[],
                    )
                ],
            )
        ),
    )

    resp = export_video_knowledge_cards_markdown("s1", "v1", export_container)
    assert resp.status_code == 200
    md = resp.body.decode("utf-8")
    assert "# 视频标题 # 伪造一级标题 知识卡片\n" in md
    assert "## 旧卡片 ## 伪造二级标题\n" in md
    assert "- 类型：concept - 注入\n" in md
    assert "- 标签：标签1 - 注入项\n" in md
    assert "- 关键词：关键词1 第二行\n" in md

    # Multi-line Markdown details (paragraphs, bullets, fenced code) must remain intact.
    multiline_details = "第一段背景说明。\n\n- 要点 A\n- 要点 B\n\n```python\nprint('hi')\n```"
    md_full = render_knowledge_cards_markdown(
        {
            "title": "主标题",
            "cards": [
                {
                    "title": "卡片标题",
                    "kind": "method",
                    "summary": "简短摘要",
                    "details": multiline_details,
                    "tags": ["t1"],
                    "keywords": ["k1"],
                }
            ],
        }
    )
    assert multiline_details in md_full


def test_bug06_generator_normalizes_kind_aliases_and_clamps_title_and_kind() -> None:
    assert normalize_knowledge_card_kind("核心概念") == "concept"
    assert normalize_knowledge_card_kind("概念") == "concept"
    assert normalize_knowledge_card_kind("方法论") == "method"
    assert normalize_knowledge_card_kind("方法") == "method"
    assert normalize_knowledge_card_kind("反常识洞见") == "insight"
    assert normalize_knowledge_card_kind("洞见") == "insight"
    assert normalize_knowledge_card_kind("观点") == "insight"
    assert normalize_knowledge_card_kind("核心观点") == "insight"
    assert normalize_knowledge_card_kind("K" * 100) == "concept"

    raw_response = json.dumps(
        {
            "cards": [
                {
                    "id": "kc-1",
                    "title": "标题第一行\n标题第二行 " + ("X" * 1100),
                    "kind": "方法论",
                    "summary": "摘要",
                    "details": "详细短讲义内容",
                    "tags": ["标签\n换行"],
                    "keywords": ["关键词\n换行"],
                },
                {
                    "id": "kc-2",
                    "title": "反常识观点",
                    "kind": "Z" * 100,
                    "summary": "摘要2",
                    "details": "详细短讲义内容2",
                    "tags": ["标签 换行"],
                    "keywords": ["kw"],
                },
            ]
        },
        ensure_ascii=False,
    )
    gateway = LiteLLMCompletionGateway(
        provider="openai",
        model="test-model",
        base_url="http://127.0.0.1:1/v1",
        api_key="test-key",
        completion_fn=lambda **_kw: {"choices": [{"message": {"content": raw_response}, "finish_reason": "stop"}]},
    )
    cards = LiteLLMKnowledgeCardGenerator(gateway).run(title="Demo", summary_data={"title": "Demo", "chapters": []})
    assert len(cards) == 2
    assert cards[0].kind == "method"
    assert "\n" not in cards[0].title
    assert len(cards[0].title) <= KNOWLEDGE_CARD_TITLE_MAX_LENGTH
    assert cards[0].tags == ["标签 换行"]
    assert cards[0].keywords == ["关键词 换行"]
    assert cards[1].kind == "concept"
    assert len(cards[1].kind) <= KNOWLEDGE_CARD_KIND_MAX_LENGTH


def test_bug11_sql_queries_for_knowledge_cards_and_notes_filter_deleted_series() -> None:
    seen_sql: list[str] = []

    class FakeResult:
        def scalar(self):
            return None

    class FakeSession:
        def execute(self, stmt, _params=None):
            seen_sql.append(str(stmt))
            return FakeResult()

    @contextmanager
    def session_factory():
        yield FakeSession()

    ws = SqlVideoWorkspace.__new__(SqlVideoWorkspace)
    ws._sessions = session_factory
    ws._workspace_id = "ws-1"

    assert ws.get_video_knowledge_cards("s1", "v1") is None
    assert ws.get_video_notes("s1", "v1") is None
    assert len(seen_sql) == 2
    assert "s.deleted_at IS NULL" in seen_sql[0]
    assert "s.deleted_at IS NULL" in seen_sql[1]
