"""本地按需运行时扩展（CPU / GPU Add-on）下载、校验、安装与卸载服务。

核心约束：
1. 扩展解压至 ``<managed-data-root>/addons/<abi>/<addon_id>/``，不污染主安装目录，跨版本复用；
2. HTTP ``Range`` 断点续传至 ``.part``，完成后强制 SHA256 校验，再解压至 staging 目录并原子切换；
3. 互斥扩展（如 ``asr-cpu`` 与 ``asr-gpu-cu12``）安装时自动替换旧扩展；
4. 卸载前检查无活动任务；Windows DLL 占用时写入 ``pending_delete``，由后端重启前清理；
5. 复用 ``InMemoryProgressTracker`` 与 ``WORKSPACE_EVENTS`` 实时向前端推送进度。
"""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass
from datetime import datetime, timezone
import hashlib
from importlib.util import find_spec
import json
import logging
import os
from pathlib import Path
import re
import shutil
import subprocess
from threading import Lock, Thread
import time
from typing import Any
import urllib.error
import urllib.parse
import urllib.request
import uuid
import zipfile

from backend.core.workspace_events import WORKSPACE_EVENTS
from backend.local.runtime_addons_loader import (
    SCHEMA_VERSION,
    addons_abi_dir,
    bundled_addons_abi_dir,
    current_python_abi,
    get_mounted_addon_ids,
    get_mounted_addon_versions,
    is_safe_addon_id,
    read_installed_state,
    resolve_managed_data_root,
    write_installed_state,
)
from backend.video_summary.infrastructure.in_memory_progress_tracker import (
    InMemoryProgressTracker,
    TaskProgressReporter,
)
from backend.video_summary.infrastructure.runtime_capabilities import (
    RuntimeCapabilities,
    detect_runtime_capabilities,
    invalidate_runtime_capabilities_cache,
)


logger = logging.getLogger(__name__)

MANIFEST_ENV_VAR = "VSUMMARY_RUNTIME_ADDONS_MANIFEST"
DEFAULT_MANIFEST_URL = "https://github.com/olst57/vsummary/releases/latest/download/runtime-addons-manifest.json"
DEFAULT_GITHUB_MIRRORS = (
    "https://ghfast.top/",
    "https://gh-proxy.com/",
)
GITHUB_HOSTS = frozenset({
    "github.com",
    "api.github.com",
    "raw.githubusercontent.com",
    "objects.githubusercontent.com",
})
MANIFEST_CACHE_TTL_SECONDS = 300.0
DOWNLOAD_CHUNK_BYTES = 256 * 1024
_SHA256_HEX_RE = re.compile(r"^[0-9a-f]{64}$")
_ACTIVE_JOB_STATUSES = frozenset({"queued", "retrying", "running", "cancelling"})


class RuntimeAddonError(RuntimeError):
    """运行时扩展管理通用错误。"""


class RuntimeAddonNotFoundError(RuntimeAddonError):
    """指定的运行时扩展不存在。"""


class RuntimeAddonConflictError(RuntimeAddonError):
    """存在并发任务、活动业务任务或状态冲突。"""


class RuntimeAddonUnsupportedError(RuntimeAddonError):
    """当前硬件/ABI 或清单状态不支持安装该扩展。"""


class AddonDownloadCancelled(RuntimeAddonError):
    """用户主动取消扩展下载。"""


@dataclass(frozen=True)
class RuntimeAddonSpec:
    """清单中的单个运行时扩展元数据。"""

    id: str
    name: str
    description: str
    version: str
    accelerator: str
    min_driver: str | None
    size_bytes: int
    sha256: str
    url: str
    mirrors: tuple[str, ...]
    provides: tuple[str, ...]
    conflicts: tuple[str, ...]


@dataclass(frozen=True)
class RuntimeAddonManifest:
    """解析后的扩展清单快照。"""

    schema_version: int
    python_abi: str
    addons: tuple[RuntimeAddonSpec, ...]
    source: str  # "env" | "local" | "remote" | "builtin_fallback"
    error: str | None = None


BUILTIN_FALLBACK_ADDONS: tuple[RuntimeAddonSpec, ...] = (
    RuntimeAddonSpec(
        id="rag-cpu",
        name="本地知识检索运行时 (CPU)",
        description="FastEmbed 向量化与 BGE 重排（ONNX Runtime CPU，免显卡）",
        version="",
        accelerator="cpu",
        min_driver=None,
        size_bytes=13_000_000,
        sha256="",
        url="",
        mirrors=(),
        provides=("fastembed", "onnxruntime"),
        conflicts=("rag-gpu-cu12",),
    ),
    RuntimeAddonSpec(
        id="rag-gpu-cu12",
        name="本地知识检索加速运行时 (NVIDIA CUDA 12)",
        description="FastEmbed + ONNX Runtime GPU 加速（本地 Embedding 向量化与 BGE 重排均走 CUDA 12）",
        version="",
        accelerator="nvidia",
        min_driver="525.60",
        size_bytes=1_500_000_000,
        sha256="",
        url="",
        mirrors=(),
        provides=(
            "fastembed",
            "onnxruntime",
            "nvidia.cublas",
            "nvidia.cudnn",
            "nvidia.cufft",
            "nvidia.curand",
            "nvidia.cuda_nvrtc",
        ),
        conflicts=("rag-cpu",),
    ),
    RuntimeAddonSpec(
        id="asr-cpu",
        name="本地语音转写运行时 (CPU)",
        description="Faster-Whisper CPU 语音转写（ctranslate2 + av，任意 CPU 可用）",
        version="",
        accelerator="cpu",
        min_driver=None,
        size_bytes=90_000_000,
        sha256="",
        url="",
        mirrors=(),
        provides=("faster_whisper", "ctranslate2", "av"),
        conflicts=("asr-gpu-cu12",),
    ),
    RuntimeAddonSpec(
        id="asr-gpu-cu12",
        name="本地语音转写加速运行时 (NVIDIA CUDA 12)",
        description="Faster-Whisper NVIDIA GPU 加速转写（含 CUDA 12 运行库）",
        version="",
        accelerator="nvidia",
        min_driver="525.60",
        size_bytes=1_300_000_000,
        sha256="",
        url="",
        mirrors=(),
        provides=("faster_whisper", "ctranslate2", "av", "nvidia.cublas", "nvidia.cudnn"),
        conflicts=("asr-cpu",),
    ),
)

_BUILTIN_DESCRIPTIONS: dict[str, str] = {spec.id: spec.description for spec in BUILTIN_FALLBACK_ADDONS}


def build_addon_task_id(addon_id: str) -> str:
    """生成扩展包安装任务在 ``InMemoryProgressTracker`` 中的任务键。"""
    return f"runtime-addon/{addon_id}"


class RuntimeAddonsManager:
    """管理本地运行时扩展的清单解析、断点续传安装、卸载与进度追踪。"""

    def __init__(
        self,
        *,
        root_dir: Path,
        data_root: Path | None = None,
        abi: str | None = None,
        manifest_location: str | None = None,
        progress_tracker: InMemoryProgressTracker | None = None,
        capabilities_detector: Callable[[], RuntimeCapabilities] = detect_runtime_capabilities,
        driver_version_detector: Callable[[], str | None] | None = None,
        module_exists: Callable[[str], bool] | None = None,
        mounted_ids_provider: Callable[[], frozenset[str]] = get_mounted_addon_ids,
        mounted_versions_provider: Callable[[], dict[str, str]] = get_mounted_addon_versions,
        active_workload_checker: Callable[[], bool] | None = None,
        workspace_id_provider: Callable[[], str | None] | None = None,
        network_timeout_seconds: float = 15.0,
    ) -> None:
        self._root_dir = root_dir.resolve()
        resolved_data = resolve_managed_data_root(data_root)
        self._data_root = resolved_data if resolved_data is not None else (self._root_dir / "data" / "local")
        self._abi = abi or current_python_abi()
        self._manifest_location = manifest_location
        self._progress_tracker = progress_tracker or InMemoryProgressTracker()
        self._capabilities_detector = capabilities_detector
        self._driver_version_detector = driver_version_detector or _detect_nvidia_driver_version
        self._custom_module_exists = module_exists
        self._module_exists = module_exists or _default_module_exists
        self._mounted_ids_provider = mounted_ids_provider
        self._mounted_versions_provider = mounted_versions_provider
        self._active_workload_checker = active_workload_checker
        self._workspace_id_provider = workspace_id_provider
        self._network_timeout_seconds = max(1.0, float(network_timeout_seconds))

        self._state_lock = Lock()
        self._active_installs: dict[str, Thread] = {}
        self._manifest_cache: RuntimeAddonManifest | None = None
        self._manifest_cached_at: float = 0.0

    @property
    def progress_tracker(self) -> InMemoryProgressTracker:
        return self._progress_tracker

    @property
    def abi(self) -> str:
        return self._abi

    @property
    def abi_dir(self) -> Path:
        return addons_abi_dir(self._data_root, self._abi)

    @property
    def bundled_abi_dir(self) -> Path:
        return bundled_addons_abi_dir(self._root_dir, self._abi)

    def has_active_tasks(self) -> bool:
        with self._state_lock:
            has_threads = any(thread.is_alive() for thread in self._active_installs.values())
        return has_threads or self._progress_tracker.has_active_tasks()

    def list_addons(self, *, refresh: bool = False) -> dict[str, Any]:
        """返回扩展清单、本地安装与挂载状态、硬件推荐标记及当前进度快照。"""
        manifest = self._load_manifest(force_refresh=refresh)
        capabilities = self._capabilities_detector()
        driver_version = self._driver_version_detector() if capabilities.nvidia_cuda_available else None
        state, _ = read_installed_state(self.abi_dir, expected_abi=self._abi)
        installed_map: dict[str, dict[str, Any]] = state["addons"]
        pending_delete_list: list[str] = list(state["pending_delete"])
        pending_delete_set = set(pending_delete_list)
        bundled_state, _ = read_installed_state(self.bundled_abi_dir, expected_abi=self._abi)
        bundled_map: dict[str, dict[str, Any]] = bundled_state["addons"]
        mounted_ids = self._mounted_ids_provider()
        mounted_versions = self._mounted_versions_provider()

        user_blocked_bundled_ids: set[str] = set(installed_map.keys())
        for meta in installed_map.values():
            raw_conflicts = meta.get("conflicts")
            if isinstance(raw_conflicts, list):
                for conflict_id in raw_conflicts:
                    if isinstance(conflict_id, str) and is_safe_addon_id(conflict_id):
                        user_blocked_bundled_ids.add(conflict_id)
        for spec in manifest.addons:
            if spec.id in installed_map:
                user_blocked_bundled_ids.update(spec.conflicts)
        active_bundled_ids = {aid for aid in bundled_map if aid not in user_blocked_bundled_ids}

        addon_items: list[dict[str, Any]] = []
        any_restart_required = bool(pending_delete_set)

        hardware_by_id: dict[str, tuple[bool, str | None]] = {
            spec.id: _evaluate_hardware(
                spec,
                capabilities=capabilities,
                driver_version=driver_version,
                current_abi=self._abi,
                manifest_abi=manifest.python_abi,
            )
            for spec in manifest.addons
        }

        for spec in manifest.addons:
            installed_meta = installed_map.get(spec.id)
            installed = installed_meta is not None
            installed_version = str(installed_meta.get("version") or "") if installed_meta else None
            is_bundled = spec.id in active_bundled_ids
            is_mounted = spec.id in mounted_ids
            mounted_version = mounted_versions.get(spec.id)
            is_pending_delete = spec.id in pending_delete_set
            has_active_conflict = any(
                (conflict_id in installed_map)
                or (conflict_id in mounted_ids)
                or (conflict_id in active_bundled_ids)
                for conflict_id in spec.conflicts
            )
            builtin = (
                (not installed)
                and (not has_active_conflict)
                and (
                    is_bundled
                    or (
                        (not is_mounted)
                        and bool(spec.provides)
                        and all(self._is_builtin_module(mod) for mod in spec.provides)
                    )
                )
            )
            active = (
                (installed and is_mounted and (not installed_version or mounted_version == installed_version))
                or (is_bundled and is_mounted)
                or (builtin and not is_bundled)
            )
            item_restart_required = (
                (installed and not active)
                or (not installed and not is_bundled and is_mounted)
                or is_pending_delete
            )
            if item_restart_required:
                any_restart_required = True

            hardware_supported, hardware_reason = hardware_by_id[spec.id]
            has_supported_gpu_alternative = any(
                conflict_id in hardware_by_id and hardware_by_id[conflict_id][0]
                for conflict_id in spec.conflicts
            )
            recommended = _is_recommended(
                spec,
                capabilities=capabilities,
                hardware_supported=hardware_supported,
                installed=installed,
                builtin=builtin,
                has_supported_gpu_alternative=has_supported_gpu_alternative,
            )
            download_available = bool(spec.url and _SHA256_HEX_RE.match(spec.sha256))
            snapshot = self._progress_tracker.get_snapshot(build_addon_task_id(spec.id))

            addon_items.append(
                {
                    "id": spec.id,
                    "name": spec.name,
                    "description": spec.description,
                    "version": spec.version,
                    "installed_version": installed_version,
                    "accelerator": spec.accelerator,
                    "min_driver": spec.min_driver,
                    "size_bytes": spec.size_bytes,
                    "provides": list(spec.provides),
                    "conflicts": list(spec.conflicts),
                    "installed": installed,
                    "active": active,
                    "builtin": builtin,
                    "pending_delete": is_pending_delete,
                    "restart_required": item_restart_required,
                    "download_available": download_available,
                    "hardware_supported": hardware_supported,
                    "hardware_reason": hardware_reason,
                    "recommended": recommended,
                    "task_status": snapshot.status,
                    "task_stage": snapshot.stage,
                    "progress": snapshot.progress,
                    "detail": snapshot.detail,
                    "error": snapshot.error,
                }
            )

        # 若某已挂载扩展已从 installed.json 移除且不在当前清单中，也标记需要重启。
        known_ids = {spec.id for spec in manifest.addons}
        for mounted_id in mounted_ids:
            if mounted_id not in known_ids and mounted_id not in installed_map and mounted_id not in active_bundled_ids:
                any_restart_required = True

        return {
            "python_abi": self._abi,
            "addons_dir": str(self.abi_dir),
            "manifest_source": manifest.source,
            "manifest_error": manifest.error,
            "restart_required": any_restart_required,
            "pending_delete": pending_delete_list,
            "nvidia_driver_version": driver_version,
            "addons": addon_items,
        }

    def start_install(self, addon_id: str) -> dict[str, Any]:
        """校验并启动后台安装线程；同一时间仅允许一个扩展安装任务运行。"""
        normalized_id = addon_id.strip()
        if not is_safe_addon_id(normalized_id):
            raise RuntimeAddonNotFoundError(f"无效的运行时扩展标识：{addon_id}")

        manifest = self._load_manifest(force_refresh=False)
        spec = next((item for item in manifest.addons if item.id == normalized_id), None)
        if spec is None:
            raise RuntimeAddonNotFoundError(f"未找到运行时扩展：{normalized_id}")

        capabilities = self._capabilities_detector()
        driver_version = self._driver_version_detector() if capabilities.nvidia_cuda_available else None
        hardware_supported, hardware_reason = _evaluate_hardware(
            spec,
            capabilities=capabilities,
            driver_version=driver_version,
            current_abi=self._abi,
            manifest_abi=manifest.python_abi,
        )
        if not hardware_supported:
            raise RuntimeAddonUnsupportedError(hardware_reason or "当前设备不支持此运行时扩展。")

        if not spec.url or not _SHA256_HEX_RE.match(spec.sha256):
            raise RuntimeAddonUnsupportedError(
                "当前扩展清单尚未包含可用下载地址或 SHA256 校验值，请稍后刷新清单或等待对应版本发布。"
            )

        task_id = build_addon_task_id(spec.id)
        with self._state_lock:
            for active_id, thread in list(self._active_installs.items()):
                if not thread.is_alive():
                    self._active_installs.pop(active_id, None)
                    continue
                if active_id == spec.id:
                    return {
                        "addon_id": spec.id,
                        "status": self._progress_tracker.get_snapshot(task_id).status,
                        "progress_url": f"/api/runtime-addons/{spec.id}/progress",
                    }
                raise RuntimeAddonConflictError(
                    f"正在安装另一项运行时扩展（{active_id}），请等待完成后再试。"
                )

            reporter = self._progress_tracker.create_reporter(task_id)
            reporter.update("prepare", 0.0, f"准备下载 {spec.name}...")
            worker = Thread(
                target=self._run_install,
                args=(spec, manifest.source, reporter),
                name=f"runtime-addon-install-{spec.id}",
                daemon=True,
            )
            self._active_installs[spec.id] = worker
            worker.start()

        self._notify_workspace()
        return {
            "addon_id": spec.id,
            "status": "running",
            "progress_url": f"/api/runtime-addons/{spec.id}/progress",
        }

    def cancel_install(self, addon_id: str) -> dict[str, Any]:
        """请求取消正在进行的扩展安装；保留 ``.part`` 文件以支持后续断点续传。"""
        normalized_id = addon_id.strip()
        if not is_safe_addon_id(normalized_id):
            raise RuntimeAddonNotFoundError(f"无效的运行时扩展标识：{addon_id}")

        task_id = build_addon_task_id(normalized_id)
        with self._state_lock:
            thread = self._active_installs.get(normalized_id)
            snapshot = self._progress_tracker.get_snapshot(task_id)
            if (thread is None or not thread.is_alive()) and snapshot.status not in {"running", "cancelling"}:
                raise RuntimeAddonNotFoundError(f"扩展 {normalized_id} 当前没有正在进行的安装任务。")
            self._progress_tracker.request_cancel(task_id)

        self._notify_workspace()
        return {"addon_id": normalized_id, "status": "cancelling"}

    def uninstall(self, addon_id: str) -> dict[str, Any]:
        """卸载已安装的扩展包；若 Windows DLL 被进程占用则写入 ``pending_delete``。"""
        normalized_id = addon_id.strip()
        if not is_safe_addon_id(normalized_id):
            raise RuntimeAddonNotFoundError(f"无效的运行时扩展标识：{addon_id}")

        if self._active_workload_checker is not None and self._active_workload_checker():
            raise RuntimeAddonConflictError("存在正在进行的转写、生成或索引任务，请等待完成或取消后再卸载运行环境。")

        with self._state_lock:
            active_thread = self._active_installs.get(normalized_id)
            if active_thread is not None and active_thread.is_alive():
                raise RuntimeAddonConflictError("该扩展正在安装中，请先取消安装后再卸载。")

            state, _ = read_installed_state(self.abi_dir, expected_abi=self._abi)
            addons: dict[str, dict[str, Any]] = state["addons"]
            if normalized_id not in addons:
                raise RuntimeAddonNotFoundError(f"扩展 {normalized_id} 尚未安装。")

            addons.pop(normalized_id, None)
            target_dir = self.abi_dir / normalized_id
            pending_delete: list[str] = list(state["pending_delete"])
            deferred = False
            try:
                if target_dir.exists():
                    try:
                        shutil.rmtree(target_dir)
                    except OSError as error:
                        logger.info(
                            "runtime_addons: deferring deletion of locked addon '%s': %s",
                            normalized_id,
                            error,
                        )
                        deferred = True
                        if normalized_id not in pending_delete:
                            pending_delete.append(normalized_id)
                if not deferred and normalized_id in pending_delete:
                    pending_delete.remove(normalized_id)
                state["pending_delete"] = pending_delete
                write_installed_state(self.abi_dir, state)
            finally:
                invalidate_runtime_capabilities_cache()

        if normalized_id in {"rag-gpu-cu12", "asr-gpu-cu12"}:
            self._reset_device_setting_to_auto(normalized_id)

        mounted_ids = self._mounted_ids_provider()
        restart_required = deferred or (normalized_id in mounted_ids) or bool(pending_delete)
        self._notify_workspace()
        message = (
            "已标记卸载，文件将在重启后台服务时自动清理。"
            if deferred
            else ("已卸载，重启后台服务后完全生效。" if restart_required else "已卸载并清理磁盘空间。")
        )
        return {
            "addon_id": normalized_id,
            "uninstalled": True,
            "pending_delete": deferred,
            "restart_required": restart_required,
            "message": message,
        }

    def _run_install(
        self,
        spec: RuntimeAddonSpec,
        manifest_source: str,
        reporter: TaskProgressReporter,
    ) -> None:
        downloads_dir = self.abi_dir / ".downloads"
        staging_root = self.abi_dir / ".staging"
        downloads_dir.mkdir(parents=True, exist_ok=True)
        staging_root.mkdir(parents=True, exist_ok=True)

        safe_version = re.sub(r"[^a-zA-Z0-9._-]", "_", spec.version or "latest")
        part_path = downloads_dir / f"{spec.id}-{safe_version}.part"
        staging_dir = staging_root / f"{spec.id}-{uuid.uuid4().hex[:10]}"

        try:
            self._download_with_resume(
                spec=spec,
                manifest_source=manifest_source,
                part_path=part_path,
                reporter=reporter,
            )

            if reporter.is_cancel_requested():
                raise AddonDownloadCancelled("安装已取消")

            reporter.update("verify", 82.0, "正在校验文件完整性（SHA256）...")
            self._notify_workspace()
            actual_sha256 = _compute_sha256(part_path, cancel_check=reporter.is_cancel_requested)
            if actual_sha256.lower() != spec.sha256.lower():
                part_path.unlink(missing_ok=True)
                raise RuntimeAddonError("校验失败：文件 SHA256 不匹配，已清理损坏缓存，请重试。")

            reporter.update("extract", 88.0, "正在解压运行环境扩展...")
            self._notify_workspace()
            extracted_root = _extract_addon_archive(
                part_path,
                staging_dir,
                reporter=reporter,
            )

            if reporter.is_cancel_requested():
                raise AddonDownloadCancelled("安装已取消")

            reporter.update("commit", 97.0, "正在写入运行环境注册信息...")
            self._commit_installed_addon(spec=spec, extracted_root=extracted_root)
            part_path.unlink(missing_ok=True)
            reporter.completed("安装完成，点击「立即应用」重启后台服务后生效。")
        except AddonDownloadCancelled:
            reporter.cancelled("下载已取消，已保留断点缓存，下次可继续下载。")
        except Exception as error:
            logger.exception("runtime_addons: failed to install '%s'", spec.id)
            reporter.failed(str(error))
        finally:
            shutil.rmtree(staging_dir, ignore_errors=True)
            with self._state_lock:
                self._active_installs.pop(spec.id, None)
            self._notify_workspace()

    def _download_with_resume(
        self,
        *,
        spec: RuntimeAddonSpec,
        manifest_source: str,
        part_path: Path,
        reporter: TaskProgressReporter,
    ) -> None:
        allow_local_file = manifest_source in {"env", "local"}
        local_source = _resolve_local_file_url(spec.url) if allow_local_file else None
        if local_source is not None:
            if not local_source.is_file():
                raise RuntimeAddonError(f"本地扩展包文件不存在：{local_source}")
            self._copy_local_archive(local_source, part_path, reporter=reporter)
            return

        candidate_urls = _build_download_candidates(
            spec.url,
            extra_mirrors=spec.mirrors,
            config_mirrors=self._load_updater_mirrors(),
        )
        if not candidate_urls:
            raise RuntimeAddonError("未配置有效的扩展包下载地址。")

        errors: list[str] = []
        for idx, candidate in enumerate(candidate_urls):
            if reporter.is_cancel_requested():
                raise AddonDownloadCancelled("下载已取消")
            try:
                self._download_single_url(
                    candidate,
                    part_path=part_path,
                    expected_size=spec.size_bytes,
                    reporter=reporter,
                    source_index=idx,
                    source_total=len(candidate_urls),
                )
                return
            except AddonDownloadCancelled:
                raise
            except Exception as error:
                errors.append(f"{candidate}: {error}")
                logger.warning("runtime_addons: download source failed (%s): %s", candidate, error)

        raise RuntimeAddonError(f"所有下载源均失败：{errors[-1] if errors else '网络错误'}")

    def _copy_local_archive(
        self,
        source: Path,
        part_path: Path,
        *,
        reporter: TaskProgressReporter,
    ) -> None:
        total_size = source.stat().st_size
        copied = 0
        with source.open("rb") as src, part_path.open("wb") as dst:
            while True:
                if reporter.is_cancel_requested():
                    raise AddonDownloadCancelled("下载已取消")
                chunk = src.read(DOWNLOAD_CHUNK_BYTES)
                if not chunk:
                    break
                dst.write(chunk)
                copied += len(chunk)
                pct = 80.0 * (copied / total_size) if total_size > 0 else 80.0
                reporter.update("download", pct, f"正在复制本地扩展包… {_format_bytes(copied)} / {_format_bytes(total_size)}")

    def _download_single_url(
        self,
        url: str,
        *,
        part_path: Path,
        expected_size: int,
        reporter: TaskProgressReporter,
        source_index: int,
        source_total: int,
    ) -> None:
        parsed = urllib.parse.urlparse(url)
        if parsed.scheme not in {"http", "https"}:
            raise RuntimeAddonError(f"不支持的扩展包协议：{parsed.scheme}")

        existing_bytes = part_path.stat().st_size if part_path.is_file() else 0
        if expected_size > 0 and existing_bytes == expected_size:
            reporter.update("download", 80.0, f"检测到已完成缓存（{_format_bytes(existing_bytes)}），准备校验…")
            return
        if expected_size > 0 and existing_bytes > expected_size:
            part_path.unlink(missing_ok=True)
            existing_bytes = 0

        headers = {"User-Agent": "VSummary-RuntimeAddons/1.0"}
        if existing_bytes > 0:
            headers["Range"] = f"bytes={existing_bytes}-"

        req = urllib.request.Request(url, headers=headers)
        try:
            response = urllib.request.urlopen(req, timeout=self._network_timeout_seconds)
        except urllib.error.HTTPError as http_error:
            if http_error.code == 416 and existing_bytes > 0:
                # 服务端返回 416：若本地 .part 已达目标大小则直接交由 SHA256 校验，否则清零重下。
                if expected_size > 0 and existing_bytes == expected_size:
                    return
                part_path.unlink(missing_ok=True)
                req_fresh = urllib.request.Request(url, headers={"User-Agent": "VSummary-RuntimeAddons/1.0"})
                response = urllib.request.urlopen(req_fresh, timeout=self._network_timeout_seconds)
                existing_bytes = 0
            else:
                raise RuntimeAddonError(f"HTTP {http_error.code}") from http_error

        with response:
            status_code = getattr(response, "status", 200)
            if status_code == 206 and existing_bytes > 0:
                mode = "ab"
                downloaded = existing_bytes
                total_size = _parse_content_range_total(response.headers.get("Content-Range")) or expected_size
            else:
                mode = "wb"
                downloaded = 0
                content_length = _parse_int_header(response.headers.get("Content-Length"))
                total_size = content_length or expected_size

            started_at = time.monotonic()
            session_bytes = 0
            last_report_at = 0.0
            source_hint = f"（源 {source_index + 1}/{source_total}）" if source_total > 1 else ""

            with part_path.open(mode) as target:
                while True:
                    if reporter.is_cancel_requested():
                        raise AddonDownloadCancelled("下载已取消")
                    chunk = response.read(DOWNLOAD_CHUNK_BYTES)
                    if not chunk:
                        break
                    target.write(chunk)
                    chunk_len = len(chunk)
                    downloaded += chunk_len
                    session_bytes += chunk_len
                    now = time.monotonic()
                    if now - last_report_at >= 0.2 or (total_size > 0 and downloaded >= total_size):
                        last_report_at = now
                        elapsed = max(0.05, now - started_at)
                        speed = session_bytes / elapsed
                        pct = (80.0 * min(1.0, downloaded / total_size)) if total_size > 0 else 40.0
                        size_text = (
                            f"{_format_bytes(downloaded)} / {_format_bytes(total_size)}"
                            if total_size > 0
                            else _format_bytes(downloaded)
                        )
                        reporter.update(
                            "download",
                            pct,
                            f"正在下载{source_hint}… {size_text} ({_format_bytes(int(speed))}/s)",
                        )

    def _commit_installed_addon(self, *, spec: RuntimeAddonSpec, extracted_root: Path) -> None:
        with self._state_lock:
            state, _ = read_installed_state(self.abi_dir, expected_abi=self._abi)
            addons: dict[str, dict[str, Any]] = state["addons"]
            pending_delete: list[str] = list(state["pending_delete"])
            mutated = False
            try:
                # 处理互斥扩展（例如安装 asr-gpu-cu12 时自动卸载 asr-cpu）
                for conflict_id in spec.conflicts:
                    if not is_safe_addon_id(conflict_id):
                        continue
                    if conflict_id in addons:
                        mutated = True
                        addons.pop(conflict_id, None)
                        conflict_dir = self.abi_dir / conflict_id
                        if conflict_dir.exists():
                            try:
                                shutil.rmtree(conflict_dir)
                            except OSError as error:
                                logger.info(
                                    "runtime_addons: deferring deletion of conflicting addon '%s': %s",
                                    conflict_id,
                                    error,
                                )
                                if conflict_id not in pending_delete:
                                    pending_delete.append(conflict_id)

                target_dir = self.abi_dir / spec.id
                backup_dir: Path | None = None
                if target_dir.exists():
                    backup_dir = self.abi_dir / f".backup-{spec.id}-{uuid.uuid4().hex[:8]}"
                    try:
                        os.replace(target_dir, backup_dir)
                    except OSError as error:
                        raise RuntimeAddonError(
                            "旧版扩展文件正被当前进程占用，请先卸载并重启后台服务后再重新安装。"
                        ) from error
                    mutated = True

                try:
                    self.abi_dir.mkdir(parents=True, exist_ok=True)
                    shutil.move(str(extracted_root), str(target_dir))
                    mutated = True
                except Exception:
                    if backup_dir is not None and backup_dir.exists() and not target_dir.exists():
                        try:
                            os.replace(backup_dir, target_dir)
                        except OSError:
                            pass
                    raise

                if backup_dir is not None and backup_dir.exists():
                    shutil.rmtree(backup_dir, ignore_errors=True)

                if spec.id in pending_delete:
                    pending_delete.remove(spec.id)

                addons[spec.id] = {
                    "id": spec.id,
                    "name": spec.name,
                    "version": spec.version,
                    "accelerator": spec.accelerator,
                    "provides": list(spec.provides),
                    "conflicts": list(spec.conflicts),
                    "sha256": spec.sha256.lower(),
                    "size_bytes": spec.size_bytes,
                    "installed_at": datetime.now(timezone.utc).isoformat(),
                }
                state["pending_delete"] = pending_delete
                write_installed_state(self.abi_dir, state)
            finally:
                if mutated:
                    invalidate_runtime_capabilities_cache()

        self._sync_settings_for_addon(spec.id)

    def _sync_settings_for_addon(self, addon_id: str) -> None:
        """安装 CPU/GPU 运行时扩展后，自动同步 settings.toml 中对应推理设备配置。"""
        config_path = self._root_dir / "config" / "settings.toml"
        if not config_path.is_file():
            return
        if addon_id not in {"asr-gpu-cu12", "asr-cpu", "rag-gpu-cu12", "rag-cpu"}:
            return
        try:
            from dataclasses import replace as dc_replace
            from backend.video_summary.infrastructure.config.settings import (
                DEFAULT_AGENT_RETRIEVAL_EMBEDDING_MODEL,
                is_cloud_embedding_configured,
                load_settings,
                save_settings,
            )

            current = load_settings(config_path, self._root_dir)
            if addon_id in {"asr-gpu-cu12", "asr-cpu"}:
                target_device, target_compute = (
                    ("gpu", "float16") if addon_id == "asr-gpu-cu12" else ("cpu", "int8")
                )
                if (
                    current.asr.faster_whisper.device == target_device
                    and current.asr.faster_whisper.compute_type == target_compute
                ):
                    return
                updated = dc_replace(
                    current,
                    asr=dc_replace(
                        current.asr,
                        faster_whisper=dc_replace(
                            current.asr.faster_whisper,
                            device=target_device,
                            compute_type=target_compute,
                        ),
                    ),
                )
                save_settings(config_path, updated)
                logger.info(
                    "runtime_addons: synced faster_whisper device=%s compute_type=%s for addon '%s'",
                    target_device,
                    target_compute,
                    addon_id,
                )
                return

            target_rag_device = "gpu" if addon_id == "rag-gpu-cu12" else "cpu"
            switch_to_fastembed = (
                current.agent_retrieval.embedding_provider == "openai_compatible"
                and not is_cloud_embedding_configured(current.agent_retrieval)
            )
            next_provider = "fastembed" if switch_to_fastembed else current.agent_retrieval.embedding_provider
            next_model = (
                (current.agent_retrieval.embedding_model or DEFAULT_AGENT_RETRIEVAL_EMBEDDING_MODEL)
                if switch_to_fastembed
                else current.agent_retrieval.embedding_model
            )
            if (
                current.agent_retrieval.embedding_device == target_rag_device
                and current.agent_retrieval.embedding_provider == next_provider
                and current.agent_retrieval.embedding_model == next_model
            ):
                return
            updated = dc_replace(
                current,
                agent_retrieval=dc_replace(
                    current.agent_retrieval,
                    embedding_provider=next_provider,
                    embedding_model=next_model,
                    embedding_device=target_rag_device,
                ),
            )
            save_settings(config_path, updated)
            logger.info(
                "runtime_addons: synced agent_retrieval provider=%s device=%s for addon '%s'",
                next_provider,
                target_rag_device,
                addon_id,
            )
        except Exception as error:
            logger.warning(
                "runtime_addons: failed to sync settings for addon '%s': %s",
                addon_id,
                error,
            )

    def _reset_device_setting_to_auto(self, addon_id: str) -> None:
        """卸载 GPU 扩展后，将对应的强制 gpu 设备配置回退为 auto，避免重启后保存设置受阻。"""
        config_path = self._root_dir / "config" / "settings.toml"
        if not config_path.is_file():
            return
        try:
            from dataclasses import replace as dc_replace
            from backend.video_summary.infrastructure.config.settings import load_settings, save_settings

            current = load_settings(config_path, self._root_dir)
            if addon_id == "rag-gpu-cu12":
                if current.agent_retrieval.embedding_device not in {"gpu", "cuda"}:
                    return
                updated = dc_replace(
                    current,
                    agent_retrieval=dc_replace(current.agent_retrieval, embedding_device="auto"),
                )
                save_settings(config_path, updated)
                logger.info("runtime_addons: reset agent_retrieval.embedding_device=auto after uninstall '%s'", addon_id)
            elif addon_id == "asr-gpu-cu12":
                if current.asr.faster_whisper.device not in {"gpu", "cuda"}:
                    return
                updated = dc_replace(
                    current,
                    asr=dc_replace(
                        current.asr,
                        faster_whisper=dc_replace(
                            current.asr.faster_whisper,
                            device="auto",
                            compute_type="default",
                        ),
                    ),
                )
                save_settings(config_path, updated)
                logger.info("runtime_addons: reset faster_whisper device=auto after uninstall '%s'", addon_id)
        except Exception as error:
            logger.warning("runtime_addons: failed to reset device setting after uninstall '%s': %s", addon_id, error)

    def _load_manifest(self, *, force_refresh: bool) -> RuntimeAddonManifest:
        now = time.monotonic()
        with self._state_lock:
            if (
                not force_refresh
                and self._manifest_cache is not None
                and (now - self._manifest_cached_at) < MANIFEST_CACHE_TTL_SECONDS
            ):
                return self._manifest_cache

        manifest = self._resolve_manifest(allow_remote_on_source=force_refresh)
        with self._state_lock:
            self._manifest_cache = manifest
            self._manifest_cached_at = time.monotonic()
        return manifest

    def _resolve_manifest(self, *, allow_remote_on_source: bool) -> RuntimeAddonManifest:
        explicit = (self._manifest_location or os.environ.get(MANIFEST_ENV_VAR, "")).strip()
        if explicit:
            try:
                payload = self._read_manifest_payload(explicit, mirrors=self._load_updater_mirrors())
                return _parse_manifest_payload(payload, source="env", fallback_abi=self._abi)
            except Exception as error:
                logger.warning("runtime_addons: failed to load manifest from %s: %s", explicit, error)
                return RuntimeAddonManifest(
                    schema_version=SCHEMA_VERSION,
                    python_abi=self._abi,
                    addons=BUILTIN_FALLBACK_ADDONS,
                    source="builtin_fallback",
                    error=f"无法读取扩展清单（{error}），已显示内置参考列表。",
                )

        local_manifest_path = self._root_dir / "updater" / "runtime-addons-manifest.json"
        if local_manifest_path.is_file():
            try:
                payload = json.loads(local_manifest_path.read_text(encoding="utf-8"))
                return _parse_manifest_payload(payload, source="local", fallback_abi=self._abi)
            except Exception as error:
                logger.warning("runtime_addons: invalid local manifest %s: %s", local_manifest_path, error)

        remote_url, mirrors = self._resolve_remote_manifest_config()
        should_try_remote = bool(remote_url) and (
            allow_remote_on_source or self._has_updater_config()
        )
        if should_try_remote and remote_url:
            try:
                payload = self._read_manifest_payload(remote_url, mirrors=mirrors)
                return _parse_manifest_payload(payload, source="remote", fallback_abi=self._abi)
            except Exception as error:
                logger.info("runtime_addons: remote manifest unavailable (%s): %s", remote_url, error)
                return RuntimeAddonManifest(
                    schema_version=SCHEMA_VERSION,
                    python_abi=self._abi,
                    addons=BUILTIN_FALLBACK_ADDONS,
                    source="builtin_fallback",
                    error="暂未拉取到远端运行时扩展清单，已显示内置扩展说明；请稍后点击「刷新清单」重试。",
                )

        return RuntimeAddonManifest(
            schema_version=SCHEMA_VERSION,
            python_abi=self._abi,
            addons=BUILTIN_FALLBACK_ADDONS,
            source="builtin_fallback",
            error=None,
        )

    def _read_manifest_payload(self, location: str, *, mirrors: tuple[str, ...]) -> dict[str, Any]:
        local_path = _resolve_local_file_url(location)
        if local_path is not None:
            return json.loads(local_path.read_text(encoding="utf-8"))

        candidates = _build_download_candidates(location, extra_mirrors=(), config_mirrors=mirrors)
        last_error: Exception | None = None
        deadline = time.monotonic() + min(self._network_timeout_seconds, 4.0)
        for candidate in candidates:
            remaining = deadline - time.monotonic()
            if remaining <= 0.15:
                break
            try:
                req = urllib.request.Request(candidate, headers={"User-Agent": "VSummary-RuntimeAddons/1.0"})
                with urllib.request.urlopen(req, timeout=min(remaining, 2.5)) as resp:
                    raw = resp.read().decode("utf-8")
                    data = json.loads(raw)
                    if isinstance(data, dict):
                        return data
                    raise RuntimeAddonError("扩展清单 JSON 根节点必须是对象")
            except Exception as error:
                last_error = error
        raise RuntimeAddonError(str(last_error or "无法读取远端扩展清单"))

    def _has_updater_config(self) -> bool:
        return (self._root_dir / "updater" / "config.json").is_file()

    def _is_pack_environment(self) -> bool:
        return (self._root_dir / "runtime" / "python.exe").is_file() or (self._root_dir / "VERSION").is_file() and self._has_updater_config()

    def _load_updater_config(self) -> dict[str, Any]:
        config_path = self._root_dir / "updater" / "config.json"
        if not config_path.is_file():
            return {}
        try:
            data = json.loads(config_path.read_text(encoding="utf-8"))
            return data if isinstance(data, dict) else {}
        except (OSError, json.JSONDecodeError):
            return {}

    def _load_updater_mirrors(self) -> tuple[str, ...]:
        config = self._load_updater_config()
        raw = config.get("download_mirrors")
        if isinstance(raw, list):
            cleaned = [str(item).strip() for item in raw if isinstance(item, str) and item.strip()]
            return tuple(cleaned)
        return DEFAULT_GITHUB_MIRRORS

    def _resolve_remote_manifest_config(self) -> tuple[str, tuple[str, ...]]:
        config = self._load_updater_config()
        mirrors = self._load_updater_mirrors()
        explicit_url = str(config.get("addons_manifest_url") or "").strip()
        if explicit_url:
            return explicit_url, mirrors
        manifest_url = str(config.get("manifest_url") or "").strip()
        if manifest_url and "/" in manifest_url:
            base = manifest_url.rsplit("/", 1)[0]
            return f"{base}/runtime-addons-manifest.json", mirrors
        return DEFAULT_MANIFEST_URL, mirrors

    def _is_builtin_module(self, module_name: str) -> bool:
        """判断模块是否由基础包自身内置（排除来自用户或预装 addons 目录挂载的模块）。"""
        if self._custom_module_exists is not None:
            return self._custom_module_exists(module_name)
        return _is_module_outside_dirs(module_name, (self.abi_dir, self.bundled_abi_dir))

    def _notify_workspace(self) -> None:
        if self._workspace_id_provider is None:
            return
        try:
            workspace_id = self._workspace_id_provider()
        except Exception:
            workspace_id = None
        if workspace_id:
            WORKSPACE_EVENTS.notify(workspace_id)


def has_active_local_workloads(container: Any, *, workspace_id: str | None = None) -> bool:
    """检查后端是否存在正在进行的视频生成、转写、模型下载或 RAG 索引任务。"""
    tracker_names = (
        "generation_progress_tracker",
        "mindmap_progress_tracker",
        "video_download_progress_tracker",
        "model_download_progress_tracker",
        "chaoxing_import_progress_tracker",
        "knowledge_memory_progress_tracker",
    )
    for name in tracker_names:
        tracker = getattr(container, name, None)
        if tracker is not None and getattr(tracker, "has_active_tasks", lambda: False)():
            return True
    rag_manager = getattr(container, "rag_model_manager", None)
    rag_tracker = getattr(rag_manager, "progress_tracker", None)
    if rag_tracker is not None and getattr(rag_tracker, "has_active_tasks", lambda: False)():
        return True

    job_repository = getattr(container, "job_repository", None)
    if job_repository is not None and hasattr(job_repository, "job_statistics"):
        try:
            stats = job_repository.job_statistics(workspace_id=workspace_id, user_tasks=False)
            if any(int(stats.get(status, 0) or 0) > 0 for status in _ACTIVE_JOB_STATUSES):
                return True
        except Exception as error:
            logger.warning("runtime_addons: failed to query active job statistics: %s", error)
    return False


def _parse_manifest_payload(
    payload: dict[str, Any],
    *,
    source: str,
    fallback_abi: str,
) -> RuntimeAddonManifest:
    schema_version = int(payload.get("schema_version") or 1)
    if schema_version != SCHEMA_VERSION:
        raise RuntimeAddonError(f"不支持的扩展清单版本：{schema_version}")
    python_abi = str(payload.get("python_abi") or fallback_abi).strip()
    raw_addons = payload.get("addons")
    if not isinstance(raw_addons, list):
        raise RuntimeAddonError("扩展清单缺少 addons 数组")

    specs: list[RuntimeAddonSpec] = []
    seen: set[str] = set()
    for item in raw_addons:
        if not isinstance(item, dict):
            continue
        addon_id = str(item.get("id") or "").strip()
        if not is_safe_addon_id(addon_id) or addon_id in seen:
            continue
        seen.add(addon_id)
        name = str(item.get("name") or addon_id).strip()
        description = str(item.get("description") or _BUILTIN_DESCRIPTIONS.get(addon_id) or "").strip()
        version = str(item.get("version") or "").strip()
        accelerator = str(item.get("accelerator") or "cpu").strip().lower()
        min_driver_raw = item.get("min_driver")
        min_driver = str(min_driver_raw).strip() if isinstance(min_driver_raw, str) and min_driver_raw.strip() else None
        size_bytes = max(0, int(item.get("size_bytes") or 0))
        sha256 = str(item.get("sha256") or "").strip().lower()
        url = str(item.get("url") or "").strip()
        mirrors_raw = item.get("mirrors")
        mirrors = tuple(str(m).strip() for m in mirrors_raw if isinstance(m, str) and m.strip()) if isinstance(mirrors_raw, list) else ()
        provides_raw = item.get("provides")
        provides = tuple(str(p).strip() for p in provides_raw if isinstance(p, str) and p.strip()) if isinstance(provides_raw, list) else ()
        conflicts_raw = item.get("conflicts")
        conflicts = tuple(
            str(c).strip()
            for c in conflicts_raw
            if isinstance(c, str) and is_safe_addon_id(c.strip())
        ) if isinstance(conflicts_raw, list) else ()
        specs.append(
            RuntimeAddonSpec(
                id=addon_id,
                name=name,
                description=description,
                version=version,
                accelerator=accelerator,
                min_driver=min_driver,
                size_bytes=size_bytes,
                sha256=sha256,
                url=url,
                mirrors=mirrors,
                provides=provides,
                conflicts=conflicts,
            )
        )
    if not specs:
        raise RuntimeAddonError("扩展清单中未包含任何有效扩展项")
    return RuntimeAddonManifest(
        schema_version=schema_version,
        python_abi=python_abi,
        addons=tuple(specs),
        source=source,
        error=None,
    )


def _evaluate_hardware(
    spec: RuntimeAddonSpec,
    *,
    capabilities: RuntimeCapabilities,
    driver_version: str | None,
    current_abi: str,
    manifest_abi: str,
) -> tuple[bool, str | None]:
    if manifest_abi and manifest_abi != current_abi:
        return False, f"当前运行环境 ABI（{current_abi}）与清单目标（{manifest_abi}）不匹配。"
    if spec.accelerator == "nvidia":
        if capabilities.platform == "darwin":
            return False, "macOS 不支持 NVIDIA CUDA 运行时扩展。"
        if not capabilities.nvidia_cuda_available:
            return False, "未检测到可用 NVIDIA 显卡或 CUDA 驱动。"
        if spec.min_driver and driver_version:
            if _compare_driver_version(driver_version, spec.min_driver) < 0:
                return False, f"NVIDIA 驱动版本过低（当前 {driver_version}，要求 >= {spec.min_driver}），请先升级显卡驱动。"
    return True, None


def _is_recommended(
    spec: RuntimeAddonSpec,
    *,
    capabilities: RuntimeCapabilities,
    hardware_supported: bool,
    installed: bool,
    builtin: bool,
    has_supported_gpu_alternative: bool = False,
) -> bool:
    if not hardware_supported or installed or builtin:
        return False
    if spec.id == "rag-gpu-cu12":
        return capabilities.nvidia_cuda_available and not capabilities.gpu_embedding_available
    if spec.id == "rag-cpu":
        return (not has_supported_gpu_alternative) and not capabilities.fastembed_available
    if spec.id == "asr-gpu-cu12":
        return capabilities.nvidia_cuda_available and not capabilities.faster_whisper_available
    if spec.id == "asr-cpu":
        return (not has_supported_gpu_alternative) and not capabilities.faster_whisper_available
    return False


def _default_module_exists(module_name: str) -> bool:
    try:
        return find_spec(module_name) is not None
    except (ImportError, ModuleNotFoundError, ValueError):
        return False


def _is_module_outside_dirs(module_name: str, excluded_dirs: tuple[Path, ...]) -> bool:
    """仅当模块存在且解析路径不在任一 ``excluded_dirs``（如 addons 目录）内时返回 True。"""
    try:
        spec = find_spec(module_name)
    except (ImportError, ModuleNotFoundError, ValueError):
        return False
    if spec is None:
        return False
    excluded_resolved: list[Path] = []
    for item in excluded_dirs:
        try:
            excluded_resolved.append(item.resolve())
        except OSError:
            excluded_resolved.append(item)

    candidate_paths: list[str] = []
    if spec.origin and spec.origin not in {"built-in", "frozen", "namespace"}:
        candidate_paths.append(spec.origin)
    if spec.submodule_search_locations:
        candidate_paths.extend(str(loc) for loc in spec.submodule_search_locations if loc)

    for raw_path in candidate_paths:
        try:
            resolved = Path(raw_path).resolve()
        except OSError:
            continue
        for excluded in excluded_resolved:
            try:
                resolved.relative_to(excluded)
                # 该模块来自已挂载的 addons 目录，而非基础包内置
                return False
            except ValueError:
                continue
    return True


def _detect_nvidia_driver_version() -> str | None:
    try:
        completed = subprocess.run(
            ["nvidia-smi", "--query-gpu=driver_version", "--format=csv,noheader"],
            capture_output=True,
            text=True,
            timeout=2,
            check=False,
        )
    except (FileNotFoundError, OSError, subprocess.TimeoutExpired):
        return None
    if completed.returncode != 0:
        return None
    for line in completed.stdout.splitlines():
        stripped = line.strip()
        if stripped and re.match(r"^\d+(\.\d+)*$", stripped):
            return stripped
    return None


def _compare_driver_version(actual: str, minimum: str) -> int:
    def _parts(value: str) -> list[int]:
        return [int(piece) for piece in value.strip().split(".") if piece.isdigit()]

    left = _parts(actual)
    right = _parts(minimum)
    max_len = max(len(left), len(right))
    left.extend([0] * (max_len - len(left)))
    right.extend([0] * (max_len - len(right)))
    if left < right:
        return -1
    if left > right:
        return 1
    return 0


def _resolve_local_file_url(location: str) -> Path | None:
    text = location.strip()
    if not text:
        return None
    parsed = urllib.parse.urlparse(text)
    if parsed.scheme == "file":
        raw_path = urllib.request.url2pathname(parsed.path)
        if parsed.netloc and parsed.netloc.lower() != "localhost":
            raw_path = f"//{parsed.netloc}{raw_path}"
        return Path(raw_path)
    if parsed.scheme in {"http", "https"}:
        return None
    # Windows 绝对路径（如 D:\...）解析为 scheme="d"
    candidate = Path(text)
    if candidate.is_absolute() or candidate.exists():
        return candidate
    return None


def _build_download_candidates(
    primary_url: str,
    *,
    extra_mirrors: tuple[str, ...],
    config_mirrors: tuple[str, ...],
) -> list[str]:
    candidates: list[str] = []
    seen: set[str] = set()

    def _add(item: str) -> None:
        cleaned = item.strip()
        if cleaned and cleaned not in seen:
            seen.add(cleaned)
            candidates.append(cleaned)

    parsed = urllib.parse.urlparse(primary_url)
    host = (parsed.hostname or "").lower()
    if parsed.scheme in {"http", "https"} and host in GITHUB_HOSTS:
        for mirror in config_mirrors:
            prefix = mirror.strip()
            if prefix:
                if not prefix.endswith("/"):
                    prefix += "/"
                _add(f"{prefix}{primary_url}")

    for mirror in extra_mirrors:
        _add(mirror)
    _add(primary_url)
    return candidates


def _compute_sha256(path: Path, *, cancel_check: Callable[[], bool] | None = None) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as file:
        while True:
            if cancel_check is not None and cancel_check():
                raise AddonDownloadCancelled("校验已取消")
            chunk = file.read(1024 * 1024)
            if not chunk:
                break
            digest.update(chunk)
    return digest.hexdigest()


def _extract_addon_archive(
    archive_path: Path,
    staging_dir: Path,
    *,
    reporter: TaskProgressReporter,
) -> Path:
    if staging_dir.exists():
        shutil.rmtree(staging_dir)
    staging_dir.mkdir(parents=True, exist_ok=True)
    resolved_staging = staging_dir.resolve()

    try:
        with zipfile.ZipFile(archive_path) as archive:
            members = archive.infolist()
            total = max(1, len(members))
            for idx, member in enumerate(members, start=1):
                if reporter.is_cancel_requested():
                    raise AddonDownloadCancelled("解压已取消")
                _validate_zip_member(member, resolved_staging)
                archive.extract(member, resolved_staging)
                if idx == total or idx % 25 == 0:
                    pct = 88.0 + 9.0 * (idx / total)
                    reporter.update("extract", pct, f"正在解压文件（{idx}/{total}）...")
    except zipfile.BadZipFile as error:
        raise RuntimeAddonError("扩展包压缩文件损坏，无法解压，请重新下载。") from error

    if (resolved_staging / "site-packages").is_dir():
        return resolved_staging
    children = [child for child in resolved_staging.iterdir() if child.is_dir()]
    if len(children) == 1 and (children[0] / "site-packages").is_dir():
        return children[0]
    raise RuntimeAddonError("扩展包结构无效：缺少 site-packages 目录。")


def _validate_zip_member(member: zipfile.ZipInfo, destination: Path) -> None:
    name = member.filename.replace("\\", "/")
    if not name or name.startswith("/"):
        raise RuntimeAddonError(f"扩展包包含非法路径：{member.filename}")
    # 拒绝符号链接（Unix mode 0o120000）
    unix_mode = (member.external_attr >> 16) & 0o170000
    if unix_mode == 0o120000:
        raise RuntimeAddonError(f"扩展包不允许包含符号链接：{member.filename}")
    parts = Path(name).parts
    if any(part == ".." for part in parts):
        raise RuntimeAddonError(f"扩展包包含路径穿越成员：{member.filename}")
    target = (destination / name).resolve()
    try:
        target.relative_to(destination)
    except ValueError as error:
        raise RuntimeAddonError(f"扩展包成员越界：{member.filename}") from error


def _parse_int_header(value: str | None) -> int:
    if not value:
        return 0
    try:
        parsed = int(value.strip())
        return parsed if parsed > 0 else 0
    except ValueError:
        return 0


def _parse_content_range_total(value: str | None) -> int:
    if not value or "/" not in value:
        return 0
    tail = value.rsplit("/", 1)[-1].strip()
    return _parse_int_header(tail)


def _format_bytes(size: int) -> str:
    if size < 1024:
        return f"{size} B"
    if size < 1024 * 1024:
        return f"{size / 1024:.1f} KB"
    return f"{size / (1024 * 1024):.1f} MB"
