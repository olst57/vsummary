"""启动期按需运行时扩展（Add-on）加载与路径注入模块。

在本地后端启动最早期扫描 ``<managed-data-root>/addons/<abi>/installed.json``：
1. 清理上一次卸载因 Windows DLL 占用而延后的 ``pending_delete`` 目录；
2. 校验 Python ABI 与目录完整性；
3. 按确定顺序将各扩展包的 ``site-packages`` 注入 ``sys.path``；
4. 注册扩展包内的原生 DLL 搜索目录（``os.add_dll_directory`` + ``PATH``）。

本模块仅依赖 Python 标准库，确保在任何重型后端模块导入前即可安全运行。
"""

from __future__ import annotations

from dataclasses import dataclass
import json
import logging
import os
from pathlib import Path
import re
import shutil
import sys
import sysconfig
from typing import Any


logger = logging.getLogger(__name__)

SCHEMA_VERSION = 1
INSTALLED_FILENAME = "installed.json"
_SAFE_ADDON_ID_RE = re.compile(r"^[a-z0-9][a-z0-9_-]{0,63}$")

# Windows 上 os.add_dll_directory 返回的句柄若被 GC 会立即撤销搜索目录，
# 必须在模块级持久持有直至进程结束。
_DLL_DIR_HANDLES: list[Any] = []
_REGISTERED_DLL_DIRS: set[str] = set()
_LOADED_RESULT: "LoadedAddonsResult | None" = None


@dataclass(frozen=True)
class LoadedAddon:
    """单个在启动期成功挂载的运行时扩展。"""

    id: str
    version: str
    site_packages: Path
    dll_dirs: tuple[Path, ...]
    provides: tuple[str, ...]
    source: str = "user"  # "user" | "bundled"


@dataclass(frozen=True)
class LoadedAddonsResult:
    """启动期扩展扫描与挂载结果快照。"""

    abi: str
    abi_dir: Path | None
    bundled_abi_dir: Path | None = None
    mounted: tuple[LoadedAddon, ...] = ()
    skipped: tuple[str, ...] = ()
    cleaned_pending_delete: tuple[str, ...] = ()
    remaining_pending_delete: tuple[str, ...] = ()


def current_python_abi() -> str:
    """返回当前 Python 解释器的 ABI 标识（如 ``cp311-win_amd64``）。"""
    plat = sysconfig.get_platform().replace("-", "_").lower()
    return f"cp{sys.version_info.major}{sys.version_info.minor}-{plat}"


def is_safe_addon_id(addon_id: str) -> bool:
    """校验 addon_id 为合法单段标识，防止路径穿越。"""
    return isinstance(addon_id, str) and bool(_SAFE_ADDON_ID_RE.match(addon_id))


def resolve_managed_data_root(
    explicit: Path | None = None,
    *,
    runtime_root: Path | None = None,
) -> Path | None:
    """解析受管数据根目录，与 ``ManagedLocalMySql`` 保持一致。"""
    if explicit is not None:
        return explicit.expanduser().resolve()
    if runtime_root is not None:
        return (runtime_root.expanduser().resolve() / "data" / "local")
    configured = os.environ.get("VSUMMARY_DATA", "").strip()
    if configured:
        candidate = Path(configured).expanduser()
        if candidate.is_absolute():
            return candidate.resolve()
    if sys.platform == "darwin":
        return (Path.home() / "Library" / "Application Support" / "VSummary").resolve()
    local_app_data = os.environ.get("LOCALAPPDATA", "").strip()
    if local_app_data:
        return (Path(local_app_data) / "VSummary").resolve()
    return None


def addons_abi_dir(data_root: Path, abi: str | None = None) -> Path:
    """返回特定 ABI 的用户扩展包根目录：``<data_root>/addons/<abi>``。"""
    return data_root / "addons" / (abi or current_python_abi())


def bundled_addons_abi_dir(app_root: Path, abi: str | None = None) -> Path:
    """返回离线整合包随包预装的扩展目录：``<app_root>/runtime/addons/<abi>``。"""
    return app_root / "runtime" / "addons" / (abi or current_python_abi())


def _infer_app_root() -> Path:
    # src/backend/local/runtime_addons_loader.py -> parents[3] 为整合包/仓库根目录
    return Path(__file__).resolve().parents[3]


def empty_installed_state(abi: str) -> dict[str, Any]:
    """构造空的 ``installed.json`` 结构。"""
    return {
        "schema_version": SCHEMA_VERSION,
        "python_abi": abi,
        "addons": {},
        "pending_delete": [],
    }


def read_installed_state(abi_dir: Path, *, expected_abi: str) -> tuple[dict[str, Any], bool]:
    """读取 ``installed.json``，返回 ``(state, abi_mismatch)``。"""
    manifest_path = abi_dir / INSTALLED_FILENAME
    if not manifest_path.is_file():
        return empty_installed_state(expected_abi), False
    try:
        raw = json.loads(manifest_path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as error:
        logger.warning("runtime_addons: failed to read %s: %s", manifest_path, error)
        return empty_installed_state(expected_abi), False
    if not isinstance(raw, dict):
        logger.warning("runtime_addons: invalid installed.json payload in %s", manifest_path)
        return empty_installed_state(expected_abi), False
    file_abi = str(raw.get("python_abi") or "").strip()
    if file_abi and file_abi != expected_abi:
        logger.warning(
            "runtime_addons: ignoring addons for ABI %s (current runtime is %s)",
            file_abi,
            expected_abi,
        )
        return empty_installed_state(expected_abi), True
    addons = raw.get("addons")
    pending = raw.get("pending_delete")
    normalized_addons: dict[str, dict[str, Any]] = {}
    if isinstance(addons, dict):
        for key, value in addons.items():
            if is_safe_addon_id(key) and isinstance(value, dict):
                normalized_addons[key] = dict(value)
    normalized_pending: list[str] = []
    if isinstance(pending, list):
        seen: set[str] = set()
        for item in pending:
            if isinstance(item, str) and is_safe_addon_id(item) and item not in seen:
                seen.add(item)
                normalized_pending.append(item)
    return {
        "schema_version": SCHEMA_VERSION,
        "python_abi": expected_abi,
        "addons": normalized_addons,
        "pending_delete": normalized_pending,
    }, False


def write_installed_state(abi_dir: Path, state: dict[str, Any]) -> None:
    """原子写入 ``installed.json``。"""
    abi_dir.mkdir(parents=True, exist_ok=True)
    target = abi_dir / INSTALLED_FILENAME
    tmp_path = abi_dir / f".{INSTALLED_FILENAME}.{os.getpid()}.tmp"
    payload = json.dumps(state, ensure_ascii=False, indent=2) + "\n"
    tmp_path.write_text(payload, encoding="utf-8")
    os.replace(tmp_path, target)


def discover_addon_dll_dirs(addon_dir: Path) -> list[Path]:
    """按确定顺序收集扩展包内需注册的原生 DLL 目录。"""
    candidates: list[Path] = []
    dlls_dir = addon_dir / "dlls"
    if dlls_dir.is_dir():
        candidates.append(dlls_dir)

    site_packages = addon_dir / "site-packages"
    nvidia_dir = site_packages / "nvidia"
    if nvidia_dir.is_dir():
        for bin_dir in sorted(nvidia_dir.glob("*/bin")):
            if bin_dir.is_dir():
                candidates.append(bin_dir)

    for rel in ("av.libs", "ctranslate2", Path("onnxruntime") / "capi"):
        candidate = site_packages / rel
        if candidate.is_dir():
            candidates.append(candidate)

    result: list[Path] = []
    seen: set[str] = set()
    for path in candidates:
        key = os.path.normcase(str(path.resolve()))
        if key not in seen:
            seen.add(key)
            result.append(path.resolve())
    return result


def _addon_mount_priority(addon_id: str, meta: dict[str, Any]) -> tuple[int, str]:
    """返回扩展挂载排序键（值越大越晚 insert(0)，最终在 sys.path / PATH 越靠前）。

    关键约束：``rag-gpu-cu12`` 携带 ``onnxruntime-gpu``（同时支持 CUDA 与 CPU Provider），
    而 ``asr-cpu`` / ``asr-gpu-cu12`` 携带纯 CPU 版 ``onnxruntime``（仅用于 Silero VAD）。
    当两者同时安装时，必须让提供 GPU ``onnxruntime`` 的扩展排在 ``sys.path`` 最前面，
    避免纯 CPU 版 ``onnxruntime`` 遮蔽 CUDAExecutionProvider。
    """
    accelerator = str(meta.get("accelerator") or "").strip().lower()
    provides_raw = meta.get("provides")
    provides = {str(item).strip().lower() for item in provides_raw if isinstance(item, str)} if isinstance(provides_raw, list) else set()
    is_gpu = accelerator == "nvidia" or "gpu" in addon_id.lower()
    if is_gpu and ("onnxruntime" in provides or addon_id.startswith("rag-gpu")):
        return (2, addon_id)
    if is_gpu:
        return (1, addon_id)
    return (0, addon_id)


def _register_sys_path(site_packages: Path) -> None:
    resolved = str(site_packages.resolve())
    normalized_target = os.path.normcase(resolved)
    for entry in sys.path:
        try:
            if os.path.normcase(str(Path(entry).resolve())) == normalized_target:
                return
        except OSError:
            if os.path.normcase(entry) == normalized_target:
                return
    sys.path.insert(0, resolved)


def _register_dll_dirs(dll_dirs: list[Path]) -> None:
    if not dll_dirs:
        return
    add_dll_directory = getattr(os, "add_dll_directory", None)
    existing_path_entries = [item for item in os.environ.get("PATH", "").split(os.pathsep) if item]
    existing_norm = {os.path.normcase(item) for item in existing_path_entries}
    prepend_entries: list[str] = []

    for dll_dir in dll_dirs:
        dir_str = str(dll_dir)
        norm_key = os.path.normcase(dir_str)
        if norm_key not in _REGISTERED_DLL_DIRS:
            if callable(add_dll_directory):
                try:
                    handle = add_dll_directory(dir_str)
                    _DLL_DIR_HANDLES.append(handle)
                except OSError as error:
                    logger.warning("runtime_addons: os.add_dll_directory(%s) failed: %s", dir_str, error)
            _REGISTERED_DLL_DIRS.add(norm_key)
        if norm_key not in existing_norm:
            existing_norm.add(norm_key)
            prepend_entries.append(dir_str)

    if prepend_entries:
        os.environ["PATH"] = os.pathsep.join([*prepend_entries, *existing_path_entries])


def bootstrap_runtime_addons(
    data_root: Path | None = None,
    *,
    runtime_root: Path | None = None,
    app_root: Path | None = None,
    abi: str | None = None,
) -> LoadedAddonsResult:
    """在后端启动最早期清理待删除扩展并挂载用户扩展与随包预装扩展。

    优先级规则：
    1. 用户目录（``<managed-data-root>/addons/<abi>/``）优先于随包预装目录
       （``<app-root>/runtime/addons/<abi>/``）；
    2. 若用户已安装某扩展，或安装了与其互斥（``conflicts``）的扩展，自动屏蔽对应的随包预装扩展；
    3. 最终挂载顺序遵循 ``_addon_mount_priority``，确保 GPU ``onnxruntime`` 始终位于 ``sys.path[0]``。
    """
    global _LOADED_RESULT

    target_abi = abi or current_python_abi()
    resolved_root = resolve_managed_data_root(data_root, runtime_root=runtime_root)
    abi_dir = addons_abi_dir(resolved_root, target_abi) if resolved_root is not None else None

    resolved_app_root = (
        app_root.expanduser().resolve()
        if app_root is not None
        else (runtime_root.expanduser().resolve() if runtime_root is not None else _infer_app_root())
    )
    bundled_dir = bundled_addons_abi_dir(resolved_app_root, target_abi)

    user_addons: dict[str, dict[str, Any]] = {}
    cleaned: list[str] = []
    remaining_pending: list[str] = []

    if abi_dir is not None and (abi_dir / INSTALLED_FILENAME).is_file():
        state, abi_mismatch = read_installed_state(abi_dir, expected_abi=target_abi)
        if not abi_mismatch:
            user_addons = state["addons"]
            pending_delete: list[str] = list(state["pending_delete"])

            for addon_id in pending_delete:
                if addon_id in user_addons:
                    continue
                target_dir = abi_dir / addon_id
                if not target_dir.exists():
                    cleaned.append(addon_id)
                    continue
                try:
                    shutil.rmtree(target_dir)
                    cleaned.append(addon_id)
                except OSError as error:
                    logger.warning("runtime_addons: failed to clean pending_delete '%s': %s", addon_id, error)
                    remaining_pending.append(addon_id)

            if remaining_pending != pending_delete:
                state["pending_delete"] = remaining_pending
                try:
                    write_installed_state(abi_dir, state)
                except OSError as error:
                    logger.warning("runtime_addons: failed to update installed.json after cleanup: %s", error)

    bundled_addons: dict[str, dict[str, Any]] = {}
    if (bundled_dir / INSTALLED_FILENAME).is_file():
        bundled_state, bundled_abi_mismatch = read_installed_state(bundled_dir, expected_abi=target_abi)
        if not bundled_abi_mismatch:
            bundled_addons = bundled_state["addons"]

    if not user_addons and not bundled_addons:
        result = LoadedAddonsResult(
            abi=target_abi,
            abi_dir=abi_dir,
            bundled_abi_dir=bundled_dir if bundled_dir.is_dir() else None,
            cleaned_pending_delete=tuple(cleaned),
            remaining_pending_delete=tuple(remaining_pending),
        )
        _LOADED_RESULT = result
        if cleaned:
            _invalidate_capabilities_cache()
        return result

    # 收集用户侧已安装扩展及其声明的互斥项，用于屏蔽被用户覆盖的随包扩展。
    user_blocked_ids: set[str] = set(user_addons.keys())
    for meta in user_addons.values():
        raw_conflicts = meta.get("conflicts")
        if isinstance(raw_conflicts, list):
            for conflict_id in raw_conflicts:
                if isinstance(conflict_id, str) and is_safe_addon_id(conflict_id):
                    user_blocked_ids.add(conflict_id)

    effective: dict[str, tuple[Path, dict[str, Any], str]] = {}
    for addon_id, meta in bundled_addons.items():
        if addon_id in user_blocked_ids:
            continue
        effective[addon_id] = (bundled_dir, meta, "bundled")
    if abi_dir is not None:
        for addon_id, meta in user_addons.items():
            effective[addon_id] = (abi_dir, meta, "user")

    mounted: list[LoadedAddon] = []
    skipped: list[str] = []

    ordered_addon_ids = sorted(
        effective.keys(),
        key=lambda item_id: _addon_mount_priority(item_id, effective[item_id][1]),
    )
    for addon_id in ordered_addon_ids:
        base_dir, meta, source = effective[addon_id]
        addon_dir = (base_dir / addon_id).resolve()
        site_packages = addon_dir / "site-packages"
        if not site_packages.is_dir():
            logger.warning(
                "runtime_addons: skipping '%s' (%s) because %s is missing",
                addon_id,
                source,
                site_packages,
            )
            skipped.append(addon_id)
            continue
        dll_dirs = discover_addon_dll_dirs(addon_dir)
        _register_dll_dirs(dll_dirs)
        _register_sys_path(site_packages)
        provides_raw = meta.get("provides")
        provides = tuple(str(item) for item in provides_raw if isinstance(item, str) and item) if isinstance(provides_raw, list) else ()
        mounted.append(
            LoadedAddon(
                id=addon_id,
                version=str(meta.get("version") or ""),
                site_packages=site_packages.resolve(),
                dll_dirs=tuple(dll_dirs),
                provides=provides,
                source=source,
            )
        )

    result = LoadedAddonsResult(
        abi=target_abi,
        abi_dir=abi_dir,
        bundled_abi_dir=bundled_dir if bundled_dir.is_dir() else None,
        mounted=tuple(mounted),
        skipped=tuple(skipped),
        cleaned_pending_delete=tuple(cleaned),
        remaining_pending_delete=tuple(remaining_pending),
    )
    _LOADED_RESULT = result

    if cleaned or mounted:
        _invalidate_capabilities_cache()
    if cleaned:
        logger.info("runtime_addons: cleaned pending_delete addons=%s", ", ".join(cleaned))
    if mounted:
        summary = ", ".join(f"{item.id}@{item.version or 'unknown'}({item.source})" for item in mounted)
        logger.info("runtime_addons: mounted abi=%s addons=[%s]", target_abi, summary)
    return result


def get_loaded_addons_result() -> LoadedAddonsResult | None:
    """返回最近一次启动期挂载结果快照。"""
    return _LOADED_RESULT


def get_mounted_addon_ids() -> frozenset[str]:
    """返回当前进程启动期已挂载的扩展 ID 集合。"""
    if _LOADED_RESULT is None:
        return frozenset()
    return frozenset(item.id for item in _LOADED_RESULT.mounted)


def get_mounted_addon_versions() -> dict[str, str]:
    """返回当前进程启动期已挂载扩展的 ``id -> version`` 映射。"""
    if _LOADED_RESULT is None:
        return {}
    return {item.id: item.version for item in _LOADED_RESULT.mounted}


def _invalidate_capabilities_cache() -> None:
    from backend.video_summary.infrastructure.runtime_capabilities import invalidate_runtime_capabilities_cache

    invalidate_runtime_capabilities_cache()


def reset_loader_state_for_tests() -> None:
    """仅供单元测试重置进程内挂载状态。"""
    global _LOADED_RESULT
    _LOADED_RESULT = None
    _REGISTERED_DLL_DIRS.clear()
    for handle in _DLL_DIR_HANDLES:
        close = getattr(handle, "close", None)
        if callable(close):
            try:
                close()
            except OSError:
                pass
    _DLL_DIR_HANDLES.clear()
    _invalidate_capabilities_cache()
