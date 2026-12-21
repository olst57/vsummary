"""Unit tests for Step 3 SQL aggregation fast paths and heavy-dependency lazy imports."""

from __future__ import annotations

import ast
from pathlib import Path
from unittest.mock import MagicMock

from backend.agent_graph.runtime.nodes import build_prepare_series_context_node
from backend.video_summary.library.models import LibrarySeriesDTO, LibraryVideoCardDTO
from backend.video_summary.library.usecases.series_exports import ExportSeriesArchive


def _make_series() -> LibrarySeriesDTO:
    return LibrarySeriesDTO(
        id="series-1",
        title="Algorithm Course",
        videos=[
            LibraryVideoCardDTO(id="v1", title="Lec 1", source_name="1.mp4", processed=True, status="ready"),
            LibraryVideoCardDTO(id="v2", title="Lec 2", source_name="2.mp4", processed=True, status="ready"),
        ],
    )


def test_series_export_availability_uses_batch_sql_flags_without_loading_dtos():
    workspace = MagicMock()
    workspace.list_series.return_value = [_make_series()]
    workspace.get_series_export_flags.return_value = {
        "v1": {"mixed": True, "knowledge-cards": True, "mindmaps": False, "srt": True},
        "v2": {"mixed": False, "knowledge-cards": False, "mindmaps": True, "srt": True},
    }

    kinds = {item.kind: item for item in ExportSeriesArchive(workspace).availability("series-1")}

    assert kinds["mixed"].available == 1
    assert [m.id for m in kinds["mixed"].missing] == ["v2"]
    assert kinds["knowledge-cards"].available == 1
    assert kinds["mindmaps"].available == 1
    assert [m.id for m in kinds["mindmaps"].missing] == ["v1"]
    assert kinds["srt"].available == 2
    workspace.get_video_summary.assert_not_called()
    workspace.get_video_transcript.assert_not_called()
    workspace.get_video_knowledge_cards.assert_not_called()
    workspace.get_video_mindmap.assert_not_called()


def test_prepare_series_context_short_circuits_to_rag_when_char_estimate_exceeds_budget():
    workspace = MagicMock()
    workspace.list_series.return_value = [_make_series()]
    workspace.get_series_catalog.return_value = {"series_id": "series-1", "videos": []}
    # 400,000 chars -> lower bound 100,000 tokens > (32,000 - 4,000) available budget
    workspace.estimate_series_transcript_chars.return_value = 400_000

    node = build_prepare_series_context_node(
        workspace=workspace,
        context_window_tokens=32_000,
        reserved_output_tokens=4_000,
    )
    next_state = node({"series_id": "series-1", "user_message": "总结这个系列"})

    assert next_state["series_context_mode"] == "rag"
    workspace.get_video_summary.assert_not_called()
    workspace.get_video_transcript.assert_not_called()


def test_agent_graph_module_defers_langgraph_import():
    graph_path = Path(__file__).resolve().parents[3] / "src" / "backend" / "agent_graph" / "runtime" / "graph.py"
    tree = ast.parse(graph_path.read_text(encoding="utf-8-sig"))
    top_level_imports = []
    for node in tree.body:
        if isinstance(node, ast.ImportFrom) and node.module:
            top_level_imports.append(node.module)
        elif isinstance(node, ast.Import):
            top_level_imports.extend(alias.name for alias in node.names)
    assert not any(mod == "langgraph" or mod.startswith("langgraph.") for mod in top_level_imports)
