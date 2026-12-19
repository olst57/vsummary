import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { AnimatePresence, motion } from "framer-motion";
import {
  Clock,
  Command,
  FileText,
  FolderKanban,
  LayoutGrid,
  MessageSquare,
  Moon,
  PanelLeft,
  PlaySquare,
  RotateCcw,
  Search,
  Settings2,
  Sparkles,
  StickyNote,
  Sun,
  BarChart3,
} from "lucide-react";

import { useWorkspaceRuntime } from "../../runtime/WorkspaceProvider";
import { formatTimestamp } from "../../shared/lib/time";
import { isImeComposing } from "../../shared/lib/isImeComposing";
import { useFocusTrap } from "../../shared/lib/useFocusTrap";
import { isSpecialSeries } from "../model/workspaceControllerConstants";
import { MOTION_TRANSITIONS } from "./shared/motionTokens";
import { SERIES_STUDIO_TOOL_TILES, TOOL_TILES } from "./workspaceToolMeta";

const LISTBOX_ID = "workspace-cmd-list";
const MAX_GROUP_ITEMS = 6;
const MAX_TOTAL_ITEMS = 24;

function scoreMatch(text, query) {
  if (!query) return 1;
  const target = String(text ?? "").toLowerCase();
  const needle = query.toLowerCase();
  if (!target) return 0;
  if (target === needle) return 120;
  if (target.startsWith(needle)) return 100;
  const idx = target.indexOf(needle);
  if (idx >= 0) return 60;
  // Ordered character subsequence match for quick keyboard jumping
  let ti = 0;
  let ni = 0;
  while (ti < target.length && ni < needle.length) {
    if (target[ti] === needle[ni]) ni += 1;
    ti += 1;
  }
  return ni === needle.length ? 20 : 0;
}

export function WorkspaceCommandPalette({
  open,
  onClose,
  page,
  studioScope = "video",
  mediaPreviewEnabled = true,
  isSidebarOpen = true,
  onToggleSidebar = null,
  onSelectTool = null,
  onSeekChapter = null,
  onResetB1Layout = null,
}) {
  const { host } = useWorkspaceRuntime();
  const canRegenerateSource = host.features?.sourceRegeneration !== false;
  const dialogRef = useRef(null);
  const inputRef = useRef(null);
  const optionRefs = useRef(new Map());
  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);

  useFocusTrap(dialogRef, open, { focusFirstField: true });

  const { shell, chat, generation, actions } = page;
  const {
    ui,
    library,
    summary,
    notes,
    activeSeries,
    selectedVideo,
    selectedContextType,
  } = shell;

  const groupedItems = useMemo(() => {
    if (!open) return [];
    const groups = [];

    // 1. 快捷操作
    const commands = [];
    const isDark = ui?.theme === "dark";
    commands.push({
      id: "cmd:theme",
      group: "commands",
      title: isDark ? "切换到浅色主题" : "切换到深色主题",
      subtitle: "外观设置",
      icon: isDark ? Sun : Moon,
      shortcut: "",
      run: () => actions.changeSetting?.("theme", isDark ? "light" : "dark"),
    });
    if (activeSeries && onToggleSidebar) {
      commands.push({
        id: "cmd:sidebar",
        group: "commands",
        title: isSidebarOpen ? "收起视频列表侧栏" : "展开视频列表侧栏",
        subtitle: "界面布局",
        icon: PanelLeft,
        shortcut: "",
        run: () => onToggleSidebar(),
      });
    }
    if (selectedContextType === "series" || selectedContextType === "video") {
      commands.push({
        id: "cmd:chat",
        group: "commands",
        title: chat.drawerOpen ? "关闭 AI 对话抽屉" : "打开 AI 对话抽屉",
        subtitle: "分析助手",
        icon: MessageSquare,
        shortcut: "",
        run: () => chat.toggleDrawer?.(),
      });
    }
    if (
      canRegenerateSource
      && selectedContextType === "video"
      && selectedVideo
      && !(selectedVideo.isLinked || selectedVideo.status === "linked")
      && selectedVideo.status !== "source_missing"
      && !generation.isGeneratingSummary
    ) {
      commands.push({
        id: "cmd:regen-summary",
        group: "commands",
        title: "重新生成 AI 概括",
        subtitle: selectedVideo.title,
        icon: Sparkles,
        shortcut: "",
        run: () => actions.generateVideo?.(),
      });
    }
    if (studioScope === "video" && mediaPreviewEnabled && onResetB1Layout) {
      commands.push({
        id: "cmd:reset-b1",
        group: "commands",
        title: "重置双栏布局",
        subtitle: "恢复默认 424px 播放列",
        icon: RotateCcw,
        shortcut: "",
        run: () => onResetB1Layout(),
      });
    }
    commands.push({
      id: "cmd:settings",
      group: "commands",
      title: "打开设置",
      subtitle: "模型与系统配置",
      icon: Settings2,
      shortcut: "",
      run: () => actions.openSettingsPanel?.(),
    });
    commands.push({
      id: "cmd:usage",
      group: "commands",
      title: "打开用量统计",
      subtitle: "Token 与模型消耗",
      icon: BarChart3,
      shortcut: "",
      run: () => actions.openUsagePage?.(),
    });
    groups.push({ id: "commands", label: "快捷操作", items: commands });

    // 2. 切换工具
    if (activeSeries && onSelectTool) {
      const registry = studioScope === "series" ? SERIES_STUDIO_TOOL_TILES : TOOL_TILES;
      const toolItems = Object.entries(registry)
        .filter(([id]) => id !== "preview" || mediaPreviewEnabled)
        .filter(([id]) => id !== "study-plan" || !isSpecialSeries(activeSeries))
        .map(([id, meta]) => ({
          id: `tool:${id}`,
          group: "tools",
          title: `切换至 ${meta.label}`,
          subtitle: meta.description,
          icon: meta.icon ?? LayoutGrid,
          shortcut: "",
          run: () => onSelectTool(id),
        }));
      toolItems.push({
        id: "tool:studio",
        group: "tools",
        title: "全部工具总览",
        subtitle: "查看当前作用域的全部工具",
        icon: LayoutGrid,
        shortcut: "",
        run: () => onSelectTool("studio"),
      });
      groups.push({ id: "tools", label: "切换工具", items: toolItems });
    }

    // 3. 当前视频章节
    const chapters = Array.isArray(summary?.chapters) ? summary.chapters : [];
    if (studioScope === "video" && chapters.length > 0 && onSeekChapter) {
      groups.push({
        id: "chapters",
        label: "当前视频章节",
        items: chapters.map((chapter) => ({
          id: `chapter:${chapter.id}`,
          group: "chapters",
          title: chapter.title,
          subtitle: formatTimestamp(chapter.start_seconds),
          icon: Clock,
          shortcut: formatTimestamp(chapter.start_seconds),
          run: () => onSeekChapter(chapter),
        })),
      });
    }

    // 4. 当前系列视频与其他系列
    const videoItems = [];
    if (activeSeries && Array.isArray(activeSeries.videos)) {
      for (const video of activeSeries.videos) {
        videoItems.push({
          id: `video:${activeSeries.id}:${video.id}`,
          group: "videos",
          title: video.title,
          subtitle: activeSeries.title,
          icon: PlaySquare,
          shortcut: video.durationSeconds ? formatTimestamp(video.durationSeconds) : "",
          run: () => actions.selectVideo?.(activeSeries.id, video.id),
        });
      }
    }
    const allSeries = Array.isArray(library?.series) ? library.series : [];
    for (const series of allSeries) {
      if (activeSeries && series.id === activeSeries.id) continue;
      videoItems.push({
        id: `series:${series.id}`,
        group: "videos",
        title: series.title,
        subtitle: `系列 · ${series.videos?.length ?? 0} 个视频`,
        icon: FolderKanban,
        shortcut: "",
        run: () => actions.selectSeries?.(series.id),
      });
    }
    if (videoItems.length > 0) {
      groups.push({ id: "videos", label: "视频与系列", items: videoItems });
    }

    // 5. 当前视频笔记（注意数据结构为 notes?.notes ?? []）
    const noteList = Array.isArray(notes?.notes) ? notes.notes : [];
    if (studioScope === "video" && noteList.length > 0 && onSelectTool) {
      groups.push({
        id: "notes",
        label: "当前视频笔记",
        items: noteList.map((note) => ({
          id: `note:${note.id}`,
          group: "notes",
          title: note.title || "未命名笔记",
          subtitle: note.content ?? "",
          icon: StickyNote,
          shortcut: "",
          run: () => onSelectTool("notes"),
        })),
      });
    }

    return groups;
  }, [
    open,
    canRegenerateSource,
    ui?.theme,
    activeSeries,
    isSidebarOpen,
    onToggleSidebar,
    selectedContextType,
    selectedVideo,
    generation.isGeneratingSummary,
    studioScope,
    mediaPreviewEnabled,
    onResetB1Layout,
    chat.drawerOpen,
    onSelectTool,
    summary?.chapters,
    onSeekChapter,
    library?.series,
    notes?.notes,
    actions,
  ]);

  const visibleGroups = useMemo(() => {
    const trimmed = query.trim();
    const result = [];
    let total = 0;

    if (!trimmed) {
      const defaults = [
        { id: "commands", limit: 4 },
        { id: "tools", limit: 6 },
        { id: "chapters", limit: 5 },
      ];
      for (const { id, limit } of defaults) {
        const group = groupedItems.find((g) => g.id === id);
        if (!group || !group.items.length) continue;
        const sliced = group.items.slice(0, Math.min(limit, MAX_TOTAL_ITEMS - total));
        if (sliced.length) {
          result.push({ ...group, items: sliced });
          total += sliced.length;
        }
      }
      return result;
    }

    for (const group of groupedItems) {
      if (total >= MAX_TOTAL_ITEMS) break;
      const scored = group.items
        .map((item) => {
          const titleScore = scoreMatch(item.title, trimmed);
          const subtitleScore = scoreMatch(item.subtitle, trimmed) * 0.5;
          const best = Math.max(titleScore, subtitleScore);
          return { item, score: best };
        })
        .filter((entry) => entry.score > 0)
        .sort((a, b) => b.score - a.score)
        .slice(0, Math.min(MAX_GROUP_ITEMS, MAX_TOTAL_ITEMS - total))
        .map((entry) => entry.item);

      if (scored.length > 0) {
        result.push({ ...group, items: scored });
        total += scored.length;
      }
    }
    return result;
  }, [groupedItems, query]);

  const flatItems = useMemo(
    () => visibleGroups.flatMap((group) => group.items),
    [visibleGroups],
  );

  useEffect(() => {
    setActiveIndex(0);
  }, [query]);

  useEffect(() => {
    if (activeIndex >= flatItems.length && flatItems.length > 0) {
      setActiveIndex(flatItems.length - 1);
    }
  }, [activeIndex, flatItems.length]);

  useEffect(() => {
    const current = flatItems[activeIndex];
    if (!current) return;
    optionRefs.current.get(current.id)?.scrollIntoView?.({ block: "nearest" });
  }, [activeIndex, flatItems]);

  if (typeof document === "undefined") {
    return null;
  }

  const activeItem = flatItems[activeIndex] ?? flatItems[0] ?? null;
  const optionDomId = (itemId) => `workspace-cmd-opt-${itemId.replace(/[^a-zA-Z0-9_-]/g, "_")}`;

  function executeItem(item) {
    if (!item) return;
    onClose?.();
    item.run?.();
  }

  function handleKeyDown(event) {
    if (isImeComposing(event)) {
      return;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      onClose?.();
      return;
    }
    if (event.key === "ArrowDown") {
      event.preventDefault();
      if (flatItems.length > 0) {
        setActiveIndex((current) => (current + 1) % flatItems.length);
      }
      return;
    }
    if (event.key === "ArrowUp") {
      event.preventDefault();
      if (flatItems.length > 0) {
        setActiveIndex((current) => (current - 1 + flatItems.length) % flatItems.length);
      }
      return;
    }
    if (event.key === "Enter") {
      event.preventDefault();
      if (activeItem) {
        executeItem(activeItem);
      }
    }
  }

  return createPortal(
    <AnimatePresence
      onExitComplete={() => {
        setQuery("");
        setActiveIndex(0);
      }}
    >
      {open ? (
        <motion.div
          key="workspace-command-palette-backdrop"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={MOTION_TRANSITIONS.backdrop}
          className="fixed inset-0 z-[65] flex items-start justify-center bg-black/25 px-4 pt-[12vh] backdrop-blur-sm"
          onPointerDown={(event) => {
            if (event.target === event.currentTarget) {
              onClose?.();
            }
          }}
        >
          <motion.div
            ref={dialogRef}
            role="dialog"
            aria-modal="true"
            aria-label="命令面板"
            onKeyDown={handleKeyDown}
            initial={{ opacity: 0, y: -8, scale: 0.97 }}
            animate={{ opacity: 1, y: 0, scale: 1, transition: MOTION_TRANSITIONS.dialogEnter }}
            exit={{ opacity: 0, y: -4, scale: 0.98, transition: MOTION_TRANSITIONS.dialogExit }}
            className="workspace-elevated-panel flex w-full max-w-xl flex-col overflow-hidden rounded-2xl border shadow-2xl"
          >
        <div className="flex items-center gap-2.5 border-b border-line px-3.5 py-2.5">
          <Search size={16} className="shrink-0 text-faint" aria-hidden="true" />
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="搜索工具、章节、视频、笔记或输入命令..."
            role="combobox"
            aria-autocomplete="list"
            aria-expanded="true"
            aria-controls={LISTBOX_ID}
            aria-activedescendant={activeItem ? optionDomId(activeItem.id) : undefined}
            className="min-w-0 flex-1 bg-transparent text-sm text-strong placeholder:text-ghost focus:outline-none"
          />
          <kbd className="rounded-md border border-line bg-muted px-1.5 py-0.5 font-mono text-[11px] font-medium text-faint">
            Esc
          </kbd>
        </div>

        <div
          id={LISTBOX_ID}
          role="listbox"
          aria-label="命令搜索结果"
          className="max-h-[54vh] overflow-y-auto p-2"
        >
          {visibleGroups.length === 0 ? (
            <div className="flex flex-col items-center justify-center gap-1.5 py-10 text-center">
              <FileText size={18} className="text-faint" aria-hidden="true" />
              <p className="text-xs font-medium text-subtle">没有找到匹配的命令或内容</p>
            </div>
          ) : (
            visibleGroups.map((group) => {
              const groupLabelId = `workspace-cmd-group-${group.id}`;
              return (
                <div key={group.id} role="group" aria-labelledby={groupLabelId} className="mb-2 last:mb-0">
                  <p id={groupLabelId} className="px-2.5 py-1 text-[11px] font-semibold text-faint">
                    {group.label}
                  </p>
                  <div className="space-y-0.5">
                    {group.items.map((item) => {
                      const flatIdx = flatItems.indexOf(item);
                      const isActive = flatIdx === activeIndex;
                      const Icon = item.icon ?? Command;
                      return (
                        <button
                          key={item.id}
                          id={optionDomId(item.id)}
                          ref={(node) => {
                            if (node) optionRefs.current.set(item.id, node);
                            else optionRefs.current.delete(item.id);
                          }}
                          type="button"
                          role="option"
                          aria-selected={isActive}
                          onMouseEnter={() => {
                            if (flatIdx >= 0) setActiveIndex(flatIdx);
                          }}
                          onClick={() => executeItem(item)}
                          className={`flex w-full items-center gap-2.5 rounded-xl px-2.5 py-2 text-left transition-colors ${
                            isActive
                              ? "bg-accent/10 text-strong"
                              : "text-body hover:bg-soft/70"
                          }`}
                        >
                          <Icon
                            size={15}
                            className={`shrink-0 ${isActive ? "text-accent" : "text-subtle"}`}
                            aria-hidden="true"
                          />
                          <div className="min-w-0 flex-1">
                            <p className={`truncate text-sm ${isActive ? "font-semibold text-strong" : "font-medium"}`}>
                              {item.title}
                            </p>
                            {item.subtitle ? (
                              <p className="truncate text-[11px] text-faint">{item.subtitle}</p>
                            ) : null}
                          </div>
                          {item.shortcut ? (
                            <span className="shrink-0 rounded-md border border-line bg-muted px-1.5 py-0.5 font-mono text-[11px] text-faint tabular-nums">
                              {item.shortcut}
                            </span>
                          ) : null}
                        </button>
                      );
                    })}
                  </div>
                </div>
              );
            })
          )}
        </div>

        <div className="flex items-center justify-between border-t border-line bg-muted/50 px-3.5 py-2 text-[11px] text-faint">
          <span aria-live="polite">{flatItems.length} 个结果</span>
          <span>↑ ↓ 选择 · Enter 执行 · Esc 关闭</span>
        </div>
          </motion.div>
        </motion.div>
      ) : null}
    </AnimatePresence>,
    document.body,
  );
}
