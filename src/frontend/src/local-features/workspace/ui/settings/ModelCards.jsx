import { Download } from "lucide-react";
import { MODEL_DOWNLOAD_FAILED_MESSAGE } from "../../model/modelDownloadMessages";

function ProgressBar({ progress, tone = "bg-accent", label = "模型下载进度" }) {
  const value = typeof progress === "number" ? Math.round(progress) : 0;
  return (
    <div
      role="progressbar"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={value}
      aria-label={`${label}：${value}%`}
      className="mt-3 h-1.5 w-full overflow-hidden rounded-full bg-softer/70"
    >
      <div
        className={`h-full transition-[width] duration-200 ease-out ${tone}`}
        style={{ width: `${typeof progress === "number" ? progress : 8}%` }}
      />
    </div>
  );
}

export function WhisperModelCard({
  model,
  ui,
  confirmDownloadModelId,
  onRequestConfirm,
  onClearConfirm,
  modelDownloadsById = {},
  downloadingModelId = null,
  modelDownloadStatus = null,
  modelDownloadProgress = null,
  modelDownloadErrorModelId = null,
  modelDownloadError = null,
  disabledReason = "",
  onUseModel,
  onDownloadModel,
  onCancelDownload,
}) {
  const isCurrent =
    ui.asrProvider !== "aliyun_bailian" && ui.asrModelQuality === model.id;
  const needsConfirm = confirmDownloadModelId === model.id;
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
  const downloadFailed =
    !isDownloading &&
    !isCancelling &&
    (perModel?.status === "failed" ||
      model.status === "failed" ||
      (modelDownloadErrorModelId === model.id && Boolean(modelDownloadError)));
  const isReady = model.downloaded === true;
  const disabled = Boolean(disabledReason) && !isReady && !isDownloading && !isCancelling;
  const statusText = isReady
    ? "已下载到本地"
    : isCancelling
      ? "正在取消下载..."
      : downloadFailed
        ? "下载失败"
        : isCurrent
          ? "当前默认模型，需先下载"
          : "尚未下载";

  return (
    <div
      className={`rounded-2xl border p-4 transition-colors ${
        downloadFailed
          ? "border-danger-border bg-danger-subtle/70"
          : isCurrent
            ? "border-accent/30 bg-info-subtle dark:bg-info-subtle"
            : "border-line"
      }`}
    >
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <strong className="min-w-0 break-words text-sm font-bold text-strong">
              {model.label}
            </strong>
            {model.recommended ? (
              <span className="rounded-full bg-accent/10 px-2 py-0.5 text-[11px] font-bold text-accent">
                推荐
              </span>
            ) : null}
          </div>
          <p className="mt-1 text-xs text-subtle">
            {isDownloading
              ? `正在下载... ${typeof progress === "number" ? `${Math.round(progress)}%` : ""}`.trim()
              : isCancelling
                ? "正在取消下载..."
                : statusText}
          </p>
          {isDownloading || isCancelling ? (
            <ProgressBar
              progress={progress}
              label={model.label}
              tone={isCancelling ? "bg-warning" : "bg-accent"}
            />
          ) : null}
          {downloadFailed ? (
            <p className="mt-3 rounded-xl border border-danger-border bg-surface/70 px-3 py-2 text-xs font-semibold text-danger dark:bg-danger-subtle">
              {MODEL_DOWNLOAD_FAILED_MESSAGE}
            </p>
          ) : null}
        </div>

        {isCancelling ? (
          <button
            type="button"
            disabled
            className="rounded-xl border border-line bg-surface px-3 py-2 text-xs font-bold text-faint disabled:cursor-wait disabled:opacity-70"
          >
            取消中
          </button>
        ) : isDownloading ? (
          <button
            type="button"
            onClick={() => onCancelDownload?.(model.id)}
            className="rounded-xl border border-danger-border bg-danger-subtle px-3 py-2 text-xs font-bold text-danger transition-colors hover:bg-danger/15"
          >
            取消下载
          </button>
        ) : isCurrent && isReady ? (
          <button
            type="button"
            disabled
            className="rounded-xl border border-line bg-surface px-3 py-2 text-xs font-bold text-subtle"
          >
            使用中
          </button>
        ) : isReady ? (
          <button
            type="button"
            onClick={() => {
              onClearConfirm?.();
              onUseModel?.(model.id);
            }}
            className="rounded-xl bg-accent px-3 py-2 text-xs font-bold text-on-accent transition-colors hover:bg-accent/90"
          >
            使用
          </button>
        ) : (
          <button
            type="button"
            disabled={disabled}
            title={disabled ? disabledReason : undefined}
            onClick={() => {
              if (downloadFailed || needsConfirm) {
                onClearConfirm?.();
                onDownloadModel?.(model.id);
                return;
              }
              onRequestConfirm?.(model.id);
            }}
            className={`inline-flex items-center gap-2 rounded-xl px-3 py-2 text-xs font-bold transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${
              needsConfirm
                ? "border border-warning-border text-warning hover:bg-warning/15"
                : "bg-inverse text-on-inverse hover:bg-inverse/90"
            }`}
          >
            <Download size={14} aria-hidden="true" />
            {disabled
              ? "需本地运行时"
              : downloadFailed
                ? "重试下载"
                : needsConfirm
                  ? "确认下载?"
                  : isCurrent
                    ? "下载并使用"
                    : "下载"}
          </button>
        )}
      </div>
    </div>
  );
}

export function RagModelCard({
  model,
  fastembedAvailable,
  downloadingRagModelKey = null,
  onDownloadRagModel,
  onCancelRagModelDownload,
}) {
  const isCancelling = model.status === "cancelling";
  const isDownloading =
    !isCancelling && (model.status === "running" || downloadingRagModelKey === model.key);
  const downloadFailed = model.status === "failed" && Boolean(model.error);
  const disabledReason = fastembedAvailable
    ? ""
    : "当前未安装本地 FastEmbed 运行时，请改用云端 Embedding API";
  const disabled = Boolean(disabledReason) && !model.downloaded && !isDownloading && !isCancelling;
  const statusText = model.downloaded
    ? "已下载到本地"
    : isCancelling
      ? "正在取消下载..."
      : isDownloading
        ? `正在下载 RAG 模型... ${
            typeof model.progress === "number" ? `${Math.round(model.progress)}%` : ""
          }`.trim()
        : downloadFailed
          ? "下载失败"
          : "尚未下载";

  return (
    <div
      className={`rounded-2xl border p-4 transition-colors ${
        downloadFailed
          ? "border-danger-border bg-danger-subtle/70"
          : model.downloaded
            ? "border-accent/30 bg-info-subtle dark:bg-info-subtle"
            : "border-line"
      }`}
    >
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div className="min-w-0">
          <strong className="break-words text-sm font-bold text-strong">{model.label}</strong>
          <p className="mt-1 text-xs text-subtle">{statusText}</p>
          {isDownloading || isCancelling ? (
            <ProgressBar
              progress={model.progress}
              label={model.label}
              tone={isCancelling ? "bg-warning" : "bg-accent"}
            />
          ) : null}
          {downloadFailed ? (
            <p className="mt-3 rounded-xl border border-danger-border bg-surface/70 px-3 py-2 text-xs font-semibold text-danger dark:bg-danger-subtle">
              {MODEL_DOWNLOAD_FAILED_MESSAGE}
            </p>
          ) : null}
        </div>

        {isCancelling ? (
          <button
            type="button"
            disabled
            className="rounded-xl border border-line bg-surface px-3 py-2 text-xs font-bold text-faint disabled:cursor-wait disabled:opacity-70"
          >
            取消中
          </button>
        ) : isDownloading ? (
          <button
            type="button"
            onClick={() => onCancelRagModelDownload?.(model.key)}
            className="rounded-xl border border-danger-border bg-danger-subtle px-3 py-2 text-xs font-bold text-danger transition-colors hover:bg-danger/15"
          >
            取消下载
          </button>
        ) : model.downloaded ? (
          <button
            type="button"
            disabled
            className="rounded-xl border border-line bg-surface px-3 py-2 text-xs font-bold text-subtle"
          >
            使用中
          </button>
        ) : (
          <button
            type="button"
            disabled={disabled}
            title={disabled ? disabledReason : undefined}
            onClick={() => onDownloadRagModel?.(model.key)}
            className="inline-flex items-center gap-2 rounded-xl bg-inverse px-3 py-2 text-xs font-bold text-on-inverse transition-colors hover:bg-inverse/90 disabled:cursor-not-allowed disabled:opacity-50"
          >
            <Download size={14} aria-hidden="true" />
            {disabled ? "需本地运行时" : downloadFailed ? "重试下载" : "下载"}
          </button>
        )}
      </div>
    </div>
  );
}
