import { useEffect, useMemo } from "react";
import { buildAgentChatContextPayload } from "./workspaceChatRuntime";
import { BACKEND_HEALTH_RETRY_DELAY_MS } from "./workspaceControllerConstants";
import {
  hasActiveGenerationSubscription,
  registerActiveGenerationSubscription,
} from "./workspaceControllerUtils";
import {
  buildSeriesGenerationTaskKey,
  buildVideoGenerationTaskKey,
  findSeriesById,
  findVideoById,
  getGenerationTaskForSelection,
  hasRecoveredChatScope,
  isGenerationSnapshotActive,
} from "./workspaceState";

const SERIES_OVERVIEW_CONCURRENCY = 4;
const MEMORY_STATUS_POLL_RUNNING_MS = 1000;
const MEMORY_STATUS_POLL_IDLE_MS = 5000;
const MEMORY_STATUS_POLL_MAX_BACKOFF_MS = 60000;

async function loadSeriesOverviewSummaries(seriesId, videoIds, loadSummary, concurrency = SERIES_OVERVIEW_CONCURRENCY) {
  const summaries = [];
  const failures = [];
  let cursor = 0;
  const runWorker = async () => {
    while (cursor < videoIds.length) {
      const videoId = videoIds[cursor];
      cursor += 1;
      try {
        summaries.push([videoId, await loadSummary(seriesId, videoId)]);
      } catch (reason) {
        failures.push({ videoId, reason });
      }
    }
  };
  const workerCount = Math.min(concurrency, videoIds.length);
  await Promise.allSettled(Array.from({ length: workerCount }, () => runWorker()));
  return { summaries, failures };
}
export function createWorkspaceDataEffects(api){
const {checkBackendHealth,loadAgentContextUsage,loadAgentMemoryStatus,loadAgentSessionRecovery,loadSeriesGenerationStatus,loadSeriesMindmap,loadVideoKnowledgeCards,loadVideoAiSummary,loadVideoGenerationStatus,loadVideoMindmap,loadVideoNotes,loadVideoSummary,loadVideoTools,loadWorkspaceLibrary,subscribeSeriesGenerationProgress,subscribeDurableJobProgress}=api;
const generationSubscriptions = new Map();

function clearGenerationSubscription(taskKey) {
  const entry = generationSubscriptions.get(taskKey);
  if (typeof entry?.unsubscribe === "function") {
    entry.unsubscribe();
  }
  generationSubscriptions.delete(taskKey);
}

async function refreshCompletedVideoContent({ seriesId, videoId, dispatch }) {
  const [library, tools] = await Promise.all([
    loadWorkspaceLibrary(),
    loadVideoTools(seriesId, videoId),
  ]);
  const [summary, aiSummary] = await Promise.all([
    tools?.overview?.generated ? loadVideoSummary(seriesId, videoId) : Promise.resolve(null),
    tools?.aiSummary?.generated ? loadVideoAiSummary(seriesId, videoId) : Promise.resolve(null),
  ]);
  dispatch({ type: "video_generation_content_refreshed", seriesId, videoId, library, tools, summary, aiSummary });
}

function ensureVideoGenerationSubscription({ seriesId, videoId, jobId, dispatch }) {
  const taskKey = buildVideoGenerationTaskKey(seriesId, videoId);
  if (!taskKey || !jobId) {
    return;
  }
  const registryKey = `video:${jobId}`;
  const existing = generationSubscriptions.get(taskKey);
  if (existing?.jobId === jobId || hasActiveGenerationSubscription(api, registryKey)) {
    return;
  }
  if (existing) {
    clearGenerationSubscription(taskKey);
  }
  const releaseRegistry = registerActiveGenerationSubscription(api, registryKey);
  let rawUnsubscribe = null;
  let finished = false;
  const unsubscribe = () => {
    finished = true;
    releaseRegistry();
    if (typeof rawUnsubscribe === "function") {
      const fn = rawUnsubscribe;
      rawUnsubscribe = null;
      fn();
    }
  };
  generationSubscriptions.set(taskKey, { jobId, unsubscribe });
  rawUnsubscribe = subscribeDurableJobProgress(jobId, (snapshot) => {
    dispatch({
      type: "generation_progress_updated",
      taskKey,
      mode: "video",
      seriesId,
      videoId,
      jobId,
      progress: snapshot.progress,
      snapshot,
      subscriptionActive: isGenerationSnapshotActive(snapshot),
      contentRefreshed: snapshot.status === "completed",
    });
    if (snapshot.status === "completed" || snapshot.status === "failed" || snapshot.status === "cancelled") {
      clearGenerationSubscription(taskKey);
    }
    if (snapshot.status === "completed") {
      refreshCompletedVideoContent({ seriesId, videoId, dispatch }).catch(() => {});
    }
    if (snapshot.status === "failed" && snapshot.error) {
      dispatch({ type: "load_failed", seriesId, videoId, message: snapshot.error });
    }
  });
  if (finished && typeof rawUnsubscribe === "function") {
    const fn = rawUnsubscribe;
    rawUnsubscribe = null;
    fn();
  }
}

function ensureSeriesGenerationSubscription({ seriesId, runId, jobId, dispatch }) {
  const taskKey = buildSeriesGenerationTaskKey(seriesId);
  const subscriptionKey = `${taskKey}:${jobId}`;
  const registryKey = jobId ? `series:${jobId}` : null;
  if (
    !taskKey
    || !jobId
    || generationSubscriptions.has(subscriptionKey)
    || hasActiveGenerationSubscription(api, registryKey)
  ) {
    return;
  }
  const releaseRegistry = registerActiveGenerationSubscription(api, registryKey);
  let rawUnsubscribe = null;
  let finished = false;
  const unsubscribe = () => {
    finished = true;
    releaseRegistry();
    if (typeof rawUnsubscribe === "function") {
      const fn = rawUnsubscribe;
      rawUnsubscribe = null;
      fn();
    }
  };
  generationSubscriptions.set(subscriptionKey, { jobId, unsubscribe });
  rawUnsubscribe = subscribeSeriesGenerationProgress(seriesId, jobId, (snapshot) => {
    dispatch({
      type: "generation_progress_updated",
      taskKey,
      mode: "series",
      seriesId,
      runId,
      jobId,
      videoId: null,
      progress: snapshot.progress,
      snapshot,
      subscriptionActive: isGenerationSnapshotActive(snapshot),
    });
    if (snapshot.status === "completed" || snapshot.status === "failed" || snapshot.status === "cancelled") {
      clearGenerationSubscription(subscriptionKey);
    }
    if (snapshot.status === "completed") {
      loadWorkspaceLibrary()
        .then((library) => dispatch({ type: "workspace_loaded", library }))
        .catch((error) => dispatch({ type: "load_failed", message: error.message }));
    }
    if (snapshot.status === "failed" && snapshot.error) {
      dispatch({ type: "load_failed", message: snapshot.error });
    }
  });
  if (finished && typeof rawUnsubscribe === "function") {
    const fn = rawUnsubscribe;
    rawUnsubscribe = null;
    fn();
  }
}

function useWorkspaceDataEffects(state, dispatch) {
  const selectedSeries = findSeriesById(state.library, state.selectedSeriesId);
  const selectedVideo = findVideoById(state.library, state.selectedSeriesId, state.selectedVideoId);
  const selectedVideoExists = Boolean(selectedVideo);
  const selectedVideoProcessed = selectedVideo?.processed === true;
  // Stable keys derived from the library facts each effect actually reads. Effects
  // must rerun when those facts change, not on every unrelated library replacement
  // (download status, progress updates, list refreshes, ...).
  const chatContextKey = [
    state.library ? "ready" : "empty",
    state.selectedContextType ?? "",
    state.selectedSeriesId ?? "",
    selectedSeries?.title ?? "",
    state.selectedVideoId ?? "",
    selectedVideo?.title ?? "",
  ].join("|");
  const chatRecoveryLoaded = hasRecoveredChatScope(state.chatRecoveryByScope, state.chatScopeKey);
  const processedVideoIdsKey = useMemo(
    () => (state.selectedContextType === "series"
      ? JSON.stringify(
          (findSeriesById(state.library, state.selectedSeriesId)?.videos ?? [])
            .filter((video) => video.processed)
            .map((video) => video.id),
        )
      : ""),
    [state.library, state.selectedSeriesId, state.selectedContextType],
  );
  const selectedGenerationTask = getGenerationTaskForSelection(state);
  const selectedGenerationRunId = selectedGenerationTask?.mode === "series"
    && state.seriesGenerationQueue?.seriesId === selectedGenerationTask.seriesId
    ? state.seriesGenerationQueue.runId ?? null
    : null;
  const completedContentJobs = [
    state.generationTasksByKey[buildVideoGenerationTaskKey(state.selectedSeriesId, state.selectedVideoId)],
    state.generationTasksByKey[buildSeriesGenerationTaskKey(state.selectedSeriesId)],
  ].filter((task) => task?.snapshot?.status === "completed" && !task?.contentRefreshed).map((task) => task.jobId).join("|");
  useEffect(() => () => {
    for (const taskKey of generationSubscriptions.keys()) {
      clearGenerationSubscription(taskKey);
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    let timeoutId = null;

    const pollBackendHealth = async () => {
      try {
        await checkBackendHealth();
        if (!cancelled) {
          dispatch({ type: "backend_health_ready" });
        }
      } catch {
        if (cancelled) {
          return;
        }
        timeoutId = window.setTimeout(pollBackendHealth, BACKEND_HEALTH_RETRY_DELAY_MS);
      }
    };

    pollBackendHealth();

    return () => {
      cancelled = true;
      if (timeoutId != null) {
        window.clearTimeout(timeoutId);
      }
    };
  }, [dispatch]);

  useEffect(() => {
    if (!state.backendReady) {
      return;
    }

    let cancelled = false;

    loadWorkspaceLibrary()
      .then((library) => {
        if (!cancelled) {
          dispatch({ type: "workspace_loaded", library });
        }
      })
      .catch((error) => {
        if (!cancelled) {
          dispatch({
            type: "load_failed",
            message: error instanceof Error ? error.message : "加载失败",
          });
        }
      });

    return () => {
      cancelled = true;
    };
  }, [dispatch, state.backendReady]);



  useEffect(() => {
    if (!state.backendReady) {
      return;
    }

    let cancelled = false;
    let timeoutId = null;
    let consecutiveFailures = 0;
    const seriesId = state.selectedSeriesId;
    const isHidden = () => typeof document !== "undefined" && document.visibilityState === "hidden";

    function clearPollTimer() {
      if (timeoutId != null) {
        window.clearTimeout(timeoutId);
        timeoutId = null;
      }
    }

    function schedulePoll(delay) {
      clearPollTimer();
      if (cancelled || isHidden()) {
        return;
      }
      timeoutId = window.setTimeout(() => {
        timeoutId = null;
        void pollMemoryStatus();
      }, delay);
    }

    async function pollMemoryStatus() {
      if (cancelled || isHidden()) {
        return;
      }
      try {
        const snapshot = await loadAgentMemoryStatus(seriesId);
        if (cancelled) {
          return;
        }
        consecutiveFailures = 0;
        dispatch({ type: "knowledge_memory_status_loaded", snapshot });
        schedulePoll(snapshot.status === "running" ? MEMORY_STATUS_POLL_RUNNING_MS : MEMORY_STATUS_POLL_IDLE_MS);
      } catch (error) {
        if (cancelled) {
          return;
        }
        consecutiveFailures += 1;
        dispatch({ type: "knowledge_memory_status_loaded", snapshot: {
          status: "failed", indexState: "unknown", videoStates: {},
          error: error instanceof Error ? error.message : "无法检查检索索引状态，请确认服务连接。",
        } });
        const backoffDelay = Math.min(
          MEMORY_STATUS_POLL_IDLE_MS * (2 ** (consecutiveFailures - 1)),
          MEMORY_STATUS_POLL_MAX_BACKOFF_MS,
        );
        schedulePoll(backoffDelay);
      }
    }

    function handleVisibilityChange() {
      if (cancelled) {
        return;
      }
      if (isHidden()) {
        clearPollTimer();
        return;
      }
      // Resume immediately when the page becomes visible again.
      clearPollTimer();
      consecutiveFailures = 0;
      void pollMemoryStatus();
    }

    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", handleVisibilityChange);
    }
    if (!isHidden()) {
      void pollMemoryStatus();
    }

    return () => {
      cancelled = true;
      clearPollTimer();
      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", handleVisibilityChange);
      }
    };
  }, [dispatch, state.backendReady, state.selectedSeriesId]);









  useEffect(() => {
    if (typeof document === "undefined") {
      return;
    }
    const root = document.documentElement;
    const shouldAnimate = root.dataset.workspaceThemeReady === "true";
    if (shouldAnimate) {
      root.classList.add("theme-transitioning");
    }
    // "system" follows the OS setting and keeps following it while the page is open.
    const systemDark = typeof window.matchMedia === "function" ? window.matchMedia("(prefers-color-scheme: dark)") : null;
    const applyTheme = () => root.classList.toggle("dark", state.ui.theme === "dark" || (state.ui.theme === "system" && Boolean(systemDark?.matches)));
    applyTheme();
    root.dataset.workspaceThemeReady = "true";
    if (state.ui.theme === "system") systemDark?.addEventListener("change", applyTheme);
    const timeoutId = shouldAnimate ? window.setTimeout(() => {
      root.classList.remove("theme-transitioning");
    }, 560) : null;
    return () => {
      systemDark?.removeEventListener("change", applyTheme);
      if (timeoutId !== null) {
        window.clearTimeout(timeoutId);
        root.classList.remove("theme-transitioning");
      }
    };
  }, [state.ui.theme]);

  const activeSelectedVideoJobId =
    state.selectedContextType === "video" && state.selectedVideoId
      ? state.workspaceActiveJobs?.find(
          (job) => job.resource?.type === "video" && job.resource?.id === state.selectedVideoId,
        )?.job_id ?? null
      : null;

  useEffect(() => {
    if (!state.backendReady) {
      return;
    }
    if (state.selectedContextType === "video" && state.selectedSeriesId && state.selectedVideoId) {
      let cancelled = false;
      let retryId = null;
      const { selectedSeriesId: seriesId, selectedVideoId: videoId } = state;
      // Right after an import the series batch has not created this video's job yet. An unprocessed
      // video with no job is checked again for a minute, so its progress shows once the job exists.
      const waitForJob = !selectedVideoProcessed;
      const check = (attempt) => loadVideoGenerationStatus(seriesId, videoId)
        .then(({ snapshot, jobId }) => {
          if (cancelled) {
            return;
          }
          dispatch({
            type: "generation_status_loaded",
            taskKey: buildVideoGenerationTaskKey(seriesId, videoId),
            mode: "video",
            seriesId,
            videoId,
            jobId,
            snapshot,
            subscriptionActive: isGenerationSnapshotActive(snapshot),
          });
          if (waitForJob && !jobId && attempt < 20) {
            retryId = window.setTimeout(() => check(attempt + 1), 3000);
          }
        })
        .catch(() => {});
      check(0);

      return () => {
        cancelled = true;
        if (retryId !== null) window.clearTimeout(retryId);
      };
    }

    if (state.selectedContextType === "series" && state.selectedSeriesId) {
      let cancelled = false;
      loadSeriesGenerationStatus(state.selectedSeriesId)
        .then(({ snapshot, jobId }) => {
          if (cancelled) {
            return;
          }
          dispatch({
            type: "generation_status_loaded",
            taskKey: buildSeriesGenerationTaskKey(state.selectedSeriesId),
            mode: "series",
            jobId,
            seriesId: state.selectedSeriesId,
            runId: state.seriesGenerationQueue?.seriesId === state.selectedSeriesId
              ? state.seriesGenerationQueue.runId
              : null,
            videoId: null,
            snapshot,
            subscriptionActive: isGenerationSnapshotActive(snapshot),
          });
        })
        .catch(() => {});

      return () => {
        cancelled = true;
      };
    }
  }, [
    dispatch,
    state.backendReady,
    state.selectedContextType,
    state.selectedSeriesId,
    state.selectedVideoId,
    activeSelectedVideoJobId,
    selectedVideoExists,
    selectedVideoProcessed,
  ]);

  useEffect(() => {
    const currentTask = selectedGenerationTask;
    if (!currentTask) {
      return;
    }

    if (currentTask.mode === "video" && currentTask.seriesId && currentTask.videoId) {
      if (isGenerationSnapshotActive(currentTask.snapshot)) {
        ensureVideoGenerationSubscription({
          seriesId: currentTask.seriesId,
          videoId: currentTask.videoId,
          jobId: currentTask.jobId,
          dispatch,
        });
      } else {
        clearGenerationSubscription(currentTask.taskKey);
      }
      return;
    }

    if (currentTask.mode === "series" && currentTask.seriesId) {
      if (isGenerationSnapshotActive(currentTask.snapshot)) {
        ensureSeriesGenerationSubscription({
          seriesId: currentTask.seriesId,
          jobId: currentTask.jobId,
          runId: selectedGenerationRunId,
          dispatch,
        });
      } else {
        clearGenerationSubscription(`${currentTask.taskKey}:${currentTask.jobId}`);
      }
    }
  }, [dispatch, selectedGenerationTask, selectedGenerationRunId]);

  useEffect(() => {
    if (!state.library || !state.chatScopeKey || !state.chatBaseScopeKey) {
      return;
    }
    const sessionId = state.chatScopeKey;
    if (chatRecoveryLoaded) {
      return;
    }
    const context = buildAgentChatContextPayload(
      state.library,
      state.selectedContextType,
      state.selectedSeriesId,
      state.selectedVideoId,
    );

    let cancelled = false;
    dispatch({ type: "chat_recovery_started" });
    loadAgentSessionRecovery(sessionId, context)
      .then((recovery) => {
        if (!cancelled) {
          dispatch({
            type: "chat_recovery_loaded",
            chatScopeKey: sessionId,
            restored: recovery.restored,
            messages: recovery.messages,
          });
        }
      })
      .catch((error) => {
        if (!cancelled) {
          dispatch({
            type: "load_failed",
            message: error instanceof Error ? error.message : "会话恢复失败",
          });
        }
      });

    return () => {
      cancelled = true;
    };
  }, [
    dispatch,
    state.chatScopeKey,
    state.chatBaseScopeKey,
    chatContextKey,
    chatRecoveryLoaded,
  ]);

  useEffect(() => {
    if (!state.library || !state.chatScopeKey || !state.chatBaseScopeKey) {
      return;
    }
    const sessionId = state.chatScopeKey;
    const context = buildAgentChatContextPayload(
      state.library,
      state.selectedContextType,
      state.selectedSeriesId,
      state.selectedVideoId,
    );

    let cancelled = false;
    dispatch({ type: "context_usage_loading_started" });
    loadAgentContextUsage(sessionId, context)
      .then((usage) => {
        if (!cancelled) {
          dispatch({
            type: "context_usage_loaded",
            chatScopeKey: sessionId,
            usage,
          });
        }
      })
      .catch((error) => {
        if (!cancelled) {
          dispatch({
            type: "load_failed",
            message: error instanceof Error ? error.message : "上下文预算加载失败",
          });
        }
      });

    return () => {
      cancelled = true;
    };
  }, [
    dispatch,
    state.chatScopeKey,
    state.chatBaseScopeKey,
    chatContextKey,
  ]);

  useEffect(() => {
    const seriesId = state.selectedSeriesId;
    const videoId = state.selectedVideoId;
    if (!selectedVideoExists || state.selectedContextType !== "video") {
      dispatch({ type: "tools_loaded", tools: null, seriesId, videoId });
      return;
    }
    let cancelled = false;
    dispatch({ type: "tools_loading_started" });
    loadVideoTools(seriesId, videoId)
      .then((tools) => {
        if (!cancelled) {
          dispatch({ type: "tools_loaded", tools, seriesId, videoId });
        }
      })
      .catch((error) => {
        if (!cancelled) {
          dispatch({
            type: "load_failed",
            seriesId,
            videoId,
            message: error instanceof Error ? error.message : "加载失败",
          });
        }
      });

    return () => {
      cancelled = true;
    };
  }, [dispatch, selectedVideoExists, selectedVideoProcessed, state.selectedSeriesId, state.selectedVideoId, state.selectedContextType, completedContentJobs]);

  useEffect(() => {
    if (!selectedVideoExists || state.selectedContextType !== "video") {
      dispatch({ type: "summary_cleared" });
      return;
    }
    if (!state.tools?.overview.generated) {
      dispatch({ type: "summary_cleared" });
      return;
    }
    const seriesId = state.selectedSeriesId;
    const videoId = state.selectedVideoId;

    let cancelled = false;
    dispatch({ type: "summary_loading_started" });
    loadVideoSummary(seriesId, videoId)
      .then((summary) => {
        if (!cancelled) {
          dispatch({ type: "summary_loaded", summary, seriesId, videoId });
        }
      })
      .catch((error) => {
        if (!cancelled) {
          dispatch({
            type: "load_failed",
            seriesId,
            videoId,
            message: error instanceof Error ? error.message : "加载失败",
          });
        }
      });

    return () => {
      cancelled = true;
    };
  }, [dispatch, selectedVideoExists, selectedVideoProcessed, state.selectedSeriesId, state.selectedVideoId, state.selectedContextType, state.tools?.overview.generated, completedContentJobs]);

  useEffect(() => {
    if (
      !selectedVideoExists ||
      state.selectedContextType !== "video" ||
      !state.tools?.mindmap.generated
    ) {
      dispatch({ type: "mindmap_cleared" });
      return;
    }
    const seriesId = state.selectedSeriesId;
    const videoId = state.selectedVideoId;

    let cancelled = false;
    dispatch({ type: "mindmap_loading_started" });
    loadVideoMindmap(seriesId, videoId)
      .then((mindmap) => {
        if (!cancelled) {
          dispatch({ type: "mindmap_loaded", mindmap, seriesId, videoId });
        }
      })
      .catch((error) => {
        if (!cancelled) {
          dispatch({
            type: "load_failed",
            seriesId,
            videoId,
            message: error instanceof Error ? error.message : "加载失败",
          });
        }
      });

    return () => {
      cancelled = true;
    };
  }, [dispatch, selectedVideoExists, selectedVideoProcessed, state.selectedSeriesId, state.selectedVideoId, state.selectedContextType, state.tools?.mindmap.generated]);

  useEffect(() => {
    if (state.selectedContextType !== "series") {
      dispatch({ type: "series_mindmap_cleared" });
      return;
    }

    const seriesId = state.selectedSeriesId;
    let cancelled = false;
    dispatch({ type: "series_mindmap_loading_started" });
    loadSeriesMindmap(seriesId)
      .then((mindmap) => {
        if (!cancelled) dispatch({ type: "series_mindmap_loaded", mindmap, seriesId, seriesScope: true });
      })
      .catch((error) => {
        if (!cancelled) {
          dispatch({
            type: "load_failed",
            seriesId,
            seriesScope: true,
            message: error instanceof Error ? error.message : "加载系列导图失败",
          });
        }
      });

    return () => { cancelled = true; };
  }, [dispatch, state.selectedSeriesId, state.selectedContextType]);

  useEffect(() => {
    if (state.selectedContextType !== "series") {
      dispatch({ type: "series_overview_cleared" });
      return;
    }

    const seriesId = state.selectedSeriesId;
    const videoIds = processedVideoIdsKey ? JSON.parse(processedVideoIdsKey) : [];
    if (!videoIds.length) {
      dispatch({ type: "series_overview_loaded", summariesByVideoId: {}, seriesId, seriesScope: true });
      return;
    }

    let cancelled = false;
    dispatch({ type: "series_overview_loading_started" });
    loadSeriesOverviewSummaries(seriesId, videoIds, loadVideoSummary)
      .then(({ summaries, failures }) => {
        if (cancelled) {
          return;
        }
        if (!summaries.length && failures.length > 0) {
          dispatch({
            type: "load_failed",
            seriesId,
            seriesScope: true,
            message: failures[0].reason instanceof Error ? failures[0].reason.message : "加载系列概览失败",
          });
          return;
        }
        dispatch({
          type: "series_overview_loaded",
          seriesId,
          seriesScope: true,
          summariesByVideoId: Object.fromEntries(summaries),
        });
      })
      .catch((error) => {
        if (!cancelled) {
          dispatch({
            type: "load_failed",
            seriesId,
            seriesScope: true,
            message: error instanceof Error ? error.message : "加载系列概览失败",
          });
        }
      });

    return () => { cancelled = true; };
  }, [dispatch, state.selectedSeriesId, state.selectedContextType, processedVideoIdsKey]);

  useEffect(() => {
    if (
      !selectedVideoExists ||
      state.selectedContextType !== "video" ||
      !state.tools?.knowledgeCards.generated
    ) {
      dispatch({ type: "knowledge_cards_cleared" });
      return;
    }
    const seriesId = state.selectedSeriesId;
    const videoId = state.selectedVideoId;

    let cancelled = false;
    dispatch({ type: "knowledge_cards_loading_started" });
    loadVideoKnowledgeCards(seriesId, videoId)
      .then((cards) => {
        if (!cancelled) {
          dispatch({ type: "knowledge_cards_loaded", cards, seriesId, videoId });
        }
      })
      .catch((error) => {
        if (!cancelled) {
          dispatch({
            type: "load_failed",
            seriesId,
            videoId,
            message: error instanceof Error ? error.message : "知识卡片加载失败",
          });
        }
      });

    return () => {
      cancelled = true;
    };
  }, [dispatch, selectedVideoExists, selectedVideoProcessed, state.selectedSeriesId, state.selectedVideoId, state.selectedContextType, state.tools?.knowledgeCards.generated]);

  useEffect(() => {
    if (!selectedVideoExists || state.selectedContextType !== "video") {
      dispatch({ type: "ai_summary_cleared", resetGenerating: true });
      return;
    }
    // Switching videos resets tools to null; until they arrive, "not generated" is not known yet.
    if (!state.tools) {
      dispatch({ type: "ai_summary_loading_started" });
      return;
    }
    if (!state.tools.aiSummary.generated) {
      dispatch({ type: "ai_summary_cleared" });
      return;
    }
    const seriesId = state.selectedSeriesId;
    const videoId = state.selectedVideoId;
    let cancelled = false;
    dispatch({ type: "ai_summary_loading_started" });
    loadVideoAiSummary(seriesId, videoId)
      .then((summary) => { if (!cancelled) dispatch({ type: "ai_summary_loaded", summary, seriesId, videoId }); })
      .catch((error) => {
        if (!cancelled) {
          dispatch({
            type: "load_failed",
            seriesId,
            videoId,
            message: error instanceof Error ? error.message : "AI 概括加载失败",
          });
        }
      });
    return () => { cancelled = true; };
  }, [dispatch, selectedVideoExists, selectedVideoProcessed, state.selectedSeriesId, state.selectedVideoId, state.selectedContextType, state.tools == null, state.tools?.aiSummary.generated, state.tools?.aiSummary?.status, completedContentJobs]);

  useEffect(() => {
    if (
      state.selectedContextType !== "video" ||
      !state.selectedSeriesId ||
      !state.selectedVideoId ||
      state.tools?.aiSummary?.status !== "running"
    ) {
      return undefined;
    }
    const seriesId = state.selectedSeriesId;
    const videoId = state.selectedVideoId;
    let cancelled = false;
    const refresh = () => {
      loadVideoTools(seriesId, videoId)
        .then((tools) => { if (!cancelled) dispatch({ type: "tools_loaded", tools, seriesId, videoId }); })
        .catch(() => {});
    };
    const intervalId = window.setInterval(refresh, 2500);
    return () => {
      cancelled = true;
      window.clearInterval(intervalId);
    };
  }, [dispatch, state.selectedContextType, state.selectedSeriesId, state.selectedVideoId, state.tools?.aiSummary?.status]);

  useEffect(() => {
    if (
      !selectedVideoExists ||
      state.selectedContextType !== "video"
    ) {
      dispatch({ type: "notes_cleared" });
      return;
    }
    const seriesId = state.selectedSeriesId;
    const videoId = state.selectedVideoId;
    let cancelled = false;
    dispatch({ type: "notes_loading_started" });
    loadVideoNotes(seriesId, videoId)
      .then((notes) => {
        if (!cancelled) {
          dispatch({ type: "notes_loaded", notes, seriesId, videoId });
        }
      })
      .catch((error) => {
        if (!cancelled) {
          dispatch({
            type: "load_failed",
            seriesId,
            videoId,
            message: error instanceof Error ? error.message : "笔记加载失败",
          });
        }
      });

    return () => {
      cancelled = true;
    };
  }, [dispatch, selectedVideoExists, selectedVideoProcessed, state.selectedSeriesId, state.selectedVideoId, state.selectedContextType]);
}
return useWorkspaceDataEffects;
}
