import { useEffect, useRef, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import {
  BookOpenText,
  Check,
  ChevronDown,
  Columns2,
  LayoutGrid,
  LayoutPanelLeft,
  MessageSquare,
  MonitorPlay,
  PanelBottom,
  PanelRight,
  RotateCcw,
  Square,
  SquareTerminal,
  Settings2,
  PanelLeftClose,
  PanelLeftOpen,
  BarChart3,
} from "lucide-react";

import { isImeComposing } from "../../shared/lib/isImeComposing";
import { MOTION_TRANSITIONS } from "./shared/motionTokens";
import { WorkspaceOverflowMenu } from "./shared/WorkspaceOverflowMenu";

const CONTENT_DUAL_PAIRS = [
  { id: "summary-overview", label: "概括 + 逐字稿", tools: ["ai-summary", "overview"] },
  { id: "summary-notes", label: "概括 + 笔记", tools: ["ai-summary", "notes"] },
  { id: "overview-notes", label: "逐字稿 + 笔记", tools: ["overview", "notes"] },
  { id: "mindmap-notes", label: "导图 + 笔记", tools: ["mindmap", "notes"] },
];

function LayoutPresetThumbnail({ preset, active }) {
  const frameClass = active
    ? "border-accent/40 bg-accent/5"
    : "border-line bg-muted/70";
  const contentBlockClass = active ? "bg-accent/15 border-accent/30" : "bg-surface border-line";

  if (preset === "content-dual") {
    return (
      <span className={`flex h-7 w-11 shrink-0 gap-1 rounded-md border p-1 ${frameClass}`} aria-hidden="true">
        <span className={`flex-1 rounded-[3px] border ${contentBlockClass}`} />
        <span className={`flex-1 rounded-[3px] border ${contentBlockClass}`} />
      </span>
    );
  }
  return (
    <span className={`flex h-7 w-11 shrink-0 rounded-md border p-1 ${frameClass}`} aria-hidden="true">
      <span className={`flex-1 rounded-[3px] border ${contentBlockClass}`} />
    </span>
  );
}

function handleLayoutMenuKeyDown(event) {
  if (isImeComposing(event)) {
    return;
  }
  const keys = ["ArrowDown", "ArrowUp", "Home", "End"];
  if (!keys.includes(event.key)) {
    return;
  }
  const items = Array.from(
    event.currentTarget.querySelectorAll('[role="menuitem"]:not(:disabled)'),
  );
  if (!items.length) {
    return;
  }
  event.preventDefault();
  const currentIndex = items.indexOf(document.activeElement);
  let nextIndex = 0;
  if (event.key === "ArrowDown") {
    nextIndex = currentIndex >= 0 ? (currentIndex + 1) % items.length : 0;
  } else if (event.key === "ArrowUp") {
    nextIndex = currentIndex >= 0 ? (currentIndex - 1 + items.length) % items.length : items.length - 1;
  } else if (event.key === "Home") {
    nextIndex = 0;
  } else if (event.key === "End") {
    nextIndex = items.length - 1;
  }
  items[nextIndex]?.focus?.();
}



export function WorkspaceToolbar({
  activeSeries,
  activeVideo = null,
  showScopeSummary = false,
  onEnterLibraryHome,
  settingsOpen,
  onToggleSettingsPanel,
  isSidebarOpen,
  onToggleSidebar,
  onToggleChatDrawer,
  chatDrawerOpen = false,
  onOpenCommandPalette = null,
  onOpenUsagePage,
  anyModalOpen = false,
  playerVisible = true,
  onTogglePlayer = null,
  activeLayoutPreset = "custom",
  activeContentDualTools = null,
  onSelectLayoutPreset = null,
  focusedPanelLabel = "",
  onSplitPanel = null,
  onResetLayout = null,
  canResetLayout = false,
  toolbarExtras,
  toolbarTrailing,
  toolbarButtons,
  brand,
}) {
  const [layoutMenuOpen, setLayoutMenuOpen] = useState(false);
  const layoutSplitAnchorRef = useRef(null);
  const hasLayoutActions = Boolean(onSelectLayoutPreset || onSplitPanel || onResetLayout);
  const nextQuickLayoutPreset = activeLayoutPreset === "content-dual" ? "focus-single" : "content-dual";
  const QuickLayoutIcon = activeLayoutPreset === "content-dual"
    ? Columns2
    : (activeLayoutPreset === "focus-single" ? Square : LayoutGrid);
  const quickLayoutTooltip = activeLayoutPreset === "content-dual"
    ? "当前：双栏 · 点击切换为单栏"
    : (activeLayoutPreset === "focus-single"
      ? "当前：单栏 · 点击切换为双栏"
      : "当前：自定义布局 · 点击切换为双栏");
  useEffect(() => {
    if (!hasLayoutActions) {
      setLayoutMenuOpen(false);
    }
  }, [hasLayoutActions]);
  useEffect(() => {
    if (anyModalOpen) {
      setLayoutMenuOpen(false);
    }
  }, [anyModalOpen]);
  const seriesVideos = activeSeries?.videos ?? [];
  const activeVideoIndex = activeVideo ? seriesVideos.findIndex((item) => item.id === activeVideo.id) : -1;
  const scopeTitle = activeVideo ? activeVideo.title : "整个系列";
  const scopeProgress = activeVideo
    ? (seriesVideos.length > 1 && activeVideoIndex >= 0 ? `${activeVideoIndex + 1} / ${seriesVideos.length}` : "")
    : (seriesVideos.length > 0 ? `${seriesVideos.length} 个视频` : "");
  const scopeFullTitle = scopeProgress ? `${scopeTitle} · ${scopeProgress}` : scopeTitle;
  const renderScopeSummary = Boolean(showScopeSummary && activeSeries);

  return (
    <header className="workspace-toolbar-surface flex justify-between items-center gap-2 px-3 py-2 border-b border-line/80 sticky top-0 z-20 shrink-0 md:h-12 md:gap-4 md:px-6 md:py-0">
      <div className="flex min-w-0 flex-1 items-center gap-2 md:gap-3">
        {/* Sidebar Toggle: only inside a series; the home page has no sidebar. */}
        {onToggleSidebar ? (
          <button
            type="button"
            onClick={onToggleSidebar}
            className={`flex shrink-0 items-center justify-center w-9 h-9 rounded-xl transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40 focus-visible:ring-offset-2 focus-visible:ring-offset-surface md:mr-2 ${isSidebarOpen ? "bg-softer text-strong ring-1 ring-line-strong" : "text-subtle hover:bg-soft hover:text-strong"}`}
            aria-label={isSidebarOpen ? "收起视频列表" : "展开视频列表"}
          >
            {isSidebarOpen ? <PanelLeftClose size={20} aria-hidden="true" /> : <PanelLeftOpen size={20} aria-hidden="true" />}
          </button>
        ) : null}

        {brand && activeSeries && onEnterLibraryHome ? (
          <button type="button" onClick={onEnterLibraryHome} aria-label="回到首页" className="shrink-0 rounded-xl transition-opacity hover:opacity-75">{brand}</button>
        ) : brand ?? <div className={`flex min-w-0 items-center gap-3 md:gap-4 ${renderScopeSummary ? "shrink-0 max-w-[11rem] sm:max-w-[14rem]" : ""}`}>
          <div className="flex shrink-0 items-center justify-center w-8 h-8 rounded-xl bg-surface text-strong shadow-sm border border-line">
            <BookOpenText size={17} strokeWidth={2.1} aria-hidden="true" />
          </div>
          <div className="min-w-0">
            {/* 侧栏展开时它的头部就在左边显示当前系列名，这里再复述一次会让
                "同一句话"在一屏里出现两次。所以工具栏只在侧栏收起、上下文
                丢失时兜底显示系列名，其余时候显示应用身份。 */}
            <h1 className="block truncate text-lg font-bold leading-tight text-strong">
              {isSidebarOpen || !activeSeries ? "知识工作台" : activeSeries.title}
            </h1>
          </div>
        </div>}

        <AnimatePresence initial={false}>
          {renderScopeSummary ? (
            <motion.div
              key="toolbar-scope-summary"
              data-testid="toolbar-scope-summary"
              title={scopeFullTitle}
              initial={{ opacity: 0, x: -6 }}
              animate={{ opacity: 1, x: 0, transition: MOTION_TRANSITIONS.toolbarItem }}
              exit={{ opacity: 0, x: -6, transition: MOTION_TRANSITIONS.popoverExit }}
              className="hidden min-w-0 flex-1 items-center gap-1.5 border-l border-line/80 pl-3 text-sm leading-tight sm:flex"
            >
              <motion.span
                key={scopeFullTitle}
                initial={{ opacity: 0.4, y: 2 }}
                animate={{ opacity: 1, y: 0 }}
                transition={MOTION_TRANSITIONS.contentEnter}
                className="flex min-w-0 items-center gap-1.5"
              >
                <span className="min-w-0 truncate font-semibold text-strong">{scopeTitle}</span>
                {scopeProgress ? (
                  <span className="shrink-0 whitespace-nowrap font-normal text-faint tabular-nums">· {scopeProgress}</span>
                ) : null}
              </motion.span>
            </motion.div>
          ) : null}
        </AnimatePresence>
      </div>

      <div className="flex shrink-0 items-center gap-1 md:gap-2">
        {onTogglePlayer ? (
          <button
            type="button"
            onClick={onTogglePlayer}
            aria-pressed={playerVisible}
            aria-label="显示播放器"
            title={playerVisible ? "隐藏播放器 (P)" : "显示播放器 (P)"}
            className={`inline-flex h-[22px] w-[22px] shrink-0 items-center justify-center rounded-full border transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/30 sm:h-7 sm:w-7 ${
              playerVisible
                ? "border-accent/30 bg-accent/10 text-accent hover:bg-accent/15"
                : "border-line/80 bg-muted text-subtle hover:border-accent/40 hover:text-strong"
            }`}
          >
            <MonitorPlay size={13} className="shrink-0" aria-hidden="true" />
          </button>
        ) : null}
        {hasLayoutActions ? (() => {
          const layoutMenuContent = (
            <div className="p-1" role="menu" aria-label="面板布局" onKeyDown={handleLayoutMenuKeyDown}>
              {onSelectLayoutPreset ? (
                <>
                  <p className="px-2.5 py-1 text-[11px] font-semibold text-faint">快捷布局</p>
                  <div className="space-y-1 px-1 pb-1">
                    {[
                      {
                        id: "focus-single",
                        title: "单栏",
                        description: "内容单栏专注阅读",
                      },
                      {
                        id: "content-dual",
                        title: "双栏",
                        description: "双内容并排对照阅读",
                      },
                    ].map((preset) => {
                      const active = activeLayoutPreset === preset.id;
                      return (
                        <div key={preset.id}>
                          <button
                            type="button"
                            role="menuitem"
                            onClick={() => {
                              onSelectLayoutPreset(preset.id);
                              setLayoutMenuOpen(false);
                            }}
                            className={`flex w-full items-center gap-2.5 rounded-xl border px-2 py-2 text-left transition-colors ${
                              active
                                ? "border-accent/30 bg-accent/10 text-strong"
                                : "border-transparent text-body hover:bg-soft hover:text-strong"
                            }`}
                          >
                            <LayoutPresetThumbnail preset={preset.id} active={active} />
                            <span className="min-w-0 flex-1">
                              <span className="flex items-center gap-1.5 text-xs font-semibold">
                                <span className="truncate">{preset.title}</span>
                              </span>
                              <span className="mt-0.5 block truncate text-[11px] text-faint">
                                {preset.description}
                              </span>
                            </span>
                            {active ? (
                              <Check size={14} className="shrink-0 text-accent" aria-hidden="true" />
                            ) : null}
                          </button>
                          {preset.id === "content-dual" ? (
                            <div className="mt-1 flex flex-wrap gap-1 px-1.5 pb-0.5">
                              {CONTENT_DUAL_PAIRS.map((pair) => {
                                const pairActive = activeLayoutPreset === "content-dual"
                                  && Array.isArray(activeContentDualTools)
                                  && activeContentDualTools[0] === pair.tools[0]
                                  && activeContentDualTools[1] === pair.tools[1];
                                return (
                                  <button
                                    key={pair.id}
                                    type="button"
                                    role="menuitem"
                                    onClick={() => {
                                      onSelectLayoutPreset("content-dual", { tools: pair.tools });
                                      setLayoutMenuOpen(false);
                                    }}
                                    className={`rounded-full border px-2 py-0.5 text-[11px] font-medium transition-colors ${
                                      pairActive
                                        ? "border-accent/35 bg-accent/10 text-accent"
                                        : "border-line/80 bg-muted text-subtle hover:border-accent/35 hover:text-strong"
                                    }`}
                                  >
                                    {pair.label}
                                  </button>
                                );
                              })}
                            </div>
                          ) : null}
                        </div>
                      );
                    })}
                  </div>
                </>
              ) : null}

              {onSplitPanel ? (
                <>
                  {onSelectLayoutPreset ? <div className="my-1 border-t border-line-soft" /> : null}
                  <div className="flex items-center justify-between gap-2 px-2.5 py-1">
                    <p className="text-[11px] font-semibold text-faint">
                      {onSelectLayoutPreset ? "手动拆分" : "面板布局"}
                    </p>
                    {focusedPanelLabel ? (
                      <span className="truncate text-[10px] text-faint">作用于：{focusedPanelLabel}</span>
                    ) : null}
                  </div>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      onSplitPanel("row");
                      setLayoutMenuOpen(false);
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
                      onSplitPanel("column");
                      setLayoutMenuOpen(false);
                    }}
                    className="flex w-full items-center gap-2 rounded-xl px-2.5 py-2 text-left text-xs font-medium text-body transition-colors hover:bg-soft hover:text-strong"
                  >
                    <PanelBottom size={14} className="shrink-0 text-subtle" aria-hidden="true" />
                    <span>在下方拆分面板</span>
                  </button>
                </>
              ) : null}

              {onResetLayout ? (
                <>
                  {(onSelectLayoutPreset || onSplitPanel) ? <div className="my-1 border-t border-line-soft" /> : null}
                  <button
                    type="button"
                    role="menuitem"
                    disabled={!canResetLayout}
                    onClick={() => {
                      if (!canResetLayout) return;
                      onResetLayout();
                      setLayoutMenuOpen(false);
                    }}
                    className={`flex w-full items-center justify-between gap-2 rounded-xl px-2.5 py-2 text-left text-xs font-medium transition-colors ${
                      canResetLayout
                        ? "text-body hover:bg-soft hover:text-strong"
                        : "cursor-not-allowed text-faint opacity-60"
                    }`}
                  >
                    <span className="inline-flex items-center gap-2">
                      <RotateCcw size={14} className="shrink-0 text-subtle" aria-hidden="true" />
                      <span>重置双栏布局</span>
                    </span>
                    {!canResetLayout ? (
                      <span className="text-[10px] text-faint">当前为默认</span>
                    ) : null}
                  </button>
                </>
              ) : null}

              {onSelectLayoutPreset ? (
                <p className="mt-1 border-t border-line-soft px-2.5 pt-1.5 pb-1 text-[10px] text-faint">
                  P 开关播放器 · 拖分隔条调比例
                </p>
              ) : null}
            </div>
          );

          if (onSelectLayoutPreset) {
            return (
              <div
                ref={layoutSplitAnchorRef}
                data-testid="toolbar-layout-split"
                className={`inline-flex h-[22px] shrink-0 items-center overflow-hidden rounded-full border transition-colors sm:h-7 ${
                  layoutMenuOpen
                    ? "border-accent/30 bg-accent/10 text-accent"
                    : "border-line/80 bg-muted text-subtle hover:border-accent/40"
                }`}
              >
                <button
                  type="button"
                  onClick={() => {
                    setLayoutMenuOpen(false);
                    onSelectLayoutPreset(nextQuickLayoutPreset);
                  }}
                  aria-label="快速切换布局"
                  title={quickLayoutTooltip}
                  data-layout-preset={activeLayoutPreset}
                  className={`inline-flex h-full items-center justify-center pl-2 pr-1.5 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent/30 sm:pl-2.5 sm:pr-2 ${
                    layoutMenuOpen
                      ? "text-accent hover:bg-accent/15"
                      : "text-subtle hover:bg-soft/70 hover:text-strong"
                  }`}
                >
                  <QuickLayoutIcon size={13} className="shrink-0" aria-hidden="true" />
                </button>
                <span
                  aria-hidden="true"
                  className={`h-3.5 w-px shrink-0 ${layoutMenuOpen ? "bg-accent/25" : "bg-line/90"}`}
                />
                <WorkspaceOverflowMenu
                  open={layoutMenuOpen}
                  onOpenChange={setLayoutMenuOpen}
                  anchorRef={layoutSplitAnchorRef}
                  label="面板布局"
                  placement="bottom"
                  menuClassName="w-[272px]"
                  triggerContent={(
                    <ChevronDown
                      size={12}
                      className={`shrink-0 transition-transform duration-150 ${layoutMenuOpen ? "rotate-180" : ""}`}
                      aria-hidden="true"
                    />
                  )}
                  triggerClassName={`inline-flex h-full items-center justify-center pl-1 pr-1.5 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent/30 sm:pl-1.5 sm:pr-2 ${
                    layoutMenuOpen
                      ? "text-accent hover:bg-accent/15"
                      : "text-subtle hover:bg-soft/70 hover:text-strong"
                  }`}
                >
                  {layoutMenuContent}
                </WorkspaceOverflowMenu>
              </div>
            );
          }

          return (
            <WorkspaceOverflowMenu
              open={layoutMenuOpen}
              onOpenChange={setLayoutMenuOpen}
              label="面板布局"
              placement="bottom"
              menuClassName="min-w-[180px]"
              triggerContent={(
                <>
                  <LayoutPanelLeft size={13} className="shrink-0" aria-hidden="true" />
                  <ChevronDown
                    size={12}
                    className={`shrink-0 transition-transform duration-150 ${layoutMenuOpen ? "rotate-180" : ""}`}
                    aria-hidden="true"
                  />
                </>
              )}
              triggerClassName={`inline-flex h-[22px] shrink-0 items-center gap-1 whitespace-nowrap rounded-full border px-2 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/30 sm:h-7 sm:px-2 ${
                layoutMenuOpen
                  ? "border-accent/30 bg-accent/10 text-accent"
                  : "border-line/80 bg-muted text-subtle hover:border-accent/40 hover:text-strong"
              }`}
            >
              {layoutMenuContent}
            </WorkspaceOverflowMenu>
          );
        })() : null}
        {toolbarExtras}
        {onOpenCommandPalette ? (
          <button
            type="button"
            onClick={onOpenCommandPalette}
            title="命令面板 (Ctrl+K)"
            aria-label="打开命令面板"
            className="hidden h-8 w-8 items-center justify-center rounded-full text-subtle transition-colors hover:bg-soft hover:text-strong focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40 focus-visible:ring-offset-2 focus-visible:ring-offset-surface sm:inline-flex md:h-9 md:w-9"
          >
            <SquareTerminal size={18} strokeWidth={2.2} aria-hidden="true" />
          </button>
        ) : null}
        {onToggleChatDrawer ? (
          <button
            type="button"
            className={`inline-flex h-8 w-8 items-center justify-center rounded-full transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40 focus-visible:ring-offset-2 focus-visible:ring-offset-surface md:h-9 md:w-9 ${chatDrawerOpen ? "bg-softer text-strong ring-1 ring-line-strong shadow-sm" : "text-subtle hover:bg-soft hover:text-strong"}`}
            onClick={onToggleChatDrawer}
            title={toolbarButtons?.assistant?.label ?? "打开分析助手"}
            aria-label={toolbarButtons?.assistant?.label ?? "打开分析助手"}
            aria-expanded={chatDrawerOpen}
          >
            {toolbarButtons?.assistant?.icon ?? <MessageSquare size={18} strokeWidth={2.2} aria-hidden="true" />}
          </button>
        ) : null}
        {/* Host items that belong after the assistant button (renderToolbar items go before it). */}
        {toolbarTrailing}
        {onOpenUsagePage && (<button
          type="button"
          className={`inline-flex h-8 items-center justify-center gap-1.5 rounded-full transition-colors hover:bg-soft hover:text-strong text-subtle focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40 focus-visible:ring-offset-2 focus-visible:ring-offset-surface md:h-9 ${toolbarButtons?.usage?.text ? "w-8 md:w-auto md:px-3" : "w-8 md:w-9"}`}
          onClick={onOpenUsagePage}
          title={toolbarButtons?.usage?.label ?? "打开用量统计"}
          aria-label={toolbarButtons?.usage?.label ?? "打开用量统计"}
        >
          {toolbarButtons?.usage?.icon ?? <BarChart3 size={18} strokeWidth={2.2} aria-hidden="true" />}
          {/* Hosts can spell out an entry that matters to them (e.g. daily check-in); icon-only on phones. */}
          {toolbarButtons?.usage?.text ? <span className="hidden text-sm font-semibold md:inline">{toolbarButtons.usage.text}</span> : null}
        </button>)}
        {onToggleSettingsPanel && (<button
          type="button"
          className={`inline-flex h-8 w-8 items-center justify-center rounded-full transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40 focus-visible:ring-offset-2 focus-visible:ring-offset-surface md:h-9 md:w-9 ${settingsOpen ? "bg-softer text-strong ring-1 ring-line-strong shadow-sm" : "text-subtle hover:bg-soft hover:text-strong"}`}
          onClick={onToggleSettingsPanel}
          title={toolbarButtons?.settings?.label ?? "设置"}
          aria-label={toolbarButtons?.settings?.label ?? "设置"}
          aria-expanded={settingsOpen}
        >
          {toolbarButtons?.settings?.icon ?? <Settings2 size={18} strokeWidth={2.2} aria-hidden="true" />}
        </button>)}
      </div>
    </header>
  );
}
