import { createPortal } from "react-dom";
import { useCallback, useEffect, useRef, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { Palette, RotateCcw, Settings2, Type } from "lucide-react";

import { MOTION_TRANSITIONS } from "./shared/motionTokens";
import { WorkspaceToggleSwitch } from "./shared/WorkspaceSettingsControls";

export const SUBTITLES_ENABLED_STORAGE_KEY = "video-include.player-subtitles-enabled";
export const SUBTITLE_STYLE_STORAGE_KEY = "video-include.subtitle-style";

export const DEFAULT_SUBTITLE_STYLE = {
  color: "#ffffff",
  backgroundColor: "#111827",
  fontScale: 4.2,
  position: 82,
};

function resolvePreferenceStorage(storage) {
  if (storage && typeof storage.getItem === "function" && typeof storage.setItem === "function") {
    return storage;
  }
  if (typeof window !== "undefined" && window.localStorage) {
    return window.localStorage;
  }
  return null;
}

export function loadSubtitleEnabledPreference(storage, fallback = true) {
  const store = resolvePreferenceStorage(storage);
  if (!store) {
    return fallback;
  }
  try {
    const raw = store.getItem(SUBTITLES_ENABLED_STORAGE_KEY);
    if (raw === "true") return true;
    if (raw === "false") return false;
    // One-time fallback read from unscoped localStorage for prior PreviewView users.
    if (typeof window !== "undefined" && window.localStorage && store !== window.localStorage) {
      const legacy = window.localStorage.getItem(SUBTITLES_ENABLED_STORAGE_KEY);
      if (legacy === "true") return true;
      if (legacy === "false") return false;
    }
  } catch {
    // Ignore storage read failures (private mode, restricted storage).
  }
  return fallback;
}

export function persistSubtitleEnabledPreference(enabled, storage) {
  const store = resolvePreferenceStorage(storage);
  if (!store) {
    return;
  }
  try {
    store.setItem(SUBTITLES_ENABLED_STORAGE_KEY, String(Boolean(enabled)));
  } catch {
    // Ignore storage write failures.
  }
}

const subtitleEnabledListeners = new Set();

/** One subtitle on/off switch shared by every player on the page, persisted across visits. */
export function useSubtitleEnabledPreference(storage, fallback = true) {
  const [enabled, setEnabledState] = useState(() => loadSubtitleEnabledPreference(storage, fallback));
  useEffect(() => {
    subtitleEnabledListeners.add(setEnabledState);
    return () => subtitleEnabledListeners.delete(setEnabledState);
  }, []);
  const setEnabled = useCallback((next) => {
    const resolved = Boolean(next);
    persistSubtitleEnabledPreference(resolved, storage);
    subtitleEnabledListeners.forEach((listener) => listener(resolved));
  }, [storage]);
  return [enabled, setEnabled];
}

export function loadSubtitleStylePreference(storage) {
  const store = resolvePreferenceStorage(storage);
  if (!store) {
    return DEFAULT_SUBTITLE_STYLE;
  }
  try {
    const raw = store.getItem(SUBTITLE_STYLE_STORAGE_KEY);
    if (!raw) {
      return DEFAULT_SUBTITLE_STYLE;
    }
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return DEFAULT_SUBTITLE_STYLE;
    }
    return {
      color: typeof parsed.color === "string" ? parsed.color : DEFAULT_SUBTITLE_STYLE.color,
      backgroundColor: typeof parsed.backgroundColor === "string" ? parsed.backgroundColor : DEFAULT_SUBTITLE_STYLE.backgroundColor,
      fontScale: typeof parsed.fontScale === "number" && Number.isFinite(parsed.fontScale)
        ? Math.min(8, Math.max(1, parsed.fontScale))
        : DEFAULT_SUBTITLE_STYLE.fontScale,
      position: typeof parsed.position === "number" && Number.isFinite(parsed.position)
        ? Math.min(92, Math.max(8, parsed.position))
        : DEFAULT_SUBTITLE_STYLE.position,
    };
  } catch {
    return DEFAULT_SUBTITLE_STYLE;
  }
}

export function persistSubtitleStylePreference(style, storage) {
  const store = resolvePreferenceStorage(storage);
  if (!store || !style || typeof style !== "object") {
    return;
  }
  try {
    store.setItem(SUBTITLE_STYLE_STORAGE_KEY, JSON.stringify({
      color: style.color,
      backgroundColor: style.backgroundColor,
      fontScale: style.fontScale,
      position: style.position,
    }));
  } catch {
    // Ignore storage write failures.
  }
}

export function WorkspaceNativeSubtitleSettings({
  subtitlesEnabled,
  onSubtitlesEnabledChange,
  followOverviewPlayback = false,
  onFollowOverviewPlaybackChange,
  style,
  onStyleChange,
  playerVisible = true,
  anyModalOpen = false,
}) {
  const [open, setOpen] = useState(false);
  const [panelPosition, setPanelPosition] = useState(null);
  const triggerRef = useRef(null);
  const panelRef = useRef(null);
  const pointerStartedInsideRef = useRef(false);
  const updateStyle = (next) => onStyleChange({ ...style, ...next });
  const colorControls = [
    { id: "color", label: "文字颜色", value: style.color, icon: Type },
    { id: "backgroundColor", label: "背景颜色", value: style.backgroundColor, icon: Palette },
  ];

  useEffect(() => {
    if (!playerVisible || anyModalOpen) {
      pointerStartedInsideRef.current = false;
      setOpen(false);
    }
  }, [playerVisible, anyModalOpen]);

  useEffect(() => {
    if (!open) {
      return undefined;
    }

    const updatePanelPosition = () => {
      const bounds = triggerRef.current?.getBoundingClientRect();
      if (!bounds) {
        return;
      }
      const panelWidth = Math.min(264, window.innerWidth - 32);
      const left = Math.min(
        Math.max(16, bounds.right - panelWidth),
        window.innerWidth - panelWidth - 16,
      );
      const margin = 12;
      const gap = 8;
      const spaceBelow = window.innerHeight - bounds.bottom - gap - margin;
      const spaceAbove = bounds.top - gap - margin;
      const openUpward = spaceBelow < 320 && spaceAbove > spaceBelow;
      if (openUpward) {
        setPanelPosition({
          left,
          width: panelWidth,
          bottom: window.innerHeight - bounds.top + gap,
          maxHeight: Math.max(180, spaceAbove),
        });
      } else {
        setPanelPosition({
          left,
          width: panelWidth,
          top: bounds.bottom + gap,
          maxHeight: Math.max(180, spaceBelow),
        });
      }
    };
    updatePanelPosition();
    window.addEventListener("resize", updatePanelPosition);
    window.addEventListener("scroll", updatePanelPosition, true);
    return () => {
      window.removeEventListener("resize", updatePanelPosition);
      window.removeEventListener("scroll", updatePanelPosition, true);
    };
  }, [open]);

  useEffect(() => {
    if (!open) {
      return undefined;
    }

    const isInside = (target) => (
      triggerRef.current?.contains(target) || panelRef.current?.contains(target)
    );
    const recordPointerStart = (event) => {
      pointerStartedInsideRef.current = Boolean(isInside(event.target));
    };
    const dismissAfterOutsideClick = (event) => {
      const endedInside = Boolean(isInside(event.target));
      if (!pointerStartedInsideRef.current && !endedInside) {
        setOpen(false);
      }
      pointerStartedInsideRef.current = false;
    };
    const dismissOnEscape = (event) => {
      if (event.key !== "Escape" || event.defaultPrevented) {
        return;
      }
      // This popover is the topmost layer while open: consume the key so a
      // dialog/drawer underneath does not also close, and put focus back on
      // the gear that opened it.
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
      triggerRef.current?.focus?.();
    };
    window.addEventListener("pointerdown", recordPointerStart);
    window.addEventListener("pointerup", dismissAfterOutsideClick);
    window.addEventListener("keydown", dismissOnEscape);
    return () => {
      window.removeEventListener("pointerdown", recordPointerStart);
      window.removeEventListener("pointerup", dismissAfterOutsideClick);
      window.removeEventListener("keydown", dismissOnEscape);
    };
  }, [open]);

  return (
    <div>
      <button
        ref={triggerRef}
        type="button"
        aria-label="字幕设置"
        aria-haspopup="dialog"
        aria-expanded={open}
        title="字幕设置"
        onClick={() => setOpen((current) => !current)}
        className="workspace-mosaic-action"
      >
        <Settings2 size={17} aria-hidden="true" />
      </button>
      {typeof document !== "undefined" ? createPortal(
        <AnimatePresence onExitComplete={() => setPanelPosition(null)}>
          {open && panelPosition ? (
            <motion.div
              key="workspace-subtitle-settings"
              ref={panelRef}
              role="dialog"
              aria-label="字幕外观"
              initial={{ opacity: 0, y: panelPosition.bottom != null ? 6 : -6, scale: 0.96 }}
              animate={{ opacity: 1, y: 0, scale: 1, transition: MOTION_TRANSITIONS.popoverEnter }}
              exit={{ opacity: 0, y: panelPosition.bottom != null ? 4 : -4, scale: 0.97, transition: MOTION_TRANSITIONS.popoverExit }}
              className={`workspace-elevated-panel fixed z-[55] ${panelPosition.bottom != null ? "origin-bottom-right" : "origin-top-right"} overflow-y-auto rounded-2xl border p-3 text-strong shadow-2xl`}
              style={{
                left: panelPosition.left,
                width: panelPosition.width,
                maxHeight: panelPosition.maxHeight,
                ...(panelPosition.bottom != null ? { bottom: panelPosition.bottom } : { top: panelPosition.top }),
              }}
            >
          <div className="mb-2.5 flex items-center justify-between border-b border-line/80 pb-2">
            <div>
              <p className="text-xs font-bold tracking-tight">字幕外观</p>
              <p className="mt-0.5 text-[11px] text-faint">调整播放时的字幕显示效果</p>
            </div>
            <button
              type="button"
              onClick={() => onStyleChange(DEFAULT_SUBTITLE_STYLE)}
              className="inline-flex h-7 w-7 items-center justify-center rounded-lg text-faint transition-colors hover:bg-accent/10 hover:text-accent dark:hover:bg-accent/15"
              aria-label="恢复默认字幕样式"
              title="恢复默认字幕样式"
            >
              <RotateCcw size={14} aria-hidden="true" />
            </button>
          </div>
          <div className="space-y-1.5">
            <div className="workspace-muted-panel flex items-center justify-between gap-2 rounded-xl border px-3 py-2">
              <div className="min-w-0">
                <p className="text-xs font-semibold">显示字幕</p>
                <p className="text-[11px] text-faint">在播放器中显示当前字幕</p>
              </div>
              <div className="shrink-0 origin-right scale-90">
                <WorkspaceToggleSwitch
                  checked={subtitlesEnabled}
                  onChange={() => onSubtitlesEnabledChange(!subtitlesEnabled)}
                  ariaLabel="显示或隐藏字幕"
                />
              </div>
            </div>
            {onFollowOverviewPlaybackChange ? (
              <div className="workspace-muted-panel flex items-center justify-between gap-2 rounded-xl border px-3 py-2">
                <div className="min-w-0">
                  <p className="text-xs font-semibold">概括跟随播放</p>
                  <p className="text-[11px] text-faint">播放时自动定位当前原文</p>
                </div>
                <div className="shrink-0 origin-right scale-90">
                  <WorkspaceToggleSwitch
                    checked={followOverviewPlayback}
                    onChange={() => onFollowOverviewPlaybackChange(!followOverviewPlayback)}
                    ariaLabel="AI 概括跟随播放"
                  />
                </div>
              </div>
            ) : null}
          </div>
          <section className="mt-2.5">
            <p className="mb-1.5 px-0.5 text-[11px] font-bold uppercase tracking-wider text-faint">颜色</p>
            <div className="grid grid-cols-2 gap-1.5">
              {colorControls.map(({ id, label, value, icon: Icon }) => (
                <label key={id} className="workspace-muted-panel flex cursor-pointer items-center gap-1.5 rounded-xl border px-2.5 py-1.5 transition-colors hover:border-accent/40">
                  <Icon size={13} className="shrink-0 text-faint" aria-hidden="true" />
                  <span className="min-w-0 flex-1 truncate text-[11px] font-semibold">{label}</span>
                  <span className="relative h-5 w-5 shrink-0 overflow-hidden rounded-md border border-line-strong shadow-sm" style={{ backgroundColor: value }}>
                    <input
                      aria-label={`字幕${label}`}
                      type="color"
                      value={value}
                      onChange={(event) => updateStyle({ [id]: event.target.value })}
                      className="absolute inset-[-0.5rem] h-9 w-9 cursor-pointer opacity-0"
                    />
                  </span>
                </label>
              ))}
            </div>
          </section>
          <section className="mt-2.5 space-y-1.5">
            <p className="px-0.5 text-[11px] font-bold uppercase tracking-wider text-faint">排版</p>
            <label className="workspace-muted-panel block cursor-pointer rounded-xl border px-3 py-2">
              <span className="mb-1 flex items-center justify-between text-xs font-semibold"><span>字体大小</span><span className="font-mono text-[11px] tabular-nums text-accent">{style.fontScale}%</span></span>
              <input aria-label="字幕字体大小" type="range" min="1" max="8" step="0.1" value={style.fontScale} onChange={(event) => updateStyle({ fontScale: Number(event.target.value) })} className="block w-full cursor-pointer accent-accent" />
            </label>
            <label className="workspace-muted-panel block cursor-pointer rounded-xl border px-3 py-2">
              <span className="mb-1 flex items-center justify-between text-xs font-semibold"><span>字幕位置</span><span className="font-mono text-[11px] tabular-nums text-accent">{Math.round(style.position)}%</span></span>
              <input aria-label="字幕位置" type="range" min="8" max="92" value={style.position} onChange={(event) => updateStyle({ position: Number(event.target.value) })} className="block w-full cursor-pointer accent-accent" />
            </label>
          </section>
            </motion.div>
          ) : null}
        </AnimatePresence>,
        document.body,
      ) : null}
    </div>
  );
}
