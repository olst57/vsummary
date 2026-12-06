import { useEffect, useState } from "react";

/**
 * Toolbar pill showing the running build, with a status dot when an update is
 * available. Both branches share the `h-7` capsule rhythm of the neighbouring
 * health badge; colors come from semantic tokens only, with no per-component
 * dark-mode overrides, so light and dark themes stay in sync with
 * `tailwind.colors.js`.
 */
export function LocalVersionBadge({ api, onOpenUpdate }) {
  const [versionStatus, setVersionStatus] = useState({ version: "Source", state: "source" });

  useEffect(() => {
    let live = true;
    api.loadApplicationUpdateStatus().then((status) => {
      if (!live) {
        return;
      }
      setVersionStatus({
        version: status.installationKind === "source" ? "Source" : status.currentVersion,
        state: status.updateAvailable ? "available" : status.installationKind === "source" ? "source" : "current",
      });
    });
    return () => {
      live = false;
    };
  }, [api]);

  const hasUpdate = versionStatus.state === "available";
  const idleTitle = versionStatus.state === "source"
    ? "当前为源码运行模式，不参与版本更新检查"
    : `当前已是最新版本 ${versionStatus.version}`;

  return (
    <div className="relative flex items-center gap-1">
      {hasUpdate ? (
        <button
          type="button"
          onClick={onOpenUpdate}
          title="发现新版本，打开更新页面"
          aria-label={`发现新版本，当前 ${versionStatus.version}，打开更新页面`}
          className="inline-flex h-7 items-center gap-1.5 rounded-full border border-accent/30 bg-accent/10 px-2.5 text-[11px] font-semibold uppercase tracking-[0.12em] text-accent transition-colors hover:bg-accent/15 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40"
        >
          <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-accent" aria-hidden="true" />
          {versionStatus.version}
        </button>
      ) : (
        <span
          title={idleTitle}
          className="inline-flex h-7 items-center rounded-full border border-line/80 bg-muted px-2.5 text-[11px] font-semibold uppercase tracking-[0.12em] text-subtle"
        >
          {versionStatus.version}
        </span>
      )}
    </div>
  );
}
