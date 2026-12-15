import sys
from types import SimpleNamespace
from unittest.mock import patch

from backend.video_summary.infrastructure.runtime_capabilities import (
    detect_runtime_capabilities,
    invalidate_runtime_capabilities_cache,
)


def test_nvidia_hardware_does_not_imply_onnx_cuda_support():
    invalidate_runtime_capabilities_cache()
    fake_ort = SimpleNamespace(get_available_providers=lambda: ["CPUExecutionProvider"])
    with patch.dict(sys.modules, {"onnxruntime": fake_ort}), \
        patch("backend.video_summary.infrastructure.runtime_capabilities._is_nvidia_cuda_available", return_value=True), \
        patch("backend.video_summary.infrastructure.runtime_capabilities.platform.system", return_value="Windows"), \
        patch("backend.video_summary.infrastructure.runtime_capabilities.find_spec", side_effect=lambda name: object() if name == "onnxruntime" else None):
        capabilities = detect_runtime_capabilities(refresh=True)
    assert capabilities.nvidia_cuda_available
    assert not capabilities.gpu_embedding_available
    assert capabilities.unavailable_reason
    invalidate_runtime_capabilities_cache()


def test_detect_runtime_capabilities_caches_until_refreshed_or_invalidated():
    invalidate_runtime_capabilities_cache()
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
    invalidate_runtime_capabilities_cache()
