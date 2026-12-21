"""Contract tests keeping Python dependency manifests aligned across source and packaging."""

from __future__ import annotations

from pathlib import Path
import re
import tomllib
import yaml


REPO_ROOT = Path(__file__).resolve().parents[3]
_PKG_NAME_RE = re.compile(r"^\s*([A-Za-z0-9_.-]+)")


def _normalize_pkg(spec: str) -> str | None:
    stripped = spec.strip()
    if not stripped or stripped.startswith("#") or stripped.startswith("-r "):
        return None
    match = _PKG_NAME_RE.match(stripped)
    if not match:
        return None
    return match.group(1).lower().replace("_", "-")


def _extract_pip_specs(yml_path: Path) -> list[str]:
    data = yaml.safe_load(yml_path.read_text(encoding="utf-8"))
    for item in data.get("dependencies", []):
        if isinstance(item, dict) and "pip" in item:
            return [str(entry).strip() for entry in item["pip"]]
    return []


def test_core_runtime_dependencies_stay_aligned_across_manifests():
    pyproject = tomllib.loads((REPO_ROOT / "pyproject.toml").read_text(encoding="utf-8"))
    pyproject_pkgs = {
        pkg
        for spec in pyproject["project"]["dependencies"]
        if (pkg := _normalize_pkg(spec)) is not None
    }
    req_pkgs = {
        pkg
        for line in (REPO_ROOT / "requirements.txt").read_text(encoding="utf-8").splitlines()
        if (pkg := _normalize_pkg(line)) is not None
    }
    gpu_env_pkgs = {
        pkg
        for spec in _extract_pip_specs(REPO_ROOT / "scripts" / "package" / "environment.gpu.yml")
        if (pkg := _normalize_pkg(spec)) is not None
    }
    cpu_env_pkgs = {
        pkg
        for spec in _extract_pip_specs(REPO_ROOT / "scripts" / "package" / "environment.cpu.yml")
        if (pkg := _normalize_pkg(spec)) is not None
    }
    lite_env_pkgs = {
        pkg
        for spec in _extract_pip_specs(REPO_ROOT / "scripts" / "package" / "environment.lite.yml")
        if (pkg := _normalize_pkg(spec)) is not None
    }

    required_shared = {
        "fastapi",
        "pydantic",
        "anyio",
        "sqlalchemy",
        "alembic",
        "pymysql",
        "httpx",
        "litellm",
        "langgraph",
        "lancedb",
        "llama-index-core",
        "llama-index-vector-stores-lancedb",
        "llama-index-embeddings-openai",
        "filelock",
        "mcp",
        "yt-dlp",
        "deno",
    }
    for label, pkgs in (
        ("pyproject.toml", pyproject_pkgs),
        ("requirements.txt", req_pkgs),
        ("environment.gpu.yml", gpu_env_pkgs),
        ("environment.cpu.yml", cpu_env_pkgs),
        ("environment.lite.yml", lite_env_pkgs),
    ):
        missing = sorted(required_shared - pkgs)
        assert not missing, f"{label} missing core runtime dependencies: {missing}"


def test_gpu_cuda_wheels_carry_major_version_upper_bounds():
    for rel in ("environment.yml", "scripts/package/environment.gpu.yml"):
        specs = _extract_pip_specs(REPO_ROOT / rel)
        nvidia_specs = [spec for spec in specs if spec.lower().startswith("nvidia-")]
        assert nvidia_specs, f"{rel} should declare nvidia-*-cu12 dependencies"
        for spec in nvidia_specs:
            assert "<" in spec, f"{rel} NVIDIA dependency lacks upper bound: {spec}"
