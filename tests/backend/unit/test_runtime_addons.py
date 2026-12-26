"""运行时扩展加载器、下载安装管理器与 HTTP/SSE 路由单元测试。"""

from __future__ import annotations

import hashlib
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import sys
import threading
import time
import zipfile

from fastapi import FastAPI
from fastapi.testclient import TestClient
import pytest

from backend.core.context import WorkspaceContext
from backend.local.routes.runtime_addons import get_runtime_addons_manager, router as runtime_addons_router
from backend.local.runtime_addons_loader import (
    addons_abi_dir,
    bootstrap_runtime_addons,
    current_python_abi,
    get_mounted_addon_ids,
    read_installed_state,
    reset_loader_state_for_tests,
    write_installed_state,
)
from backend.local.runtime_addons_manager import (
    RuntimeAddonConflictError,
    RuntimeAddonNotFoundError,
    RuntimeAddonUnsupportedError,
    RuntimeAddonsManager,
    build_addon_task_id,
)
from backend.video_summary.infrastructure.runtime_capabilities import RuntimeCapabilities


def _make_addon_zip(dest: Path, *, files: dict[str, bytes]) -> tuple[Path, str, int]:
    dest.parent.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(dest, "w", compression=zipfile.ZIP_DEFLATED) as archive:
        for rel_path, content in files.items():
            archive.writestr(rel_path, content)
    raw = dest.read_bytes()
    return dest, hashlib.sha256(raw).hexdigest(), len(raw)


def _cloud_lite_caps(*, nvidia: bool = False) -> RuntimeCapabilities:
    return RuntimeCapabilities(
        platform="windows",
        accelerator="nvidia" if nvidia else "unknown",
        nvidia_cuda_available=nvidia,
        faster_whisper_available=False,
        gpu_embedding_available=False,
        unavailable_reason="cloud-lite",
        fastembed_available=False,
        onnxruntime_available=False,
    )


def _wait_for_terminal(manager: RuntimeAddonsManager, addon_id: str, timeout: float = 5.0):
    task_id = build_addon_task_id(addon_id)
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        snap = manager.progress_tracker.get_snapshot(task_id)
        if snap.status in {"completed", "failed", "cancelled"}:
            return snap
        time.sleep(0.02)
    return manager.progress_tracker.get_snapshot(task_id)


class _RangeFileServer:
    """支持 HTTP Range 断点续传的本地测试服务器。"""

    def __init__(self, files: dict[str, bytes]) -> None:
        self.files = files
        self.range_headers: list[str] = []
        outer = self

        class Handler(BaseHTTPRequestHandler):
            def do_GET(self):  # noqa: N802
                payload = outer.files.get(self.path)
                if payload is None:
                    self.send_response(404)
                    self.end_headers()
                    return
                range_header = self.headers.get("Range")
                if range_header:
                    outer.range_headers.append(range_header)
                    prefix = "bytes="
                    if range_header.startswith(prefix):
                        start_text = range_header[len(prefix):].split("-", 1)[0]
                        start = int(start_text) if start_text.isdigit() else 0
                        if start >= len(payload):
                            self.send_response(416)
                            self.send_header("Content-Range", f"bytes */{len(payload)}")
                            self.end_headers()
                            return
                        chunk = payload[start:]
                        self.send_response(206)
                        self.send_header("Content-Range", f"bytes {start}-{len(payload) - 1}/{len(payload)}")
                        self.send_header("Content-Length", str(len(chunk)))
                        self.end_headers()
                        self.wfile.write(chunk)
                        return
                self.send_response(200)
                self.send_header("Content-Length", str(len(payload)))
                self.end_headers()
                self.wfile.write(payload)

            def log_message(self, format, *args):  # noqa: A002
                pass

        self._server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self._thread = threading.Thread(target=self._server.serve_forever, daemon=True)

    @property
    def base_url(self) -> str:
        host, port = self._server.server_address
        return f"http://{host}:{port}"

    def __enter__(self):
        self._thread.start()
        return self

    def __exit__(self, exc_type, exc, tb):
        self._server.shutdown()
        self._server.server_close()


def test_bootstrap_runtime_addons_mounts_paths_dlls_and_cleans_pending_delete(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    reset_loader_state_for_tests()
    abi = current_python_abi()
    abi_dir = addons_abi_dir(tmp_path, abi)

    # 创建已安装扩展（包含 site-packages、dlls、nvidia/*/bin、av.libs）
    addon_dir = abi_dir / "asr-gpu-cu12"
    (addon_dir / "site-packages").mkdir(parents=True)
    (addon_dir / "dlls").mkdir(parents=True)
    (addon_dir / "site-packages" / "nvidia" / "cublas" / "bin").mkdir(parents=True)
    (addon_dir / "site-packages" / "av.libs").mkdir(parents=True)

    # 创建一个 pending_delete 遗留目录
    stale_dir = abi_dir / "asr-cpu"
    (stale_dir / "site-packages").mkdir(parents=True)
    (stale_dir / "site-packages" / "dummy.py").write_text("x = 1\n", encoding="utf-8")

    write_installed_state(
        abi_dir,
        {
            "schema_version": 1,
            "python_abi": abi,
            "addons": {
                "asr-gpu-cu12": {
                    "id": "asr-gpu-cu12",
                    "version": "1.0.0",
                    "provides": ["faster_whisper"],
                }
            },
            "pending_delete": ["asr-cpu"],
        },
    )

    added_dll_dirs: list[str] = []
    monkeypatch.setattr(os, "add_dll_directory", lambda path: added_dll_dirs.append(path) or None, raising=False)
    original_sys_path = list(sys.path)
    original_path_env = os.environ.get("PATH", "")

    try:
        result = bootstrap_runtime_addons(data_root=tmp_path, abi=abi)
        assert result.cleaned_pending_delete == ("asr-cpu",)
        assert not stale_dir.exists()
        assert [item.id for item in result.mounted] == ["asr-gpu-cu12"]
        assert get_mounted_addon_ids() == frozenset({"asr-gpu-cu12"})
        assert str((addon_dir / "site-packages").resolve()) in sys.path
        assert len(added_dll_dirs) == 3

        updated_state, mismatch = read_installed_state(abi_dir, expected_abi=abi)
        assert not mismatch
        assert updated_state["pending_delete"] == []
    finally:
        sys.path[:] = original_sys_path
        os.environ["PATH"] = original_path_env
        reset_loader_state_for_tests()


def test_bootstrap_runtime_addons_ignores_mismatched_abi(tmp_path: Path) -> None:
    reset_loader_state_for_tests()
    abi = current_python_abi()
    abi_dir = addons_abi_dir(tmp_path, abi)
    (abi_dir / "rag-cpu" / "site-packages").mkdir(parents=True)
    write_installed_state(
        abi_dir,
        {
            "schema_version": 1,
            "python_abi": "cp399-win_amd64",
            "addons": {"rag-cpu": {"id": "rag-cpu", "version": "1.0.0"}},
            "pending_delete": [],
        },
    )
    try:
        result = bootstrap_runtime_addons(data_root=tmp_path, abi=abi)
        assert result.mounted == ()
    finally:
        reset_loader_state_for_tests()


def test_manager_http_range_resume_verify_extract_and_conflict_replacement(tmp_path: Path) -> None:
    abi = current_python_abi()
    archive_dir = tmp_path / "archives"
    rag_zip, rag_sha, rag_size = _make_addon_zip(
        archive_dir / "rag-cpu.zip",
        files={
            "site-packages/fastembed/__init__.py": b"__version__ = '0.1'\n" * 64,
            "site-packages/onnxruntime/__init__.py": b"providers = ['CPUExecutionProvider']\n",
        },
    )
    gpu_zip, gpu_sha, gpu_size = _make_addon_zip(
        archive_dir / "asr-gpu-cu12.zip",
        files={
            "site-packages/faster_whisper/__init__.py": b"gpu = True\n",
            "site-packages/nvidia/cublas/bin/cublas.txt": b"placeholder",
        },
    )

    with _RangeFileServer({
        "/rag-cpu.zip": rag_zip.read_bytes(),
        "/asr-gpu-cu12.zip": gpu_zip.read_bytes(),
    }) as server:
        manifest_path = tmp_path / "manifest.json"
        manifest_path.write_text(
            json.dumps(
                {
                    "schema_version": 1,
                    "python_abi": abi,
                    "addons": [
                        {
                            "id": "rag-cpu",
                            "name": "本地知识检索运行时 (CPU)",
                            "version": "1.0.0",
                            "accelerator": "cpu",
                            "size_bytes": rag_size,
                            "sha256": rag_sha,
                            "url": f"{server.base_url}/rag-cpu.zip",
                            "mirrors": [],
                            "provides": ["fastembed", "onnxruntime"],
                            "conflicts": [],
                        },
                        {
                            "id": "asr-cpu",
                            "name": "本地语音转写运行时 (CPU)",
                            "version": "1.0.0",
                            "accelerator": "cpu",
                            "size_bytes": rag_size,
                            "sha256": rag_sha,
                            "url": f"{server.base_url}/rag-cpu.zip",
                            "mirrors": [],
                            "provides": ["faster_whisper", "ctranslate2", "av"],
                            "conflicts": ["asr-gpu-cu12"],
                        },
                        {
                            "id": "asr-gpu-cu12",
                            "name": "本地语音转写加速运行时 (NVIDIA CUDA 12)",
                            "version": "1.0.0",
                            "accelerator": "nvidia",
                            "min_driver": "525.60",
                            "size_bytes": gpu_size,
                            "sha256": gpu_sha,
                            "url": f"{server.base_url}/asr-gpu-cu12.zip",
                            "mirrors": [],
                            "provides": ["faster_whisper", "ctranslate2", "av", "nvidia.cublas", "nvidia.cudnn"],
                            "conflicts": ["asr-cpu"],
                        },
                    ],
                }
            ),
            encoding="utf-8",
        )

        data_root = tmp_path / "data"
        # 预先写入一半 .part 字节以验证 Range 断点续传
        downloads_dir = addons_abi_dir(data_root, abi) / ".downloads"
        downloads_dir.mkdir(parents=True)
        part_file = downloads_dir / "rag-cpu-1.0.0.part"
        raw_rag = rag_zip.read_bytes()
        half = len(raw_rag) // 2
        part_file.write_bytes(raw_rag[:half])

        # 预先假装安装了互斥的 asr-cpu
        abi_dir = addons_abi_dir(data_root, abi)
        (abi_dir / "asr-cpu" / "site-packages").mkdir(parents=True)
        write_installed_state(
            abi_dir,
            {
                "schema_version": 1,
                "python_abi": abi,
                "addons": {"asr-cpu": {"id": "asr-cpu", "version": "1.0.0"}},
                "pending_delete": [],
            },
        )

        manager = RuntimeAddonsManager(
            root_dir=tmp_path,
            data_root=data_root,
            abi=abi,
            manifest_location=str(manifest_path),
            capabilities_detector=lambda: _cloud_lite_caps(nvidia=True),
            driver_version_detector=lambda: "560.94",
            module_exists=lambda _name: False,
            mounted_ids_provider=lambda: frozenset(),
            mounted_versions_provider=lambda: {},
        )

        # 1) 断点续传安装 rag-cpu
        started = manager.start_install("rag-cpu")
        assert started["status"] == "running"
        snap = _wait_for_terminal(manager, "rag-cpu")
        assert snap.status == "completed", snap.error
        assert server.range_headers == [f"bytes={half}-"]
        assert not part_file.exists()
        assert (abi_dir / "rag-cpu" / "site-packages" / "fastembed" / "__init__.py").is_file()

        # 2) 安装互斥扩展 asr-gpu-cu12，自动移除 asr-cpu
        manager.start_install("asr-gpu-cu12")
        gpu_snap = _wait_for_terminal(manager, "asr-gpu-cu12")
        assert gpu_snap.status == "completed", gpu_snap.error
        assert not (abi_dir / "asr-cpu").exists()
        assert (abi_dir / "asr-gpu-cu12" / "site-packages" / "faster_whisper" / "__init__.py").is_file()

        listing = manager.list_addons()
        assert listing["restart_required"] is True
        by_id = {item["id"]: item for item in listing["addons"]}
        assert by_id["rag-cpu"]["installed"] is True
        assert by_id["rag-cpu"]["restart_required"] is True
        assert by_id["asr-cpu"]["installed"] is False
        assert by_id["asr-gpu-cu12"]["installed"] is True


def test_manager_rejects_bad_sha256_and_zip_slip(tmp_path: Path) -> None:
    abi = current_python_abi()
    archive_dir = tmp_path / "archives"
    good_zip, _, good_size = _make_addon_zip(
        archive_dir / "rag-cpu.zip",
        files={"site-packages/fastembed/__init__.py": b"ok = True\n"},
    )
    evil_zip, evil_sha, evil_size = _make_addon_zip(
        archive_dir / "asr-cpu.zip",
        files={"../escape.txt": b"evil", "site-packages/faster_whisper/__init__.py": b"x"},
    )

    manifest_path = tmp_path / "manifest.json"
    manifest_path.write_text(
        json.dumps(
            {
                "schema_version": 1,
                "python_abi": abi,
                "addons": [
                    {
                        "id": "rag-cpu",
                        "name": "RAG CPU",
                        "version": "1.0.0",
                        "accelerator": "cpu",
                        "size_bytes": good_size,
                        "sha256": "0" * 64,
                        "url": str(good_zip),
                        "provides": ["fastembed"],
                        "conflicts": [],
                    },
                    {
                        "id": "asr-cpu",
                        "name": "ASR CPU",
                        "version": "1.0.0",
                        "accelerator": "cpu",
                        "size_bytes": evil_size,
                        "sha256": evil_sha,
                        "url": str(evil_zip),
                        "provides": ["faster_whisper"],
                        "conflicts": [],
                    },
                ],
            }
        ),
        encoding="utf-8",
    )

    manager = RuntimeAddonsManager(
        root_dir=tmp_path,
        data_root=tmp_path / "data",
        abi=abi,
        manifest_location=str(manifest_path),
        capabilities_detector=lambda: _cloud_lite_caps(nvidia=False),
        module_exists=lambda _name: False,
        mounted_ids_provider=lambda: frozenset(),
        mounted_versions_provider=lambda: {},
    )

    manager.start_install("rag-cpu")
    sha_snap = _wait_for_terminal(manager, "rag-cpu")
    assert sha_snap.status == "failed"
    assert "SHA256" in (sha_snap.error or "")

    manager.start_install("asr-cpu")
    slip_snap = _wait_for_terminal(manager, "asr-cpu")
    assert slip_snap.status == "failed"
    assert "路径穿越" in (slip_snap.error or "")
    assert not (tmp_path / "data" / "escape.txt").exists()


def test_manager_uninstall_guards_active_workload_and_handles_locked_dlls(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    abi = current_python_abi()
    data_root = tmp_path / "data"
    abi_dir = addons_abi_dir(data_root, abi)
    (abi_dir / "rag-cpu" / "site-packages").mkdir(parents=True)
    write_installed_state(
        abi_dir,
        {
            "schema_version": 1,
            "python_abi": abi,
            "addons": {"rag-cpu": {"id": "rag-cpu", "version": "1.0.0"}},
            "pending_delete": [],
        },
    )

    busy = {"flag": True}
    manager = RuntimeAddonsManager(
        root_dir=tmp_path,
        data_root=data_root,
        abi=abi,
        capabilities_detector=lambda: _cloud_lite_caps(nvidia=False),
        module_exists=lambda _name: False,
        mounted_ids_provider=lambda: frozenset({"rag-cpu"}),
        mounted_versions_provider=lambda: {"rag-cpu": "1.0.0"},
        active_workload_checker=lambda: busy["flag"],
    )

    with pytest.raises(RuntimeAddonConflictError):
        manager.uninstall("rag-cpu")

    busy["flag"] = False
    # 模拟 Windows DLL 文件被占用导致 rmtree 抛 PermissionError
    monkeypatch.setattr(
        "backend.local.runtime_addons_manager.shutil.rmtree",
        lambda *_args, **_kwargs: (_ for _ in ()).throw(PermissionError("DLL locked")),
    )

    outcome = manager.uninstall("rag-cpu")
    assert outcome["uninstalled"] is True
    assert outcome["pending_delete"] is True
    assert outcome["restart_required"] is True

    state, _ = read_installed_state(abi_dir, expected_abi=abi)
    assert "rag-cpu" not in state["addons"]
    assert "rag-cpu" in state["pending_delete"]


def test_manager_hardware_driver_guard_and_http_routes(tmp_path: Path) -> None:
    abi = current_python_abi()
    archive_dir = tmp_path / "archives"
    rag_zip, rag_sha, rag_size = _make_addon_zip(
        archive_dir / "rag-cpu.zip",
        files={"site-packages/fastembed/__init__.py": b"ok = True\n"},
    )
    manifest_path = tmp_path / "manifest.json"
    manifest_path.write_text(
        json.dumps(
            {
                "schema_version": 1,
                "python_abi": abi,
                "addons": [
                    {
                        "id": "rag-cpu",
                        "name": "本地知识检索运行时 (CPU)",
                        "version": "1.0.0",
                        "accelerator": "cpu",
                        "size_bytes": rag_size,
                        "sha256": rag_sha,
                        "url": str(rag_zip),
                        "provides": ["fastembed", "onnxruntime"],
                        "conflicts": [],
                    },
                    {
                        "id": "asr-gpu-cu12",
                        "name": "本地语音转写加速运行时 (NVIDIA CUDA 12)",
                        "version": "1.0.0",
                        "accelerator": "nvidia",
                        "min_driver": "525.60",
                        "size_bytes": rag_size,
                        "sha256": rag_sha,
                        "url": str(rag_zip),
                        "provides": ["faster_whisper", "nvidia.cublas"],
                        "conflicts": ["asr-cpu"],
                    },
                ],
            }
        ),
        encoding="utf-8",
    )

    manager = RuntimeAddonsManager(
        root_dir=tmp_path,
        data_root=tmp_path / "data",
        abi=abi,
        manifest_location=str(manifest_path),
        capabilities_detector=lambda: _cloud_lite_caps(nvidia=True),
        driver_version_detector=lambda: "510.12",
        module_exists=lambda _name: False,
        mounted_ids_provider=lambda: frozenset(),
        mounted_versions_provider=lambda: {},
    )

    app = FastAPI()
    app.include_router(runtime_addons_router)
    app.dependency_overrides[get_runtime_addons_manager] = lambda: manager

    client = TestClient(app)

    resp = client.get("/api/runtime-addons")
    assert resp.status_code == 200
    body = resp.json()
    by_id = {item["id"]: item for item in body["addons"]}
    assert by_id["rag-cpu"]["recommended"] is True
    assert by_id["asr-gpu-cu12"]["hardware_supported"] is False
    assert "525.60" in (by_id["asr-gpu-cu12"]["hardware_reason"] or "")

    # 驱动过低时拒绝安装 GPU 扩展
    bad_gpu = client.post("/api/runtime-addons/asr-gpu-cu12/install")
    assert bad_gpu.status_code == 400

    # 安装 rag-cpu 并走 SSE 进度流
    install_resp = client.post("/api/runtime-addons/rag-cpu/install")
    assert install_resp.status_code == 202
    snap = _wait_for_terminal(manager, "rag-cpu")
    assert snap.status == "completed"

    with client.stream("GET", "/api/runtime-addons/rag-cpu/progress") as sse:
        assert sse.status_code == 200
        lines = [line for line in sse.iter_lines() if line.startswith("data: ")]
        assert lines
        payload = json.loads(lines[-1][len("data: "):])
        assert payload["status"] == "completed"

    # 卸载
    del_resp = client.delete("/api/runtime-addons/rag-cpu")
    assert del_resp.status_code == 200
    assert del_resp.json()["uninstalled"] is True

    # 卸载不存在项返回 404
    assert client.delete("/api/runtime-addons/rag-cpu").status_code == 404
    assert client.post("/api/runtime-addons/rag-cpu/cancel").status_code == 404


def test_mounted_gpu_addon_does_not_mark_conflicting_cpu_addon_as_builtin(tmp_path: Path) -> None:
    """安装并挂载 asr-gpu-cu12 后，互斥的 asr-cpu 绝不能被误判为 builtin（内置已就绪）。"""
    abi = current_python_abi()
    data_root = tmp_path / "data"
    abi_dir = addons_abi_dir(data_root, abi)
    (abi_dir / "asr-gpu-cu12" / "site-packages" / "faster_whisper").mkdir(parents=True)
    write_installed_state(
        abi_dir,
        {
            "schema_version": 1,
            "python_abi": abi,
            "addons": {
                "asr-gpu-cu12": {
                    "id": "asr-gpu-cu12",
                    "version": "1.0.0",
                    "provides": ["faster_whisper", "ctranslate2", "av", "nvidia.cublas", "nvidia.cudnn"],
                }
            },
            "pending_delete": [],
        },
    )

    # 模拟 asr-gpu-cu12 已在启动期挂载，使 faster_whisper / ctranslate2 / av 均可被 find_spec 找到
    manager = RuntimeAddonsManager(
        root_dir=tmp_path,
        data_root=data_root,
        abi=abi,
        capabilities_detector=lambda: _cloud_lite_caps(nvidia=True),
        driver_version_detector=lambda: "560.94",
        module_exists=lambda mod: mod in {"faster_whisper", "ctranslate2", "av", "nvidia.cublas", "nvidia.cudnn"},
        mounted_ids_provider=lambda: frozenset({"asr-gpu-cu12"}),
        mounted_versions_provider=lambda: {"asr-gpu-cu12": "1.0.0"},
    )

    listing = manager.list_addons()
    by_id = {item["id"]: item for item in listing["addons"]}
    assert by_id["asr-gpu-cu12"]["installed"] is True
    assert by_id["asr-gpu-cu12"]["active"] is True
    assert by_id["asr-gpu-cu12"]["builtin"] is False

    assert by_id["asr-cpu"]["installed"] is False
    assert by_id["asr-cpu"]["active"] is False
    assert by_id["asr-cpu"]["builtin"] is False


def test_installing_asr_gpu_and_cpu_addons_syncs_faster_whisper_device_in_settings(tmp_path: Path) -> None:
    """安装 asr-gpu-cu12 / asr-cpu 后自动把 settings.toml 同步为 gpu+float16 / cpu+int8。"""
    abi = current_python_abi()
    config_dir = tmp_path / "config"
    config_dir.mkdir(parents=True)
    template = Path(__file__).resolve().parents[3] / "scripts" / "package" / "settings.lite.toml"
    settings_path = config_dir / "settings.toml"
    settings_path.write_text(template.read_text(encoding="utf-8"), encoding="utf-8")

    archive_dir = tmp_path / "archives"
    addon_zip, addon_sha, addon_size = _make_addon_zip(
        archive_dir / "asr.zip",
        files={"site-packages/faster_whisper/__init__.py": b"ok = True\n"},
    )
    manifest_path = tmp_path / "manifest.json"
    manifest_path.write_text(
        json.dumps(
            {
                "schema_version": 1,
                "python_abi": abi,
                "addons": [
                    {
                        "id": "asr-gpu-cu12",
                        "name": "GPU ASR",
                        "version": "1.0.0",
                        "accelerator": "nvidia",
                        "min_driver": "525.60",
                        "size_bytes": addon_size,
                        "sha256": addon_sha,
                        "url": str(addon_zip),
                        "provides": ["faster_whisper", "nvidia.cublas"],
                        "conflicts": ["asr-cpu"],
                    },
                    {
                        "id": "asr-cpu",
                        "name": "CPU ASR",
                        "version": "1.0.0",
                        "accelerator": "cpu",
                        "size_bytes": addon_size,
                        "sha256": addon_sha,
                        "url": str(addon_zip),
                        "provides": ["faster_whisper"],
                        "conflicts": ["asr-gpu-cu12"],
                    },
                ],
            }
        ),
        encoding="utf-8",
    )

    manager = RuntimeAddonsManager(
        root_dir=tmp_path,
        data_root=tmp_path / "data",
        abi=abi,
        manifest_location=str(manifest_path),
        capabilities_detector=lambda: _cloud_lite_caps(nvidia=True),
        driver_version_detector=lambda: "560.94",
        module_exists=lambda _name: False,
        mounted_ids_provider=lambda: frozenset(),
        mounted_versions_provider=lambda: {},
    )

    manager.start_install("asr-gpu-cu12")
    assert _wait_for_terminal(manager, "asr-gpu-cu12").status == "completed"
    text_after_gpu = settings_path.read_text(encoding="utf-8")
    assert 'device = "gpu"' in text_after_gpu
    assert 'compute_type = "float16"' in text_after_gpu

    manager.start_install("asr-cpu")
    assert _wait_for_terminal(manager, "asr-cpu").status == "completed"
    text_after_cpu = settings_path.read_text(encoding="utf-8")
    assert 'device = "cpu"' in text_after_cpu
    assert 'compute_type = "int8"' in text_after_cpu


def test_faster_whisper_auto_device_requires_cuda_runtime_and_picks_safe_compute_type(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from backend.video_summary.infrastructure.asr import faster_whisper_transcriber as fwt

    monkeypatch.setattr(fwt, "_is_nvidia_gpu_available", lambda: True)
    monkeypatch.setattr(fwt, "_has_cuda_runtime_for_whisper", lambda: True)
    assert fwt._resolve_device("auto") == "cuda"
    assert fwt._resolve_compute_type("default", "cuda") == "float16"

    # N 卡机器仅装 asr-cpu（无 CUDA DLL）时，auto 必须回退 cpu + int8，不能崩溃
    monkeypatch.setattr(fwt, "_has_cuda_runtime_for_whisper", lambda: False)
    assert fwt._resolve_device("auto") == "cpu"
    assert fwt._resolve_compute_type("default", "cpu") == "int8"
    assert fwt._resolve_compute_type("float16", "cpu") == "int8"


def test_rag_gpu_addon_mounts_ahead_of_asr_gpu_on_sys_path(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """同时安装 rag-gpu-cu12 与 asr-gpu-cu12 时，rag-gpu-cu12 必须排在 sys.path 最前以优先加载 onnxruntime-gpu。"""
    abi = current_python_abi()
    data_root = tmp_path / "data"
    abi_dir = addons_abi_dir(data_root, abi)
    rag_site = abi_dir / "rag-gpu-cu12" / "site-packages"
    asr_site = abi_dir / "asr-gpu-cu12" / "site-packages"
    rag_site.mkdir(parents=True)
    asr_site.mkdir(parents=True)
    write_installed_state(
        abi_dir,
        {
            "schema_version": 1,
            "python_abi": abi,
            "addons": {
                "asr-gpu-cu12": {
                    "id": "asr-gpu-cu12",
                    "version": "1.0.0",
                    "accelerator": "nvidia",
                    "provides": ["faster_whisper", "ctranslate2", "av", "nvidia.cublas", "nvidia.cudnn"],
                },
                "rag-gpu-cu12": {
                    "id": "rag-gpu-cu12",
                    "version": "1.0.0",
                    "accelerator": "nvidia",
                    "provides": ["fastembed", "onnxruntime", "nvidia.cublas", "nvidia.cudnn"],
                },
            },
            "pending_delete": [],
        },
    )

    fake_sys_path = list(sys.path)
    monkeypatch.setattr(sys, "path", fake_sys_path)
    result = bootstrap_runtime_addons(data_root=data_root, abi=abi)
    assert {item.id for item in result.mounted} == {"asr-gpu-cu12", "rag-gpu-cu12"}
    rag_idx = fake_sys_path.index(str(rag_site.resolve()))
    asr_idx = fake_sys_path.index(str(asr_site.resolve()))
    assert rag_idx < asr_idx


def test_installing_and_uninstalling_rag_gpu_syncs_embedding_device_and_conflicts(tmp_path: Path) -> None:
    """安装 rag-gpu-cu12 自动替换 rag-cpu 并同步 embedding_device='gpu'；卸载后回退 'auto'。"""
    abi = current_python_abi()
    config_dir = tmp_path / "config"
    config_dir.mkdir(parents=True)
    template = Path(__file__).resolve().parents[3] / "scripts" / "package" / "settings.lite.toml"
    settings_path = config_dir / "settings.toml"
    settings_path.write_text(template.read_text(encoding="utf-8"), encoding="utf-8")

    archive_dir = tmp_path / "archives"
    addon_zip, addon_sha, addon_size = _make_addon_zip(
        archive_dir / "rag.zip",
        files={"site-packages/fastembed/__init__.py": b"ok = True\n"},
    )
    manifest_path = tmp_path / "manifest.json"
    manifest_path.write_text(
        json.dumps(
            {
                "schema_version": 1,
                "python_abi": abi,
                "addons": [
                    {
                        "id": "rag-cpu",
                        "name": "CPU RAG",
                        "version": "1.0.0",
                        "accelerator": "cpu",
                        "size_bytes": addon_size,
                        "sha256": addon_sha,
                        "url": str(addon_zip),
                        "provides": ["fastembed", "onnxruntime"],
                        "conflicts": ["rag-gpu-cu12"],
                    },
                    {
                        "id": "rag-gpu-cu12",
                        "name": "GPU RAG",
                        "version": "1.0.0",
                        "accelerator": "nvidia",
                        "min_driver": "525.60",
                        "size_bytes": addon_size,
                        "sha256": addon_sha,
                        "url": str(addon_zip),
                        "provides": ["fastembed", "onnxruntime", "nvidia.cublas", "nvidia.cudnn"],
                        "conflicts": ["rag-cpu"],
                    },
                ],
            }
        ),
        encoding="utf-8",
    )

    manager = RuntimeAddonsManager(
        root_dir=tmp_path,
        data_root=tmp_path / "data",
        abi=abi,
        manifest_location=str(manifest_path),
        capabilities_detector=lambda: _cloud_lite_caps(nvidia=True),
        driver_version_detector=lambda: "560.94",
        module_exists=lambda _name: False,
        mounted_ids_provider=lambda: frozenset(),
        mounted_versions_provider=lambda: {},
    )

    # N 卡高版本驱动下优先推荐 rag-gpu-cu12 而非 rag-cpu
    listing = manager.list_addons()
    by_id = {item["id"]: item for item in listing["addons"]}
    assert by_id["rag-gpu-cu12"]["recommended"] is True
    assert by_id["rag-cpu"]["recommended"] is False

    # 先装 rag-cpu -> 未配置云端 Embedding 时自动切回 fastembed + bge-small-zh-v1.5 + embedding_device = "cpu"
    manager.start_install("rag-cpu")
    assert _wait_for_terminal(manager, "rag-cpu").status == "completed"
    after_cpu = settings_path.read_text(encoding="utf-8")
    assert 'embedding_device = "cpu"' in after_cpu
    assert 'embedding_provider = "fastembed"' in after_cpu
    assert 'embedding_model = "BAAI/bge-small-zh-v1.5"' in after_cpu

    # 切换装 rag-gpu-cu12 -> 替换 rag-cpu 且 embedding_device = "gpu"
    manager.start_install("rag-gpu-cu12")
    assert _wait_for_terminal(manager, "rag-gpu-cu12").status == "completed"
    assert 'embedding_device = "gpu"' in settings_path.read_text(encoding="utf-8")
    state, _ = read_installed_state(manager.abi_dir, expected_abi=abi)
    assert "rag-gpu-cu12" in state["addons"]
    assert "rag-cpu" not in state["addons"]

    # 卸载 rag-gpu-cu12 -> embedding_device 回退 "auto"
    manager.uninstall("rag-gpu-cu12")
    assert 'embedding_device = "auto"' in settings_path.read_text(encoding="utf-8")


def test_installing_rag_addon_preserves_already_configured_cloud_embedding(tmp_path: Path) -> None:
    abi = current_python_abi()
    config_dir = tmp_path / "config"
    config_dir.mkdir(parents=True)
    template = Path(__file__).resolve().parents[3] / "scripts" / "package" / "settings.lite.toml"
    settings_path = config_dir / "settings.toml"
    settings_path.write_text(
        template.read_text(encoding="utf-8")
        .replace('embedding_endpoint = ""', 'embedding_endpoint = "https://api.siliconflow.cn/v1/embeddings"')
        .replace('embedding_model = ""', 'embedding_model = "BAAI/bge-m3"'),
        encoding="utf-8",
    )
    (tmp_path / ".env").write_text("EMBEDDING_API_KEY=sk-configured\n", encoding="utf-8")

    archive_dir = tmp_path / "archives"
    addon_zip, addon_sha, addon_size = _make_addon_zip(
        archive_dir / "rag-cpu.zip",
        files={"site-packages/fastembed/__init__.py": b"ok = True\n"},
    )
    manifest_path = tmp_path / "manifest.json"
    manifest_path.write_text(
        json.dumps(
            {
                "schema_version": 1,
                "python_abi": abi,
                "addons": [
                    {
                        "id": "rag-cpu",
                        "name": "CPU RAG",
                        "version": "1.0.0",
                        "accelerator": "cpu",
                        "size_bytes": addon_size,
                        "sha256": addon_sha,
                        "url": str(addon_zip),
                        "provides": ["fastembed", "onnxruntime"],
                        "conflicts": ["rag-gpu-cu12"],
                    }
                ],
            }
        ),
        encoding="utf-8",
    )
    manager = RuntimeAddonsManager(
        root_dir=tmp_path,
        data_root=tmp_path / "data",
        abi=abi,
        manifest_location=str(manifest_path),
        capabilities_detector=lambda: _cloud_lite_caps(nvidia=False),
        driver_version_detector=lambda: None,
        module_exists=lambda _name: False,
        mounted_ids_provider=lambda: frozenset(),
        mounted_versions_provider=lambda: {},
    )

    manager.start_install("rag-cpu")
    assert _wait_for_terminal(manager, "rag-cpu").status == "completed"
    updated = settings_path.read_text(encoding="utf-8")
    assert 'embedding_device = "cpu"' in updated
    assert 'embedding_provider = "openai_compatible"' in updated
    assert 'embedding_model = "BAAI/bge-m3"' in updated


def test_bundled_addons_mount_offline_and_yield_to_user_conflicting_override(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """离线整合包预装在 <app_root>/runtime/addons/<abi>/ 的扩展应自动挂载，且在用户安装互斥扩展时自动退让。"""
    from backend.local.runtime_addons_loader import bundled_addons_abi_dir

    abi = current_python_abi()
    app_root = tmp_path / "app"
    data_root = tmp_path / "user_data"

    bundled_dir = bundled_addons_abi_dir(app_root, abi)
    (bundled_dir / "rag-cpu" / "site-packages").mkdir(parents=True)
    (bundled_dir / "asr-cpu" / "site-packages").mkdir(parents=True)
    write_installed_state(
        bundled_dir,
        {
            "schema_version": 1,
            "python_abi": abi,
            "addons": {
                "rag-cpu": {
                    "id": "rag-cpu",
                    "version": "1.0.0",
                    "accelerator": "cpu",
                    "provides": ["fastembed", "onnxruntime"],
                    "conflicts": ["rag-gpu-cu12"],
                },
                "asr-cpu": {
                    "id": "asr-cpu",
                    "version": "1.0.0",
                    "accelerator": "cpu",
                    "provides": ["faster_whisper", "ctranslate2", "av"],
                    "conflicts": ["asr-gpu-cu12"],
                },
            },
            "pending_delete": [],
        },
    )

    # 场景 1：纯离线首次启动（data_root 无任何用户扩展），自动挂载两个 bundled 扩展
    fake_sys_path = list(sys.path)
    monkeypatch.setattr(sys, "path", fake_sys_path)
    res_offline = bootstrap_runtime_addons(data_root=data_root, app_root=app_root, abi=abi)
    assert {(m.id, m.source) for m in res_offline.mounted} == {
        ("rag-cpu", "bundled"),
        ("asr-cpu", "bundled"),
    }

    # list_addons 应将预装扩展展示为 builtin=True & active=True，互斥项为 builtin=False
    manager = RuntimeAddonsManager(
        root_dir=app_root,
        data_root=data_root,
        abi=abi,
        capabilities_detector=lambda: _cloud_lite_caps(nvidia=True),
        driver_version_detector=lambda: "560.94",
        module_exists=lambda _name: False,
        mounted_ids_provider=lambda: frozenset({"rag-cpu", "asr-cpu"}),
        mounted_versions_provider=lambda: {"rag-cpu": "1.0.0", "asr-cpu": "1.0.0"},
    )
    listing = manager.list_addons()
    by_id = {item["id"]: item for item in listing["addons"]}
    assert by_id["rag-cpu"]["builtin"] is True and by_id["rag-cpu"]["active"] is True
    assert by_id["asr-cpu"]["builtin"] is True and by_id["asr-cpu"]["active"] is True
    assert by_id["rag-gpu-cu12"]["builtin"] is False and by_id["rag-gpu-cu12"]["active"] is False
    assert by_id["asr-gpu-cu12"]["builtin"] is False and by_id["asr-gpu-cu12"]["active"] is False
    assert listing["restart_required"] is False

    # 场景 2：用户在 data_root 安装了互斥的 asr-gpu-cu12 -> 启动期自动屏蔽预装的 asr-cpu
    user_dir = addons_abi_dir(data_root, abi)
    (user_dir / "asr-gpu-cu12" / "site-packages").mkdir(parents=True)
    write_installed_state(
        user_dir,
        {
            "schema_version": 1,
            "python_abi": abi,
            "addons": {
                "asr-gpu-cu12": {
                    "id": "asr-gpu-cu12",
                    "version": "1.0.0",
                    "accelerator": "nvidia",
                    "provides": ["faster_whisper", "ctranslate2", "av", "nvidia.cublas", "nvidia.cudnn"],
                    "conflicts": ["asr-cpu"],
                }
            },
            "pending_delete": [],
        },
    )
    reset_loader_state_for_tests()
    fake_sys_path_2 = list(sys.path)
    monkeypatch.setattr(sys, "path", fake_sys_path_2)
    res_override = bootstrap_runtime_addons(data_root=data_root, app_root=app_root, abi=abi)
    assert {(m.id, m.source) for m in res_override.mounted} == {
        ("rag-cpu", "bundled"),
        ("asr-gpu-cu12", "user"),
    }
