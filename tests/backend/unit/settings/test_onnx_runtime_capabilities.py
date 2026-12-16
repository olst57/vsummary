from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from subprocess import CompletedProcess
import sys
from threading import Barrier, Event
from types import SimpleNamespace
from unittest.mock import patch

import pytest

from backend.video_summary.infrastructure.runtime_capabilities import (
    RuntimeCapabilities,
    _has_amd_display_adapter,
    _is_nvidia_cuda_available,
    detect_runtime_capabilities,
    invalidate_runtime_capabilities_cache,
)


@pytest.fixture(autouse=True)
def _clean_runtime_capabilities_cache():
    invalidate_runtime_capabilities_cache()
    try:
        yield
    finally:
        invalidate_runtime_capabilities_cache()


def test_nvidia_hardware_does_not_imply_onnx_cuda_support():
    fake_ort = SimpleNamespace(get_available_providers=lambda: ["CPUExecutionProvider"])
    with patch.dict(sys.modules, {"onnxruntime": fake_ort}), \
        patch("backend.video_summary.infrastructure.runtime_capabilities._is_nvidia_cuda_available", return_value=True), \
        patch("backend.video_summary.infrastructure.runtime_capabilities.platform.system", return_value="Windows"), \
        patch("backend.video_summary.infrastructure.runtime_capabilities.find_spec", side_effect=lambda name: object() if name == "onnxruntime" else None):
        capabilities = detect_runtime_capabilities(refresh=True)
    assert capabilities.nvidia_cuda_available
    assert capabilities.onnxruntime_available is True
    assert not capabilities.gpu_embedding_available
    assert capabilities.unavailable_reason and "CPU 版 ONNX Runtime" in capabilities.unavailable_reason


def test_nvidia_hardware_with_cuda_execution_provider_enables_gpu_embedding():
    fake_ort = SimpleNamespace(get_available_providers=lambda: ["CUDAExecutionProvider", "CPUExecutionProvider"])
    with patch.dict(sys.modules, {"onnxruntime": fake_ort}), \
        patch("backend.video_summary.infrastructure.runtime_capabilities._is_nvidia_cuda_available", return_value=True), \
        patch("backend.video_summary.infrastructure.runtime_capabilities.platform.system", return_value="Windows"), \
        patch("backend.video_summary.infrastructure.runtime_capabilities.find_spec", return_value=object()):
        capabilities = detect_runtime_capabilities(refresh=True)
    assert capabilities.nvidia_cuda_available is True
    assert capabilities.onnxruntime_available is True
    assert capabilities.gpu_embedding_available is True
    assert capabilities.unavailable_reason is None


def test_detect_runtime_capabilities_caches_until_refreshed_or_invalidated():
    with patch(
        "backend.video_summary.infrastructure.runtime_capabilities._is_nvidia_cuda_available",
        return_value=False,
    ) as cuda_probe, patch(
        "backend.video_summary.infrastructure.runtime_capabilities._detect_accelerator",
        return_value="unknown",
    ), patch(
        "backend.video_summary.infrastructure.runtime_capabilities.find_spec",
        return_value=None,
    ):
        first = detect_runtime_capabilities()
        second = detect_runtime_capabilities()
        assert first is second
        assert cuda_probe.call_count == 1

        refreshed = detect_runtime_capabilities(refresh=True)
        assert cuda_probe.call_count == 2
        assert refreshed == first

        invalidate_runtime_capabilities_cache()
        detect_runtime_capabilities()
        assert cuda_probe.call_count == 3


def test_concurrent_cold_calls_share_single_flight_probe():
    probe_calls = 0
    started = Event()
    release = Event()
    expected = RuntimeCapabilities(
        platform="windows",
        accelerator="unknown",
        nvidia_cuda_available=False,
        faster_whisper_available=False,
        gpu_embedding_available=False,
        unavailable_reason="lite",
        fastembed_available=False,
        onnxruntime_available=False,
    )

    def _slow_probe() -> RuntimeCapabilities:
        nonlocal probe_calls
        probe_calls += 1
        started.set()
        release.wait(timeout=2.0)
        return expected

    barrier = Barrier(6)

    def _worker() -> RuntimeCapabilities:
        barrier.wait(timeout=2.0)
        return detect_runtime_capabilities()

    with patch(
        "backend.video_summary.infrastructure.runtime_capabilities._probe_runtime_capabilities",
        side_effect=_slow_probe,
    ):
        with ThreadPoolExecutor(max_workers=6) as pool:
            futures = [pool.submit(_worker) for _ in range(6)]
            assert started.wait(timeout=2.0)
            release.set()
            results = [future.result(timeout=2.0) for future in futures]

    assert probe_calls == 1
    assert all(item is expected for item in results)


def test_concurrent_cold_calls_share_single_flight_error_without_thundering_herd():
    probe_calls = 0
    started = Event()
    release = Event()

    def _failing_probe() -> RuntimeCapabilities:
        nonlocal probe_calls
        probe_calls += 1
        started.set()
        release.wait(timeout=2.0)
        raise RuntimeError("probe boom")

    barrier = Barrier(6)

    def _worker() -> None:
        barrier.wait(timeout=2.0)
        detect_runtime_capabilities()

    with patch(
        "backend.video_summary.infrastructure.runtime_capabilities._probe_runtime_capabilities",
        side_effect=_failing_probe,
    ):
        with ThreadPoolExecutor(max_workers=6) as pool:
            futures = [pool.submit(_worker) for _ in range(6)]
            assert started.wait(timeout=2.0)
            release.set()
            for future in futures:
                with pytest.raises(RuntimeError, match="probe boom"):
                    future.result(timeout=2.0)

    assert probe_calls == 1


def test_invalidate_during_inflight_probe_prevents_stale_cache_writeback():
    started = Event()
    release = Event()
    stale = RuntimeCapabilities("windows", "unknown", False, False, False, "stale", False, False)
    fresh = RuntimeCapabilities("windows", "nvidia", True, True, True, None, True, True)
    probes = iter([stale, fresh])

    def _sequenced_probe() -> RuntimeCapabilities:
        value = next(probes)
        if value is stale:
            started.set()
            release.wait(timeout=2.0)
        return value

    with patch(
        "backend.video_summary.infrastructure.runtime_capabilities._probe_runtime_capabilities",
        side_effect=_sequenced_probe,
    ):
        with ThreadPoolExecutor(max_workers=1) as pool:
            first_future = pool.submit(detect_runtime_capabilities)
            assert started.wait(timeout=2.0)
            invalidate_runtime_capabilities_cache()
            release.set()
            assert first_future.result(timeout=2.0) is stale

        # Stale probe must NOT have populated the cache after invalidation.
        assert detect_runtime_capabilities() is fresh


def test_runtime_addons_loader_and_manager_invalidate_capabilities_cache(tmp_path: Path):
    from backend.local import runtime_addons_loader as loader
    from backend.local.runtime_addons_manager import RuntimeAddonsManager

    # 1. Loader invalidates when cleaning pending_delete even with no remaining mounted addons
    abi_tag = loader.current_python_abi()
    abi_dir = tmp_path / "addons" / abi_tag
    stale_dir = abi_dir / "asr-cpu"
    stale_dir.mkdir(parents=True)
    loader.write_installed_state(
        abi_dir,
        {"version": 1, "abi": abi_tag, "addons": {}, "pending_delete": ["asr-cpu"]},
    )
    with patch(
        "backend.video_summary.infrastructure.runtime_capabilities.invalidate_runtime_capabilities_cache"
    ) as invalidate_mock:
        loader.reset_loader_state_for_tests()
        assert invalidate_mock.call_count == 1
        loader.bootstrap_runtime_addons(data_root=tmp_path, app_root=tmp_path)
        assert invalidate_mock.call_count == 2

    # 2. Manager uninstall invalidates even if write_installed_state fails mid-mutation
    manager = RuntimeAddonsManager(data_root=tmp_path, root_dir=tmp_path)
    addon_dir = manager.abi_dir / "asr-cpu"
    addon_dir.mkdir(parents=True, exist_ok=True)
    loader.write_installed_state(
        manager.abi_dir,
        {"version": 1, "abi": manager._abi, "addons": {"asr-cpu": {"id": "asr-cpu"}}, "pending_delete": []},
    )
    with patch(
        "backend.local.runtime_addons_manager.write_installed_state",
        side_effect=OSError("disk full"),
    ), patch(
        "backend.local.runtime_addons_manager.invalidate_runtime_capabilities_cache"
    ) as mgr_invalidate:
        with pytest.raises(OSError, match="disk full"):
            manager.uninstall("asr-cpu")
        assert mgr_invalidate.call_count == 1


def test_nvidia_and_amd_probes_handle_none_stdout_and_use_utf8_replace():
    none_result = CompletedProcess(args=["nvidia-smi"], returncode=0, stdout=None, stderr="")
    with patch(
        "backend.video_summary.infrastructure.runtime_capabilities.subprocess.run",
        return_value=none_result,
    ) as mock_run:
        assert _is_nvidia_cuda_available() is False
        assert mock_run.call_args.kwargs.get("encoding") == "utf-8"
        assert mock_run.call_args.kwargs.get("errors") == "replace"

    with patch(
        "backend.video_summary.infrastructure.runtime_capabilities.subprocess.run",
        return_value=none_result,
    ) as mock_run:
        assert _has_amd_display_adapter() is False
        assert mock_run.call_args.kwargs.get("encoding") == "utf-8"
        assert mock_run.call_args.kwargs.get("errors") == "replace"
