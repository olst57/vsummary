import { useEffect, useRef, useState } from "react";
import {
  isImeComposing,
  WorkspaceSegmentedControl,
  WorkspaceSelect,
  WorkspaceSettingRow,
  WorkspaceTextInput,
} from "@alpha03123/vsummary-workspace-ui";
import { Download, LoaderCircle } from "lucide-react";
import {
  ASR_CLOUD_MODEL_OPTIONS,
  ASR_PROVIDER_OPTIONS,
  TRANSCRIPTION_MODE_OPTIONS,
} from "./settingsConfig";
import {
  Callout,
  JumpLink,
  SectionLabel,
  StatusPill,
  TestResultBar,
  UnsavedBadge,
} from "./settingsUi";

function resolveModelDownloadState(
  model,
  { modelDownloadsById, downloadingModelId, modelDownloadStatus, modelDownloadProgress },
) {
  if (!model) {
    return { isDownloading: false, isCancelling: false, progress: null, downloadFailed: false };
  }
  const perModel = modelDownloadsById?.[model.id] ?? null;
  const isCancelling =
    perModel?.status === "cancelling" ||
    model.status === "cancelling" ||
    (downloadingModelId === model.id && modelDownloadStatus === "cancelling");
  const isDownloading =
    !isCancelling &&
    (perModel?.status === "running" ||
      model.status === "running" ||
      (downloadingModelId === model.id && modelDownloadStatus === "running"));
  const progress =
    typeof perModel?.progress === "number"
      ? perModel.progress
      : typeof model.progress === "number"
        ? model.progress
        : downloadingModelId === model.id && typeof modelDownloadProgress === "number"
          ? modelDownloadProgress
          : null;
  const downloadFailed = perModel?.status === "failed" || model.status === "failed";
  return { isDownloading, isCancelling, progress, downloadFailed };
}

export function AsrSection({
  ui,
  isDirty,
  fasterWhisperAvailable,
  unavailableReason,
  fasterWhisperModels = [],
  fasterWhisperModelsLoading = false,
  modelDownloadsById = {},
  downloadingModelId = null,
  modelDownloadStatus = null,
  modelDownloadProgress = null,
  onChangeSetting,
  onSaveAsrSettings,
  onRevealAsrApiKey,
  onTestAsrConnection,
  onDownloadFasterWhisperModel,
  onCancelFasterWhisperModelDownload,
  onNavigate,
  onCommitFields,
}) {
  const [asrTest, setAsrTest] = useState({ status: "idle", message: "" });
  const [asrSave, setAsrSave] = useState({ status: "idle", message: "" });
  const [showAsrKey, setShowAsrKey] = useState(false);
  const [revealedAsrKey, setRevealedAsrKey] = useState("");
  const [revealLoading, setRevealLoading] = useState(false);
  const mountedRef = useRef(true);
  const asrTestSeqRef = useRef(0);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      asrTestSeqRef.current += 1;
    };
  }, []);

  const provider = ["faster_whisper", "whisper_cpp", "aliyun_bailian"].includes(ui.asrProvider)
    ? ui.asrProvider
    : "faster_whisper";
  const isCloudProvider = provider === "aliyun_bailian";
  const isWhisperCpp = provider === "whisper_cpp";
  const localEngineAvailable = isWhisperCpp ? true : fasterWhisperAvailable;
  const engineLabel = isWhisperCpp ? "whisper.cpp" : "Faster-Whisper";

  const draftKey = (ui.asrApiKey || "").trim();
  const hasSavedKey = Boolean(ui.hasAsrApiKey || ui.asrApiKeyMasked);
  const asrCloudModel = ui.asrCloudModel || "paraformer-v2";

  const selectedModel =
    fasterWhisperModels.find((model) => model.id === ui.asrModelQuality) ??
    fasterWhisperModels.find((model) => model.recommended) ??
    fasterWhisperModels[0] ??
    null;
  const selectedModelId = selectedModel?.id ?? ui.asrModelQuality;
  const downloadState = resolveModelDownloadState(selectedModel, {
    modelDownloadsById,
    downloadingModelId,
    modelDownloadStatus,
    modelDownloadProgress,
  });

  const selectedStatusText = selectedModel?.downloaded
    ? "已下载到本地"
    : downloadState.isCancelling
      ? "正在取消下载..."
      : downloadState.isDownloading
        ? `正在下载... ${
            typeof downloadState.progress === "number" ? `${Math.round(downloadState.progress)}%` : ""
          }`.trim()
        : downloadState.downloadFailed
          ? "下载失败"
          : "尚未下载";

  const handleToggleReveal = async () => {
    if (showAsrKey) {
      setShowAsrKey(false);
      return;
    }
    if (draftKey || revealedAsrKey || typeof onRevealAsrApiKey !== "function") {
      setShowAsrKey(true);
      return;
    }
    setRevealLoading(true);
    try {
      const value = await onRevealAsrApiKey();
      if (!mountedRef.current) return;
      if (typeof value === "string" && value) {
        setRevealedAsrKey(value);
      }
      setShowAsrKey(true);
    } finally {
      if (mountedRef.current) setRevealLoading(false);
    }
  };

  const handleSaveAsr = async (includeAsrApiKey) => {
    if (asrTest.status === "testing") return;
    if (typeof onSaveAsrSettings !== "function") return;
    try {
      const result = await onSaveAsrSettings({ includeAsrApiKey });
      if (!mountedRef.current) return;
      if (result?.ok === false) {
        if (includeAsrApiKey || result.message) {
          setAsrSave({
            status: "failed",
            message: result.message || "ASR 设置保存失败",
          });
        }
        return;
      }
      if (includeAsrApiKey && draftKey) {
        setRevealedAsrKey("");
      }
      onCommitFields?.(["asrBaseUrl"]);
      if (includeAsrApiKey) {
        setAsrSave({
          status: "success",
          message: draftKey
            ? "ASR 配置与 API Key 已保存（Key 仅写入本机 .env）。"
            : "ASR 配置已保存。",
        });
      } else {
        setAsrSave({ status: "idle", message: "" });
      }
    } catch (error) {
      if (!mountedRef.current) return;
      setAsrSave({
        status: "failed",
        message: error instanceof Error ? error.message : "ASR 设置保存失败",
      });
    }
  };

  const runAsrTest = async () => {
    if (typeof onTestAsrConnection !== "function") return;
    const seq = ++asrTestSeqRef.current;
    setAsrTest({ status: "testing", message: "正在测试 ASR 连接..." });
    const result = await onTestAsrConnection();
    if (!mountedRef.current || seq !== asrTestSeqRef.current) return;
    setAsrTest({
      status: result?.ok ? "success" : "failed",
      message: result?.message ?? "ASR 连接测试失败",
    });
  };

  const displayKeyStatus = showAsrKey
    ? draftKey || revealedAsrKey || ui.asrApiKeyMasked || "已配置"
    : draftKey
      ? "待保存的新密钥"
      : ui.asrApiKeyMasked || "已配置";

  return (
    <>
      <SectionLabel>服务商</SectionLabel>
      <WorkspaceSettingRow
        title="语音识别供应商"
        description={
          !fasterWhisperAvailable && provider === "faster_whisper"
            ? `${unavailableReason} 推荐改用阿里云百炼云端转写。`
            : provider === "aliyun_bailian"
              ? `云端极速转写，无需依赖本地显卡或下载模型，开箱即用。${
                  fasterWhisperAvailable ? "" : "（当前云端轻量包不含本地 Faster-Whisper 引擎。）"
                }`
              : provider === "whisper_cpp"
                ? "适用于 Mac (Metal)、AMD 显卡或纯 CPU 环境的本地引擎，跨平台兼容性好且资源占用低。"
                : "基于 NVIDIA 显卡 (CUDA) 的高性能本地识别，数据完全保存在本机，速度与精度兼备（首次需下载模型）。"
        }
      >
        <WorkspaceSegmentedControl
          value={provider}
          ariaLabel="语音识别供应商"
          options={ASR_PROVIDER_OPTIONS.map((option) =>
            option.id === "faster_whisper"
              ? {
                  ...option,
                  disabled: !fasterWhisperAvailable,
                  disabledReason: unavailableReason,
                }
              : option,
          )}
          onChange={(nextValue) => {
            asrTestSeqRef.current += 1;
            setAsrTest({ status: "idle", message: "" });
            setAsrSave({ status: "idle", message: "" });
            onChangeSetting("asrProvider", nextValue);
          }}
        />
      </WorkspaceSettingRow>

      {!isCloudProvider ? (
        <>
          {provider === "faster_whisper" ? (
            <WorkspaceSettingRow
              title="转写模式"
              description="平衡语音转写的解码速度与文本识别准确率。"
            >
              <WorkspaceSegmentedControl
                value={ui.transcriptionMode}
                ariaLabel="转写模式"
                options={TRANSCRIPTION_MODE_OPTIONS}
                onChange={(nextValue) => onChangeSetting("transcriptionMode", nextValue)}
              />
            </WorkspaceSettingRow>
          ) : null}

          {!localEngineAvailable ? (
            <Callout tone="warning">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <span>
                  当前包未内置 {engineLabel} 引擎，该引擎的模型不可下载；可改用阿里云百炼云端转写。
                </span>
                <button
                  type="button"
                  onClick={() => onChangeSetting("asrProvider", "aliyun_bailian")}
                  className="rounded-xl bg-accent px-3 py-1.5 text-xs font-bold text-on-accent"
                >
                  改用阿里云百炼
                </button>
              </div>
            </Callout>
          ) : null}

          <WorkspaceSettingRow
            title="语音模型质量"
            description="选择本地识别模型规格；全部语音模型与下载管理已收口到「本地环境与模型」。"
          >
            <div className="flex w-full flex-col gap-3">
              {fasterWhisperModelsLoading && !fasterWhisperModels.length ? (
                <div className="flex items-center gap-2 text-xs text-subtle">
                  <LoaderCircle size={14} className="animate-spin motion-reduce:animate-none" aria-hidden="true" />
                  正在读取本地语音模型状态...
                </div>
              ) : (
                <>
                  <div className="flex flex-wrap items-center gap-2">
                    <StatusPill tone={localEngineAvailable ? "success" : "subtle"}>
                      {engineLabel} 引擎{localEngineAvailable ? "可用" : "未安装"}
                    </StatusPill>
                    <span className="text-[11px] text-subtle">
                      {isWhisperCpp ? "使用 ggml 权重清单" : "使用 CTranslate2 权重清单"}
                    </span>
                  </div>
                  {fasterWhisperModels.length > 0 ? (
                    <label className="block w-full sm:w-[320px]">
                      <span className="sr-only">语音模型质量</span>
                      <WorkspaceSelect
                        value={selectedModelId}
                        aria-label="语音模型质量"
                        options={fasterWhisperModels.map((model) => ({
                          id: model.id,
                          label: model.recommended ? `${model.label}（推荐）` : model.label,
                        }))}
                        onChange={(nextValue) => onChangeSetting("asrModelQuality", nextValue)}
                        className="w-full"
                      />
                    </label>
                  ) : null}
                  <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-line bg-surface px-3.5 py-2.5">
                    <div className="min-w-0 flex-1">
                      <p className="text-xs font-semibold text-body">
                        当前选中：{selectedModel?.label ?? ui.asrModelQuality} · {selectedStatusText}
                      </p>
                      {downloadState.isDownloading || downloadState.isCancelling ? (
                        <div
                          role="progressbar"
                          aria-valuemin={0}
                          aria-valuemax={100}
                          aria-valuenow={
                            typeof downloadState.progress === "number"
                              ? Math.round(downloadState.progress)
                              : 0
                          }
                          className="mt-2 h-1.5 w-full max-w-[260px] overflow-hidden rounded-full bg-softer/70"
                        >
                          <div
                            className={`h-full transition-[width] duration-200 ease-out ${
                              downloadState.isCancelling ? "bg-warning" : "bg-accent"
                            }`}
                            style={{
                              width: `${
                                typeof downloadState.progress === "number" ? downloadState.progress : 8
                              }%`,
                            }}
                          />
                        </div>
                      ) : null}
                    </div>
                    {selectedModel?.downloaded ? (
                      <StatusPill tone="success">已就绪</StatusPill>
                    ) : downloadState.isDownloading ? (
                      <button
                        type="button"
                        onClick={() => onCancelFasterWhisperModelDownload?.(selectedModelId)}
                        className="text-xs font-semibold text-danger hover:underline"
                      >
                        取消下载
                      </button>
                    ) : downloadState.isCancelling ? (
                      <StatusPill tone="accent">正在取消…</StatusPill>
                    ) : localEngineAvailable ? (
                      <button
                        type="button"
                        onClick={() => onDownloadFasterWhisperModel?.(selectedModelId)}
                        className="inline-flex items-center gap-1.5 rounded-xl bg-accent px-3 py-1.5 text-xs font-bold text-on-accent transition-opacity hover:opacity-90"
                      >
                        <Download size={13} aria-hidden="true" />
                        一键下载
                      </button>
                    ) : (
                      <span className="text-[11px] font-semibold text-subtle">需本地运行时</span>
                    )}
                  </div>
                </>
              )}
              <div className="flex justify-end">
                <JumpLink onClick={() => onNavigate?.("runtime")}>
                  在本地环境与模型中管理全部语音模型
                </JumpLink>
              </div>
            </div>
          </WorkspaceSettingRow>
        </>
      ) : (
        <WorkspaceSettingRow
          title="阿里云百炼 ASR"
          description="云端转写配置。API Key 只保存到本机 .env，不写入 settings.toml。"
          layout="stacked"
        >
          <div className="w-full rounded-2xl border border-line bg-surface p-4">
            <div className="grid gap-4">
              <label className="grid gap-1.5">
                <span className="text-xs font-bold text-subtle">模型</span>
                <WorkspaceSelect
                  value={asrCloudModel}
                  aria-label="阿里云百炼 ASR 模型"
                  options={ASR_CLOUD_MODEL_OPTIONS}
                  onChange={(nextValue) => onChangeSetting("asrCloudModel", nextValue)}
                  className="w-full"
                />
              </label>

              <label className="grid gap-1.5">
                <span className="flex flex-wrap items-center gap-2 text-xs font-bold text-subtle">
                  API 地址
                  <UnsavedBadge show={isDirty?.("asrBaseUrl")} />
                </span>
                <WorkspaceTextInput
                  value={ui.asrBaseUrl}
                  onChange={(nextValue) => onChangeSetting("asrBaseUrl", nextValue)}
                  onBlur={() => void handleSaveAsr(false)}
                  onKeyDown={(event) => {
                    if (isImeComposing(event)) return;
                    if (event.key === "Enter") {
                      event.preventDefault();
                      void handleSaveAsr(false);
                    }
                  }}
                  placeholder="https://dashscope.aliyuncs.com"
                  className="w-full"
                />
              </label>

              <label className="grid gap-1.5">
                <span className="flex flex-wrap items-center gap-2 text-xs font-bold text-subtle">
                  API Key
                  <StatusPill tone={hasSavedKey ? "success" : "subtle"}>
                    {hasSavedKey ? "已配置" : "未配置"}
                  </StatusPill>
                  <UnsavedBadge show={Boolean(draftKey)} />
                </span>
                {hasSavedKey || draftKey ? (
                  <span className="break-all text-xs text-subtle [overflow-wrap:anywhere]">
                    当前状态：{displayKeyStatus}
                  </span>
                ) : null}
                <div className="flex flex-col gap-2 sm:flex-row">
                  <WorkspaceTextInput
                    value={ui.asrApiKey}
                    onChange={(nextValue) => onChangeSetting("asrApiKey", nextValue)}
                    onKeyDown={(event) => {
                      if (isImeComposing(event)) return;
                      if (event.key === "Enter") {
                        event.preventDefault();
                        void handleSaveAsr(true);
                      }
                    }}
                    placeholder={
                      hasSavedKey
                        ? `已保存：${ui.asrApiKeyMasked || "已配置"}，输入新 Key 可覆盖`
                        : "填写 DASHSCOPE_API_KEY"
                    }
                    className="w-full"
                    type={showAsrKey ? "text" : "password"}
                  />
                  <button
                    type="button"
                    aria-label={showAsrKey ? "隐藏 ASR API Key" : "显示 ASR API Key"}
                    disabled={revealLoading || (!hasSavedKey && !draftKey)}
                    onClick={() => void handleToggleReveal()}
                    className="shrink-0 whitespace-nowrap rounded-xl border border-line px-3 py-2 text-xs font-bold text-body transition-colors hover:bg-muted disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    {revealLoading ? "读取中..." : showAsrKey ? "隐藏" : "显示"}
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleSaveAsr(true)}
                    disabled={asrTest.status === "testing"}
                    className="shrink-0 whitespace-nowrap rounded-xl bg-accent px-3 py-2 text-xs font-bold text-on-accent transition-colors hover:bg-accent/90 disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    保存
                  </button>
                </div>
              </label>

              <div>
                <button
                  type="button"
                  disabled={asrTest.status === "testing"}
                  onClick={() => void runAsrTest()}
                  className="w-full rounded-xl bg-inverse px-4 py-2.5 text-xs font-bold text-on-inverse transition-colors hover:bg-inverse/90 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {asrTest.status === "testing" ? "测试中..." : "测试 ASR 连接"}
                </button>
                <TestResultBar
                  className="mt-3"
                  result={asrTest}
                  onClose={() => {
                    asrTestSeqRef.current += 1;
                    setAsrTest({ status: "idle", message: "" });
                  }}
                />
                <TestResultBar
                  className="mt-2"
                  result={asrSave}
                  onClose={() => setAsrSave({ status: "idle", message: "" })}
                />
              </div>
            </div>
          </div>
        </WorkspaceSettingRow>
      )}
    </>
  );
}
