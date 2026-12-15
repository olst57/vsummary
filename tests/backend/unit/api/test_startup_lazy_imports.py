from __future__ import annotations

import json
import os
import subprocess
import sys
from pathlib import Path

import pytest

REPO_ROOT = Path(__file__).resolve().parents[4]
SRC_ROOT = REPO_ROOT / "src"

_FORBIDDEN_STARTUP_MODULES = (
    "lancedb",
    "llama_index",
    "langgraph",
    "langchain_core",
    "pandas",
    "pyarrow",
    "alembic",
)


def _run_python_probe(code: str) -> dict[str, object]:
    env = os.environ.copy()
    existing_pythonpath = env.get("PYTHONPATH", "")
    env["PYTHONPATH"] = str(SRC_ROOT) if not existing_pythonpath else f"{SRC_ROOT}{os.pathsep}{existing_pythonpath}"
    completed = subprocess.run(
        [sys.executable, "-c", code],
        cwd=str(REPO_ROOT),
        env=env,
        capture_output=True,
        text=True,
        check=False,
    )
    assert completed.returncode == 0, f"Probe failed:\nSTDOUT:\n{completed.stdout}\nSTDERR:\n{completed.stderr}"
    return json.loads(completed.stdout.strip().splitlines()[-1])


def test_importing_local_server_keeps_heavy_and_web_modules_lazy() -> None:
    result = _run_python_probe(
        "import json, sys; "
        "import backend.local.http.server; "
        f"forbidden = {list(_FORBIDDEN_STARTUP_MODULES) + ['fastapi', 'uvicorn']!r}; "
        "print(json.dumps({'loaded': [m for m in forbidden if m in sys.modules]}))"
    )
    assert result["loaded"] == []


def test_importing_local_app_does_not_pull_rag_agent_or_alembic() -> None:
    result = _run_python_probe(
        "import json, sys; "
        "import backend.local.http.app; "
        f"forbidden = {list(_FORBIDDEN_STARTUP_MODULES)!r}; "
        "print(json.dumps({'loaded': [m for m in forbidden if m in sys.modules]}))"
    )
    assert result["loaded"] == []


def test_importing_managed_mysql_does_not_pull_alembic() -> None:
    result = _run_python_probe(
        "import json, sys; "
        "import backend.local.persistence.managed_mysql; "
        "print(json.dumps({'loaded': [m for m in ('alembic', 'lancedb', 'llama_index', 'langgraph') if m in sys.modules]}))"
    )
    assert result["loaded"] == []


def test_inspect_index_health_avoids_lancedb_when_unindexed_or_workspace_level(tmp_path: Path) -> None:
    # Prepare an index generation directory on disk for cases (b) and (c) without importing lancedb
    gen_dir = tmp_path / "rag-index" / "gen-1"
    (gen_dir / "agent_graph_evidence_v7.lance").mkdir(parents=True)
    (gen_dir / "index-content.json").write_text(
        json.dumps({"table": "agent_graph_evidence_v7", "series": {"s-indexed": ["s-indexed:v1:hash"]}}),
        encoding="utf-8",
    )
    (gen_dir / "embedding-profile.json").write_text(
        json.dumps({"provider": "fastembed", "model": "m", "endpoint": "", "dimensions": None, "text_format": 3}),
        encoding="utf-8",
    )
    probe = f"""
import json, sys
from pathlib import Path
from types import SimpleNamespace
from backend.video_summary.infrastructure.persistence.job_repository import IndexRefreshPlan
from backend.video_summary.infrastructure.rag.agent_memory.index_health import inspect_index_health

profile = {{"provider": "fastembed", "model": "m", "endpoint": "", "dimensions": None, "text_format": 3}}
workspace = SimpleNamespace(
    cache_root=Path({str(tmp_path)!r}),
    list_series=lambda: [
        SimpleNamespace(id="s-empty", videos=[SimpleNamespace(id="v0", processed=False, has_transcript=False)]),
        SimpleNamespace(id="s-unindexed", videos=[SimpleNamespace(id="v2", processed=True, has_transcript=True)]),
    ],
)

r1 = inspect_index_health(workspace=workspace, plan=IndexRefreshPlan(0, None, (), 0), embedding_profile=profile, series_id="s-unindexed")
r2 = inspect_index_health(workspace=workspace, plan=IndexRefreshPlan(1, "gen-1", (), 1), embedding_profile=profile, series_id=None)
r3 = inspect_index_health(workspace=workspace, plan=IndexRefreshPlan(1, "gen-1", (), 1), embedding_profile=profile, series_id="s-empty")
r4 = inspect_index_health(workspace=workspace, plan=IndexRefreshPlan(1, "gen-1", (), 1), embedding_profile=profile, series_id="s-unindexed")

loaded = [m for m in ("lancedb", "llama_index", "pyarrow", "pandas") if m in sys.modules]
print(json.dumps({{
    "loaded": loaded,
    "r1": r1["index_state"],
    "r2": r2["index_state"],
    "r3": r3["video_states"],
    "r4_index": r4["index_state"],
    "r4_videos": r4["video_states"],
}}))
"""
    result = _run_python_probe(probe)
    assert result["loaded"] == []
    assert result["r1"] == "missing"
    assert result["r2"] == "ready"
    assert result["r3"] == {"v0": "not_required"}
    assert result["r4_index"] == "stale"
    assert result["r4_videos"] == {"v2": "missing"}
