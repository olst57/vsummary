/**
 * Thin desktop-shell bridge over the mygo runtime.
 *
 * Every method here degrades safely when `window.mygo` is absent: an ordinary
 * browser (start.bat / start.command / plain Chrome) keeps working exactly as
 * before, and nothing in the UI ever throws because a native dialog, the
 * notification service or the shell itself is unavailable.
 */

export const SUPPORTED_MEDIA_EXTENSIONS = [
  ".mp4", ".mov", ".mkv", ".avi", ".webm", ".m4v",
  ".mp3", ".wav", ".m4a", ".aac", ".flac", ".ogg", ".opus", ".wma",
];

const FILE_DROP_EVENT = "vsummary:file-drop";
const DOWNLOAD_SAVED_EVENT = "vsummary:download-saved";

/** Upper bound the shell enforces for a deferred update exit, in seconds. */
export const MAX_UPDATE_EXIT_DELAY_SECONDS = 30;

function trimmedString(value) {
  return typeof value === "string" ? value.trim() : "";
}

function normalizeCloseBehavior(value) {
  const normalized = trimmedString(value).toLowerCase();
  if (normalized === "quit") {
    return "quit";
  }
  if (normalized === "tray") {
    return "tray";
  }
  return null;
}

function normalizeTheme(value) {
  const normalized = trimmedString(value).toLowerCase();
  if (normalized === "light" || normalized === "dark" || normalized === "system") {
    return normalized;
  }
  return null;
}

/**
 * Normalise a requested update-exit delay: finite numbers are truncated and
 * clamped to `[0, MAX_UPDATE_EXIT_DELAY_SECONDS]`, anything else means "now".
 */
function clampUpdateExitDelay(value) {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return 0;
  }
  const truncated = Math.trunc(value);
  return Math.min(MAX_UPDATE_EXIT_DELAY_SECONDS, Math.max(0, truncated));
}

function uniqueStrings(values) {
  const result = [];
  const seen = new Set();
  for (const value of values) {
    if (typeof value !== "string") {
      continue;
    }
    const trimmed = value.trim();
    if (!trimmed || seen.has(trimmed)) {
      continue;
    }
    seen.add(trimmed);
    result.push(trimmed);
  }
  return result;
}

function coerceEventPayload(payload) {
  if (typeof payload === "string") {
    try {
      const parsed = JSON.parse(payload);
      return parsed && typeof parsed === "object" ? parsed : {};
    } catch {
      return {};
    }
  }
  return payload && typeof payload === "object" ? payload : {};
}

function normalizeFileDropPayload(payload) {
  const raw = coerceEventPayload(payload);
  const paths = uniqueStrings(Array.isArray(raw.paths) ? raw.paths : []);
  const rawSource = trimmedString(raw.source);
  return { paths, source: rawSource || "drop" };
}

function normalizeDownloadSavedPayload(payload) {
  const raw = coerceEventPayload(payload);
  const bytes = typeof raw.bytes === "number" && Number.isFinite(raw.bytes) ? raw.bytes : 0;
  return {
    path: typeof raw.path === "string" ? raw.path : "",
    dir: typeof raw.dir === "string" ? raw.dir : "",
    name: typeof raw.name === "string" ? raw.name : "",
    bytes,
  };
}

/**
 * Keep only real audio/video paths: non-empty strings whose extension is in
 * `SUPPORTED_MEDIA_EXTENSIONS` (case-insensitive), order preserved, deduped.
 */
export function filterSupportedMediaPaths(paths) {
  if (!Array.isArray(paths)) {
    return [];
  }
  return uniqueStrings(paths).filter((path) => {
    const lower = path.toLowerCase();
    return SUPPORTED_MEDIA_EXTENSIONS.some((extension) => lower.endsWith(extension));
  });
}

export function createDesktopBridge(win = typeof window !== "undefined" ? window : undefined) {
  let lastSyncedTheme = null;
  let themeSyncSeq = 0;

  function isDesktop() {
    return typeof win?.mygo?.call === "function";
  }

  async function call(method, ...args) {
    return await win.mygo.call(method, ...args);
  }

  async function pickSinglePath(method, title) {
    if (!isDesktop()) {
      return null;
    }
    let picked;
    try {
      picked = await call(method, title);
    } catch {
      return null;
    }
    const trimmed = trimmedString(picked);
    return trimmed || null;
  }

  async function pickMediaFiles() {
    if (!isDesktop()) {
      return [];
    }
    let picked;
    try {
      picked = await call("DesktopBridge.PickMediaFiles");
    } catch {
      return [];
    }
    return Array.isArray(picked) ? uniqueStrings(picked) : [];
  }

  function subscribe(eventName, listener, normalize) {
    if (typeof listener !== "function" || !isDesktop()) {
      return () => {};
    }
    const on = win?.mygo?.on;
    if (typeof on !== "function") {
      return () => {};
    }
    let unsubscribe = null;
    try {
      unsubscribe = on(eventName, (payload) => {
        listener(normalize(payload));
      });
    } catch {
      return () => {};
    }
    return () => {
      if (typeof unsubscribe === "function") {
        try {
          unsubscribe();
        } catch {
          // Unsubscribing is best-effort cleanup; never surface it to the UI.
        }
      }
    };
  }

  return {
    isDesktop,
    pickMediaFiles,
    pickSingleMediaFile: (title = "选择媒体文件") => pickSinglePath("DesktopBridge.PickSingleMediaFile", title),
    pickDirectory: (title = "选择文件夹") => pickSinglePath("DesktopBridge.PickDirectory", title),
    async revealInFolder(path) {
      const target = trimmedString(path);
      if (!isDesktop() || !target) {
        return false;
      }
      try {
        await call("DesktopBridge.RevealInFolder", target);
        return true;
      } catch {
        return false;
      }
    },
    async notify(title, body) {
      if (!isDesktop()) {
        return false;
      }
      try {
        await call("DesktopBridge.Notify", title, body);
        return true;
      } catch {
        return false;
      }
    },
    async getRuntimeInfo() {
      if (!isDesktop()) {
        return null;
      }
      try {
        const info = await call("DesktopBridge.GetRuntimeInfo");
        return info && typeof info === "object" ? info : null;
      } catch {
        return null;
      }
    },
    onFileDrop(listener) {
      return subscribe(FILE_DROP_EVENT, listener, normalizeFileDropPayload);
    },
    /**
     * Cold-start handshake: a file dropped (or opened via a second launch)
     * before the page was ready is buffered by the shell. The page pulls that
     * batch once, after registering its `onFileDrop` listener, so the drop is
     * never lost. Returns `null` when there is nothing pending or the shell
     * cannot answer; never throws.
     */
    async consumePendingFileDrop() {
      if (!isDesktop()) {
        return null;
      }
      let pending;
      try {
        pending = await call("DesktopBridge.ConsumePendingFileDrop");
      } catch {
        return null;
      }
      const normalized = normalizeFileDropPayload(pending);
      return normalized.paths.length ? normalized : null;
    },
    onDownloadSaved(listener) {
      return subscribe(DOWNLOAD_SAVED_EVENT, listener, normalizeDownloadSavedPayload);
    },
    /**
     * Ask the shell to shut down gracefully so a scheduled pack update can
     * replace `VSummary.exe`. The shell stops the Python backend and the
     * managed MySQL instance in order, then relaunches; the updater takes over
     * from there. Returns `false` outside the desktop shell or when the shell
     * refuses/throws, so an update failure never breaks the page.
     */
    async requestUpdateExit(delaySeconds = 0) {
      if (!isDesktop()) {
        return false;
      }
      try {
        await call("DesktopBridge.RequestUpdateExit", clampUpdateExitDelay(delaySeconds));
        return true;
      } catch {
        return false;
      }
    },
    /**
     * Ask the desktop shell to gracefully stop and restart the Python backend
     * (and managed MySQL) on the same port without closing the window.
     * Used after installing/uninstalling runtime addons so new DLLs/site-packages take effect.
     */
    async restartBackend() {
      if (!isDesktop()) {
        return {
          ok: false,
          supported: false,
          message: "仅桌面端支持一键重启后台服务，请手动重启本地服务以生效。",
        };
      }
      try {
        await call("DesktopBridge.RestartBackend");
        return { ok: true, supported: true };
      } catch (error) {
        return {
          ok: false,
          supported: true,
          message: error instanceof Error ? error.message : String(error || "后台服务重启失败"),
        };
      }
    },
    async getCloseBehavior() {
      if (!isDesktop()) {
        return null;
      }
      try {
        return normalizeCloseBehavior(await call("DesktopBridge.GetCloseBehavior")) ?? "tray";
      } catch {
        return null;
      }
    },
    async setCloseBehavior(behavior) {
      const normalized = normalizeCloseBehavior(behavior);
      if (!isDesktop() || !normalized) {
        return null;
      }
      try {
        return normalizeCloseBehavior(await call("DesktopBridge.SetCloseBehavior", normalized)) ?? normalized;
      } catch {
        return null;
      }
    },
    async getTheme() {
      if (!isDesktop()) {
        return null;
      }
      try {
        return normalizeTheme(await call("DesktopBridge.GetTheme")) ?? "light";
      } catch {
        return null;
      }
    },
    async setTheme(theme) {
      const normalized = normalizeTheme(theme);
      if (!isDesktop() || !normalized) {
        return null;
      }
      try {
        return normalizeTheme(await call("DesktopBridge.SetTheme", normalized)) ?? normalized;
      } catch {
        return null;
      }
    },
    async syncDesktopTheme(theme) {
      const normalized = normalizeTheme(theme);
      if (!isDesktop() || !normalized) {
        return null;
      }
      if (normalized === lastSyncedTheme) {
        return normalized;
      }
      const seq = ++themeSyncSeq;
      try {
        const applied = normalizeTheme(await call("DesktopBridge.SetTheme", normalized)) ?? normalized;
        if (seq === themeSyncSeq) {
          lastSyncedTheme = applied;
        }
        return applied;
      } catch {
        return null;
      }
    },
    isWindowInactive() {
      if (win?.document?.hidden === true) {
        return true;
      }
      return win?.mygo?.windowActive === false;
    },
  };
}

export const desktopBridge = createDesktopBridge();

export function syncDesktopTheme(theme) {
  return desktopBridge.syncDesktopTheme(theme);
}
