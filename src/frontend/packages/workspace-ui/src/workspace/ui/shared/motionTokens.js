export const MOTION_EASE_OUT = [0.22, 1, 0.36, 1];
export const MOTION_EASE_EXIT = [0.4, 0, 1, 1];

export const GPU_MOTION_STORAGE_KEY = "video-include.gpu-motion-enabled";
export const GPU_MOTION_CHANGE_EVENT = "vsummary:gpu-motion-change";

export function readGpuMotionPreference(storage = null) {
  if (typeof window !== "undefined") {
    try {
      const param = new URLSearchParams(window.location.search).get("gpuMotion");
      if (param === "0" || param === "false" || param === "off") {
        return false;
      }
      if (param === "1" || param === "true" || param === "on") {
        return true;
      }
    } catch {
      // Ignore malformed URLs in non-browser runtimes.
    }
  }
  const target = storage ?? (typeof window !== "undefined" ? window.localStorage : null);
  try {
    const raw = target?.getItem?.(GPU_MOTION_STORAGE_KEY);
    if (raw === "0" || raw === "false" || raw === "off") {
      return false;
    }
    if (raw === "1" || raw === "true" || raw === "on") {
      return true;
    }
  } catch {
    // Ignore restricted storage.
  }
  return true;
}

export function writeGpuMotionPreference(enabled, storage = null) {
  const next = Boolean(enabled);
  const target = storage ?? (typeof window !== "undefined" ? window.localStorage : null);
  try {
    target?.setItem?.(GPU_MOTION_STORAGE_KEY, next ? "1" : "0");
  } catch {
    // Ignore restricted storage.
  }
  if (typeof window !== "undefined" && typeof window.dispatchEvent === "function") {
    try {
      window.dispatchEvent(new CustomEvent(GPU_MOTION_CHANGE_EVENT, { detail: { enabled: next } }));
    } catch {
      // Ignore environments without CustomEvent.
    }
  }
  return next;
}

export function shouldUseGpuMotion({ enabled = true } = {}) {
  if (!enabled) {
    return false;
  }
  if (
    typeof window !== "undefined"
    && typeof window.matchMedia === "function"
    && window.matchMedia("(prefers-reduced-motion: reduce)").matches
  ) {
    return false;
  }
  return true;
}

export const MOTION_TRANSITIONS = {
  backdrop: { duration: 0.14, ease: "easeOut" },
  dialogEnter: { duration: 0.16, ease: MOTION_EASE_OUT },
  dialogExit: { duration: 0.11, ease: MOTION_EASE_EXIT },
  popoverEnter: { duration: 0.14, ease: MOTION_EASE_OUT },
  popoverExit: { duration: 0.1, ease: MOTION_EASE_EXIT },
  tabIndicator: { type: "spring", stiffness: 520, damping: 38, mass: 0.7 },
  chapterIndicator: { type: "spring", stiffness: 460, damping: 36, mass: 0.75 },
  contentEnter: { duration: 0.15, ease: MOTION_EASE_OUT },
  toolbarItem: { duration: 0.16, ease: MOTION_EASE_OUT },
  micro: { duration: 0.11, ease: MOTION_EASE_OUT },
};
