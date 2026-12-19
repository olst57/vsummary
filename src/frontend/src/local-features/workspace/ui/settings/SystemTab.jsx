import { WorkspaceSettingRow } from "@alpha03123/vsummary-workspace-ui";
import { Check, Download, LoaderCircle, RefreshCw } from "lucide-react";
import { WorkspaceLegacyMigrationPanel } from "../WorkspaceLegacyMigrationPanel";
import { SectionLabel } from "./settingsUi";

/** Only http(s) URLs may be used as update download links. */
export function safeHttpUrl(value) {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === "http:" || parsed.protocol === "https:" ? parsed.href : null;
  } catch {
    return null;
  }
}

export function SystemTab({
  applicationUpdate,
  restartCountdown,
  onCheckUpdate,
  onRequestUpdateConfirm,
  onSelectLegacyMigrationSource,
  onInspectLegacyMigration,
  onCreateLegacyMigrationRun,
  onStartLegacyMigrationRun,
  onLoadLegacyMigrationRun,
  onLoadLatestLegacyMigrationRun,
  onCancelLegacyMigrationRun,
}) {
  const isSource = applicationUpdate.status === "source";
  const isBusy =
    applicationUpdate.status === "checking" ||
    applicationUpdate.status === "applying" ||
    applicationUpdate.status === "completed";
  const canApplyIncremental =
    applicationUpdate.status === "available" && Boolean(applicationUpdate.data?.canApply);
  const requiresFullPackage =
    applicationUpdate.status === "available" &&
    !canApplyIncremental &&
    Boolean(applicationUpdate.data?.requiresFullPackage);
  const fullPackageUrl = safeHttpUrl(applicationUpdate.data?.fullPackageUrl);

  return (
    <>
      <SectionLabel>应用更新</SectionLabel>
      <WorkspaceSettingRow
        title="当前版本"
        description={
          applicationUpdate.status === "available"
            ? canApplyIncremental
              ? "可通过增量更新"
              : applicationUpdate.detail
            : applicationUpdate.detail
        }
      >
        <span
          className={`inline-flex rounded-lg border px-3 py-2 text-sm font-bold ${
            applicationUpdate.status === "available"
              ? "border-accent/30 bg-accent/10 text-accent dark:border-accent/40 dark:bg-accent/15"
              : applicationUpdate.status === "completed"
                ? "border-success/30 bg-success/10 text-success"
                : "border-line bg-soft text-subtle"
          }`}
        >
          {applicationUpdate.data?.currentVersion ?? "v.Source"}
          {!isSource && applicationUpdate.data?.variant
            ? ` · ${applicationUpdate.data.variant.toUpperCase()}`
            : ""}
        </span>
      </WorkspaceSettingRow>

      {!isSource ? (
        <WorkspaceSettingRow
          title="检查更新"
          description={
            applicationUpdate.data?.latestVersion
              ? `最新版本：${applicationUpdate.data.latestVersion}`
              : "检查最新发布版本。"
          }
        >
          <button
            type="button"
            onClick={() => void onCheckUpdate()}
            disabled={isBusy}
            className="inline-flex items-center gap-2 rounded-lg border border-line-strong bg-surface px-4 py-2.5 text-sm font-bold text-body transition-colors hover:border-accent/50 hover:text-accent disabled:cursor-not-allowed disabled:opacity-50"
          >
            {applicationUpdate.status === "checking" ? (
              <LoaderCircle size={16} className="animate-spin motion-reduce:animate-none" aria-hidden="true" />
            ) : (
              <RefreshCw size={16} aria-hidden="true" />
            )}
            检查更新
          </button>
        </WorkspaceSettingRow>
      ) : null}

      {canApplyIncremental ? (
        <WorkspaceSettingRow
          title={`发现 ${applicationUpdate.data.latestVersion}`}
          description="可通过增量更新完成，无需重新下载完整安装包。"
        >
          <div className="flex flex-wrap items-center gap-3">
            <button
              type="button"
              onClick={onRequestUpdateConfirm}
              className="inline-flex items-center gap-2 rounded-lg bg-accent px-4 py-2.5 text-sm font-bold text-on-accent transition-colors hover:bg-accent/90"
            >
              <Download size={16} aria-hidden="true" />
              更新
            </button>
            {fullPackageUrl ? (
              <a
                href={fullPackageUrl}
                target="_blank"
                rel="noreferrer"
                className="text-xs font-semibold text-subtle underline decoration-line underline-offset-4 transition-colors hover:text-strong"
              >
                或下载完整安装包
              </a>
            ) : null}
          </div>
        </WorkspaceSettingRow>
      ) : null}

      {requiresFullPackage ? (
        <WorkspaceSettingRow title="需要完整安装包" description={applicationUpdate.detail}>
          {fullPackageUrl ? (
            <a
              href={fullPackageUrl}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-2 rounded-lg bg-accent px-4 py-2.5 text-sm font-bold text-on-accent transition-colors hover:bg-accent/90"
            >
              <Download size={16} aria-hidden="true" />
              下载完整包
            </a>
          ) : null}
        </WorkspaceSettingRow>
      ) : null}

      {applicationUpdate.status === "applying" ? (
        <WorkspaceSettingRow
          title="正在准备更新"
          description="正在下载并校验更新文件，完成后会自动开始重启倒计时。"
        >
          <span className="inline-flex items-center gap-2 rounded-lg border border-accent/30 bg-accent/10 px-4 py-2.5 text-sm font-bold text-accent dark:border-accent/40 dark:bg-accent/15">
            <LoaderCircle size={16} className="animate-spin motion-reduce:animate-none" aria-hidden="true" />
            正在准备
          </span>
        </WorkspaceSettingRow>
      ) : null}

      {applicationUpdate.status === "completed" ? (
        <WorkspaceSettingRow
          title="更新准备完成"
          description={
            restartCountdown != null && restartCountdown > 0
              ? `${restartCountdown}s 后自动重启应用。`
              : "正在重启应用..."
          }
        >
          <span className="inline-flex items-center gap-2 rounded-lg border border-success/30 bg-success/10 px-4 py-2.5 text-sm font-bold text-success">
            <Check size={16} aria-hidden="true" />
            已安排重启
          </span>
        </WorkspaceSettingRow>
      ) : null}

      <WorkspaceLegacyMigrationPanel
        onSelectSource={onSelectLegacyMigrationSource}
        onInspect={onInspectLegacyMigration}
        onCreateRun={onCreateLegacyMigrationRun}
        onStartRun={onStartLegacyMigrationRun}
        onLoadRun={onLoadLegacyMigrationRun}
        onLoadLatestRun={onLoadLatestLegacyMigrationRun}
        onCancelRun={onCancelLegacyMigrationRun}
      />
    </>
  );
}
