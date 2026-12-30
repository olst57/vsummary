import { useCallback, useEffect, useLayoutEffect, useRef } from "react";
import { Download } from "lucide-react";

import { DEFAULT_SUBTITLE_STYLE } from "./WorkspaceNativeSubtitleSettings";
import { WorkspaceSubtitleDisplay } from "./WorkspaceSubtitleDisplay";
import { useNativeFullscreenSubtitles } from "./useNativeFullscreenSubtitles";
import { startVideoPlayback, snapPlaybackRate, useVideoVolume } from "./workspacePlaybackPreferences";

export function WorkspaceVideoPlayer({
  videoSource,
  subtitleSource = null,
  playerSeekRequest,
  videoSourceType = "video",
  playerRef,
  onReady,
  onTimeUpdate,
  onDurationChange = null,
  resumeSeconds = null,
  onPlaybackEnded,
  subtitlesEnabled = Boolean(subtitleSource),
  onSubtitlesEnabledChange = () => {},
  subtitleStyle = DEFAULT_SUBTITLE_STYLE,
  onSubtitleStyleChange = () => {},
  onPlaybackStateChange = () => {},
  playbackRate = 1,
  onPlaybackRateChange = null,
  compactStage = false,
  active = true,
  preferenceStorage = null,
}) {
  const videoRef = useRef(null);
  const attachVideo = useCallback((element) => {
    videoRef.current = element;
    if (playerRef) playerRef.current = element;
  }, [playerRef]);
  const subtitleTrackRef = useRef(null);
  const resumedVideoSourceRef = useRef(null);
  const activeRef = useRef(active);
  const lastHandledSeekKeyRef = useRef(null);
  activeRef.current = active;
  const isAudioSource = videoSourceType === "audio";
  const effectivePlaybackRate = Number.isFinite(playbackRate) && playbackRate > 0
    ? snapPlaybackRate(playbackRate)
    : playbackRate;
  useVideoVolume(videoRef, isAudioSource ? null : videoSource, preferenceStorage);
  const nativeFullscreen = useNativeFullscreenSubtitles({
    videoRef,
    subtitleTrackRef,
    videoSource: isAudioSource ? null : videoSource,
    subtitleSource: isAudioSource ? null : subtitleSource,
    subtitlesEnabled,
    onSubtitlesEnabledChange,
  });
  const showSubtitleOverlay = Boolean(subtitleSource) && subtitlesEnabled && !nativeFullscreen;

  useEffect(() => {
    onPlaybackStateChange(false);
    onDurationChange?.(null);
  }, [videoSource]);

  useLayoutEffect(() => {
    const video = videoRef.current;
    if (isAudioSource || !video || !Number.isFinite(effectivePlaybackRate) || effectivePlaybackRate <= 0) {
      return;
    }
    video.defaultPlaybackRate = effectivePlaybackRate;
    if (Math.abs(video.playbackRate - effectivePlaybackRate) > 0.001) {
      video.playbackRate = effectivePlaybackRate;
    }
  }, [isAudioSource, effectivePlaybackRate, videoSource]);

  useLayoutEffect(() => () => {
    videoRef.current?.pause();
  }, []);

  useEffect(() => {
    if (!active && videoRef.current && !videoRef.current.paused) {
      videoRef.current.pause();
    }
  }, [active]);

  // Every switch to a source may resume it again, including one already resumed this session.
  // This must run before the seek effect so a seek request is not skipped by a stale key.
  useEffect(() => {
    resumedVideoSourceRef.current = null;
    lastHandledSeekKeyRef.current = null;
  }, [videoSource]);

  useEffect(() => {
    if (isAudioSource || !playerSeekRequest || !videoRef.current) {
      return;
    }

    const requestKey = playerSeekRequest.requestId
      ?? `${videoSource ?? ""}::${playerSeekRequest.seconds}::${playerSeekRequest.reveal ? "reveal" : "silent"}`;
    if (lastHandledSeekKeyRef.current === requestKey) {
      return;
    }
    lastHandledSeekKeyRef.current = requestKey;

    const shouldAutoPlay = Boolean(activeRef.current || playerSeekRequest.reveal === true);
    const video = videoRef.current;
    const seekTo = () => {
      if (!Number.isFinite(playerSeekRequest.seconds)) {
        return;
      }
      const duration = Number.isFinite(video.duration) ? video.duration : null;
      const nextSeconds =
        duration == null
          ? Math.max(0, playerSeekRequest.seconds)
          : Math.min(Math.max(0, playerSeekRequest.seconds), duration);
      video.currentTime = nextSeconds;
      if (shouldAutoPlay) {
        startVideoPlayback(video);
      }
    };

    if (video.readyState >= 1) {
      seekTo();
      return;
    }

    video.addEventListener("loadedmetadata", seekTo, { once: true });
    return () => {
      video.removeEventListener("loadedmetadata", seekTo);
    };
  }, [isAudioSource, playerSeekRequest, videoSource]);

  useEffect(() => {
    if (isAudioSource || !Number.isFinite(resumeSeconds) || resumeSeconds <= 0 || !videoRef.current) {
      return;
    }
    if (resumedVideoSourceRef.current === videoSource) {
      return;
    }
    resumedVideoSourceRef.current = videoSource;
    // The video was opened at a specific time (e.g. from a study plan); that wins over resuming.
    if (playerSeekRequest) {
      return;
    }

    const video = videoRef.current;
    const resume = () => {
      const duration = Number.isFinite(video.duration) ? video.duration : null;
      video.currentTime = duration == null
        ? resumeSeconds
        : Math.min(resumeSeconds, Math.max(0, duration - 0.1));
    };

    if (video.readyState >= 1) {
      resume();
      return;
    }

    video.addEventListener("loadedmetadata", resume, { once: true });
    return () => video.removeEventListener("loadedmetadata", resume);
  }, [isAudioSource, resumeSeconds, videoSource]);

  const videoElement = videoSource ? (
    <>
      <video
        key={videoSource}
        ref={attachVideo}
        className={`h-full w-full object-contain${showSubtitleOverlay ? " workspace-video-overlay-captions" : ""}`}
        controls
        controlsList="nodownload noremoteplayback"
        disablePictureInPicture
        preload="metadata"
        onPlay={() => onPlaybackStateChange(true)}
        onPause={() => onPlaybackStateChange(false)}
        onError={() => onReady?.(null)}
        onEnded={() => {
          onPlaybackStateChange(false);
          onPlaybackEnded?.();
        }}
        onLoadedMetadata={(event) => {
          const video = event.currentTarget;
          if (Number.isFinite(effectivePlaybackRate) && effectivePlaybackRate > 0) {
            video.defaultPlaybackRate = effectivePlaybackRate;
            if (Math.abs(video.playbackRate - effectivePlaybackRate) > 0.001) {
              video.playbackRate = effectivePlaybackRate;
            }
          }
          const nextDuration = video.duration;
          if (Number.isFinite(nextDuration) && nextDuration > 0) {
            onDurationChange?.(nextDuration);
          }
          onReady?.(video.currentTime);
        }}
        onRateChange={(event) => {
          const video = event.currentTarget;
          if (video.readyState < 1) {
            return;
          }
          const nextRate = video.playbackRate;
          if (!Number.isFinite(nextRate) || nextRate <= 0) {
            return;
          }
          const snappedRate = snapPlaybackRate(nextRate);
          // Native controls can produce rates outside the discrete stops (e.g. 0.25x / 1.75x):
          // snap the element and report the snapped value so playback and UI stay in sync.
          if (Math.abs(nextRate - snappedRate) > 0.001) {
            video.playbackRate = snappedRate;
          }
          if (Math.abs(snappedRate - playbackRate) > 0.001) {
            onPlaybackRateChange?.(snappedRate);
          }
        }}
        onDurationChange={(event) => {
          const nextDuration = event.currentTarget.duration;
          if (Number.isFinite(nextDuration) && nextDuration > 0) {
            onDurationChange?.(nextDuration);
          }
        }}
        onTimeUpdate={(event) => {
          if (!event.currentTarget.ended) onTimeUpdate?.(event.currentTarget.currentTime);
        }}
      >
        <source src={videoSource} />
        {subtitleSource ? (
          <track
            key={subtitleSource}
            ref={subtitleTrackRef}
            kind="subtitles"
            src={subtitleSource}
            srcLang="zh-CN"
            label="中文字幕"
          />
        ) : null}
      </video>
      {showSubtitleOverlay ? (
        <WorkspaceSubtitleDisplay
          key={`subtitle-overlay:${videoSource}:${subtitleSource ?? ""}`}
          videoRef={videoRef}
          subtitleTrackRef={subtitleTrackRef}
          subtitleSource={subtitleSource}
          enabled={subtitlesEnabled}
          style={{ ...subtitleStyle, onPositionChange: (position) => onSubtitleStyleChange?.({ ...subtitleStyle, position }) }}
        />
      ) : null}
    </>
  ) : null;

  if (compactStage) {
    if (isAudioSource) {
      return (
        <div className="flex aspect-video w-full flex-col items-center justify-center rounded-xl border border-line bg-muted/60 p-4 text-center text-xs font-semibold text-subtle">
          音频文件暂不支持预览
        </div>
      );
    }
    if (!videoSource) {
      return (
        <div className="flex aspect-video w-full flex-col items-center justify-center gap-2 rounded-xl border border-line-strong bg-inverse px-4 text-center shadow-sm">
          <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-white/10 text-faint">
            <Download size={18} aria-hidden="true" />
          </span>
          <p className="text-xs font-semibold text-on-inverse">视频尚未下载</p>
          <p className="max-w-xs text-[11px] leading-relaxed text-faint">
            在左侧来源列表点击「下载视频」，完成后即可在这里预览。
          </p>
        </div>
      );
    }
    return (
      <div className="relative aspect-video w-full overflow-hidden rounded-xl border border-line bg-black shadow-sm">
        {videoElement}
      </div>
    );
  }

  return (
    <div className="flex h-full min-h-0 flex-col gap-3">
      {isAudioSource ? (
        <div className="workspace-elevated-panel rounded-3xl border p-8 text-center text-sm font-semibold text-subtle shadow-sm">
          音频文件暂不支持预览
        </div>
      ) : videoSource ? (
        <div className="workspace-video-stage flex min-h-0 flex-1 items-center justify-center overflow-hidden">
          <div className="workspace-video-frame relative overflow-hidden rounded-3xl border border-line bg-soft shadow-sm">
            {videoElement}
          </div>
        </div>
      ) : (
        // 未下载的媒体没有可播放源：给一个和播放器等大的 16:9 占位，
        // 说明当前状态并指向左栏的下载入口，而不是留一条没有信息的黑条。
        <div className="workspace-elevated-panel flex min-h-0 flex-1 w-full flex-col items-center justify-center gap-3 overflow-hidden rounded-3xl border border-line-strong bg-inverse px-6 text-center shadow-sm">
          <span className="flex h-12 w-12 items-center justify-center rounded-2xl bg-white/10 text-faint">
            <Download size={22} aria-hidden="true" />
          </span>
          <p className="text-sm font-semibold text-on-inverse">视频尚未下载</p>
          <p className="max-w-sm text-xs leading-relaxed text-faint">
            在左侧来源列表点击「下载视频」，下载完成后即可在这里预览。
          </p>
        </div>
      )}
    </div>
  );
}
