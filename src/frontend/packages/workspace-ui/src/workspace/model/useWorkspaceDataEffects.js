import { useEffect, useRef } from "react";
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

const MEMORY_STATUS_POLL_RUNNING_MS = 1000;
const MEMORY_STATUS_POLL_IDLE_MS = 5000;
const MEMORY_STATUS_POLL_MAX_BACKOFF_MS = 60000;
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
  const [summaryResult, aiSummaryResult, mindmapResult, knowledgeCardsResult] = await Promise.all([
    tools?.overview?.generated
      ? loadVideoSummary(seriesId, videoId)
        .then((value) => ({ value, error: "" }))
        .catch((error) => ({ value: null, error: error instanceof Error ? error.message : "逐字稿与概括加载失败" }))
      : Promise.resolve({ value: null, error: "" }),
    tools?.aiSummary?.generated
      ? loadVideoAiSummary(seriesId, videoId)
        .then((value) => ({ value, error: "" }))
        .catch((error) => ({ value: null, error: error instanceof Error ? error.message : "AI 概括加载失败" }))
      : Promise.resolve({ value: null, error: "" }),
    tools?.mindmap?.generated && typeof loadVideoMindmap === "function"
      ? loadVideoMindmap(seriesId, videoId)
        .then((value) => ({ value, error: "" }))
        .catch((error) => ({ value: null, error: error instanceof Error ? error.message : "思维导图加载失败" }))
      : Promise.resolve({ value: null, error: "" }),
    tools?.knowledgeCards?.generated && typeof loadVideoKnowledgeCards === "function"
      ? loadVideoKnowledgeCards(seriesId, videoId)
        .then((value) => ({ value, error: "" }))
        .catch((error) => ({ value: null, error: error instanceof Error ? error.message : "知识卡片加载失败" }))
      : Promise.resolve({ value: null, error: "" }),
  ]);
  dispatch({
    type: "video_generation_content_refreshed",
    seriesId,
    videoId,
    library,
    tools,
    summary: summaryResult.value,
    summaryError: summaryResult.error,
    aiSummary: aiSummaryResult.value,
    mindmap: mindmapResult.value,
    mindmapError: mindmapResult.error,
    knowledgeCards: knowledgeCardsResult.value,
    knowledgeCardsError: knowledgeCardsResult.error,
  });
  if (summaryResult.error) {
    dispatch({
      type: "summary_load_failed",
      seriesId,
      videoId,
      message: summaryResult.error,
    });
  }
  if (aiSummaryResult.error) {
    dispatch({
      type: "load_failed",
      seriesId,
      videoId,
      message: aiSummaryResult.error,
    });
  }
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
      refreshCompletedVideoContent({ seriesId, videoId, dispatch }).catch((error) => {
        dispatch({
          type: "generation_progress_updated",
          taskKey,
          mode: "video",
          seriesId,
          videoId,
          jobId,
          progress: snapshot.progress,
          snapshot,
          subscriptionActive: false,
          contentRefreshed: false,
        });
        dispatch({
          type: "summary_load_failed",
          seriesId,
          videoId,
          message: error instanceof Error ? error.message : "逐字稿与概括加载失败",
        });
      });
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
  const selectedVideoHasTranscript = selectedVideo?.hasTranscript === true;
  const selectedVideoSourceMissing = selectedVideo?.status === "source_missing";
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

  const activeSelectedVideoMindmapJobId =
    state.selectedContextType === "video" && state.selectedSeriesId && state.selectedVideoId
      ? state.workspaceActiveJobs?.find(
          (job) =>
            job.operation === "generate_video_mindmap" &&
            job.resource?.type === "video" &&
            job.resource?.id === state.selectedVideoId,
        )?.job_id ?? null
      : null;

  const activeSelectedVideoKnowledgeCardsJobId =
    state.selectedContextType === "video" && state.selectedSeriesId && state.selectedVideoId
      ? state.workspaceActiveJobs?.find(
          (job) =>
            job.operation === "generate_video_knowledge_cards" &&
            job.resource?.type === "video" &&
            job.resource?.id === state.selectedVideoId,
        )?.job_id ?? null
      : null;

  const activeSelectedSeriesMindmapJobId =
    state.selectedContextType === "series" && state.selectedSeriesId
      ? state.workspaceActiveJobs?.find(
          (job) =>
            job.operation === "generate_series_mindmap" &&
            job.resource?.type === "series" &&
            job.resource?.id === state.selectedSeriesId,
        )?.job_id ?? null
      : null;

  useEffect(() => {
    if (!state.backendReady || typeof subscribeDurableJobProgress !== "function") {
      return;
    }
    if (activeSelectedVideoMindmapJobId && state.selectedSeriesId && state.selectedVideoId) {
      const seriesId = state.selectedSeriesId;
      const videoId = state.selectedVideoId;
      const jobId = activeSelectedVideoMindmapJobId;
      const registryKey = `mindmap:${jobId}`;
      const subKey = `mindmap:${seriesId}/${videoId}:${jobId}`;
      if (generationSubscriptions.has(subKey) || hasActiveGenerationSubscription(api, registryKey)) {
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
        generationSubscriptions.delete(subKey);
      };
      generationSubscriptions.set(subKey, { jobId, unsubscribe });
      rawUnsubscribe = subscribeDurableJobProgress(jobId, async (snapshot) => {
        dispatch({ type: "mindmap_generation_progress_updated", snapshot, jobId, seriesId, videoId });
        if (snapshot.status === "completed") {
          unsubscribe();
          try {
            const mindmap = await loadVideoMindmap(seriesId, videoId);
            dispatch({ type: "mindmap_generation_progress_cleared", seriesId, videoId });
            dispatch({ type: "mindmap_generation_succeeded", mindmap, seriesId, videoId });
          } catch (error) {
            dispatch({ type: "mindmap_generation_progress_cleared", seriesId, videoId });
            dispatch({
              type: "mindmap_load_failed",
              seriesId,
              videoId,
              message: error instanceof Error ? error.message : "思维导图加载失败",
            });
          }
        }
        if (snapshot.status === "failed" || snapshot.status === "cancelled") {
          unsubscribe();
          dispatch({ type: "mindmap_generation_progress_cleared", seriesId, videoId });
          dispatch({
            type: "load_failed",
            seriesId,
            videoId,
            message: snapshot.error || snapshot.detail || "生成失败",
          });
        }
      });
      if (finished && typeof rawUnsubscribe === "function") {
        const fn = rawUnsubscribe;
        rawUnsubscribe = null;
        fn();
      }
      return;
    }

    if (activeSelectedSeriesMindmapJobId && state.selectedSeriesId) {
      const seriesId = state.selectedSeriesId;
      const jobId = activeSelectedSeriesMindmapJobId;
      const seriesScopeAction = { seriesId, seriesScope: true };
      const registryKey = `series-mindmap:${jobId}`;
      const subKey = `series-mindmap:${seriesId}:${jobId}`;
      if (generationSubscriptions.has(subKey) || hasActiveGenerationSubscription(api, registryKey)) {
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
        generationSubscriptions.delete(subKey);
      };
      generationSubscriptions.set(subKey, { jobId, unsubscribe });
      rawUnsubscribe = subscribeDurableJobProgress(jobId, async (snapshot) => {
        dispatch({ type: "mindmap_generation_progress_updated", snapshot, jobId, ...seriesScopeAction });
        if (snapshot.status === "completed") {
          unsubscribe();
          try {
            const mindmap = await loadSeriesMindmap(seriesId);
            dispatch({ type: "mindmap_generation_progress_cleared", ...seriesScopeAction });
            dispatch({ type: "series_mindmap_generation_succeeded", mindmap, ...seriesScopeAction });
          } catch (error) {
            dispatch({ type: "mindmap_generation_progress_cleared", ...seriesScopeAction });
            dispatch({
              type: "series_mindmap_load_failed",
              ...seriesScopeAction,
              message: error instanceof Error ? error.message : "系列导图加载失败",
            });
          }
        }
        if (snapshot.status === "failed" || snapshot.status === "cancelled") {
          unsubscribe();
          dispatch({ type: "mindmap_generation_progress_cleared", ...seriesScopeAction });
          dispatch({
            type: "load_failed",
            ...seriesScopeAction,
            message: snapshot.error || snapshot.detail || "系列导图生成失败",
          });
        }
      });
      if (finished && typeof rawUnsubscribe === "function") {
        const fn = rawUnsubscribe;
        rawUnsubscribe = null;
        fn();
      }
    }
  }, [
    dispatch,
    state.backendReady,
    state.selectedSeriesId,
    state.selectedVideoId,
    activeSelectedVideoMindmapJobId,
    activeSelectedSeriesMindmapJobId,
  ]);

  useEffect(() => {
    if (!state.backendReady || typeof subscribeDurableJobProgress !== "function") {
      return;
    }
    if (!activeSelectedVideoKnowledgeCardsJobId || !state.selectedSeriesId || !state.selectedVideoId) {
      return;
    }
    const seriesId = state.selectedSeriesId;
    const videoId = state.selectedVideoId;
    const jobId = activeSelectedVideoKnowledgeCardsJobId;
    const registryKey = `knowledge-cards:${jobId}`;
    const subKey = `knowledge-cards:${seriesId}/${videoId}:${jobId}`;
    if (generationSubscriptions.has(subKey) || hasActiveGenerationSubscription(api, registryKey)) {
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
      generationSubscriptions.delete(subKey);
    };
    generationSubscriptions.set(subKey, { jobId, unsubscribe });
    rawUnsubscribe = subscribeDurableJobProgress(jobId, async (snapshot) => {
      dispatch({ type: "knowledge_cards_generation_progress_updated", snapshot, jobId, seriesId, videoId });
      if (snapshot.status === "completed") {
        unsubscribe();
        try {
          const cards = await loadVideoKnowledgeCards(seriesId, videoId);
          dispatch({ type: "knowledge_cards_generation_progress_cleared", seriesId, videoId });
          dispatch({
            type: "knowledge_cards_loaded",
            cards,
            seriesId,
            videoId,
            feedbackTone: "success",
            feedbackMessage: Array.isArray(cards?.cards) && cards.cards.length
              ? `已生成 ${cards.cards.length} 张知识卡片`
              : "知识卡片已生成，但这次没有抽取出稳定卡片",
          });
        } catch (error) {
          dispatch({ type: "knowledge_cards_generation_progress_cleared", seriesId, videoId });
          dispatch({
            type: "knowledge_cards_load_failed",
            seriesId,
            videoId,
            message: error instanceof Error ? error.message : "知识卡片加载失败",
          });
        }
      }
      if (snapshot.status === "failed" || snapshot.status === "cancelled") {
        unsubscribe();
        dispatch({ type: "knowledge_cards_generation_progress_cleared", seriesId, videoId });
        dispatch({
          type: "load_failed",
          seriesId,
          videoId,
          message: snapshot.error || snapshot.detail || "知识卡片生成失败",
        });
      }
    });
    if (finished && typeof rawUnsubscribe === "function") {
      const fn = rawUnsubscribe;
      rawUnsubscribe = null;
      fn();
    }
  }, [
    dispatch,
    state.backendReady,
    state.selectedSeriesId,
    state.selectedVideoId,
    activeSelectedVideoKnowledgeCardsJobId,
  ]);

  const selectedSeriesTask = state.selectedSeriesId
    ? state.generationTasksByKey?.[buildSeriesGenerationTaskKey(state.selectedSeriesId)] ?? null
    : null;
  const selectedVideoTask = state.selectedSeriesId && state.selectedVideoId
    ? state.generationTasksByKey?.[buildVideoGenerationTaskKey(state.selectedSeriesId, state.selectedVideoId)] ?? null
    : null;
  const hasActiveSeriesBatchForSelectedSeries = Boolean(
    state.selectedSeriesId && (
      state.generatingSeriesId === state.selectedSeriesId
      || (
        state.seriesGenerationQueue?.seriesId === state.selectedSeriesId
        && isGenerationSnapshotActive({ status: state.seriesGenerationQueue?.status })
      )
      || isGenerationSnapshotActive(selectedSeriesTask?.snapshot)
      || state.workspaceActiveJobs?.some(
        (job) =>
          job.resource?.type === "series"
          && job.resource?.id === state.selectedSeriesId
          && job.operation !== "generate_series_mindmap",
      )
    ),
  );
  const hasPendingVideoJobContext = Boolean(
    activeSelectedVideoJobId
    || (isGenerationSnapshotActive(selectedVideoTask?.snapshot) && !selectedVideoTask?.jobId)
    || (
      state.selectedSeriesId
      && state.selectedVideoId
      && !selectedVideoTask?.jobId
      && (
        state.generatingVideoKey === `${state.selectedSeriesId}/${state.selectedVideoId}`
        || state.generatingVideoKey === buildVideoGenerationTaskKey(state.selectedSeriesId, state.selectedVideoId)
      )
    ),
  );
  const waitForSelectedVideoJob = Boolean(
    !selectedVideoProcessed
    && !selectedVideoHasTranscript
    && !selectedVideoSourceMissing
    && (hasActiveSeriesBatchForSelectedSeries || hasPendingVideoJobContext),
  );

  useEffect(() => {
    if (!state.backendReady) {
      return;
    }
    if (state.selectedContextType === "video" && state.selectedSeriesId && state.selectedVideoId) {
      let cancelled = false;
      let retryId = null;
      const { selectedSeriesId: seriesId, selectedVideoId: videoId } = state;
      // Right after an import or batch start, the series batch may not have created this video's job yet.
      // Only poll for a job when the video is unprocessed (and not transcript-only or source_missing)
      // AND there is an active series batch or known active job context.
      const waitForJob = waitForSelectedVideoJob;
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
    waitForSelectedVideoJob,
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
            type: "summary_load_failed",
            seriesId,
            videoId,
            message: error instanceof Error ? error.message : "逐字稿与概括加载失败",
          });
        }
      });

    return () => {
      cancelled = true;
    };
  }, [dispatch, selectedVideoExists, selectedVideoProcessed, state.selectedSeriesId, state.selectedVideoId, state.selectedContextType, state.tools?.overview.generated, completedContentJobs, state.summaryReloadNonce]);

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
            type: "mindmap_load_failed",
            seriesId,
            videoId,
            message: error instanceof Error ? error.message : "思维导图加载失败",
          });
        }
      });

    return () => {
      cancelled = true;
    };
  }, [dispatch, selectedVideoExists, selectedVideoProcessed, state.selectedSeriesId, state.selectedVideoId, state.selectedContextType, state.tools?.mindmap.generated, completedContentJobs, state.mindmapReloadNonce]);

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
            type: "series_mindmap_load_failed",
            seriesId,
            seriesScope: true,
            message: error instanceof Error ? error.message : "加载系列导图失败",
          });
        }
      });

    return () => { cancelled = true; };
  }, [dispatch, state.selectedSeriesId, state.selectedContextType, state.seriesMindmapReloadNonce]);

  const toolsLoaded = state.tools != null;
  const knowledgeCardsGenerated = Boolean(state.tools?.knowledgeCards?.generated);

  useEffect(() => {
    if (!selectedVideoExists || state.selectedContextType !== "video") {
      dispatch({ type: "knowledge_cards_cleared" });
      return;
    }
    if (!toolsLoaded) {
      return;
    }
    if (!knowledgeCardsGenerated) {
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
            type: "knowledge_cards_load_failed",
            seriesId,
            videoId,
            message: error instanceof Error ? error.message : "知识卡片加载失败",
          });
        }
      });

    return () => {
      cancelled = true;
    };
  }, [dispatch, selectedVideoExists, selectedVideoProcessed, state.selectedSeriesId, state.selectedVideoId, state.selectedContextType, toolsLoaded, knowledgeCardsGenerated, state.knowledgeCardsReloadNonce, completedContentJobs]);

  const loadedAiSummaryScopeRef = useRef(null);

  useEffect(() => {
    if (!selectedVideoExists || state.selectedContextType !== "video") {
      loadedAiSummaryScopeRef.current = null;
      dispatch({ type: "ai_summary_cleared", resetGenerating: true });
      return;
    }
    // Switching videos resets tools to null; until they arrive, "not generated" is not known yet.
    if (!state.tools) {
      loadedAiSummaryScopeRef.current = null;
      dispatch({ type: "ai_summary_loading_started" });
      return;
    }
    if (!state.tools.aiSummary.generated) {
      loadedAiSummaryScopeRef.current = null;
      dispatch({ type: "ai_summary_cleared" });
      return;
    }
    const seriesId = state.selectedSeriesId;
    const videoId = state.selectedVideoId;
    const scopeKey = `${seriesId}/${videoId}`;
    // When regenerating an already-loaded summary, tools status transitions to "running";
    // avoid re-fetching the stale summary and disturbing active generation state.
    if (state.tools.aiSummary.status === "running" && loadedAiSummaryScopeRef.current === scopeKey) {
      return;
    }
    let cancelled = false;
    dispatch({ type: "ai_summary_loading_started" });
    loadVideoAiSummary(seriesId, videoId)
      .then((summary) => {
        if (!cancelled) {
          loadedAiSummaryScopeRef.current = scopeKey;
          dispatch({ type: "ai_summary_loaded", summary, seriesId, videoId });
        }
      })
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
