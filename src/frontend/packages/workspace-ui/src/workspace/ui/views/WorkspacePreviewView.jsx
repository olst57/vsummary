import { useEffect, useRef, useState } from "react";
import { DEFAULT_SUBTITLE_STYLE, WorkspaceNativeSubtitleSettings } from "../WorkspaceNativeSubtitleSettings";
import { WorkspaceSubtitleDisplay } from "../WorkspaceSubtitleDisplay";
import { useNativeFullscreenSubtitles } from "../useNativeFullscreenSubtitles";
import { useVideoProgress, useVideoVolume } from "../workspacePlaybackPreferences";
import { buildVideoKey } from "../../model/workspaceControllerUtils";

export function WorkspacePreviewView({
  previewSource,
  previewSubtitleSource = null,
  previewSeekRequest,
  seriesId = null,
  videoId = null,
  preferenceStorage = null,
}) {
  const previewVideoRef = useRef(null);
  const subtitleTrackRef = useRef(null);
  const [subtitlesEnabled, setSubtitlesEnabled] = useState(() => {
    try {
      const saved = window.localStorage.getItem("video-include.player-subtitles-enabled");
      if (saved === "false") return false;
      if (saved === "true") return true;
    } catch {
      // Ignore storage access failures.
    }
    return Boolean(previewSubtitleSource);
  });
  const updateSubtitlesEnabled = (next) => {
    const resolved = Boolean(next);
    setSubtitlesEnabled(resolved);
    try {
      window.localStorage.setItem("video-include.player-subtitles-enabled", String(resolved));
    } catch {
      // Ignore storage access failures.
    }
  };
  const [subtitleStyle, setSubtitleStyle] = useState(DEFAULT_SUBTITLE_STYLE);
  const updateSubtitleStyle = (next) => setSubtitleStyle((current) => ({ ...current, ...next }));
  const { resumeSeconds, saveProgress, clearProgress } = useVideoProgress(
    buildVideoKey(seriesId, videoId),
    preferenceStorage,
  );
  useVideoVolume(previewVideoRef, previewSource, preferenceStorage);
  const nativeFullscreen = useNativeFullscreenSubtitles({
    videoRef: previewVideoRef,
    subtitleTrackRef,
    subtitleSource: previewSubtitleSource,
    subtitlesEnabled,
  });
  const seekSeconds = previewSeekRequest ? previewSeekRequest.seconds : resumeSeconds;

  useEffect(() => {
    if (!Number.isFinite(seekSeconds) || !previewVideoRef.current) {
      return;
    }

    const video = previewVideoRef.current;
    const seekTo = () => {
      const duration = Number.isFinite(video.duration) ? video.duration : null;
      const nextSeconds =
        duration == null
          ? Math.max(0, seekSeconds)
          : Math.min(Math.max(0, seekSeconds), previewSeekRequest ? duration : Math.max(0, duration - 0.1));
      video.currentTime = nextSeconds;
    };

    if (video.readyState >= 1) {
      seekTo();
      return;
    }

    video.addEventListener("loadedmetadata", seekTo, { once: true });
    return () => {
      video.removeEventListener("loadedmetadata", seekTo);
    };
  }, [previewSeekRequest, previewSource, seekSeconds]);

  return (
    <div className="flex flex-col gap-3">
      {previewSubtitleSource ? (
        <div className="flex justify-end">
            <WorkspaceNativeSubtitleSettings
              subtitlesEnabled={subtitlesEnabled}
              onSubtitlesEnabledChange={updateSubtitlesEnabled}
              style={subtitleStyle}
              onStyleChange={setSubtitleStyle}
            />
        </div>
      ) : null}
      <div className="workspace-elevated-panel relative overflow-hidden rounded-3xl border bg-black shadow-sm">
        <video
          key={previewSource}
          ref={previewVideoRef}
          className="h-full w-full max-h-[72dvh] bg-black"
          controls
          controlsList="nodownload noremoteplayback"
          disablePictureInPicture
          preload="metadata"
          onTimeUpdate={(event) => {
            if (!event.currentTarget.ended) saveProgress(event.currentTarget.currentTime);
          }}
          onEnded={clearProgress}
        >
          <source src={previewSource} />
          {previewSubtitleSource ? (
            <track
              ref={subtitleTrackRef}
              kind="subtitles"
              src={previewSubtitleSource}
              srcLang="zh-CN"
              label="中文字幕"
            />
          ) : null}
        </video>
        {!nativeFullscreen ? (
          <WorkspaceSubtitleDisplay
            videoRef={previewVideoRef}
            subtitleTrackRef={subtitleTrackRef}
            subtitleSource={previewSubtitleSource}
            enabled={subtitlesEnabled}
            style={{ ...subtitleStyle, onPositionChange: (position) => updateSubtitleStyle({ position }) }}
          />
        ) : null}
      </div>
    </div>
  );
}
