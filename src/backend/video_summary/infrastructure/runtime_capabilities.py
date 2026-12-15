"""检测本机可用于本地推理的硬件能力。"""

from __future__ import annotations

from dataclasses import dataclass
from importlib.util import find_spec
import platform
import subprocess
from threading import Lock


_CAPABILITIES_CACHE_LOCK = Lock()
_CACHED_CAPABILITIES: RuntimeCapabilities | None = None


@dataclass(frozen=True)
class RuntimeCapabilities:
    """设置页与配置校验共用的本机运行能力快照。"""

    platform: str
    accelerator: str
    nvidia_cuda_available: bool
    faster_whisper_available: bool
    gpu_embedding_available: bool
    unavailable_reason: str | None
    fastembed_available: bool = True
    onnxruntime_available: bool = True


def invalidate_runtime_capabilities_cache() -> None:
    """清空本机运行能力缓存（例如扩展安装/卸载后或测试中重置状态）。"""
    global _CACHED_CAPABILITIES
    with _CAPABILITIES_CACHE_LOCK:
        _CACHED_CAPABILITIES = None


def detect_runtime_capabilities(*, refresh: bool = False) -> RuntimeCapabilities:
    """检测当前进程能否使用项目的 NVIDIA CUDA 加速链路。

    结果在进程生命周期内缓存，避免 `/api/settings` 等高频接口反复拉起
    `nvidia-smi` / PowerShell / `onnxruntime`；传入 ``refresh=True`` 或调用
    ``invalidate_runtime_capabilities_cache()`` 可强制重探。
    """
    global _CACHED_CAPABILITIES
    with _CAPABILITIES_CACHE_LOCK:
        if not refresh and _CACHED_CAPABILITIES is not None:
            return _CACHED_CAPABILITIES
    detected = _probe_runtime_capabilities()
    with _CAPABILITIES_CACHE_LOCK:
        _CACHED_CAPABILITIES = detected
        return detected


def _probe_runtime_capabilities() -> RuntimeCapabilities:
    """实际执行本机硬件与推理依赖探测。"""
    system_name = platform.system().lower()
    nvidia_cuda_available = _is_nvidia_cuda_available()
    accelerator = _detect_accelerator(system_name, nvidia_cuda_available)
    local_cuda_available = nvidia_cuda_available and system_name != "darwin"
    has_onnxruntime = find_spec("onnxruntime") is not None
    has_faster_whisper = find_spec("faster_whisper") is not None
    has_fastembed = find_spec("fastembed") is not None
    gpu_embedding_available = False
    if local_cuda_available and has_onnxruntime:
        import onnxruntime
        gpu_embedding_available = "CUDAExecutionProvider" in onnxruntime.get_available_providers()
    unavailable_reason = None if local_cuda_available else _build_unavailable_reason(system_name, accelerator)
    if not has_faster_whisper and not has_onnxruntime:
        unavailable_reason = "当前为云端轻量版运行环境，未内置本地推理运行时（faster-whisper / ONNX Runtime）；请使用云端服务或安装本地运行环境。"
    elif local_cuda_available and not gpu_embedding_available:
        unavailable_reason = "检测到 NVIDIA 显卡，但当前安装的是 CPU 版 ONNX Runtime；如需让本地 Embedding 与重排使用 GPU，请在「本地环境与模型」安装 GPU 检索加速扩展。"
    return RuntimeCapabilities(
        platform=system_name,
        accelerator=accelerator,
        nvidia_cuda_available=nvidia_cuda_available,
        # faster-whisper supports CPU execution when installed; in the cloud-lite
        # package it is omitted until the user installs a local ASR runtime.
        faster_whisper_available=has_faster_whisper,
        gpu_embedding_available=gpu_embedding_available,
        unavailable_reason=unavailable_reason,
        fastembed_available=has_fastembed,
        onnxruntime_available=has_onnxruntime,
    )


def _is_nvidia_cuda_available() -> bool:
    try:
        completed = subprocess.run(
            ["nvidia-smi"],
            capture_output=True,
            text=True,
            timeout=2,
            check=False,
        )
    except (FileNotFoundError, OSError, subprocess.TimeoutExpired):
        return False
    return completed.returncode == 0 and "NVIDIA-SMI" in completed.stdout


def _detect_accelerator(system_name: str, nvidia_cuda_available: bool) -> str:
    if system_name == "darwin":
        return "apple"
    if nvidia_cuda_available:
        return "nvidia"
    if system_name == "windows" and _has_amd_display_adapter():
        return "amd"
    return "unknown"


def _has_amd_display_adapter() -> bool:
    try:
        completed = subprocess.run(
            [
                "powershell",
                "-NoProfile",
                "-Command",
                "(Get-CimInstance Win32_VideoController).Name",
            ],
            capture_output=True,
            text=True,
            timeout=2,
            check=False,
        )
    except (FileNotFoundError, OSError, subprocess.TimeoutExpired):
        return False
    adapters = completed.stdout.lower()
    return completed.returncode == 0 and ("amd" in adapters or "radeon" in adapters)


def _build_unavailable_reason(system_name: str, accelerator: str) -> str:
    if system_name == "darwin":
        return "macOS 不支持项目当前的 CUDA 加速链路；请使用 whisper.cpp，检索模型请选择 CPU 或自动。"
    if accelerator == "amd":
        return "检测到 AMD 显卡；项目当前的 faster-whisper 与 FastEmbed GPU 仅支持 NVIDIA CUDA。请使用 whisper.cpp，检索模型请选择 CPU 或自动。"
    return "未检测到可用 NVIDIA CUDA runtime；faster-whisper 与 FastEmbed GPU 不可用。"
