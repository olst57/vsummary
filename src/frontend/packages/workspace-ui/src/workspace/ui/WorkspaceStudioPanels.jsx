import { useEffect, useRef, useState } from "react";
import { BrainCircuit, CalendarDays, ChevronRight, FileText, GripVertical, LayoutGrid, ListChecks, MessageSquare, Network, PanelBottom, PanelRight, PlaySquare, Plus, Presentation, StickyNote, X } from "lucide-react";
import { Mosaic, MosaicWindow } from "react-mosaic-component";

import { useElementWidth } from "../../shared/lib/useElementWidth";
import { WorkspaceStateBlock } from "./shared/WorkspaceStateBlock";
import { getPanelType, getStudioPanelIds } from "./workspaceLayout";

const PANEL_META = {
  studio: { label: "全部工具", icon: LayoutGrid },
  preview: { label: "视频预览", icon: PlaySquare },
  overview: { label: "逐字稿", icon: FileText },
  "ai-summary": { label: "AI 概括", icon: ListChecks },
  mindmap: { label: "思维导图", icon: Network },
  "knowledge-cards": { label: "知识卡片", icon: BrainCircuit },
  "study-plan": { label: "学习计划", icon: CalendarDays },
  courseware: { label: "视频课件", icon: Presentation },
  notes: { label: "我的笔记", icon: StickyNote },
  "ai-chat": { label: "AI 对话", icon: MessageSquare },
  "series-overview": { label: "全局 AI 概括", icon: FileText },
  "series-mindmap": { label: "全局思维导图", icon: Network },
  "series-notes": { label: "全局笔记", icon: StickyNote },
  "series-study-plan": { label: "课程学习计划", icon: CalendarDays },
};

export function WorkspaceStudioPanels({ layout, panelTools, focusedPanel, onFocus, onClose, onSplit, onAddPanel, onLayoutChange, renderPanel, renderPanelActions, renderPanelLeadingActions, renderPanelTrailingActions, narrow = false }) {
  const [mosaicLayout, setMosaicLayout] = useState(layout);
  const mosaicContainerRef = useRef(null);
  const containerWidth = useElementWidth(mosaicContainerRef);
  const minPanePercentage = containerWidth && containerWidth > 0
    ? Math.min(35, Math.max(12, Math.round((240 / containerWidth) * 100)))
    : 12;

  useEffect(() => {
    setMosaicLayout(layout);
  }, [layout]);

  const addPanel = (
    <button type="button" onClick={onAddPanel} className="inline-flex items-center gap-2 rounded-lg bg-accent px-4 py-2.5 text-sm font-semibold text-on-accent transition-colors hover:bg-accent/90">
      <Plus size={16} aria-hidden="true" />
      添加一个面板
    </button>
  );
  const zeroState = (
    <WorkspaceStateBlock title="暂无打开的面板" description="添加一个面板以开始工作。" dashed>
      {addPanel}
    </WorkspaceStateBlock>
  );

  // Phones show one pane at a time. The saved layout is still the desktop one — tabs only change
  // which pane is visible, so a two-column arrangement made on a laptop never squeezes into 390px.
  if (narrow) {
    const panelIds = getStudioPanelIds(layout);
    if (!panelIds.length) {
      return <div className="flex h-full w-full min-w-0 bg-muted/40 p-1">{zeroState}</div>;
    }
    const activePanelId = panelIds.includes(focusedPanel) ? focusedPanel : panelIds[0];
    const activeType = panelTools[activePanelId] ?? getPanelType(activePanelId);
    const meta = PANEL_META[activeType] ?? PANEL_META.studio;
    const showNarrowHeader = panelIds.length > 1 || activeType === "preview" || activeType === "ai-chat";
    return (
      <div className="flex h-full w-full min-w-0 flex-col bg-muted/40">
        {showNarrowHeader ? (
          <header className="flex shrink-0 items-center gap-1 border-b border-line/80 px-1.5 py-1.5">
            <div className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto">
              {panelIds.map((panelId) => {
                const type = panelTools[panelId] ?? getPanelType(panelId);
                const panelMeta = PANEL_META[type] ?? PANEL_META.studio;
                const PanelIcon = panelMeta.icon;
                const active = panelId === activePanelId;
                return (
                  <button key={panelId} type="button" onClick={() => onFocus(panelId)} aria-pressed={active} title={panelMeta.label}
                    className={`inline-flex h-9 shrink-0 items-center gap-1.5 rounded-xl px-2.5 text-xs font-semibold transition-colors ${active ? "bg-accent/10 text-accent" : "text-subtle hover:bg-soft"}`}>
                    <PanelIcon size={15} className="shrink-0" aria-hidden="true" />
                    <span className="max-w-[9rem] truncate">{panelMeta.label}</span>
                  </button>
                );
              })}
            </div>
            <div className="flex shrink-0 items-center gap-1">
              {renderPanelLeadingActions?.(activePanelId, activeType)}
              {renderPanelActions?.(activePanelId, activeType)}
              {renderPanelTrailingActions?.(activePanelId, activeType)}
              {panelIds.length > 1 ? <button type="button" onClick={() => onClose(activePanelId)} className="workspace-mosaic-action text-faint hover:bg-danger-subtle hover:text-danger dark:hover:text-danger" title={`关闭${meta.label}`} aria-label={`关闭${meta.label}`}><X size={15} /></button> : null}
            </div>
          </header>
        ) : null}
        <div className="min-h-0 flex-1 overflow-hidden">{renderPanel(activePanelId, activeType)}</div>
      </div>
    );
  }

  return (
    <div ref={mosaicContainerRef} className="flex h-full w-full min-w-0">
      <Mosaic
        value={mosaicLayout}
        onChange={setMosaicLayout}
        onRelease={onLayoutChange}
        className="workspace-mosaic"
        resize={{ minimumPaneSizePercentage: minPanePercentage }}
        zeroStateView={zeroState}
        renderTile={(panelId, path) => {
          const type = panelTools[panelId] ?? getPanelType(panelId);
          const meta = PANEL_META[type] ?? PANEL_META.studio;
          const Icon = meta.icon;
          const panelActions = renderPanelActions?.(panelId, type);
          const panelLeadingActions = renderPanelLeadingActions?.(panelId, type);
          const panelTrailingActions = renderPanelTrailingActions?.(panelId, type);
          const isFocused = focusedPanel === panelId;

          return (
            <MosaicWindow
              path={path}
              title={meta.label}
              className={`workspace-mosaic-window ${isFocused ? "workspace-mosaic-window-focused" : ""}`}
              onDragStart={() => onFocus(panelId)}
              renderPreview={() => <div className="workspace-mosaic-drag-preview" aria-hidden="true" />}
              renderToolbar={() => (
                // w-full: the toolbar is a flex row, so without it the header (and its bottom rule)
                // stopped where the buttons ended.
                <header className="group/panel flex h-full w-full min-w-0 items-center justify-between border-b border-line-soft bg-muted/40 px-2.5 py-1">
                  <div className="flex min-w-0 items-center gap-1.5">
                    <GripVertical size={13} className="shrink-0 text-faint" aria-hidden="true" />
                    {/* Leading action = breadcrumb parent (全部工具), so it goes before the title: 全部工具 › AI 概括. */}
                    {panelLeadingActions ? (
                      <>
                        <div className="shrink-0 pl-1" onPointerDown={(event) => event.stopPropagation()}>{panelLeadingActions}</div>
                        <ChevronRight size={13} className="-ml-1 shrink-0 text-faint" aria-hidden="true" />
                      </>
                    ) : null}
                    <button type="button" onClick={() => onFocus(panelId)} className="inline-flex min-w-0 items-center gap-1.5 text-left">
                      <Icon size={14} className="shrink-0 text-subtle" /><span className="truncate text-xs font-semibold text-subtle">{meta.label}</span>
                    </button>
                  </div>
                  <div className="ml-auto flex min-w-0 flex-1 items-center" onPointerDown={(event) => event.stopPropagation()}>
                    <div className="ml-auto flex shrink-0 items-center gap-1">
                      {panelActions}
                      {/* Layout controls stay out of the way until the pointer or focus is on this
                          panel (or it is the focused one); touch screens, without hover, always show them. */}
                      <div className={`flex items-center gap-1 transition-opacity ${isFocused ? "" : "[@media(hover:hover)]:opacity-0"} group-hover/panel:opacity-100 group-focus-within/panel:opacity-100`}>
                      <button type="button" onClick={() => onSplit(panelId, "row")} className="workspace-mosaic-action workspace-mosaic-split" title="在右侧拆分面板" aria-label="在右侧拆分面板"><PanelRight size={15} /></button>
                      <button type="button" onClick={() => onSplit(panelId, "column")} className="workspace-mosaic-action workspace-mosaic-split" title="在下方拆分面板" aria-label="在下方拆分面板"><PanelBottom size={15} /></button>
                      <button type="button" onClick={() => onClose(panelId)} className="workspace-mosaic-action text-faint hover:bg-danger-subtle hover:text-danger dark:hover:text-danger" title={`关闭${meta.label}`} aria-label={`关闭${meta.label}`}><X size={15} /></button>
                      </div>
                    </div>
                    {panelTrailingActions ? <div className="ml-2 shrink-0">{panelTrailingActions}</div> : null}
                  </div>
                </header>
              )}
            >
              <div className="h-full min-h-0 overflow-hidden">{renderPanel(panelId, type)}</div>
            </MosaicWindow>
          );
        }}
      />
    </div>
  );
}
