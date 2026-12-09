import { useEffect, useMemo, useRef, useState } from "react";
import { Film, ListVideo, Sparkles, Unlink } from "lucide-react";

import { formatTimestamp } from "../../shared/lib/time";
import { WorkspaceNativeSubtitleSettings } from "./WorkspaceNativeSubtitleSettings";
import { WorkspaceVideoPlayer } from "./WorkspaceVideoPlayer";
import { WorkspaceOverflowMenu } from "./shared/WorkspaceOverflowMenu";
import { WorkspaceExportMenu } from "./shared/WorkspaceToolHeader";

const PLAYBACK_RATE_MIN = 0.5;
const PLAYBACK_RATE_MAX = 3;
const PLAYBACK_RATE_STEP = 0.05;
const PLAYBACK_RATE_TICKS = [0.5, 1, 1.5, 2, 3];

function formatPlaybackRate(rate) {
  const safe = Number.isFinite(rate) && rate > 0 ? rate : 1;
  return `${Number(safe.toFixed(2))}x`;
}

function clampPlaybackRate(rate) {
  const safe = Number.isFinite(rate) ? rate : 1;
  return Math.min(PLAYBACK_RATE_MAX, Math.max(PLAYBACK_RATE_MIN, safe));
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

export function WorkspacePlayerColumn({
  seriesId = null,
  videoId = null,
  selectedVideo = null,
  videoSource = undefined,
  subtitleSource = null,
  playerSeekRequest = null,
  resumeSeconds = null,
  playbackTime = null,
  onTimeUpdate = null,
  onPlaybackEnded = null,
  onPlaybackStateChange = null,
  playbackRate = 1,
  onPlaybackRateChange = null,
  subtitlesEnabled = false,
  onSubtitlesEnabledChange = null,
  subtitleStyle = null,
  onSubtitleStyleChange = null,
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
  shortcutsEnabled = true,
}) {
  const [mediaDuration, setMediaDuration] = useState(null);
  const [speedMenuOpen, setSpeedMenuOpen] = useState(false);
  const stageRef = useRef(null);
  const isListHoveredRef = useRef(false);
  const chapterButtonRefs = useRef(new Map());

  const chapters = useMemo(
    () => (Array.isArray(summary?.chapters) ? summary.chapters : []),
    [summary?.chapters],
  );

  useEffect(() => {
    setMediaDuration(null);
  }, [selectedVideo?.id, videoSource]);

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

  useEffect(() => {
    if (!shortcutsEnabled || typeof window === "undefined") {
      return undefined;
    }
    const handleKeyDown = (event) => {
      if (event.isComposing || event.keyCode === 229) {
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

      if (event.key === " " || event.code === "Space") {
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

      if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
        const delta = event.key === "ArrowLeft" ? -5 : 5;
        const videoEl = stageRef.current?.querySelector("video");
        if (videoEl) {
          event.preventDefault();
          const maxDuration = Number.isFinite(videoEl.duration) && videoEl.duration > 0
            ? videoEl.duration
            : (totalDuration > 0 ? totalDuration : Infinity);
          videoEl.currentTime = Math.min(maxDuration, Math.max(0, (videoEl.currentTime || 0) + delta));
          return;
        }
        if (totalDuration > 0) {
          event.preventDefault();
          onSeek?.({
            seconds: Math.min(totalDuration, Math.max(0, safeTime + delta)),
          });
        }
        return;
      }

      if (event.key === "ArrowUp" || event.key === "ArrowDown") {
        if (!chapters.length) {
          return;
        }
        event.preventDefault();
        const currentIndex = activeChapterId
          ? chapters.findIndex((ch) => ch.id === activeChapterId)
          : -1;
        const nextIndex = event.key === "ArrowUp"
          ? (currentIndex > 0 ? currentIndex - 1 : 0)
          : (currentIndex >= 0 ? Math.min(chapters.length - 1, currentIndex + 1) : 0);
        const targetChapter = chapters[nextIndex];
        if (targetChapter) {
          onSeek?.({
            seconds: targetChapter.start_seconds,
            endSeconds: targetChapter.end_seconds,
            chapterTitle: targetChapter.title,
          });
        }
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [shortcutsEnabled, chapters, activeChapterId, totalDuration, safeTime, onSeek]);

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
          })}
        </div>
      );
    }
    return (
      <WorkspaceVideoPlayer
        compactStage
        videoSource={videoSource}
        subtitleSource={subtitleSource}
        playerSeekRequest={playerSeekRequest}
        videoSourceType={selectedVideo?.sourceType}
        resumeSeconds={resumeSeconds}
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
      />
    );
  }

  return (
    <div className="flex h-full min-h-0 flex-col bg-surface">
      <div ref={stageRef} className="shrink-0 p-3 pb-2">
        {renderStage()}
      </div>

      <div className="flex shrink-0 flex-col px-3 pb-2">
        <div className="flex min-h-[28px] items-center justify-between gap-2">
          {totalDuration > 0 ? (
            <span className="font-mono text-xs tabular-nums text-subtle">
              当前播放 {formatTimestamp(safeTime)} / {formatTimestamp(totalDuration)}
            </span>
          ) : (
            <span className="text-xs text-faint">
              {selectedVideo ? "等待播放时长" : "未选择视频"}
            </span>
          )}
          <div className="flex shrink-0 items-center gap-1">
            {videoSource && selectedVideo?.sourceType !== "audio" ? (
              <WorkspaceOverflowMenu
                open={speedMenuOpen}
                onOpenChange={setSpeedMenuOpen}
                label="播放倍速"
                placement="bottom"
                menuClassName="w-[240px]"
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
                  onKeyDown={(event) => {
                    if (event.key === "Escape") {
                      event.preventDefault();
                      event.stopPropagation();
                      setSpeedMenuOpen(false);
                    }
                  }}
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
                  <input
                    type="range"
                    aria-label="播放倍速滑条"
                    aria-valuetext={Math.abs(playbackRate - 1) < 0.001 ? "1x 正常" : formatPlaybackRate(playbackRate)}
                    min={PLAYBACK_RATE_MIN}
                    max={PLAYBACK_RATE_MAX}
                    step={PLAYBACK_RATE_STEP}
                    value={clampPlaybackRate(playbackRate)}
                    onChange={(event) => onPlaybackRateChange?.(Number(event.target.value))}
                    className="block w-full cursor-pointer accent-accent"
                  />
                  <div className="flex items-center justify-between px-0.5">
                    {PLAYBACK_RATE_TICKS.map((tick) => {
                      const active = Math.abs(playbackRate - tick) < 0.001;
                      return (
                        <button
                          key={tick}
                          type="button"
                          onClick={() => onPlaybackRateChange?.(tick)}
                          className={`rounded px-1 py-0.5 font-mono text-[10px] tabular-nums transition-colors ${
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
              />
            ) : null}
            {exportActions.length > 0 ? (
              <WorkspaceExportMenu exportActions={exportActions} />
            ) : null}
          </div>
        </div>
      </div>

      <div className="flex shrink-0 items-center justify-between border-y border-line bg-muted/60 px-3 py-2">
        <span className="text-xs font-semibold text-strong">章节</span>
        <span className="rounded bg-soft px-1.5 py-0.5 text-[11px] font-medium tabular-nums text-subtle">
          {chapters.length} 个
        </span>
      </div>

      <nav
        aria-label="视频章节"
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
                className={`flex w-full items-start gap-2.5 border-l-2 px-3 py-2.5 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent/40 ${
                  isActive
                    ? "border-accent bg-accent/10 font-semibold text-strong"
                    : "border-transparent text-body hover:bg-soft/70"
                }`}
              >
                <span
                  className={`shrink-0 pt-0.5 font-mono text-xs tabular-nums ${
                    isActive ? "text-accent" : "text-faint"
                  }`}
                >
                  {formatTimestamp(chapter.start_seconds)}
                </span>
                <span className="line-clamp-2 min-w-0 flex-1 text-[13px] leading-snug">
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
      </nav>

      <div className="flex shrink-0 items-center justify-between border-t border-line bg-muted/40 px-3 py-1.5 text-[11px] text-faint">
        <span>Space 播放/暂停</span>
        <span>← → 5s</span>
        <span>↑ ↓ 章节</span>
      </div>
    </div>
  );
}
