"""视频总结子运行时的依赖装配（顶层容器）。

业务目的：把 `AppSettings` 翻译成"视频总结流程需要的全部实例"：
- ASR 转写器（当前仅 `faster_whisper`）；
- LiteLLM 网关；
- 上层总结器；
- 运行时元信息（用于诊断/UI 展示）。

入口：
- `build_video_summary_runtime(settings)` 一次性产出 `VideoSummaryRuntime`
  不可变容器供上层注入；
- `build_litellm_completion_gateway(settings)` 在只想要网关时单独调用
  （如 `LiteLLMTranscriptEnhancer` 复用）。
未下载 ASR 模型时抛 `AsrModelNotReadyError`，引导用户去设置页下载。
"""

from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path
from threading import Lock
from typing import Callable

from backend.video_summary.infrastructure.asr.aliyun_bailian_transcriber import AliyunBailianTranscriber
from backend.video_summary.infrastructure.asr.faster_whisper_transcriber import FasterWhisperTranscriber
from backend.video_summary.infrastructure.asr.faster_whisper_models import FasterWhisperModelManager
from backend.video_summary.infrastructure.asr.whisper_cpp_models import WhisperCppModelManager
from backend.video_summary.infrastructure.asr.whisper_cpp_transcriber import WhisperCppTranscriber
from backend.shared.llm import LiteLLMCompletionGateway
from backend.shared.llm.usage import LlmUsageCategory, LlmUsageRecorder
from backend.video_summary.infrastructure.llm.litellm_summarizer import LiteLLMCompletionSummarizer
from backend.video_summary.infrastructure.config.settings import AppSettings
from backend.video_summary.domain.models import Transcript
from backend.video_summary.generation.ports import Summarizer, Transcriber


_FASTER_WHISPER_CACHE_LOCK = Lock()
_FASTER_WHISPER_CACHE_KEY: tuple[object, ...] | None = None
_FASTER_WHISPER_CACHE_INSTANCE: FasterWhisperTranscriber | None = None


def _get_cached_faster_whisper_transcriber(
    *,
    model_source: str,
    device: str,
    compute_type: str,
    transcription_mode: str,
    language: str,
    initial_prompt: str,
) -> FasterWhisperTranscriber:
    """Cache the active FasterWhisperTranscriber strictly by ASR parameters.

    Rebuilding the workflow for unrelated settings (UI theme, LLM prompts,
    summary concurrency, etc.) must not drop and reload 1-3 GB of Whisper VRAM.
    Only one active entry is kept so switching ASR models releases the old one.
    """
    global _FASTER_WHISPER_CACHE_KEY, _FASTER_WHISPER_CACHE_INSTANCE
    cache_key = (
        FasterWhisperTranscriber,
        model_source,
        device,
        compute_type,
        transcription_mode,
        language,
        initial_prompt,
    )
    with _FASTER_WHISPER_CACHE_LOCK:
        if _FASTER_WHISPER_CACHE_KEY == cache_key and _FASTER_WHISPER_CACHE_INSTANCE is not None:
            return _FASTER_WHISPER_CACHE_INSTANCE
        instance = FasterWhisperTranscriber(
            model_size=model_source,
            device=device,
            compute_type=compute_type,
            transcription_mode=transcription_mode,
            language=language,
            initial_prompt=initial_prompt,
        )
        _FASTER_WHISPER_CACHE_KEY = cache_key
        _FASTER_WHISPER_CACHE_INSTANCE = instance
        return instance


def _clear_transcriber_cache() -> None:
    global _FASTER_WHISPER_CACHE_KEY, _FASTER_WHISPER_CACHE_INSTANCE
    with _FASTER_WHISPER_CACHE_LOCK:
        _FASTER_WHISPER_CACHE_KEY = None
        _FASTER_WHISPER_CACHE_INSTANCE = None


@dataclass(frozen=True)
class AsrRuntimeInfo:
    """ASR 运行时元信息（用于日志/前端展示）。

    业务目的：把"当前选中的 provider / 设备 / 模型"以可读字段的形式透出，
    供诊断、设置页与前端头部展示；`executable_path` 暂为预留。
    """

    provider: str
    device: str
    model_label: str
    executable_path: Path | None = None


@dataclass(frozen=True)
class VideoSummaryRuntime:
    """视频总结子运行时的不可变容器。

    业务目的：把"一次生成所需的全部实例"打包成一个值对象，让上层容器
    只需注入一次即可获得转写器、总结器、LLM 网关与 ASR 元信息。

    Attributes:
        transcriber: 已加载的 ASR 转写器实现（满足 `Transcriber` Port）。
        summarizer: 已注入 LiteLLM 网关的总结器实现（满足 `Summarizer` Port）。
        gateway: LiteLLM 网关实例，可被 `LiteLLMTranscriptEnhancer` 等其他组件复用。
        asr: ASR 运行时元信息。
    """

    transcriber: Transcriber
    summarizer: Summarizer
    gateway: LiteLLMCompletionGateway
    asr: AsrRuntimeInfo


class AsrModelNotReadyError(RuntimeError):
    """当前 faster-whisper 模型尚未下载，无法构建转写器时抛出。

    业务目的：把"模型未下载"这种前置条件错误与 `ValueError` 等参数错误
    区分开，供上层引导用户去设置页下载模型。
    """


class _UnavailableTranscriber:
    """Defers a missing local ASR model error until ASR is actually required.

    Re-checks model availability on demand so a model downloaded after the
    workflow was cached becomes usable immediately without restarting.
    """

    def __init__(
        self,
        message: str,
        *,
        resolver: Callable[[], Transcriber | None] | None = None,
        fallback_cache_identity: str | None = None,
    ) -> None:
        self._message = message
        self._resolver = resolver
        self._fallback_cache_identity = (
            fallback_cache_identity.strip()
            if isinstance(fallback_cache_identity, str) and fallback_cache_identity.strip()
            else None
        )
        self._resolved: Transcriber | None = None
        self._lock = Lock()

    @property
    def cache_identity(self) -> str:
        try:
            transcriber = self._resolve_if_ready()
        except Exception:
            transcriber = None
        if transcriber is not None:
            explicit = getattr(transcriber, "cache_identity", None)
            if isinstance(explicit, str) and explicit.strip():
                return explicit.strip()
            transcriber_type = type(transcriber)
            return f"{transcriber_type.__module__}.{transcriber_type.__qualname__}"
        if self._fallback_cache_identity is not None:
            return self._fallback_cache_identity
        return "asr-unavailable"

    def transcribe(
        self,
        audio_path: Path,
        output_stem: Path,
        on_progress: Callable[[float], None] | None = None,
    ) -> Transcript:
        transcriber = self._resolve_if_ready()
        if transcriber is None:
            raise AsrModelNotReadyError(self._message)
        return transcriber.transcribe(audio_path, output_stem, on_progress=on_progress)

    def _resolve_if_ready(self) -> Transcriber | None:
        if self._resolver is None:
            return None
        with self._lock:
            if self._resolved is None:
                self._resolved = self._resolver()
            return self._resolved


def build_litellm_completion_gateway(
    settings: AppSettings,
    *,
    usage_recorder: LlmUsageRecorder | None = None,
    usage_category: LlmUsageCategory | None = None,
) -> LiteLLMCompletionGateway:
    """根据 settings 构建生成管线使用的 `LiteLLMCompletionGateway`。

    生成管线只读取 `settings.generation.reasoning_effort`，与 Agent 对话的
    `settings.agent_context.reasoning_effort` 完全独立。
    """
    return LiteLLMCompletionGateway(
        provider=settings.openai.provider,
        model=settings.openai.model,
        base_url=settings.openai.base_url,
        api_key=settings.openai.api_key,
        reasoning_effort=settings.generation.reasoning_effort,
        usage_recorder=usage_recorder,
        usage_category=usage_category,
        output_language=settings.generation.output_language,
    )


def build_video_summary_runtime(
    settings: AppSettings,
    *,
    usage_recorder: LlmUsageRecorder | None = None,
) -> VideoSummaryRuntime:
    """根据 settings 装配完整的视频总结运行时。

    Args:
        settings: 已加载的应用配置。

    Returns:
        包含转写器、总结器、LLM 网关、ASR 元信息的 `VideoSummaryRuntime`。

    Raises:
        ValueError: 选定的 ASR provider 不受支持。
    """
    transcriber, asr = _build_transcriber(settings)
    gateway = build_litellm_completion_gateway(
        settings,
        usage_recorder=usage_recorder,
        usage_category=LlmUsageCategory.GENERATION if usage_recorder is not None else None,
    )
    summarizer = LiteLLMCompletionSummarizer(
        gateway=gateway,
        context_window_tokens=settings.agent_context.window_tokens,
        reserved_output_tokens=settings.agent_context.reserved_output_tokens,
        direct_summary_threshold_ratio=settings.agent_context.direct_summary_threshold_ratio,
        summary_chunk_concurrency=settings.generation.summary_chunk_concurrency,
        summary_temperature=settings.generation.summary_temperature,
        # A 是纯文本整理逐字稿；章节封面时间由文本模型决定，但不做视觉理解。
        max_visual_frames=0,
    )
    return VideoSummaryRuntime(
        transcriber=transcriber,
        summarizer=summarizer,
        gateway=gateway,
        asr=asr,
    )


def _build_transcriber(settings: AppSettings) -> tuple[Transcriber, AsrRuntimeInfo]:
    """根据 `settings.asr.provider` 分发到对应的转写器实现。

    本地 provider 缺少模型时返回延迟报错的转写器，让内嵌字幕和人工字幕
    可以绕过 ASR；真正需要 ASR 时才返回明确的模型未下载错误。
    """
    provider = settings.asr.provider
    if provider == "faster_whisper":
        model_manager = FasterWhisperModelManager(settings.asr.faster_whisper.models_dir)

        def _build_faster_whisper() -> FasterWhisperTranscriber | None:
            if not model_manager.is_downloaded(settings.asr.faster_whisper.model_size):
                return None
            return _get_cached_faster_whisper_transcriber(
                model_source=model_manager.resolve_model_source(settings.asr.faster_whisper.model_size),
                device=settings.asr.faster_whisper.device,
                compute_type=settings.asr.faster_whisper.compute_type,
                transcription_mode=settings.asr.faster_whisper.transcription_mode,
                language=settings.asr.language,
                initial_prompt=settings.asr.faster_whisper.initial_prompt,
            )

        transcriber = _build_faster_whisper()
        if transcriber is None:
            transcriber = _UnavailableTranscriber(
                "当前语音模型尚未下载，请先到设置中下载后再生成 AI 概况。",
                resolver=_build_faster_whisper,
                fallback_cache_identity=_expected_faster_whisper_cache_identity(settings, model_manager),
            )
        return (
            transcriber,
            AsrRuntimeInfo(
                provider=provider,
                device=settings.asr.faster_whisper.device,
                model_label=settings.asr.faster_whisper.model_size,
            ),
        )
    if provider == "whisper_cpp":
        model_manager = WhisperCppModelManager(settings.asr.whisper_cpp.models_dir)

        def _build_whisper_cpp() -> WhisperCppTranscriber | None:
            if not model_manager.is_downloaded(settings.asr.whisper_cpp.model):
                return None
            return WhisperCppTranscriber(
                binary_path=settings.asr.whisper_cpp.binary_path,
                model_path=model_manager.resolve_model_path(settings.asr.whisper_cpp.model),
                language=settings.asr.language,
            )

        transcriber = _build_whisper_cpp()
        if transcriber is None:
            transcriber = _UnavailableTranscriber(
                "当前 whisper.cpp 模型尚未下载，请先到设置中下载后再生成 AI 概况。",
                resolver=_build_whisper_cpp,
                fallback_cache_identity=_expected_whisper_cpp_cache_identity(settings, model_manager),
            )
        return (
            transcriber,
            AsrRuntimeInfo(
                provider=provider,
                device="external",
                model_label=settings.asr.whisper_cpp.model,
            ),
        )
    if provider == "aliyun_bailian":
        return (
            AliyunBailianTranscriber(
                model=settings.asr.aliyun_bailian.model,
                base_url=settings.asr.aliyun_bailian.base_url,
                api_key=settings.asr.aliyun_bailian.api_key,
                language=settings.asr.language,
            ),
            AsrRuntimeInfo(
                provider=provider,
                device="cloud",
                model_label=settings.asr.aliyun_bailian.model,
            ),
        )

    raise ValueError(f"Unsupported ASR provider: {provider}")


def _expected_faster_whisper_cache_identity(
    settings: AppSettings,
    model_manager: FasterWhisperModelManager,
) -> str:
    from backend.video_summary.infrastructure.asr.faster_whisper_transcriber import (
        _CHINESE_SCRIPT_NORMALIZATION_IDENTITY,
        _resolve_compute_type,
        _resolve_device,
    )

    try:
        resolved_device = _resolve_device(settings.asr.faster_whisper.device)
    except RuntimeError:
        resolved_device = settings.asr.faster_whisper.device
    resolved_compute_type = _resolve_compute_type(settings.asr.faster_whisper.compute_type, resolved_device)
    model_source = str(model_manager.resolve_model_dir(settings.asr.faster_whisper.model_size))
    return "|".join(
        [
            FasterWhisperTranscriber.__module__,
            FasterWhisperTranscriber.__qualname__,
            model_source,
            resolved_device,
            resolved_compute_type,
            settings.asr.faster_whisper.transcription_mode,
            settings.asr.language,
            settings.asr.faster_whisper.initial_prompt,
            _CHINESE_SCRIPT_NORMALIZATION_IDENTITY,
        ]
    )


def _expected_whisper_cpp_cache_identity(
    settings: AppSettings,
    model_manager: WhisperCppModelManager,
) -> str:
    from backend.video_summary.infrastructure.asr.whisper_cpp_transcriber import _resolve_binary

    try:
        resolved_binary = str(_resolve_binary(settings.asr.whisper_cpp.binary_path))
    except Exception:
        resolved_binary = str(Path(settings.asr.whisper_cpp.binary_path).expanduser())
    resolved_model_path = str(model_manager.resolve_model_path(settings.asr.whisper_cpp.model).expanduser().resolve())
    return "|".join(
        [
            WhisperCppTranscriber.__module__,
            WhisperCppTranscriber.__qualname__,
            resolved_binary,
            resolved_model_path,
            settings.asr.language,
        ]
    )
