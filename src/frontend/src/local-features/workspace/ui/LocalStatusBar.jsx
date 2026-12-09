import { LocalHealthBadge } from "./LocalHealthBadge";

/**
 * Compact 26px desktop status bar injected by localHost (`>= md` only).
 * Hosts LocalHealthBadge to avoid duplicating health pills in the top toolbar.
 */
export function LocalStatusBar({ controller }) {
  const activeSeries = controller.activeSeries;
  const videos = activeSeries?.videos ?? [];
  const processedCount = videos.filter((video) => video.processed).length;
  const seriesCount = controller.state.library?.series?.length ?? 0;

  return (
    <div
      data-testid="local-status-bar"
      className="flex h-[26px] items-center justify-between gap-3 border-t border-line bg-muted/60 px-3 text-[11px] text-subtle"
    >
      <div className="flex min-w-0 items-center gap-2.5">
        <span className="truncate font-medium">
          {activeSeries
            ? `${activeSeries.title} · ${videos.length} 个视频 · 已生成 ${processedCount}`
            : `知识库 · ${seriesCount} 个系列`}
        </span>
        <LocalHealthBadge
          compact
          state={controller.state}
          onOpenSetup={() => controller.onOpenSettingsPanel("setup")}
        />
      </div>
    </div>
  );
}
