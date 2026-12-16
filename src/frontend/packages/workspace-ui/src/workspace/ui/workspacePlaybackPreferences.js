import { useEffect, useLayoutEffect, useState } from "react";

const AUDIO_STORAGE_KEY = "video-include.playback-audio";
const PROGRESS_STORAGE_PREFIX = "video-include.playback-progress:";

export function startVideoPlayback(video) {
  const result = video?.play?.();
  if (result && typeof result.catch === "function") {
    result.catch((error) => {
      if (error?.name !== "NotAllowedError" && error?.name !== "AbortError") {
        console.error("视频播放失败", error);
      }
    });
  }
}

export function useVideoVolume(videoRef, videoSource, storage = null) {
  useLayoutEffect(() => {
    const video = videoRef.current;
    if (!video || !storage) return;

    let saved = null;
    try {
      const raw = storage.getItem?.(AUDIO_STORAGE_KEY);
      saved = raw ? JSON.parse(raw) : null;
    } catch {
      // A damaged value falls back to the browser defaults.
    }
    if (saved && typeof saved === "object") {
      if (Number.isFinite(saved.volume) && saved.volume >= 0 && saved.volume <= 1) video.volume = saved.volume;
      video.muted = saved.muted === true;
    }

    const saveVolume = () => {
      try {
        storage.setItem?.(AUDIO_STORAGE_KEY, JSON.stringify({
          volume: video.volume,
          muted: video.muted,
        }));
      } catch {
        // Ignore storage quota or restricted-mode errors.
      }
    };
    video.addEventListener("volumechange", saveVolume);
    return () => video.removeEventListener("volumechange", saveVolume);
  }, [videoRef, videoSource, storage]);
}

export function useVideoProgress(videoKey, storage = null) {
  const storageKey = videoKey ? PROGRESS_STORAGE_PREFIX + videoKey : null;
  const [resume, setResume] = useState(null);

  useEffect(() => {
    if (!storageKey || !storage) {
      setResume(null);
      return;
    }
    let seconds = Number.NaN;
    try {
      seconds = Number(storage.getItem?.(storageKey));
    } catch {
      seconds = Number.NaN;
    }
    setResume({ storageKey, seconds: Number.isFinite(seconds) && seconds > 0 ? seconds : null });
  }, [storageKey, storage]);

  return {
    resumeSeconds: storageKey && resume?.storageKey === storageKey ? resume.seconds : null,
    saveProgress(seconds) {
      if (!storageKey || !storage || !Number.isFinite(seconds) || seconds < 1) return;
      const value = String(Math.floor(seconds));
      try {
        if (storage.getItem?.(storageKey) !== value) storage.setItem?.(storageKey, value);
      } catch {
        // Ignore storage quota or restricted-mode errors.
      }
    },
    clearProgress() {
      if (!storageKey || !storage) return;
      try {
        storage.removeItem?.(storageKey);
      } catch {
        // Ignore storage quota or restricted-mode errors.
      }
      setResume(null);
    },
  };
}
