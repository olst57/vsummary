import { useEffect, useId, useMemo, useRef, useState } from "react";
import { LayoutGroup, motion } from "framer-motion";
import { Film, ListVideo, SkipBack, SkipForward, Sparkles, Unlink } from "lucide-react";

import { formatTimestamp } from "../../shared/lib/time";
import { isImeComposing } from "../../shared/lib/isImeComposing";
import { DEFAULT_SUBTITLE_STYLE, WorkspaceNativeSubtitleSettings } from "./WorkspaceNativeSubtitleSettings";
import { WorkspaceVideoPlayer } from "./WorkspaceVideoPlayer";
import { MOTION_TRANSITIONS } from "./shared/motionTokens";
import { WorkspaceOverflowMenu } from "./shared/WorkspaceOverflowMenu";
import { WorkspaceExportMenu } from "./shared/WorkspaceToolHeader";
import { PLAYBACK_RATE_TICKS, findNearestPlaybackRateIndex } from "./workspacePlaybackPreferences";

function formatPlaybackRate(rate) {
  const safe = Number.isFinite(rate) && rate > 0 ? rate : 1;
  return `${Number(safe.toFixed(2))}x`;
}

function findActiveChapterId(chapters, playbackTime) {
  if (!Array.isArray(chapters) || !chapters.length || !Number.isFinite(playbackTime)) {
    return null;
  }
  const match = chapters.find((chapter) => (
    Number.isFinite(chapter?.start_seconds)
    && Number.isFinite(chapter?.end_seconds)
    && playbackTime >= chapter.start_seconds
    && playbackTime < chapter.end_seconds
  ));
  if (match) {
    return match.id;
  }
  const last = chapters[chapters.length - 1];
  if (last && Number.isFinite(last.end_seconds) && playbackTime >= last.end_seconds) {
    return last.id;
  }
  return null;
}

const PLAYER_SUB_TABS = [
  { id: "chapters", label: "章节" },
  { id: "knowledge-cards", label: "知识卡片" },
  { id: "notes", label: "我的笔记" },
];

export function WorkspacePlayerColumn({
  seriesId = null,
  videoId = null,
  selectedVideo = null,
  videoSource = undefined,
  subtitleSource = null,
  playerSeekRequest = null,
  resumeSeconds = null,
  playerRef = null,
  onReady = null,
  playbackTime = null,
  onTimeUpdate = null,
  onPlaybackEnded = null,
  onPlaybackStateChange = null,
  playbackRate = 1,
  onPlaybackRateChange = null,
  prevVideo = null,
  nextVideo = null,
  onSelectPrevVideo = null,
  onSelectNextVideo = null,
  subtitlesEnabled = false,
  onSubtitlesEnabledChange = () => {},
  subtitleStyle = DEFAULT_SUBTITLE_STYLE,
  onSubtitleStyleChange = () => {},
  followOverviewPlayback = false,
  onFollowOverviewPlaybackChange = null,
  hostRenderVideoPlayer = null,
  openUsagePage = null,
  exportActions = [],
  summary = null,
  summaryLoading = false,
  onSeek = null,
  canGenerateSummary = false,
  isGeneratingSummary = false,
  onGenerateSummary = null,
  renderKnowledgeCards = null,
  renderNotes = null,
  knowledgeCardCount = 0,
  noteCount = 0,
  shortcutsEnabled = true,
  playerVisible = true,
  anyModalOpen = false,
  preferenceStorage = null,
}) {
  const [mediaDuration, setMediaDuration] = useState(null);
  const [speedMenuOpen, setSpeedMenuOpen] = useState(false);
  const [activeSubTab, setActiveSubTab] = useState("chapters");
  const stageRef = useRef(null);
  const subTabRefs = useRef(new Map());
  const columnId = useId();
  const subTabIndicatorId = `player-subtab-${columnId}`;
  const chapterIndicatorId = `player-chapter-${columnId}`;
  const isListHoveredRef = useRef(false);
  const subTabSwitchedRef = useRef(false);
  const chapterButtonRefs = useRef(new Map());

  const chapters = useMemo(
    () => (Array.isArray(summary?.chapters) ? summary.chapters : []),
    [summary?.chapters],
  );

  useEffect(() => {
    setMediaDuration(null);
  }, [selectedVideo?.id, videoSource]);

  useEffect(() => {
    if (!playerVisible || anyModalOpen) {
      setSpeedMenuOpen(false);
    }
  }, [playerVisible, anyModalOpen]);

  const lastChapterEnd = chapters.length
    ? chapters[chapters.length - 1]?.end_seconds
    : null;
  const totalDuration = Number.isFinite(mediaDuration) && mediaDuration > 0
    ? mediaDuration
    : Number.isFinite(selectedVideo?.durationSeconds) && selectedVideo.durationSeconds > 0
      ? selectedVideo.durationSeconds
      : Number.isFinite(lastChapterEnd) && lastChapterEnd > 0
        ? lastChapterEnd
        : 0;

  const safeTime = Number.isFinite(playbackTime) && playbackTime >= 0
    ? (totalDuration > 0 ? Math.min(playbackTime, totalDuration) : playbackTime)
    : 0;

  const effectiveTimeForChapter = Number.isFinite(playbackTime)
    ? playbackTime
    : Number.isFinite(playerSeekRequest?.seconds)
      ? playerSeekRequest.seconds
      : null;
  const activeChapterId = useMemo(
    () => findActiveChapterId(chapters, effectiveTimeForChapter),
    [chapters, effectiveTimeForChapter],
  );

  useEffect(() => {
    if (!activeChapterId || isListHoveredRef.current) {
      return;
    }
    const node = chapterButtonRefs.current.get(activeChapterId);
    if (!node || typeof node.scrollIntoView !== "function") {
      return;
    }
    const prefersReducedMotion = typeof window !== "undefined"
      && typeof window.matchMedia === "function"
      && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    node.scrollIntoView({
      block: "nearest",
      behavior: prefersReducedMotion ? "auto" : "smooth",
    });
  }, [activeChapterId]);

  const keyboardStateRef = useRef({
    playerVisible,
    chapters,
    activeChapterId,
    activeSubTab,
    totalDuration,
    safeTime,
    onSeek,
    prevVideo,
    nextVideo,
    onSelectPrevVideo,
    onSelectNextVideo,
  });
  keyboardStateRef.current = {
    playerVisible,
    chapters,
    activeChapterId,
    activeSubTab,
    totalDuration,
    safeTime,
    onSeek,
    prevVideo,
    nextVideo,
    onSelectPrevVideo,
    onSelectNextVideo,
  };

  useEffect(() => {
    if (!shortcutsEnabled || typeof window === "undefined") {
      return undefined;
    }
    const handleKeyDown = (event) => {
      if (event.defaultPrevented || isImeComposing(event)) {
        return;
      }
      if (event.ctrlKey || event.metaKey) {
        return;
      }
      const isAltChapterKey = event.altKey && (event.key === "ArrowUp" || event.key === "ArrowDown");
      if (event.altKey && !isAltChapterKey) {
        return;
      }
      const target = event.target;
      if (target instanceof HTMLElement) {
        if (
          target.tagName === "INPUT"
          || target.tagName === "TEXTAREA"
          || target.tagName === "SELECT"
          || target.isContentEditable
          || target.closest('[contenteditable="true"], [role="textbox"], [role="dialog"], [role="menu"], [role="tablist"], [role="separator"], [role="listbox"], [role="slider"], video')
        ) {
          return;
        }
        if ((event.key === " " || event.code === "Space") && target.closest("button, a, [role='button']")) {
          return;
        }
        // Never hijack bare arrow keys while the user is reading content or navigating the sidebar.
        // Alt+ArrowUp/Down still switches chapters from anywhere outside inputs.
        if (
          !isAltChapterKey
          && (event.key === "ArrowUp" || event.key === "ArrowDown" || event.key === "ArrowLeft" || event.key === "ArrowRight")
          && target.closest('[data-b1-pane="content"], aside')
        ) {
          return;
        }
      }

      const {
        playerVisible: currentPlayerVisible,
        chapters: currentChapters,
        activeChapterId: currentActiveChapterId,
        activeSubTab: currentActiveSubTab,
        totalDuration: currentTotalDuration,
        safeTime: currentSafeTime,
        onSeek: currentOnSeek,
        prevVideo: currentPrevVideo,
        nextVideo: currentNextVideo,
        onSelectPrevVideo: currentOnSelectPrevVideo,
        onSelectNextVideo: currentOnSelectNextVideo,
      } = keyboardStateRef.current;

      if (event.shiftKey && !event.altKey) {
        if ((event.key === "P" || event.key === "p") && currentPrevVideo && currentOnSelectPrevVideo) {
          event.preventDefault();
          currentOnSelectPrevVideo();
          return;
        }
        if ((event.key === "N" || event.key === "n") && currentNextVideo && currentOnSelectNextVideo) {
          event.preventDefault();
          currentOnSelectNextVideo();
          return;
        }
      }

      // Everything below controls the visible player. Prev/next video shortcuts
      // above stay available while the player pane is hidden.
      if (!currentPlayerVisible) {
        return;
      }

      if (!event.shiftKey && (event.key === " " || event.code === "Space")) {
        const videoEl = stageRef.current?.querySelector("video");
        if (!videoEl) {
          return;
        }
        event.preventDefault();
        if (videoEl.paused) {
          videoEl.play().catch(() => {});
        } else {
          videoEl.pause();
        }
        return;
      }

      if (!event.shiftKey && !event.altKey && (event.key === "ArrowLeft" || event.key === "ArrowRight")) {
        // The courseware big-slide view is a higher layer that navigates slides with arrows.
        if (
          typeof document !== "undefined"
          && document.querySelector("[data-courseware-active-slide='true']")
        ) {
          return;
        }
        const delta = event.key === "ArrowLeft" ? -5 : 5;
        const videoEl = stageRef.current?.querySelector("video");
        if (videoEl) {
          event.preventDefault();
          const maxDuration = Number.isFinite(videoEl.duration) && videoEl.duration > 0
            ? videoEl.duration
            : (currentTotalDuration > 0 ? currentTotalDuration : Infinity);
          videoEl.currentTime = Math.min(maxDuration, Math.max(0, (videoEl.currentTime || 0) + delta));
          return;
        }
        if (currentTotalDuration > 0) {
          event.preventDefault();
          currentOnSeek?.({
            seconds: Math.min(currentTotalDuration, Math.max(0, currentSafeTime + delta)),
          });
        }
        return;
      }

      if (!event.shiftKey && (event.key === "ArrowUp" || event.key === "ArrowDown")) {
        if (!currentChapters.length || (!isAltChapterKey && currentActiveSubTab !== "chapters")) {
          return;
        }
        event.preventDefault();
        const currentIndex = currentActiveChapterId
          ? currentChapters.findIndex((ch) => ch.id === currentActiveChapterId)
          : -1;
        const nextIndex = event.key === "ArrowUp"
          ? (currentIndex > 0 ? currentIndex - 1 : 0)
          : (currentIndex >= 0 ? Math.min(currentChapters.length - 1, currentIndex + 1) : 0);
        const targetChapter = currentChapters[nextIndex];
        if (targetChapter) {
          currentOnSeek?.({
            seconds: targetChapter.start_seconds,
            endSeconds: targetChapter.end_seconds,
            chapterTitle: targetChapter.title,
          });
        }
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [shortcutsEnabled]);

  const availableSubTabs = useMemo(() => (
    PLAYER_SUB_TABS.filter((tab) => (
      tab.id === "chapters"
      || (tab.id === "knowledge-cards" && typeof renderKnowledgeCards === "function")
      || (tab.id === "notes" && typeof renderNotes === "function")
    ))
  ), [renderKnowledgeCards, renderNotes]);

  const effectiveSubTab = availableSubTabs.some((tab) => tab.id === activeSubTab)
    ? activeSubTab
    : "chapters";

  const activeSubTabBadge = effectiveSubTab === "chapters"
    ? `${chapters.length} 个`
    : effectiveSubTab === "knowledge-cards"
      ? (knowledgeCardCount > 0 ? `${knowledgeCardCount} 张` : null)
      : (noteCount > 0 ? `${noteCount} 条` : null);

  function handleSubTabKeyDown(event) {
    if (isImeComposing(event)) return;
    if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
    if (!availableSubTabs.length) return;
    const currentIndex = Math.max(0, availableSubTabs.findIndex((tab) => tab.id === effectiveSubTab));
    let nextIndex = currentIndex;
    if (event.key === "ArrowRight") nextIndex = (currentIndex + 1) % availableSubTabs.length;
    else if (event.key === "ArrowLeft") nextIndex = (currentIndex - 1 + availableSubTabs.length) % availableSubTabs.length;
    else if (event.key === "Home") nextIndex = 0;
    else if (event.key === "End") nextIndex = availableSubTabs.length - 1;
    event.preventDefault();
    const nextTab = availableSubTabs[nextIndex];
    setActiveSubTab(nextTab.id);
    subTabRefs.current.get(nextTab.id)?.focus?.();
  }

  function renderStage() {
    if (!selectedVideo) {
      return (
        <div className="flex aspect-video w-full flex-col items-center justify-center gap-1.5 rounded-xl border border-dashed border-line bg-muted/50 px-4 text-center">
          <Film size={20} className="text-faint" aria-hidden="true" />
          <p className="text-xs font-semibold text-strong">选择视频以开始预览</p>
          <p className="text-[11px] text-faint">请在左侧选择视频。</p>
        </div>
      );
    }
    if (selectedVideo.status === "source_missing") {
      return (
        <div className="flex aspect-video w-full flex-col items-center justify-center gap-1.5 rounded-xl border border-dashed border-line bg-muted/50 px-4 text-center">
          <Unlink size={20} className="text-faint" aria-hidden="true" />
          <p className="text-xs font-semibold text-strong">媒体链接已丢失</p>
          <p className="max-w-xs text-[11px] leading-relaxed text-faint">
            请在左侧点击“链接媒体”，文件选择框会打开原始文件所在目录。
          </p>
        </div>
      );
    }
    if (typeof hostRenderVideoPlayer === "function") {
      return (
        <div className="aspect-video w-full overflow-hidden rounded-xl border border-line bg-black shadow-sm">
          {hostRenderVideoPlayer({
            seriesId,
            videoId,
            selectedVideo,
            subtitleSource,
            playerSeekRequest,
            resumeSeconds,
            playerRef,
            onReady,
            onTimeUpdate,
            onPlaybackEnded,
            subtitlesEnabled,
            onSubtitlesEnabledChange,
            subtitleStyle,
            onSubtitleStyleChange,
            onPlaybackStateChange,
            playbackRate,
            onPlaybackRateChange,
            followOverviewPlayback,
            onFollowOverviewPlaybackChange,
            openUsagePage,
            playerVisible,
            preferenceStorage,
          })}
        </div>
      );
    }
    return (
      <WorkspaceVideoPlayer
        compactStage
        active={playerVisible}
        videoSource={videoSource}
        subtitleSource={subtitleSource}
        playerSeekRequest={playerSeekRequest}
        videoSourceType={selectedVideo?.sourceType}
        resumeSeconds={resumeSeconds}
        playerRef={playerRef}
        onReady={onReady}
        onTimeUpdate={onTimeUpdate}
        onDurationChange={setMediaDuration}
        onPlaybackEnded={onPlaybackEnded}
        subtitlesEnabled={subtitlesEnabled}
        onSubtitlesEnabledChange={onSubtitlesEnabledChange}
        subtitleStyle={subtitleStyle}
        onSubtitleStyleChange={onSubtitleStyleChange}
        onPlaybackStateChange={onPlaybackStateChange}
        playbackRate={playbackRate}
        onPlaybackRateChange={onPlaybackRateChange}
        preferenceStorage={preferenceStorage}
      />
    );
  }

  return (
    <div className="@container flex h-full min-h-0 flex-col bg-surface">
      <div ref={stageRef} className="shrink-0 p-3 pb-2">
        {renderStage()}
      </div>

      <div className="flex shrink-0 flex-col px-3 pb-2">
        <div className="flex min-h-[28px] items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2">
            {totalDuration > 0 ? (
              <span className="truncate font-mono text-xs tabular-nums text-subtle">
                <span className="hidden @[390px]:inline">当前播放 </span>
                {formatTimestamp(safeTime)} / {formatTimestamp(totalDuration)}
              </span>
            ) : (
              <span className="truncate text-xs text-faint">
                {selectedVideo ? "等待播放时长" : "未选择视频"}
              </span>
            )}
            {prevVideo || nextVideo ? (
              <div className="flex shrink-0 items-center gap-0.5 border-l border-line/80 pl-2">
                <button
                  type="button"
                  disabled={!prevVideo}
                  data-testid="player-prev-video"
                  aria-label={prevVideo ? `上一个视频：${prevVideo.title}` : "已是第一个视频"}
                  title={prevVideo ? `上一个视频：${prevVideo.title} (Shift+P)` : "已是第一个视频"}
                  onClick={() => prevVideo && onSelectPrevVideo?.()}
                  className={`inline-flex h-7 w-7 items-center justify-center rounded-lg transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40 ${
                    prevVideo
                      ? "text-subtle hover:bg-soft hover:text-strong active:scale-95"
                      : "cursor-not-allowed text-faint/50"
                  }`}
                >
                  <SkipBack size={14} strokeWidth={2.2} aria-hidden="true" />
                </button>
                <button
                  type="button"
                  disabled={!nextVideo}
                  data-testid="player-next-video"
                  aria-label={nextVideo ? `下一个视频：${nextVideo.title}` : "已是最后一个视频"}
                  title={nextVideo ? `下一个视频：${nextVideo.title} (Shift+N)` : "已是最后一个视频"}
                  onClick={() => nextVideo && onSelectNextVideo?.()}
                  className={`inline-flex h-7 w-7 items-center justify-center rounded-lg transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40 ${
                    nextVideo
                      ? "text-subtle hover:bg-soft hover:text-strong active:scale-95"
                      : "cursor-not-allowed text-faint/50"
                  }`}
                >
                  <SkipForward size={14} strokeWidth={2.2} aria-hidden="true" />
                </button>
              </div>
            ) : null}
          </div>
          <div className="flex shrink-0 items-center gap-1">
            {videoSource && selectedVideo?.sourceType !== "audio" ? (
              <WorkspaceOverflowMenu
                open={speedMenuOpen}
                onOpenChange={setSpeedMenuOpen}
                label="播放倍速"
                placement="bottom"
                hasPopup="dialog"
                menuClassName="w-[280px]"
                triggerContent={(
                  <span className="font-mono text-[11px] font-semibold tabular-nums">
                    {formatPlaybackRate(playbackRate)}
                  </span>
                )}
                triggerClassName={`inline-flex h-7 shrink-0 items-center justify-center rounded-lg border px-2 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40 ${
                  Math.abs(playbackRate - 1) > 0.001
                    ? "border-accent/30 bg-accent/10 text-accent"
                    : "border-transparent text-subtle hover:bg-soft hover:text-strong"
                }`}
              >
                <div
                  role="dialog"
                  aria-label="播放倍速"
                  className="flex flex-col gap-2.5 p-2.5"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-strong">播放倍速</span>
                    <div className="flex items-center gap-1.5">
                      <span
                        data-testid="playback-rate-readout"
                        className="font-mono text-xs font-semibold tabular-nums text-accent"
                      >
                        {Math.abs(playbackRate - 1) < 0.001
                          ? `${formatPlaybackRate(1)} 正常`
                          : formatPlaybackRate(playbackRate)}
                      </span>
                      {Math.abs(playbackRate - 1) >= 0.001 ? (
                        <button
                          type="button"
                          onClick={() => onPlaybackRateChange?.(1)}
                          className="rounded-md border border-line bg-muted px-1.5 py-0.5 text-[10px] font-medium text-subtle transition-colors hover:border-accent/40 hover:text-accent"
                        >
                          重置
                        </button>
                      ) : null}
                    </div>
                  </div>
                  <div style={{ paddingInline: "calc(100% / 14 - 8px)" }}>
                    <input
                      type="range"
                      aria-label="播放倍速滑条"
                      aria-valuetext={Math.abs(playbackRate - 1) < 0.001 ? "1x 正常" : formatPlaybackRate(playbackRate)}
                      min={0}
                      max={PLAYBACK_RATE_TICKS.length - 1}
                      step={1}
                      value={findNearestPlaybackRateIndex(playbackRate)}
                      onChange={(event) => {
                        const nextRate = PLAYBACK_RATE_TICKS[Number(event.target.value)] ?? 1;
                        onPlaybackRateChange?.(nextRate);
                      }}
                      className="block w-full cursor-pointer accent-accent"
                    />
                  </div>
                  <div className="grid grid-cols-7 items-center">
                    {PLAYBACK_RATE_TICKS.map((tick) => {
                      const active = Math.abs(playbackRate - tick) < 0.001;
                      return (
                        <button
                          key={tick}
                          type="button"
                          onClick={() => onPlaybackRateChange?.(tick)}
                          className={`mx-auto whitespace-nowrap rounded px-1 py-0.5 font-mono text-[10px] tabular-nums transition-colors ${
                            active
                              ? "bg-accent/10 font-semibold text-accent"
                              : "text-faint hover:bg-soft hover:text-strong"
                          }`}
                        >
                          {formatPlaybackRate(tick)}
                        </button>
                      );
                    })}
                  </div>
                </div>
              </WorkspaceOverflowMenu>
            ) : null}
            {subtitleSource ? (
              <WorkspaceNativeSubtitleSettings
                subtitlesEnabled={subtitlesEnabled}
                onSubtitlesEnabledChange={onSubtitlesEnabledChange}
                followOverviewPlayback={followOverviewPlayback}
                onFollowOverviewPlaybackChange={onFollowOverviewPlaybackChange}
                style={subtitleStyle}
                onStyleChange={onSubtitleStyleChange}
                playerVisible={playerVisible}
                anyModalOpen={anyModalOpen}
              />
            ) : null}
            {exportActions.length > 0 ? (
              <WorkspaceExportMenu exportActions={exportActions} />
            ) : null}
          </div>
        </div>
      </div>

      <div className="flex shrink-0 items-center justify-between gap-2 border-y border-line bg-muted/50 px-3 py-1.5">
        <LayoutGroup id={subTabIndicatorId}>
          <div
            role="tablist"
            aria-label="播放区下方工具切换"
            onKeyDown={handleSubTabKeyDown}
            className="flex min-w-0 items-center gap-1"
          >
            {availableSubTabs.map((tab) => {
              const active = effectiveSubTab === tab.id;
              return (
                <button
                  key={tab.id}
                  ref={(node) => {
                    if (node) subTabRefs.current.set(tab.id, node);
                    else subTabRefs.current.delete(tab.id);
                  }}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  tabIndex={active ? 0 : -1}
                  onClick={() => {
                    subTabSwitchedRef.current = true;
                    setActiveSubTab(tab.id);
                  }}
                  className={`relative inline-flex h-7 shrink-0 items-center whitespace-nowrap rounded-lg border border-transparent px-2.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40 ${
                    active
                      ? "font-semibold text-accent"
                      : "text-subtle hover:bg-soft hover:text-strong"
                  }`}
                >
                  {active ? (
                    <motion.span
                      layoutId={subTabIndicatorId}
                      transition={MOTION_TRANSITIONS.tabIndicator}
                      className="pointer-events-none absolute inset-0 rounded-lg border border-accent/25 bg-accent/10"
                      aria-hidden="true"
                    />
                  ) : null}
                  <span className="relative z-10">{tab.label}</span>
                </button>
              );
            })}
          </div>
        </LayoutGroup>
        {activeSubTabBadge ? (
          <span className="shrink-0 rounded bg-soft px-1.5 py-0.5 text-[11px] font-medium tabular-nums text-subtle">
            {activeSubTabBadge}
          </span>
        ) : null}
      </div>

      {effectiveSubTab === "chapters" ? (
        <LayoutGroup id={chapterIndicatorId}>
          <motion.nav
            key="player-subpanel-chapters"
            aria-label="视频章节"
            initial={subTabSwitchedRef.current ? { opacity: 0, y: 4 } : false}
            animate={{ opacity: 1, y: 0 }}
            transition={MOTION_TRANSITIONS.contentEnter}
            onMouseEnter={() => {
              isListHoveredRef.current = true;
            }}
            onMouseLeave={() => {
              isListHoveredRef.current = false;
            }}
            className="min-h-0 flex-1 divide-y divide-line-soft overflow-y-auto"
          >
            {summaryLoading && !chapters.length ? (
              <div className="space-y-2.5 p-3">
                {[0, 1, 2].map((index) => (
                  <div key={index} className="motion-shimmer h-9 rounded-lg bg-soft" />
                ))}
              </div>
            ) : chapters.length > 0 ? (
              chapters.map((chapter) => {
                const isActive = chapter.id === activeChapterId;
                return (
                  <button
                    key={chapter.id}
                    ref={(node) => {
                      if (node) chapterButtonRefs.current.set(chapter.id, node);
                      else chapterButtonRefs.current.delete(chapter.id);
                    }}
                    type="button"
                    aria-current={isActive ? "time" : undefined}
                    onClick={() => onSeek?.({
                      seconds: chapter.start_seconds,
                      endSeconds: chapter.end_seconds,
                      chapterTitle: chapter.title,
                    })}
                    className={`relative flex w-full items-start gap-2.5 px-3 py-2.5 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent/40 ${
                      isActive
                        ? "font-semibold text-strong"
                        : "text-body hover:bg-soft/70"
                    }`}
                  >
                    {isActive ? (
                      <motion.span
                        layoutId={chapterIndicatorId}
                        transition={MOTION_TRANSITIONS.chapterIndicator}
                        className="pointer-events-none absolute inset-0 border-l-2 border-accent bg-accent/10"
                        aria-hidden="true"
                      />
                    ) : null}
                    <span
                      className={`relative z-10 shrink-0 pt-0.5 font-mono text-xs tabular-nums ${
                        isActive ? "text-accent" : "text-faint"
                      }`}
                    >
                      {formatTimestamp(chapter.start_seconds)}
                    </span>
                    <span className="relative z-10 line-clamp-2 min-w-0 flex-1 text-[13px] leading-snug">
                      {chapter.title}
                    </span>
                  </button>
                );
              })
            ) : (
              <div className="flex h-full min-h-[140px] flex-col items-center justify-center gap-2 p-4 text-center">
                <ListVideo size={18} className="text-faint" aria-hidden="true" />
                <p className="text-xs font-medium text-subtle">尚未生成章节</p>
                {canGenerateSummary && typeof onGenerateSummary === "function" ? (
                  <button
                    type="button"
                    disabled={isGeneratingSummary}
                    onClick={() => onGenerateSummary()}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-accent/30 bg-accent/10 px-2.5 py-1.5 text-xs font-semibold text-accent transition-colors hover:bg-accent/15 disabled:opacity-50"
                  >
                    <Sparkles size={12} aria-hidden="true" />
                    {isGeneratingSummary ? "正在生成..." : "生成 AI 概括"}
                  </button>
                ) : null}
              </div>
            )}
          </motion.nav>
        </LayoutGroup>
      ) : (
        <motion.div
          key={`player-subpanel-${effectiveSubTab}`}
          role="tabpanel"
          aria-label={effectiveSubTab === "knowledge-cards" ? "知识卡片" : "我的笔记"}
          initial={{ opacity: 0, y: 4 }}
          animate={{ opacity: 1, y: 0 }}
          transition={MOTION_TRANSITIONS.contentEnter}
          className="min-h-0 flex-1 overflow-hidden"
        >
          {effectiveSubTab === "knowledge-cards" ? renderKnowledgeCards?.() : renderNotes?.()}
        </motion.div>
      )}
    </div>
  );
}
