import { AnimatePresence, motion } from "framer-motion";
import {
  BookOpenText,
  MessageSquare,
  SquareTerminal,
  Settings2,
  PanelLeftClose,
  PanelLeftOpen,
  BarChart3,
} from "lucide-react";

import { MOTION_TRANSITIONS } from "./shared/motionTokens";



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
  toolbarExtras,
  toolbarTrailing,
  toolbarButtons,
  brand,
}) {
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
