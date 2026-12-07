import { useEffect, useState } from "react";
import { desktopBridge as defaultDesktopBridge } from "../../desktop/desktopBridge";

/**
 * Toolbar pill showing the running build, with a status dot when an update is
 * available. Both branches share the `h-7` capsule rhythm of the neighbouring
 * health badge; colors come from semantic tokens only, with no per-component
 * dark-mode overrides, so light and dark themes stay in sync with
 * `tailwind.colors.js`.
 *
 * The badge starts in a neutral loading state. It only says "Source" when the
 * API actually reports a source installation: a failed/offline update check
 * must never mislabel a Pack install as source code.
 */
export function LocalVersionBadge({ api, onOpenUpdate, bridge = defaultDesktopBridge }) {
  const [versionStatus, setVersionStatus] = useState({ version: "", state: "loading" });

  useEffect(() => {
    let live = true;

    const resolveCheckFailure = async () => {
      // The desktop shell knows its own build even when the update endpoint is
      // unreachable (offline, or a 503 while the manifest fetch fails).
      try {
        const isDesktop = typeof bridge?.isDesktop === "function" && bridge.isDesktop();
        if (isDesktop && typeof bridge?.getRuntimeInfo === "function") {
          const info = await bridge.getRuntimeInfo();
          const version = typeof info?.version === "string" ? info.version.trim() : "";
          if (version) {
            return { version, state: "offline" };
          }
        }
      } catch {
        // Fall through to the unavailable state; the badge must stay truthful.
      }
      return { version: "", state: "unavailable" };
    };

    // Promise.resolve() also turns a synchronous throw from the API client
    // into a rejection, so the failure path is always handled.
    Promise.resolve()
      .then(() => api.loadApplicationUpdateStatus())
      .then((status) => {
        if (!live) {
          return;
        }
        const isSource = status?.installationKind === "source";
        setVersionStatus({
          version: isSource ? "Source" : (status?.currentVersion ?? ""),
          state: status?.updateAvailable ? "available" : isSource ? "source" : "current",
        });
      })
      .catch(async () => {
        const fallback = await resolveCheckFailure();
        if (live) {
          setVersionStatus(fallback);
        }
      });

    return () => {
      live = false;
    };
  }, [api, bridge]);

  const hasUpdate = versionStatus.state === "available";
  const idleTitle = versionStatus.state === "source"
    ? "当前为源码运行模式，不参与版本更新检查"
    : versionStatus.state === "offline"
      ? `无法检查更新，当前版本 ${versionStatus.version}`
      : `当前已是最新版本 ${versionStatus.version}`;

  // Loading and unavailable states have no truthful version to show; an
  // empty capsule would be worse than none.
  if (!versionStatus.version) {
    return null;
  }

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
