import { useEffect, useRef, useState } from "react";
import { useOptionalWorkspaceRuntime } from "@alpha03123/vsummary-workspace-ui";
import { syncDesktopTheme } from "../../desktop/desktopBridge";

// The desktop window and the browser-extension side panel are separate browser
// processes, so neither BroadcastChannel nor storage events can reach across.
// Polling the shared local API is the only cross-process signal we have.
const VISIBLE_SYNC_INTERVAL_MS = 5000;
const HIDDEN_SYNC_INTERVAL_MS = 30000;
const MAX_SYNC_BACKOFF_MS = 30000;

/**
 * A stable fingerprint of everything the library view renders. `updatedAt`
 * changes on every write, so it is deliberately excluded: otherwise a poll
 * would dispatch a new library even when nothing visible changed.
 */
export function workspaceLibrarySignature(library) {
  if (!library) {
    return "";
  }
  return JSON.stringify({
    workspace: library.workspace
      ? { id: library.workspace.id, title: library.workspace.title }
      : null,
    series: (library.series ?? []).map((series) => ({
      id: series.id,
      title: series.title,
      kind: series.kind,
      isLinked: series.isLinked,
      videos: (series.videos ?? []).map((video) => ({
        id: video.id,
        title: video.title,
        sourceName: video.sourceName,
        sourceType: video.sourceType,
        processed: video.processed,
        hasTranscript: video.hasTranscript,
        status: video.status,
        coreProblem: video.coreProblem,
        isLinked: video.isLinked,
        sourceId: video.sourceId,
        itemIndex: video.itemIndex,
        sourceUrl: video.sourceUrl,
        provider: video.provider,
        coverUrl: video.coverUrl,
        durationSeconds: video.durationSeconds,
      })),
    })),
  });
}

export function createLocalWorkspaceEffects(api, coreApi = null) {
  const {
    loadFasterWhisperModels,
    loadProviderSettings,
    loadProviderUsage,
    loadRagModels,
    loadWorkspaceSettings,
  } = api;

  /**
   * Increments only when the settings panel transitions closed -> open, so the
   * refresh effects run on open without refetching when the panel closes.
   */
  function useOpenTransitionVersion(open) {
    const [version, setVersion] = useState(0);
    const wasOpenRef = useRef(open);
    useEffect(() => {
      if (open && !wasOpenRef.current) {
        setVersion((current) => current + 1);
      }
      wasOpenRef.current = open;
    }, [open]);
    return version;
  }

  return function LocalWorkspaceEffects({ state, dispatch }) {
    const runtime = useOptionalWorkspaceRuntime();
    const applicationUpdateStore = runtime?.host?.applicationUpdate ?? null;
    const [workspaceSettingsLoaded, setWorkspaceSettingsLoaded] = useState(false);
    const librarySignatureRef = useRef(null);
    if (librarySignatureRef.current === null) {
      librarySignatureRef.current = workspaceLibrarySignature(state.library);
    }
    const settingsOpenedVersion = useOpenTransitionVersion(state.settingsPanelOpen);
    const settingsPanelOpenRef = useRef(state.settingsPanelOpen);
    settingsPanelOpenRef.current = state.settingsPanelOpen;

    useEffect(() => {
      librarySignatureRef.current = workspaceLibrarySignature(state.library);
    }, [state.library]);

    useEffect(() => {
      if (!state.backendReady || typeof coreApi?.loadWorkspaceLibrary !== "function") {
        return undefined;
      }

      const supportsSse = typeof coreApi?.subscribeWorkspaceEvents === "function";
      let cancelled = false;
      let timeoutId = null;
      let inFlight = false;
      let rerunRequested = false;
      let failures = 0;
      let sseConnected = false;
      let sseClosedPermanently = false;
      let unsubscribeSse = null;
      let lastLibraryVersion = null;

      const clearTimer = () => {
        if (timeoutId != null) {
          window.clearTimeout(timeoutId);
          timeoutId = null;
        }
      };

      const schedule = (delay) => {
        if (!cancelled && !sseConnected) {
          clearTimer();
          timeoutId = window.setTimeout(run, delay);
        }
      };

      const run = async () => {
        if (cancelled || inFlight) {
          return;
        }
        if (typeof document !== "undefined" && document.visibilityState === "hidden") {
          rerunRequested = false;
          if (!sseConnected) {
            schedule(HIDDEN_SYNC_INTERVAL_MS);
          }
          return;
        }
        inFlight = true;
        try {
          const library = await coreApi.loadWorkspaceLibrary();
          if (cancelled) {
            return;
          }
          const signature = workspaceLibrarySignature(library);
          if (signature !== librarySignatureRef.current) {
            // Record first so the state update cannot echo back as another change.
            librarySignatureRef.current = signature;
            dispatch({ type: "workspace_loaded", library });
          }
          failures = 0;
          if (!rerunRequested && !sseConnected) {
            schedule(VISIBLE_SYNC_INTERVAL_MS);
          }
        } catch {
          failures += 1;
          if (!rerunRequested && !sseConnected) {
            schedule(Math.min(MAX_SYNC_BACKOFF_MS, VISIBLE_SYNC_INTERVAL_MS * 2 ** Math.min(failures, 3)));
          }
        } finally {
          inFlight = false;
          if (!cancelled && rerunRequested) {
            rerunRequested = false;
            void run();
          }
        }
      };

      const closeSse = () => {
        if (unsubscribeSse) {
          unsubscribeSse();
          unsubscribeSse = null;
        }
        if (sseConnected) {
          sseConnected = false;
          dispatch({ type: "workspace_events_connection_changed", connected: false });
        }
      };

      const startFallbackPolling = (immediate = false) => {
        if (cancelled) {
          return;
        }
        if (immediate) {
          void run();
        } else if (timeoutId == null) {
          schedule(VISIBLE_SYNC_INTERVAL_MS);
        }
      };

      const openSse = () => {
        if (
          cancelled ||
          !supportsSse ||
          sseClosedPermanently ||
          unsubscribeSse ||
          (typeof document !== "undefined" && document.visibilityState === "hidden")
        ) {
          return;
        }
        unsubscribeSse = coreApi.subscribeWorkspaceEvents(
          (event) => {
            if (cancelled) {
              return;
            }
            sseConnected = true;
            clearTimer();
            dispatch({
              type: "workspace_active_jobs_updated",
              jobs: event.activeJobs,
              connected: true,
            });
            const nextVersion = event.libraryVersion || "";
            const isFirstSnapshot = lastLibraryVersion === null;
            const libraryChanged = nextVersion && nextVersion !== lastLibraryVersion;
            lastLibraryVersion = nextVersion;
            // On startup, avoid duplicating useWorkspaceDataEffects's initial load when library is still null.
            if (libraryChanged && (!isFirstSnapshot || librarySignatureRef.current)) {
              if (inFlight) {
                rerunRequested = true;
              } else {
                void run();
              }
            }
          },
          (status) => {
            if (cancelled) {
              return;
            }
            if (status === "unsupported") {
              sseClosedPermanently = true;
              closeSse();
              startFallbackPolling(false);
            } else if (status === "closed") {
              closeSse();
              startFallbackPolling(false);
            } else if (status === "error") {
              sseConnected = false;
              dispatch({ type: "workspace_events_connection_changed", connected: false });
              startFallbackPolling(false);
            }
          },
        );
      };

      const refreshNow = () => {
        if (typeof document !== "undefined" && document.visibilityState === "hidden") {
          if (supportsSse) {
            closeSse();
          }
          return;
        }
        clearTimer();
        if (supportsSse && !sseClosedPermanently && !unsubscribeSse) {
          openSse();
        }
        if (sseConnected) {
          return;
        }
        if (inFlight) {
          // A focus/visibility change while a stale request is in flight should
          // trigger an immediate follow-up once it settles instead of waiting 5s.
          rerunRequested = true;
          return;
        }
        void run();
      };

      if (typeof document !== "undefined") {
        document.addEventListener("visibilitychange", refreshNow);
      }
      if (typeof window !== "undefined") {
        window.addEventListener("focus", refreshNow);
      }
      if (supportsSse) {
        openSse();
        if (typeof document !== "undefined" && document.visibilityState === "hidden") {
          schedule(HIDDEN_SYNC_INTERVAL_MS);
        } else if (!sseConnected) {
          // Wait briefly for SSE before falling back; initial load is handled by useWorkspaceDataEffects.
          schedule(VISIBLE_SYNC_INTERVAL_MS);
        }
      } else if (librarySignatureRef.current) {
        void run();
      } else {
        // Initial load is already issued by useWorkspaceDataEffects when backendReady becomes true.
        schedule(VISIBLE_SYNC_INTERVAL_MS);
      }

      return () => {
        cancelled = true;
        clearTimer();
        if (unsubscribeSse) {
          unsubscribeSse();
          unsubscribeSse = null;
        }
        if (typeof document !== "undefined") {
          document.removeEventListener("visibilitychange", refreshNow);
        }
        if (typeof window !== "undefined") {
          window.removeEventListener("focus", refreshNow);
        }
      };
    }, [dispatch, state.backendReady]);

    useEffect(() => {
      if (state.backendReady && applicationUpdateStore && typeof api.loadApplicationUpdateStatus === "function") {
        applicationUpdateStore.start(api.loadApplicationUpdateStatus);
      }
    }, [applicationUpdateStore, state.backendReady]);

    useEffect(() => {
      if (!state.backendReady) {
        return;
      }

      let cancelled = false;
      let timeoutId = null;

      const pollRagModels = async () => {
        try {
          const models = await loadRagModels();
          if (cancelled) {
            return;
          }
          dispatch({ type: "rag_models_loaded", models });
          if (models.some((model) => model.status === "running")) {
            timeoutId = window.setTimeout(pollRagModels, 1000);
          }
        } catch {
          // Avoid endless 5s idle polling; next settings open or download retries.
        }
      };

      dispatch({ type: "rag_models_loading_started" });
      pollRagModels();

      return () => {
        cancelled = true;
        if (timeoutId != null) {
          window.clearTimeout(timeoutId);
        }
      };
    }, [dispatch, state.backendReady, settingsOpenedVersion, state.downloadingRagModelKey]);

    const fasterWhisperAvailable = state.ui.runtimeCapabilities?.fasterWhisperAvailable;

    useEffect(() => {
      if (
        !state.backendReady
        || !workspaceSettingsLoaded
        || state.ui.asrProvider === "aliyun_bailian"
        || (
          state.ui.asrProvider === "faster_whisper"
          && fasterWhisperAvailable === false
        )
      ) {
        return;
      }

      let cancelled = false;
      let timeoutId = null;

      const pollFasterWhisperModels = async () => {
        try {
          const models = await loadFasterWhisperModels(state.ui.asrProvider);
          if (cancelled) {
            return;
          }
          dispatch({ type: "faster_whisper_models_loaded", models });
          if (models.some((model) => model.status === "running")) {
            timeoutId = window.setTimeout(pollFasterWhisperModels, 1000);
          }
        } catch (error) {
          if (!cancelled) {
            dispatch({
              type: "load_failed",
              message: error instanceof Error ? error.message : "语音模型列表加载失败",
            });
          }
        }
      };

      dispatch({ type: "faster_whisper_models_loading_started" });
      pollFasterWhisperModels();

      return () => {
        cancelled = true;
        if (timeoutId != null) {
          window.clearTimeout(timeoutId);
        }
      };
    }, [dispatch, state.backendReady, workspaceSettingsLoaded, state.ui.asrProvider, fasterWhisperAvailable]);

    useEffect(() => {
      if (!state.backendReady) {
        setWorkspaceSettingsLoaded(false);
        return;
      }

      let cancelled = false;

      loadWorkspaceSettings()
        .then((settings) => {
          if (!cancelled) {
            dispatch({ type: "workspace_settings_loaded", settings, preserveDrafts: true });
            setWorkspaceSettingsLoaded(true);
            void syncDesktopTheme(settings?.theme);
          }
        })
        .catch((error) => {
          if (!cancelled) {
            dispatch({
              type: "load_failed",
              message: error instanceof Error ? error.message : "设置加载失败",
            });
          }
        });

      return () => {
        cancelled = true;
      };
    }, [dispatch, state.backendReady]);

    useEffect(() => {
      if (!state.backendReady || typeof loadProviderSettings !== "function") {
        return;
      }

      let cancelled = false;
      loadProviderSettings()
        .then((settings) => {
          if (!cancelled) {
            dispatch({ type: "provider_settings_loaded", settings, preserveDrafts: true });
          }
        })
        .catch((error) => {
          if (!cancelled && settingsPanelOpenRef.current) {
            dispatch({
              type: "load_failed",
              message: error instanceof Error ? error.message : "供应商设置加载失败",
            });
          }
        });

      return () => {
        cancelled = true;
      };
    }, [dispatch, state.backendReady, settingsOpenedVersion]);

    useEffect(() => {
      if (!state.backendReady || (!state.settingsPanelOpen && !state.usagePageOpen)) {
        return;
      }

      let cancelled = false;
      const range = state.providerUsageRange ?? "7d";
      dispatch({ type: "provider_usage_loading_started", range });
      loadProviderUsage(range)
        .then((usage) => {
          if (!cancelled) {
            dispatch({ type: "provider_usage_loaded", range, usage });
          }
        })
        .catch((error) => {
          if (!cancelled) {
            dispatch({
              type: "provider_usage_load_failed",
              message: error instanceof Error ? error.message : "用量统计加载失败",
            });
          }
        });

      return () => {
        cancelled = true;
      };
    }, [dispatch, state.backendReady, state.settingsPanelOpen, state.usagePageOpen, state.providerUsageRange]);

    return null;
  };
}
