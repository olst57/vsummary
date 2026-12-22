import { useEffect, useRef, useState } from "react";
import { isImeComposing, WorkspaceSettingRow, WorkspaceTextInput } from "@alpha03123/vsummary-workspace-ui";
import { ChevronDown, Download, LoaderCircle, RefreshCw, RotateCcw, Trash2, X } from "lucide-react";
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

function formatAddonSize(sizeBytes, fallbackLabel = "") {
  if (typeof sizeBytes === "number" && Number.isFinite(sizeBytes) && sizeBytes > 0) {
    if (sizeBytes < 1024 * 1024) {
      return `~${Math.max(1, Math.round(sizeBytes / 1024))} KB`;
    }
    return `~${Math.round(sizeBytes / (1024 * 1024))} MB`;
  }
  return fallbackLabel || "";
}

function resolveAddonBadge(addon) {
  if (addon.taskStatus === "running") {
    const stageLabels = {
      prepare: "准备中",
      download: "下载中",
      verify: "校验中",
      extract: "解压中",
      commit: "安装中",
    };
    return { label: stageLabels[addon.taskStage] || "安装中", tone: "accent" };
  }
  if (addon.taskStatus === "cancelling") {
    return { label: "正在取消", tone: "subtle" };
  }
  if (addon.pendingDelete) {
    return { label: "待重启清理", tone: "warning" };
  }
  if (addon.installed && addon.active) {
    return { label: "已生效", tone: "success" };
  }
  if (addon.installed && !addon.active) {
    return { label: "待重启生效", tone: "accent" };
  }
  if (addon.builtin) {
    return { label: "内置已就绪", tone: "success" };
  }
  return { label: "未安装", tone: "subtle" };
}

function RuntimeAddonCard({
  addon,
  installedAddonsById,
  anyInstalling,
  mutatingId,
  confirmUninstallId,
  onRequestConfirmUninstall,
  onCancelConfirmUninstall,
  onInstall,
  onCancelInstall,
  onUninstall,
}) {
  const badge = resolveAddonBadge(addon);
  const isRunning = addon.taskStatus === "running";
  const isCancelling = addon.taskStatus === "cancelling";
  const isBusy = mutatingId === addon.id;
  const isConfirmingUninstall = confirmUninstallId === addon.id;
  const sizeLabel = formatAddonSize(addon.sizeBytes, addon.sizeLabel);

  const conflictingInstalledNames = (addon.conflicts || [])
    .map((conflictId) => installedAddonsById.get(conflictId))
    .filter(Boolean)
    .map((item) => item.name);

  const progressValue =
    typeof addon.progress === "number" && Number.isFinite(addon.progress)
      ? Math.max(0, Math.min(100, Math.round(addon.progress)))
      : null;

  return (
    <div className="flex flex-col gap-2.5 rounded-xl border border-line bg-surface p-3.5">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-xs font-bold text-strong">{addon.name}</span>
            {sizeLabel ? (
              <span className="whitespace-nowrap text-[10px] font-semibold text-subtle">
                {sizeLabel}
              </span>
            ) : null}
            {addon.recommended && !addon.installed && !addon.builtin ? (
              <span className="rounded-full bg-accent/10 px-1.5 py-0.5 text-[10px] font-bold text-accent">
                推荐
              </span>
            ) : null}
          </div>
          {addon.description ? (
            <p className="mt-0.5 text-[11px] leading-relaxed text-subtle">{addon.description}</p>
          ) : null}
          {!addon.hardwareSupported && addon.hardwareReason ? (
            <p className="mt-1 text-[11px] text-warning">{addon.hardwareReason}</p>
          ) : null}
          {addon.hardwareSupported && !addon.installed && !addon.builtin && conflictingInstalledNames.length > 0 ? (
            <p className="mt-1 text-[11px] text-subtle">
              当前已启用「{conflictingInstalledNames.join("、")}」；若点击切换，将自动替换它。
            </p>
          ) : null}
        </div>

        <div className="flex shrink-0 items-center gap-2">
          <StatusPill tone={badge.tone}>{badge.label}</StatusPill>
        </div>
      </div>

      {isRunning || isCancelling ? (
        <div className="flex flex-col gap-1.5">
          <div className="h-1.5 w-full overflow-hidden rounded-full bg-soft">
            <div
              className="h-full rounded-full bg-accent transition-all duration-300"
              style={{ width: `${progressValue ?? 12}%` }}
            />
          </div>
          <div className="flex items-center justify-between gap-2 text-[11px] text-subtle">
            <span className="truncate">{addon.detail || "正在处理..."}</span>
            {progressValue !== null ? (
              <span className="shrink-0 font-mono text-[10px] font-semibold text-strong">
                {progressValue}%
              </span>
            ) : null}
          </div>
        </div>
      ) : null}

      {addon.taskStatus === "failed" && addon.error ? (
        <p className="text-[11px] text-danger" role="alert">
          {addon.error}
        </p>
      ) : null}

      {addon.taskStatus === "cancelled" && addon.detail ? (
        <p className="text-[11px] text-subtle">{addon.detail}</p>
      ) : null}

      <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
        <span className="text-[10px] text-faint">
          {addon.installedVersion
            ? `已安装 v${addon.installedVersion}`
            : addon.version
              ? `可用版本 v${addon.version}`
              : addon.builtin
                ? "随当前安装包内置"
                : "等待远端清单发布"}
        </span>

        <div className="flex items-center gap-2">
          {isRunning ? (
            <button
              type="button"
              disabled={isBusy}
              onClick={() => onCancelInstall?.(addon.id)}
              className="inline-flex items-center gap-1 rounded-lg border border-line bg-soft px-2.5 py-1 text-[11px] font-semibold text-strong transition-colors hover:bg-softer disabled:cursor-not-allowed disabled:opacity-50"
            >
              <X size={12} aria-hidden="true" />
              取消下载
            </button>
          ) : isCancelling ? (
            <span className="inline-flex items-center gap-1 text-[11px] text-subtle">
              <LoaderCircle size={12} className="animate-spin motion-reduce:animate-none" aria-hidden="true" />
              正在取消...
            </span>
          ) : addon.installed ? (
            isConfirmingUninstall ? (
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  disabled={isBusy}
                  onClick={() => {
                    onCancelConfirmUninstall?.();
                    onUninstall?.(addon.id);
                  }}
                  className="btn-danger rounded-lg px-2.5 py-1 text-[11px] font-semibold disabled:cursor-not-allowed disabled:opacity-50"
                >
                  确认卸载
                </button>
                <button
                  type="button"
                  onClick={() => onCancelConfirmUninstall?.()}
                  className="rounded-lg bg-soft px-2 py-1 text-[11px] font-semibold text-subtle hover:bg-softer"
                >
                  取消
                </button>
              </div>
            ) : (
              <button
                type="button"
                disabled={isBusy || anyInstalling}
                onClick={() => onRequestConfirmUninstall?.(addon.id)}
                className="inline-flex items-center gap-1 rounded-lg border border-line bg-surface px-2.5 py-1 text-[11px] font-semibold text-subtle transition-colors hover:border-danger/40 hover:bg-danger-subtle hover:text-danger disabled:cursor-not-allowed disabled:opacity-50"
              >
                <Trash2 size={12} aria-hidden="true" />
                卸载
              </button>
            )
          ) : addon.builtin ? (
            <span className="text-[11px] font-medium text-subtle">已内置</span>
          ) : (
            <button
              type="button"
              disabled={isBusy || anyInstalling || !addon.hardwareSupported || !addon.downloadAvailable}
              title={
                !addon.hardwareSupported
                  ? addon.hardwareReason || "当前设备不支持"
                  : !addon.downloadAvailable
                    ? "当前扩展清单暂无可用下载地址，请稍后刷新清单"
                    : undefined
              }
              onClick={() => onInstall?.(addon.id)}
              className="inline-flex items-center gap-1 rounded-lg bg-accent px-2.5 py-1 text-[11px] font-semibold text-on-accent transition-colors hover:bg-accent/90 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {isBusy ? (
                <LoaderCircle size={12} className="animate-spin motion-reduce:animate-none" aria-hidden="true" />
              ) : (
                <Download size={12} aria-hidden="true" />
              )}
              {addon.downloadAvailable
                ? conflictingInstalledNames.length > 0
                  ? "切换安装"
                  : "一键安装"
                : "暂未发布"}
            </button>
          )}
        </div>
      </div>
    </div>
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
  onChangeSettings,
  onSaveProviderSettings,
  onDownloadFasterWhisperModel,
  onCancelFasterWhisperModelDownload,
  onDownloadRagModel,
  onCancelRagModelDownload,
  isDesktopRuntime = false,
  runtimeAddonsState = null,
  canManageRuntimeAddons = false,
  onRefreshRuntimeAddons,
  onInstallRuntimeAddon,
  onCancelRuntimeAddonInstall,
  onUninstallRuntimeAddon,
  onRestartRuntimeBackend,
  onNavigate,
  onCommitFields,
}) {
  const mountedRef = useRef(true);
  const [confirmUninstallId, setConfirmUninstallId] = useState(null);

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

  const addonsData = runtimeAddonsState?.data ?? null;
  const apiAddons = Array.isArray(addonsData?.addons) ? addonsData.addons : null;
  const anyAddonInstalling = Boolean(
    apiAddons?.some((item) => item.taskStatus === "running" || item.taskStatus === "cancelling"),
  );
  const installedAddonsById = new Map(
    (apiAddons || []).filter((item) => item.installed).map((item) => [item.id, item]),
  );
  const restartRequired = Boolean(addonsData?.restartRequired);
  const restarting = Boolean(runtimeAddonsState?.restarting);
  const isNvidiaRuntime =
    runtimeCapabilities?.platform !== "darwin" &&
    runtimeCapabilities?.accelerator === "nvidia";
  const asrGpuAddon = apiAddons?.find((item) => item.id === "asr-gpu-cu12") ?? null;
  const whisperGpuAvailable = fasterWhisperAvailable
    ? asrGpuAddon
      ? Boolean(asrGpuAddon.active) && isNvidiaRuntime
      : isNvidiaRuntime
    : false;

  return (
    <>
      <div className="flex flex-col gap-3 rounded-2xl border border-line bg-soft/30 p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="min-w-0 flex-1">
            <h4 className="text-sm font-bold text-strong">本地推理运行环境总览</h4>
            <p className="mt-0.5 text-xs text-subtle">
              {isCloudLiteRuntime
                ? "当前为云端轻量运行环境，全部核心功能均可通过云端 API 运行；也可在下方按需一键安装本地 CPU / GPU 运行时扩展。"
                : "当前已检测到本地推理运行环境，可按需管理运行时扩展或下载离线模型。"}
            </p>
          </div>
          <span className="shrink-0 whitespace-nowrap rounded-full border border-line bg-surface px-2.5 py-1 text-[11px] font-semibold text-subtle">
            {envBadge}
          </span>
        </div>

        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
          <div className="flex h-full min-w-0 flex-col rounded-xl border border-line bg-surface p-3">
            <div className="flex min-w-0 items-center justify-between gap-1.5">
              <span
                className="min-w-0 truncate text-xs font-bold text-strong"
                title="本地检索 · FastEmbed"
              >
                本地检索 · FastEmbed
              </span>
              <StatusPill tone={fastembedAvailable ? "success" : "subtle"}>
                {fastembedAvailable
                  ? gpuEmbeddingAvailable
                    ? "GPU"
                    : "CPU"
                  : "未安装"}
              </StatusPill>
            </div>
            <p className="mt-1 text-[11px] text-subtle">
              {fastembedAvailable
                ? gpuEmbeddingAvailable
                  ? "支持本地 GPU 向量化与 BGE 重排"
                  : "支持本地 CPU 向量化与 BGE 重排"
                : "可改用云端 Embedding / Rerank API 或安装下方扩展"}
            </p>
          </div>

          <div className="flex h-full min-w-0 flex-col rounded-xl border border-line bg-surface p-3">
            <div className="flex min-w-0 items-center justify-between gap-1.5">
              <span
                className="min-w-0 truncate text-xs font-bold text-strong"
                title="本地转写 · Whisper"
              >
                本地转写 · Whisper
              </span>
              <StatusPill tone={fasterWhisperAvailable ? "success" : "subtle"}>
                {fasterWhisperAvailable
                  ? whisperGpuAvailable
                    ? "GPU"
                    : "CPU"
                  : "未安装"}
              </StatusPill>
            </div>
            <p className="mt-1 text-[11px] text-subtle">
              {fasterWhisperAvailable
                ? whisperGpuAvailable
                  ? "支持本地 GPU Faster-Whisper 语音转写"
                  : "支持本地 CPU Faster-Whisper 语音转写"
                : "可改用阿里云百炼云端转写或安装下方扩展"}
            </p>
          </div>

          <div className="flex h-full min-w-0 flex-col rounded-xl border border-line bg-surface p-3">
            <div className="flex min-w-0 items-center justify-between gap-1.5">
              <span
                className="min-w-0 truncate text-xs font-bold text-strong"
                title="ONNX 运行时"
              >
                ONNX 运行时
              </span>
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
                ? "支持 Embedding 与 BGE 重排 NVIDIA CUDA 加速"
                : onnxruntimeAvailable
                  ? "当前为 CPU 运行时；N 卡可安装下方 GPU 检索扩展解锁加速"
                  : "桌面端检索推荐使用云端 API 或按需安装下方扩展"}
            </p>
          </div>
        </div>

        {/* 本地运行时扩展管理区 */}
        <div className="flex flex-col gap-2.5 rounded-xl border border-line bg-surface/70 p-3.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs font-bold text-strong">本地运行时扩展</span>
              {addonsData?.pythonAbi ? (
                <span className="rounded-md bg-soft px-1.5 py-0.5 font-mono text-[10px] text-subtle">
                  {addonsData.pythonAbi}
                </span>
              ) : null}
            </div>
            {canManageRuntimeAddons ? (
              <button
                type="button"
                disabled={Boolean(runtimeAddonsState?.loading) || anyAddonInstalling}
                onClick={() => onRefreshRuntimeAddons?.()}
                className="inline-flex items-center gap-1 rounded-lg border border-line bg-surface px-2 py-1 text-[11px] font-semibold text-subtle transition-colors hover:bg-soft hover:text-strong disabled:cursor-not-allowed disabled:opacity-50"
              >
                <RefreshCw
                  size={12}
                  className={runtimeAddonsState?.loading ? "animate-spin motion-reduce:animate-none" : ""}
                  aria-hidden="true"
                />
                刷新清单
              </button>
            ) : (
              <span className="text-[11px] text-subtle">按需下载 · 跨版本复用</span>
            )}
          </div>

          {restartRequired ? (
            <Callout tone="info">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="min-w-0 flex-1">
                  <p className="font-semibold text-strong">
                    {isDesktopRuntime
                      ? "运行环境已变更，点击「立即应用」重启后台服务（约 2–3 秒，窗口不关闭）。"
                      : "运行环境已变更，请手动重启本地后端服务以使新运行环境生效。"}
                  </p>
                  {runtimeAddonsState?.restartError ? (
                    <p className="mt-1 text-[11px] text-danger" role="alert">
                      {runtimeAddonsState.restartError}
                    </p>
                  ) : null}
                </div>
                {isDesktopRuntime ? (
                  <button
                    type="button"
                    disabled={restarting || anyAddonInstalling}
                    onClick={() => onRestartRuntimeBackend?.()}
                    className="inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-accent px-3 py-1.5 text-xs font-semibold text-on-accent shadow-sm transition-colors hover:bg-accent/90 disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    {restarting ? (
                      <LoaderCircle size={13} className="animate-spin motion-reduce:animate-none" aria-hidden="true" />
                    ) : (
                      <RotateCcw size={13} aria-hidden="true" />
                    )}
                    {restarting ? "正在重启后台..." : "立即应用"}
                  </button>
                ) : null}
              </div>
            </Callout>
          ) : null}

          {runtimeAddonsState?.actionNotice?.message ? (
            <Callout tone={runtimeAddonsState.actionNotice.tone === "danger" ? "warning" : "info"}>
              {runtimeAddonsState.actionNotice.message}
            </Callout>
          ) : null}

          {runtimeAddonsState?.error ? (
            <Callout tone="warning">{runtimeAddonsState.error}</Callout>
          ) : addonsData?.manifestError ? (
            <p className="text-[11px] text-subtle">{addonsData.manifestError}</p>
          ) : null}

          {apiAddons && apiAddons.length > 0 ? (
            <div className="flex flex-col gap-2">
              {apiAddons.map((addon) => (
                <RuntimeAddonCard
                  key={addon.id}
                  addon={addon}
                  installedAddonsById={installedAddonsById}
                  anyInstalling={anyAddonInstalling}
                  mutatingId={runtimeAddonsState?.mutatingId ?? null}
                  confirmUninstallId={confirmUninstallId}
                  onRequestConfirmUninstall={(id) => setConfirmUninstallId(id)}
                  onCancelConfirmUninstall={() => setConfirmUninstallId(null)}
                  onInstall={(id) => {
                    setConfirmUninstallId(null);
                    onInstallRuntimeAddon?.(id);
                  }}
                  onCancelInstall={(id) => onCancelRuntimeAddonInstall?.(id)}
                  onUninstall={(id) => onUninstallRuntimeAddon?.(id)}
                />
              ))}
            </div>
          ) : runtimeAddonsState?.loading ? (
            <div className="flex items-center gap-2 py-2 text-xs text-subtle">
              <LoaderCircle size={14} className="animate-spin motion-reduce:animate-none" aria-hidden="true" />
              正在读取运行时扩展状态...
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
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
          )}
        </div>
      </div>

      {isCloudLiteRuntime ? (
        <Callout tone="info">
          云端轻量包未内置本地 FastEmbed / Faster-Whisper 引擎；可直接在上方安装对应运行时扩展并重启生效，或改用云端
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
            if (isImeComposing(event)) return;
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
                安装本地运行时扩展后即可下载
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
                      if (typeof onChangeSettings === "function") {
                        onChangeSettings({
                          asrProvider: "faster_whisper",
                          asrModelQuality: modelId,
                        });
                      } else {
                        onChangeSetting("asrProvider", "faster_whisper");
                        onChangeSetting("asrModelQuality", modelId);
                      }
                      return;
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
