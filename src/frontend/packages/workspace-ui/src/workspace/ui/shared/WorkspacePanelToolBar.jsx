import { useId, useMemo, useRef, useState } from "react";
import { LayoutGroup, motion } from "framer-motion";
import { Captions, LayoutGrid, PanelBottom, PanelRight, PlaySquare, Plus, RotateCcw } from "lucide-react";

import { useElementWidth } from "../../../shared/lib/useElementWidth";
import { isSpecialSeries } from "../../model/workspaceControllerConstants";
import {
  SERIES_TOOL_TILES,
  TOOL_TILES,
  describeToolState,
  getToolState,
} from "../workspaceToolMeta";
import { MOTION_TRANSITIONS } from "./motionTokens";
import { WorkspaceOverflowMenu } from "./WorkspaceOverflowMenu";
import { WorkspaceExportMenu } from "./WorkspaceToolHeader";

const VIDEO_PRIMARY_TOOLS = ["ai-summary", "overview", "mindmap", "knowledge-cards", "courseware", "notes"];
const SERIES_PRIMARY_TOOLS = ["series-overview", "series-mindmap", "series-notes", "series-study-plan"];

/**
 * Conservative pixel width estimate for a single tab button (px) so tabs fold cleanly
 * into the `+` menu before `overflow-hidden` can ever chop text.
 */
function estimateTabWidth(label, { compact = true, hasIcon = false, hasDot = false } = {}) {
  const fontPx = compact ? 12 : 13;
  let textWidth = 0;
  for (const ch of String(label ?? "")) {
    textWidth += ch.charCodeAt(0) > 127 ? fontPx : fontPx * 0.62;
  }
  const paddingX = compact ? 12 : 20;
  const borderX = 2;
  const iconExtra = hasIcon ? 17 : 0;
  const dotExtra = hasDot ? 8 : 0;
  return Math.ceil(textWidth + paddingX + borderX + iconExtra + dotExtra) + 1;
}

export function WorkspacePanelToolBar({
  scope = "video",
  toolId,
  onSelectTool,
  tools = null,
  activeSeries = null,
  selectedVideo = null,
  mediaPreviewEnabled = true,
  previewPlaying = false,
  followOverviewPlayback = false,
  onFollowOverviewPlaybackChange = null,
  onFollowInOverview = null,
  exportActions = [],
  narrow = false,
  onSplit = null,
  onResetLayout = null,
  canResetLayout = false,
  compactSinglePane = false,
  activePane = "content",
  onSwitchPane = null,
}) {
  const toolbarId = useId();
  const tabIndicatorId = `panel-tool-tab-${toolbarId}`;
  const toolbarRef = useRef(null);
  const rightActionsRef = useRef(null);
  const tabRefs = useRef(new Map());
  const [moreMenuOpen, setMoreMenuOpen] = useState(false);
  const measuredPanelWidth = useElementWidth(toolbarRef);
  const measuredRightWidth = useElementWidth(rightActionsRef);
  const panelWidth = measuredPanelWidth ?? 640;

  const isSeriesScope = scope === "series";
  const tileRegistry = isSeriesScope ? SERIES_TOOL_TILES : TOOL_TILES;
  const primaryIds = isSeriesScope ? SERIES_PRIMARY_TOOLS : VIDEO_PRIMARY_TOOLS;
  const sourceMissing = !isSeriesScope && selectedVideo?.status === "source_missing";

  const contentVisible = !compactSinglePane || activePane === "content";
  const showOverviewFollow = contentVisible && toolId === "overview" && mediaPreviewEnabled;
  const showSummaryFollow = contentVisible && toolId === "ai-summary" && mediaPreviewEnabled && tools?.overview?.generated === true && typeof onFollowInOverview === "function";
  const hasFollowButton = showOverviewFollow || showSummaryFollow;
  const hasExportButton = contentVisible && exportActions.length > 0;

  // Compact tab padding below 760px lets all 6 primary tabs sit comfortably at 1440 (670px)
  // and 1280 (574px) without clipping; follow button expands its text label once there is room.
  const isCompactTabs = panelWidth < 760;
  const showPendingDots = panelWidth >= 620;
  const showFollowLabel = panelWidth >= (compactSinglePane ? 700 : 620);

  const estimatedRightWidth = (hasFollowButton ? (showFollowLabel ? 96 : 34) : 0)
    + (hasExportButton ? 68 : 0)
    + 28
    + ((hasFollowButton ? 1 : 0) + (hasExportButton ? 1 : 0)) * 4;
  const rightWidth = measuredRightWidth != null ? measuredRightWidth : estimatedRightWidth;
  const toolbarChromeWidth = panelWidth < 620 ? 30 : 34;
  const availableForTabs = Math.max(100, panelWidth - rightWidth - toolbarChromeWidth);

  const secondaryItems = useMemo(() => {
    const items = [];
    if (narrow && !compactSinglePane && !isSeriesScope && mediaPreviewEnabled) {
      const previewMeta = TOOL_TILES.preview;
      if (previewMeta) {
        items.push({ id: "preview", label: previewMeta.label, icon: previewMeta.icon });
      }
    }
    if (!isSeriesScope && !isSpecialSeries(activeSeries)) {
      const meta = TOOL_TILES["study-plan"];
      if (meta) {
        items.push({ id: "study-plan", label: meta.label, icon: meta.icon });
      }
    }
    const chatMeta = TOOL_TILES["ai-chat"];
    if (chatMeta) {
      items.push({ id: "ai-chat", label: chatMeta.label, icon: chatMeta.icon });
    }
    items.push({ id: "studio", label: "全部工具", icon: LayoutGrid });
    return items;
  }, [activeSeries, compactSinglePane, isSeriesScope, mediaPreviewEnabled, narrow]);

  const { visiblePrimaryIds, overflowPrimaryIds } = useMemo(() => {
    let usedWidth = compactSinglePane
      ? estimateTabWidth("视频", { compact: isCompactTabs, hasIcon: true }) + 2
      : 0;
    const fitted = [];

    for (const id of primaryIds) {
      const meta = tileRegistry[id];
      if (!meta) continue;
      const toolState = isSeriesScope ? null : getToolState(tools, id);
      const hasDot = Boolean(
        showPendingDots
        && !isSeriesScope
        && id !== "notes"
        && toolState
        && !toolState.generated
        && toolState.available !== false
        && !sourceMissing,
      );
      const itemWidth = estimateTabWidth(meta.label, { compact: isCompactTabs, hasDot }) + (fitted.length > 0 ? 2 : 0);
      if (fitted.length === 0 || usedWidth + itemWidth <= availableForTabs) {
        fitted.push(id);
        usedWidth += itemWidth;
      } else {
        break;
      }
    }

    const baseVisible = [...fitted];
    if (primaryIds.includes(toolId) && !baseVisible.includes(toolId) && baseVisible.length > 0) {
      baseVisible[baseVisible.length - 1] = toolId;
    }
    const overflow = primaryIds.filter((id) => !baseVisible.includes(id));
    return { visiblePrimaryIds: baseVisible, overflowPrimaryIds: overflow };
  }, [availableForTabs, compactSinglePane, isCompactTabs, isSeriesScope, primaryIds, showPendingDots, sourceMissing, tileRegistry, toolId, tools]);

  const tabItems = useMemo(() => {
    const list = [];
    if (compactSinglePane) {
      list.push({
        key: "player-pane",
        kind: "player",
        label: "视频",
        icon: PlaySquare,
        active: activePane === "player",
        pendingDot: false,
        title: "视频预览",
      });
    }
    for (const id of visiblePrimaryIds) {
      const meta = tileRegistry[id];
      if (!meta) continue;
      const toolState = isSeriesScope ? null : getToolState(tools, id);
      const status = isSeriesScope ? null : describeToolState(id, toolState);
      const pendingDot = Boolean(
        showPendingDots
        && !isSeriesScope
        && id !== "notes"
        && toolState
        && !toolState.generated
        && toolState.available !== false
        && !sourceMissing,
      );
      list.push({
        key: id,
        kind: "tool",
        id,
        label: meta.label,
        icon: meta.icon,
        active: (!compactSinglePane || activePane === "content") && toolId === id,
        pendingDot,
        muted: Boolean(!isSeriesScope && (sourceMissing || toolState?.available === false) && !toolState?.generated && id !== "notes"),
        title: status?.label ? `${meta.label}（${status.label}）` : meta.label,
      });
    }
    return list;
  }, [activePane, compactSinglePane, isSeriesScope, showPendingDots, sourceMissing, tileRegistry, toolId, tools, visiblePrimaryIds]);

  function activateTabItem(item) {
    if (item.kind === "player") {
      onSwitchPane?.("player");
      return;
    }
    onSelectTool?.(item.id);
    if (compactSinglePane) {
      onSwitchPane?.("content");
    }
  }

  function handleTabListKeyDown(event) {
    if (event.isComposing || event.keyCode === 229) return;
    const keys = ["ArrowLeft", "ArrowRight", "Home", "End"];
    if (!keys.includes(event.key)) return;
    const enabledKeys = tabItems
      .filter((item) => {
        const node = tabRefs.current.get(item.key);
        return node && !node.disabled;
      })
      .map((item) => item.key);
    if (!enabledKeys.length) return;

    const currentKey = tabItems.find((item) => tabRefs.current.get(item.key) === document.activeElement)?.key
      ?? tabItems.find((item) => item.active)?.key
      ?? enabledKeys[0];
    const currentIndex = Math.max(0, enabledKeys.indexOf(currentKey));
    let nextIndex = currentIndex;
    if (event.key === "ArrowRight") {
      nextIndex = (currentIndex + 1) % enabledKeys.length;
    } else if (event.key === "ArrowLeft") {
      nextIndex = (currentIndex - 1 + enabledKeys.length) % enabledKeys.length;
    } else if (event.key === "Home") {
      nextIndex = 0;
    } else if (event.key === "End") {
      nextIndex = enabledKeys.length - 1;
    }

    event.preventDefault();
    const targetNode = tabRefs.current.get(enabledKeys[nextIndex]);
    targetNode?.focus?.();
  }

  return (
    <div
      ref={toolbarRef}
      className={`flex h-[42px] shrink-0 items-center justify-between gap-2 border-b border-line bg-surface ${
        panelWidth < 620 ? "px-2.5" : "px-3"
      }`}
    >
      <LayoutGroup id={tabIndicatorId}>
        <div
          role="tablist"
          aria-label="内容工具切换"
          onKeyDown={handleTabListKeyDown}
          className="flex min-w-0 flex-1 items-center gap-0.5 overflow-hidden"
        >
          {tabItems.map((item) => {
            const Icon = item.icon;
            const active = item.active;
            return (
              <button
                key={item.key}
                ref={(node) => {
                  if (node) tabRefs.current.set(item.key, node);
                  else tabRefs.current.delete(item.key);
                }}
                type="button"
                role="tab"
                aria-selected={active}
                tabIndex={active ? 0 : -1}
                title={item.title}
                onClick={() => activateTabItem(item)}
                className={`relative inline-flex h-7 shrink-0 items-center whitespace-nowrap rounded-lg border border-transparent font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40 ${
                  isCompactTabs ? "gap-1 px-1.5 text-xs" : "gap-1.5 px-2.5 text-[13px]"
                } ${
                  active
                    ? "font-semibold text-accent"
                    : item.muted
                      ? "text-faint hover:bg-soft hover:text-subtle"
                      : "text-subtle hover:bg-soft hover:text-strong"
                }`}
              >
                {active ? (
                  <motion.span
                    layoutId={tabIndicatorId}
                    transition={MOTION_TRANSITIONS.tabIndicator}
                    className="pointer-events-none absolute inset-0 rounded-lg border border-accent/25 bg-accent/10"
                    aria-hidden="true"
                  />
                ) : null}
                <span className={`relative z-10 inline-flex items-center ${isCompactTabs ? "gap-1" : "gap-1.5"}`}>
                  {compactSinglePane && item.kind === "player" ? <Icon size={13} className="shrink-0" aria-hidden="true" /> : null}
                  <span>{item.label}</span>
                  {item.pendingDot && !active ? (
                    <span className="h-1 w-1 shrink-0 rounded-full bg-ghost" aria-hidden="true" />
                  ) : null}
                </span>
              </button>
            );
          })}
        </div>
      </LayoutGroup>

      <div ref={rightActionsRef} className="flex shrink-0 items-center gap-1">
        {showOverviewFollow ? (
          <button
            type="button"
            aria-pressed={followOverviewPlayback}
            aria-label="跟随播放"
            title={followOverviewPlayback ? "已开启跟随播放（点击关闭）" : "开启逐字稿跟随播放"}
            onClick={() => onFollowOverviewPlaybackChange?.(!followOverviewPlayback)}
            className={`inline-flex h-7 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border px-2 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40 ${
              followOverviewPlayback
                ? "border-accent/30 bg-accent/10 font-semibold text-accent"
                : "border-line bg-muted text-subtle hover:bg-soft hover:text-strong"
            }`}
          >
            <span
              className={`h-1.5 w-1.5 shrink-0 rounded-full ${followOverviewPlayback ? "bg-accent" : "bg-ghost"}`}
              aria-hidden="true"
            />
            <Captions size={13} className="shrink-0" aria-hidden="true" />
            {showFollowLabel ? <span>跟随播放</span> : null}
          </button>
        ) : null}

        {showSummaryFollow ? (
          <button
            type="button"
            aria-label="跟随逐字稿"
            title="切至逐字稿并跟随播放进度"
            onClick={() => onFollowInOverview?.()}
            className="inline-flex h-7 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-line bg-muted px-2 text-xs font-medium text-subtle transition-colors hover:border-accent/30 hover:bg-accent/10 hover:text-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40"
          >
            {previewPlaying ? (
              <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-accent" aria-hidden="true" />
            ) : null}
            <Captions size={13} className="shrink-0" aria-hidden="true" />
            {showFollowLabel ? <span>跟随逐字稿</span> : null}
          </button>
        ) : null}

        {hasExportButton ? (
          <WorkspaceExportMenu exportActions={exportActions} />
        ) : null}

        <WorkspaceOverflowMenu
          open={moreMenuOpen}
          onOpenChange={setMoreMenuOpen}
          label="更多工具与面板操作"
          placement="bottom"
          menuClassName="min-w-[180px]"
          triggerContent={<Plus size={15} aria-hidden="true" />}
          triggerClassName="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-transparent text-subtle transition-colors hover:bg-soft hover:text-strong focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40"
        >
          <div className="p-1" role="menu" aria-label="更多工具与面板操作">
            <p className="px-2.5 py-1 text-[11px] font-semibold text-faint">更多工具</p>
            {overflowPrimaryIds.map((id) => {
              const meta = tileRegistry[id];
              if (!meta) return null;
              const Icon = meta.icon;
              const active = toolId === id;
              return (
                <button
                  key={id}
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    onSelectTool?.(id);
                    if (compactSinglePane) onSwitchPane?.("content");
                    setMoreMenuOpen(false);
                  }}
                  className={`flex w-full items-center gap-2 rounded-xl px-2.5 py-2 text-left text-xs font-medium transition-colors ${
                    active ? "bg-accent/10 font-semibold text-accent" : "text-body hover:bg-soft hover:text-strong"
                  }`}
                >
                  <Icon size={14} className="shrink-0" aria-hidden="true" />
                  <span className="truncate">{meta.label}</span>
                </button>
              );
            })}
            {secondaryItems.map((item) => {
              const Icon = item.icon;
              const active = toolId === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    onSelectTool?.(item.id);
                    if (compactSinglePane) onSwitchPane?.("content");
                    setMoreMenuOpen(false);
                  }}
                  className={`flex w-full items-center gap-2 rounded-xl px-2.5 py-2 text-left text-xs font-medium transition-colors ${
                    active ? "bg-accent/10 font-semibold text-accent" : "text-body hover:bg-soft hover:text-strong"
                  }`}
                >
                  <Icon size={14} className="shrink-0" aria-hidden="true" />
                  <span className="truncate">{item.label}</span>
                </button>
              );
            })}

            {(!narrow && onSplit) || (onResetLayout && canResetLayout) ? (
              <>
                <div className="my-1 border-t border-line-soft" />
                <p className="px-2.5 py-1 text-[11px] font-semibold text-faint">面板布局</p>
                {!narrow && onSplit ? (
                  <>
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        onSplit("row");
                        setMoreMenuOpen(false);
                      }}
                      className="flex w-full items-center gap-2 rounded-xl px-2.5 py-2 text-left text-xs font-medium text-body transition-colors hover:bg-soft hover:text-strong"
                    >
                      <PanelRight size={14} className="shrink-0 text-subtle" aria-hidden="true" />
                      <span>在右侧拆分面板</span>
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        onSplit("column");
                        setMoreMenuOpen(false);
                      }}
                      className="flex w-full items-center gap-2 rounded-xl px-2.5 py-2 text-left text-xs font-medium text-body transition-colors hover:bg-soft hover:text-strong"
                    >
                      <PanelBottom size={14} className="shrink-0 text-subtle" aria-hidden="true" />
                      <span>在下方拆分面板</span>
                    </button>
                  </>
                ) : null}
                {onResetLayout && canResetLayout ? (
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      onResetLayout();
                      setMoreMenuOpen(false);
                    }}
                    className="flex w-full items-center gap-2 rounded-xl px-2.5 py-2 text-left text-xs font-medium text-body transition-colors hover:bg-soft hover:text-strong"
                  >
                    <RotateCcw size={14} className="shrink-0 text-subtle" aria-hidden="true" />
                    <span>重置双栏布局</span>
                  </button>
                ) : null}
              </>
            ) : null}
          </div>
        </WorkspaceOverflowMenu>
      </div>
    </div>
  );
}
