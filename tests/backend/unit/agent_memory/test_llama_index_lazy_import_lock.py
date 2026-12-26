"""回归测试：llama_index.core 多线程并发导入锁压测与 ApiReranker 零 llama_index 加载验证。"""

from __future__ import annotations

import os
import subprocess
import sys
from pathlib import Path


def test_llama_index_concurrent_imports_never_deadlock_across_threads() -> None:
    repo_root = Path(__file__).resolve().parents[4]
    env = dict(os.environ)
    env["PYTHONPATH"] = os.pathsep.join([str(repo_root / "src"), env.get("PYTHONPATH", "")]).strip(os.pathsep)

    script = """
import concurrent.futures
import sys
import threading
import time

delay = float(sys.argv[1])
barrier = threading.Barrier(4)

def import_retrieval():
    barrier.wait()
    if delay > 0:
        time.sleep(delay)
    import backend.video_summary.infrastructure.rag.agent_memory.retrieval  # noqa: F401
    return "retrieval"

def import_api_models():
    barrier.wait()
    if delay < 0:
        time.sleep(-delay)
    import backend.video_summary.infrastructure.rag.agent_memory.api_models  # noqa: F401
    return "api_models"

def import_fastembed_adapter():
    barrier.wait()
    import backend.video_summary.infrastructure.rag.agent_memory.fastembed_adapter  # noqa: F401
    return "fastembed_adapter"

def import_helper():
    barrier.wait()
    from backend.video_summary.infrastructure.rag.agent_memory._llama_index_import import ensure_llama_index_core_imported
    ensure_llama_index_core_imported()
    return "helper"

with concurrent.futures.ThreadPoolExecutor(max_workers=4) as ex:
    futures = [
        ex.submit(import_retrieval),
        ex.submit(import_api_models),
        ex.submit(import_fastembed_adapter),
        ex.submit(import_helper),
    ]
    results = [f.result() for f in futures]
assert sorted(results) == ["api_models", "fastembed_adapter", "helper", "retrieval"]
print("OK")
"""
    for stagger in ("0.0", "-0.005", "-0.01", "-0.02", "0.01"):
        proc = subprocess.run(
            [sys.executable, "-c", script, stagger],
            env=env,
            capture_output=True,
            text=True,
            timeout=60,
            check=False,
        )
        assert proc.returncode == 0, f"stagger={stagger} failed:\nstdout={proc.stdout}\nstderr={proc.stderr}"
        assert "OK" in proc.stdout


def test_rerank_settings_test_never_imports_llama_index(tmp_path: Path) -> None:
    repo_root = Path(__file__).resolve().parents[4]
    env = dict(os.environ)
    env["PYTHONPATH"] = os.pathsep.join([str(repo_root / "src"), env.get("PYTHONPATH", "")]).strip(os.pathsep)

    script = f"""
import sys
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

from backend.video_summary.infrastructure.config.settings_service import SettingsService

root_dir = Path({str(tmp_path)!r})
(root_dir / "config").mkdir(parents=True, exist_ok=True)
(root_dir / ".env").write_text("RERANK_API_KEY=sk-test\\n", encoding="utf-8")
template = Path({str(repo_root / "scripts" / "package" / "settings.lite.toml")!r}).read_text(encoding="utf-8")
config_path = root_dir / "config" / "settings.toml"
config_path.write_text(template, encoding="utf-8")

service = SettingsService(
    config_path=config_path,
    root_dir=root_dir,
    faster_whisper_model_manager=SimpleNamespace(is_supported=lambda _m: True),
)
with patch(
    "backend.video_summary.infrastructure.rag.agent_memory.api_reranker.ApiReranker.score",
    autospec=True,
    return_value=[0.95, 0.12],
):
    msg = service.test_rag_rerank_settings(
        rag_rerank_endpoint="https://api.siliconflow.cn/v1/rerank",
        rag_rerank_model="BAAI/bge-reranker-v2-m3",
        rag_rerank_api_key=None,
    )
assert "通过" in msg
loaded_llama = [name for name in sys.modules if name == "llama_index" or name.startswith("llama_index.")]
assert loaded_llama == [], f"Unexpected llama_index imports: {{loaded_llama}}"
print("NO_LLAMA_INDEX")
"""
    proc = subprocess.run(
        [sys.executable, "-c", script],
        env=env,
        capture_output=True,
        text=True,
        timeout=30,
        check=False,
    )
    assert proc.returncode == 0, f"failed:\nstdout={proc.stdout}\nstderr={proc.stderr}"
    assert "NO_LLAMA_INDEX" in proc.stdout
