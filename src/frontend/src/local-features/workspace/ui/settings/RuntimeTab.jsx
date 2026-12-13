import { useEffect, useRef } from "react";
import { WorkspaceSettingRow, WorkspaceTextInput } from "@alpha03123/vsummary-workspace-ui";
import { ChevronDown, LoaderCircle } from "lucide-react";
import { RUNTIME_EXTENSION_PACKAGES } from "./settingsConfig";
import { Callout, JumpLink, SectionLabel, StatusPill, UnsavedBadge } from "./settingsUi";
import { RagModelCard, WhisperModelCard } from "./ModelCards";

function ReadOnlyModelRow({ label, recommended = false }) {
  return (
    <li className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-line/70 bg-muted/40 px-3 py-2">
      <span className="text-xs font-semibold text-body">
        {label}
        {recommended ? (
          <span className="ml-2 rounded-full bg-accent/10 px-1.5 py-0.5 text-[10px] font-bold text-accent">
            推荐
          </span>
        ) : null}
      </span>
      <StatusPill tone="subtle">当前包不可用</StatusPill>
    </li>
  );
}

export function RuntimeTab({
  ui,
  isDirty,
  runtimeCapabilities,
  fasterWhisperAvailable,
  fastembedAvailable,
  gpuEmbeddingAvailable,
  onnxruntimeAvailable,
  isCloudLiteRuntime,
  unavailableReason,
  fasterWhisperModels = [],
  fasterWhisperModelsLoading = false,
  ragModels = [],
  ragModelsLoading = false,
  downloadingRagModelKey = null,
  confirmDownloadModelId = null,
  onRequestConfirmDownload,
  onClearConfirmDownload,
  modelDownloadsById = {},
  downloadingModelId = null,
  modelDownloadStatus = null,
  modelDownloadProgress = null,
  modelDownloadErrorModelId = null,
  modelDownloadError = null,
  onChangeSetting,
  onSaveProviderSettings,
  onDownloadFasterWhisperModel,
  onCancelFasterWhisperModelDownload,
  onDownloadRagModel,
  onCancelRagModelDownload,
  onNavigate,
  onCommitFields,
}) {
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const envBadge = `${(runtimeCapabilities?.platform || "unknown").toUpperCase()} · ${(
    runtimeCapabilities?.accelerator || "cpu"
  ).toUpperCase()}`;

  const commitHfEndpoint = async () => {
    if (typeof onSaveProviderSettings !== "function") {
      onCommitFields?.(["hfEndpoint"]);
      return;
    }
    try {
      const result = await onSaveProviderSettings();
      if (!mountedRef.current || result?.ok === false) return;
      onCommitFields?.(["hfEndpoint"]);
    } catch {
      // Preserve dirty indicator on save failure.
    }
  };

  return (
    <>
      <div className="flex flex-col gap-3 rounded-2xl border border-line bg-soft/30 p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="min-w-0 flex-1">
            <h4 className="text-sm font-bold text-strong">本地推理运行环境总览</h4>
            <p className="mt-0.5 text-xs text-subtle">
              {isCloudLiteRuntime
                ? "当前为云端轻量运行环境，全部核心功能均可通过云端 API 运行；本地 CPU / GPU 运行时扩展安装器将在后续版本提供。"
                : "当前已检测到本地推理运行环境，可按需下载离线模型。"}
            </p>
          </div>
          <span className="shrink-0 whitespace-nowrap rounded-full border border-line bg-surface px-2.5 py-1 text-[11px] font-semibold text-subtle">
            {envBadge}
          </span>
        </div>

        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
          <div className="flex h-full flex-col rounded-xl border border-line bg-surface p-3">
            <div className="flex items-center justify-between gap-2">
              <span className="whitespace-nowrap text-xs font-bold text-strong">
                本地检索 · FastEmbed
              </span>
              <StatusPill tone={fastembedAvailable ? "success" : "subtle"}>
                {fastembedAvailable ? "已就绪" : "未安装"}
              </StatusPill>
            </div>
            <p className="mt-1 text-[11px] text-subtle">
              {fastembedAvailable
                ? "支持本地 CPU 向量化与重排"
                : "可改用云端 Embedding / Rerank API"}
            </p>
          </div>

          <div className="flex h-full flex-col rounded-xl border border-line bg-surface p-3">
            <div className="flex items-center justify-between gap-2">
              <span className="whitespace-nowrap text-xs font-bold text-strong">
                本地转写 · Whisper
              </span>
              <StatusPill tone={fasterWhisperAvailable ? "success" : "subtle"}>
                {fasterWhisperAvailable ? "已就绪" : "未安装"}
              </StatusPill>
            </div>
            <p className="mt-1 text-[11px] text-subtle">
              {fasterWhisperAvailable
                ? "支持本地 Faster-Whisper 语音转写"
                : "可改用阿里云百炼云端语音转写"}
            </p>
          </div>

          <div className="flex h-full flex-col rounded-xl border border-line bg-surface p-3">
            <div className="flex items-center justify-between gap-2">
              <span className="whitespace-nowrap text-xs font-bold text-strong">ONNX 运行时</span>
              <StatusPill tone={onnxruntimeAvailable ? "success" : "subtle"}>
                {onnxruntimeAvailable
                  ? gpuEmbeddingAvailable
                    ? "CUDA 就绪"
                    : "CPU 就绪"
                  : "未安装"}
              </StatusPill>
            </div>
            <p className="mt-1 text-[11px] text-subtle">
              {gpuEmbeddingAvailable
                ? "支持 NVIDIA CUDA 加速"
                : "桌面端检索推荐使用云端 API 或 CPU"}
            </p>
          </div>
        </div>

        <div className="rounded-xl border border-dashed border-line bg-surface/60 p-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-[11px] font-bold uppercase tracking-wider text-subtle">
              本地运行时扩展 · Phase 2 预留
            </span>
            <span className="text-[11px] text-subtle">后续版本支持一键安装</span>
          </div>
          <div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-3">
            {RUNTIME_EXTENSION_PACKAGES.map((pkg) => (
              <div key={pkg.id} className="rounded-lg border border-line bg-surface px-2.5 py-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-bold text-strong">{pkg.label}</span>
                  <span className="whitespace-nowrap text-[10px] font-semibold text-subtle">
                    {pkg.size}
                  </span>
                </div>
                <p className="mt-0.5 text-[10px] leading-relaxed text-subtle">{pkg.hardware}</p>
                <p className="mt-0.5 text-[10px] text-faint">{pkg.capability}</p>
              </div>
            ))}
          </div>
        </div>
      </div>

      {isCloudLiteRuntime ? (
        <Callout tone="info">
          云端轻量包不包含本地 FastEmbed / Faster-Whisper 引擎；下方离线模型资产折叠为只读预览。请改用云端
          Embedding / Rerank API 与阿里云百炼转写。
        </Callout>
      ) : null}

      <SectionLabel>下载镜像设置</SectionLabel>
      <WorkspaceSettingRow
        title={
          <span className="flex flex-wrap items-center gap-2">
            HuggingFace 镜像地址
            <UnsavedBadge show={isDirty?.("hfEndpoint")} />
          </span>
        }
        description="模型下载镜像地址。留空后保存将使用 HuggingFace 官方源。"
      >
        <WorkspaceTextInput
          value={ui.hfEndpoint}
          aria-label="HuggingFace 镜像地址"
          onChange={(nextValue) => onChangeSetting("hfEndpoint", nextValue)}
          onBlur={() => void commitHfEndpoint()}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              void commitHfEndpoint();
            }
          }}
          placeholder="https://huggingface.co"
          className="w-full sm:w-[340px]"
        />
      </WorkspaceSettingRow>

      {isCloudLiteRuntime ? (
        <details className="group rounded-2xl border border-line bg-surface">
          <summary className="flex cursor-pointer list-none flex-wrap items-center justify-between gap-2 px-4 py-3 [&::-webkit-details-marker]:hidden">
            <div className="min-w-0">
              <p className="text-sm font-bold text-strong">离线模型资产（只读预览）</p>
              <p className="mt-0.5 text-xs text-subtle">
                语音转写 {fasterWhisperModels.length} 个 · 知识检索 {ragModels.length} 个 ·
                云端轻量包不可下载
              </p>
            </div>
            <span className="inline-flex shrink-0 items-center gap-1 text-xs font-semibold text-accent">
              展开查看
              <ChevronDown
                size={14}
                className="transition-transform group-open:rotate-180"
                aria-hidden="true"
              />
            </span>
          </summary>

          <div className="flex flex-col gap-4 border-t border-line/70 px-4 py-4">
            <div>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-xs font-bold text-strong">语音转写 · 本地模型</p>
                <JumpLink onClick={() => onNavigate?.("providers", "asr")}>改用云端转写</JumpLink>
              </div>
              {fasterWhisperModels.length > 0 ? (
                <ul className="mt-2 flex flex-col gap-1.5">
                  {fasterWhisperModels.map((model) => (
                    <ReadOnlyModelRow
                      key={model.id}
                      label={model.label}
                      recommended={model.recommended}
                    />
                  ))}
                </ul>
              ) : (
                <p className="mt-2 text-xs text-subtle">
                  当前为云端轻量运行时，未内置本地语音转写模型。
                </p>
              )}
            </div>

            <div>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-xs font-bold text-strong">知识检索 · Embedding / Reranker</p>
                <JumpLink onClick={() => onNavigate?.("providers", "rag")}>
                  改用云端向量与重排
                </JumpLink>
              </div>
              {ragModels.length > 0 ? (
                <ul className="mt-2 flex flex-col gap-1.5">
                  {ragModels.map((model) => (
                    <ReadOnlyModelRow key={model.key} label={model.label} />
                  ))}
                </ul>
              ) : (
                <p className="mt-2 text-xs text-subtle">
                  当前为云端轻量运行时，未内置本地 FastEmbed 模型。
                </p>
              )}
            </div>
          </div>
        </details>
      ) : (
        <>
          <SectionLabel className="pt-2">
            离线模型资产 · 语音转写模型（
            {ui.asrProvider === "whisper_cpp" ? "whisper.cpp" : "Faster-Whisper"}）
          </SectionLabel>
          {fasterWhisperModelsLoading && !fasterWhisperModels.length ? (
            <div className="flex items-center gap-2 text-sm text-subtle">
              <LoaderCircle size={16} className="animate-spin motion-reduce:animate-none" aria-hidden="true" />
              正在读取语音模型状态...
            </div>
          ) : fasterWhisperModels.length > 0 ? (
            <div className="flex flex-col gap-3">
              {fasterWhisperModels.map((model) => (
                <WhisperModelCard
                  key={model.id}
                  model={model}
                  ui={ui}
                  confirmDownloadModelId={confirmDownloadModelId}
                  onRequestConfirm={onRequestConfirmDownload}
                  onClearConfirm={onClearConfirmDownload}
                  modelDownloadsById={modelDownloadsById}
                  downloadingModelId={downloadingModelId}
                  modelDownloadStatus={modelDownloadStatus}
                  modelDownloadProgress={modelDownloadProgress}
                  modelDownloadErrorModelId={modelDownloadErrorModelId}
                  modelDownloadError={modelDownloadError}
                  disabledReason={
                    ui.asrProvider === "whisper_cpp" || fasterWhisperAvailable
                      ? ""
                      : unavailableReason
                  }
                  onUseModel={(modelId) => {
                    if (ui.asrProvider === "aliyun_bailian" && fasterWhisperAvailable) {
                      onChangeSetting("asrProvider", "faster_whisper");
                    }
                    onChangeSetting("asrModelQuality", modelId);
                  }}
                  onDownloadModel={onDownloadFasterWhisperModel}
                  onCancelDownload={onCancelFasterWhisperModelDownload}
                />
              ))}
            </div>
          ) : (
            <Callout tone="neutral">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <span>
                  {ui.asrProvider === "aliyun_bailian"
                    ? "当前使用阿里云百炼云端转写，未加载本地语音模型清单；切换到本地转写引擎后即可在此下载模型。"
                    : "暂无可显示的本地语音模型。"}
                </span>
                <JumpLink onClick={() => onNavigate?.("providers", "asr")}>前往语音转写</JumpLink>
              </div>
            </Callout>
          )}

          <SectionLabel className="pt-2">
            离线模型资产 · 知识检索模型（Embedding / Reranker）
          </SectionLabel>
          {ragModelsLoading && !ragModels.length ? (
            <div className="flex items-center gap-2 text-sm text-subtle">
              <LoaderCircle size={16} className="animate-spin motion-reduce:animate-none" aria-hidden="true" />
              正在读取 RAG 模型状态...
            </div>
          ) : (
            <div className="flex flex-col gap-3">
              {ragModels.map((model) => (
                <RagModelCard
                  key={model.key}
                  model={model}
                  fastembedAvailable={fastembedAvailable}
                  downloadingRagModelKey={downloadingRagModelKey}
                  onDownloadRagModel={onDownloadRagModel}
                  onCancelRagModelDownload={onCancelRagModelDownload}
                />
              ))}
            </div>
          )}
        </>
      )}
    </>
  );
}
