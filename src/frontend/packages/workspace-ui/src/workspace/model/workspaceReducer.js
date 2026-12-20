import {
  appendChatSessionForScope,
  buildSeriesGenerationTaskKey,
  buildChatScopeKey,
  buildChatSessionTitleFromMessage,
  buildVideoGenerationTaskKey,
  createGenerationTaskRecord,
  createInitialWorkspaceState,
  createLibraryHomeState,
  createMindmapLoadedState,
  createNextChatSessionMeta,
  createSummaryLoadedState,
  createWelcomeChatMessages,
  createWorkspaceLoadedState,
  getChatMessagesForScope,
  getChatSessionMetaForScope,
  getContextUsageForScope,
  getGenerationTaskForKey,
  hasRecoveredChatScope,
  isGenerationSnapshotActive,
  markVideoAsReady,
  normalizeUiSettings,
  persistChatSessionIdsByScope,
  persistProcessingMode,
  removeChatSessionForScope,
  removeScopedValue,
  resolveChatSessionsForScope,
  setChatMessagesForScope,
  setChatSessionIdForScope,
  setContextUsageForScope,
  setGenerationTaskForKey,
  setRecoveredChatScope,
  updateChatSessionMetaForScope,
} from "./workspaceState";
import { applyChatStreamEvent, appendChatThreadMessage } from "./workspaceChatState";
import { PLAYGROUND_SERIES_ID } from "./workspaceControllerConstants";
import { buildVideoKey, updateVideoCardInLibrary } from "./workspaceControllerUtils";

let nextSeekRequestSequence = 0;

function buildPlayerSeekRequest(seek, videoId) {
  if (!Number.isFinite(seek?.seconds)) {
    return null;
  }
  nextSeekRequestSequence += 1;
  const explicitRequestId = typeof seek?.requestId === "string" ? seek.requestId.trim() : "";
  return {
    seconds: seek.seconds,
    endSeconds: seek.endSeconds ?? null,
    query: typeof seek.query === "string" ? seek.query : "",
    matchedText: typeof seek.matchedText === "string" ? seek.matchedText : "",
    chapterTitle: seek.chapterTitle ?? "",
    // A nonce keeps rapid seeks on the same video distinct even within one millisecond;
    // the player dedupes on requestId.
    requestId: explicitRequestId || `${Date.now()}-${videoId ?? ""}-${nextSeekRequestSequence}`,
    reveal: true,
  };
}

function hasLoadScope(action) {
  return Object.prototype.hasOwnProperty.call(action, "seriesId")
    || Object.prototype.hasOwnProperty.call(action, "videoId")
    || Object.prototype.hasOwnProperty.call(action, "seriesScope");
}

function matchesLoadScope(state, action) {
  if (!hasLoadScope(action)) {
    // Legacy unscoped dispatches keep working; every in-package dispatch site
    // now sends its scope so late cross-video responses can be ignored.
    return true;
  }
  const seriesId = action.seriesId ?? null;
  if (action.seriesScope === true) {
    return state.selectedContextType === "series" && (state.selectedSeriesId ?? null) === seriesId;
  }
  const videoId = action.videoId ?? null;
  return (state.selectedSeriesId ?? null) === seriesId && (state.selectedVideoId ?? null) === videoId;
}

function resolveNextSessionTitle(chatSessionListsByScope, chatBaseScopeKey, sessionId, message) {
  const currentMeta = getChatSessionMetaForScope(chatSessionListsByScope, chatBaseScopeKey, sessionId);
  const currentTitle = currentMeta?.title ?? "";
  if (
    currentTitle &&
    currentTitle !== "当前对话" &&
    !currentTitle.startsWith("新对话")
  ) {
    return currentTitle;
  }
  return buildChatSessionTitleFromMessage(message);
}

function createRunningSnapshot(detail) {
  return {
    status: "running",
    stage: "prepare",
    progress: 0,
    detail,
    error: null,
    startedAt: null,
    stageStartedAt: null,
    elapsedSeconds: 0,
    stageElapsedSeconds: 0,
    estimatedTotalSeconds: null,
    remainingSeconds: null,
  };
}

function addDownloadingKey(keys, key) {
  const nextKeys = Array.isArray(keys) ? keys : [];
  return nextKeys.includes(key) ? nextKeys : [...nextKeys, key];
}

function removeDownloadingKey(keys, key) {
  return Array.isArray(keys) ? keys.filter((item) => item !== key) : [];
}

function resolveDownloadingKey(keys) {
  return Array.isArray(keys) && keys.length ? keys[0] : null;
}

function isTerminalDownloadStatus(status) {
  return status === "completed" || status === "failed" || status === "cancelled";
}

function isActiveDownloadStatus(status) {
  return status === "running" || status === "cancelling";
}

/**
 * Progress only moves forward while one download is active. A 1s poll can
 * report `null` (not started reporting yet) or an older percentage than the
 * live SSE stream; neither may wipe or rewind the bar.
 */
function mergeDownloadProgress(previous, incoming) {
  const previousProgress = typeof previous === "number" ? previous : null;
  const incomingProgress = typeof incoming === "number" ? incoming : null;
  if (previousProgress == null) return incomingProgress;
  if (incomingProgress == null) return previousProgress;
  return Math.max(previousProgress, incomingProgress);
}

/**
 * Merge a fresh `faster_whisper_models_loaded` poll into the live per-model
 * download map.
 *
 * The poll is a snapshot taken before the SSE event may have arrived, so it
 * regularly lags: `progress: null` while the live stream is at 40%, or
 * `status: "running"` after the user already asked to cancel. Throwing the
 * poll away and keeping the local entry in those cases is what keeps the
 * progress bar and the cancel button honest. Entries the server reports as
 * downloaded are dropped (the download really finished), and failures stay
 * outside the map exactly as before.
 */
function mergeFasterWhisperDownloads(previousDownloadsById, previousDownloadingModelId, models) {
  const polledById = new Map(
    (Array.isArray(models) ? models : []).map((model) => [model.id, model]),
  );
  const previousById = previousDownloadsById ?? {};
  const merged = {};
  const ids = new Set([...Object.keys(previousById), ...polledById.keys()]);

  for (const id of ids) {
    const previous = previousById[id];
    const polledModel = polledById.get(id);
    if (polledModel?.downloaded === true) {
      // The model list is authoritative once the model is on disk.
      continue;
    }
    const polled = polledModel && isActiveDownloadStatus(polledModel.status)
      ? { status: polledModel.status, progress: polledModel.progress }
      : null;
    const previousActive = isActiveDownloadStatus(previous?.status);

    if (polled && previousActive) {
      merged[id] = {
        // A local cancel request is newer than the poll's "running".
        status: previous.status === "cancelling" || polled.status === "cancelling" ? "cancelling" : "running",
        progress: mergeDownloadProgress(previous.progress, polled.progress),
        error: null,
      };
    } else if (polled) {
      merged[id] = {
        status: polled.status,
        progress: mergeDownloadProgress(null, polled.progress),
        error: null,
      };
    } else if (previousActive) {
      // The poll has not caught up with the live start/progress event yet.
      merged[id] = previous;
    }
  }

  const activeIds = Object.keys(merged).filter((id) => isActiveDownloadStatus(merged[id]?.status));
  const downloadingModelId = previousDownloadingModelId && activeIds.includes(previousDownloadingModelId)
    ? previousDownloadingModelId
    : activeIds[0] ?? null;
  const primary = downloadingModelId ? merged[downloadingModelId] : null;
  return {
    modelDownloadsById: merged,
    downloadingModelId,
    modelDownloadStatus: primary?.status ?? null,
    modelDownloadProgress: primary?.progress ?? null,
  };
}

/**
 * Merge a `rag_models_loaded` poll into the live RAG model list. Same lag
 * problem as the ASR models: a poll can carry `progress: null` or an older
 * percentage (and `"running"` after a local cancel) for a model that is still
 * downloading here. Keep the live status/progress/detail until the server
 * reports the model downloaded or a terminal status.
 */
function mergeRagModels(previousModels, models) {
  const previousByKey = new Map(
    (Array.isArray(previousModels) ? previousModels : []).map((model) => [model.key, model]),
  );
  return (Array.isArray(models) ? models : []).map((polled) => {
    const previous = previousByKey.get(polled.key);
    if (!previous) {
      return polled;
    }
    if (isTerminalDownloadStatus(previous.status) && previous.status !== "failed" && isActiveDownloadStatus(polled.status)) {
      // A local completion/cancellation is newer than this in-flight poll.
      return previous;
    }
    if (!isActiveDownloadStatus(previous.status)) {
      return polled;
    }
    if (polled.downloaded === true || isTerminalDownloadStatus(polled.status)) {
      return polled;
    }
    return {
      ...polled,
      status: previous.status === "cancelling" || polled.status === "cancelling" ? "cancelling" : "running",
      progress: mergeDownloadProgress(previous.progress, polled.progress),
      detail: previous.detail ?? polled.detail ?? null,
    };
  });
}

/**
 * Project the live download map onto the model list so health checks and the
 * settings rows agree immediately after a start/cancel/progress event, before
 * the next poll.
 */
function syncFasterWhisperModelDownloads(models, modelDownloadsById) {
  if (!Array.isArray(models)) {
    return models;
  }
  return models.map((model) => {
    const download = modelDownloadsById?.[model.id];
    if (!download) {
      return model;
    }
    return {
      ...model,
      status: download.status,
      progress: download.progress ?? model.progress ?? null,
      error: download.error ?? model.error ?? null,
    };
  });
}

function restoreLinkedDownloadStatus(video) {
  return {
    ...video,
    status: video.isLinked || video.status === "downloading" ? "linked" : video.status,
  };
}

function setModelDownloadForId(downloadsById, modelId, download) {
  if (!modelId) {
    return { ...(downloadsById ?? {}) };
  }
  return {
    ...(downloadsById ?? {}),
    [modelId]: download,
  };
}

function removeModelDownloadForId(downloadsById, modelId) {
  const nextDownloads = { ...(downloadsById ?? {}) };
  delete nextDownloads[modelId];
  return nextDownloads;
}

function resolveSeriesQueueStatus(snapshotStatus, currentStatus) {
  if (snapshotStatus === "cancelling") {
    return "cancelling";
  }
  if (snapshotStatus === "completed" || snapshotStatus === "failed" || snapshotStatus === "cancelled") {
    return snapshotStatus;
  }
  return currentStatus;
}

function parseSeriesCompletedCount(detail) {
  if (typeof detail !== "string") {
    return null;
  }
  const match = detail.match(/已完成\s+(\d+)\s*\/\s*\d+/);
  return match ? Number.parseInt(match[1], 10) : null;
}

function matchesCurrentGenerationSelection(state, action) {
  if (action.mode === "video") {
    return (
      state.selectedContextType === "video" &&
      state.selectedSeriesId === action.seriesId &&
      state.selectedVideoId === action.videoId
    );
  }
  if (action.mode === "series") {
    return (
      state.selectedContextType === "series" &&
      state.selectedSeriesId === action.seriesId
    );
  }
  return false;
}

function isTerminalGenerationStatus(status) {
  return status === "completed" || status === "failed" || status === "cancelled";
}

function matchesSeriesQueueRun(queue, action) {
  if (queue?.seriesId !== action.seriesId) {
    return false;
  }
  if (queue.runId != null) {
    return action.runId === queue.runId;
  }
  return action.runId == null;
}

function isStaleSeriesRunAction(state, action) {
  return (
    action.mode === "series" &&
    state.seriesGenerationQueue?.seriesId === action.seriesId &&
    state.seriesGenerationQueue.runId != null &&
    action.runId !== state.seriesGenerationQueue.runId
  );
}

export { createInitialWorkspaceState };

/**
 * A provider-settings save/reload must never discard a key the user has typed
 * but not saved yet. Server payloads always carry an empty `openaiApiKey` /
 * `asrApiKey` (the secret is only exposed through the explicit reveal APIs),
 * so merging them verbatim would wipe an in-progress draft whenever an
 * unrelated auto-save response lands. `preserveDrafts` keeps a draft while
 * still applying every persisted flag (hasOpenaiApiKey, masked value, base
 * URL, model, ...). Pass `true` to preserve both key drafts, or an object such
 * as `{ openaiApiKey: true }` when only one key was untouched by the request.
 */
function mergeSettingsKeepingDrafts(currentUi, settings, preserveDrafts) {
  const incoming = settings && typeof settings === "object" ? settings : {};
  const merged = {
    ...currentUi,
    ...incoming,
  };
  if (preserveDrafts) {
    const preserveOpenai = preserveDrafts === true || preserveDrafts.openaiApiKey === true;
    const preserveAsr = preserveDrafts === true || preserveDrafts.asrApiKey === true;
    const preserveRagEmbedding = preserveDrafts === true || preserveDrafts.ragEmbeddingApiKey === true;
    const preserveRagRerank = preserveDrafts === true || preserveDrafts.ragRerankApiKey === true;
    if (preserveOpenai) {
      merged.openaiApiKey = currentUi.openaiApiKey || incoming.openaiApiKey || "";
    }
    if (preserveAsr) {
      merged.asrApiKey = currentUi.asrApiKey || incoming.asrApiKey || "";
    }
    if (preserveRagEmbedding) {
      merged.ragEmbeddingApiKey = currentUi.ragEmbeddingApiKey || incoming.ragEmbeddingApiKey || "";
    }
    if (preserveRagRerank) {
      merged.ragRerankApiKey = currentUi.ragRerankApiKey || incoming.ragRerankApiKey || "";
    }
  }
  return normalizeUiSettings(merged);
}

function mergeUniqueNotices(previousNotices, incomingNotices) {
  const result = [];
  const seen = new Set();
  for (const list of [previousNotices, incomingNotices]) {
    if (!Array.isArray(list)) continue;
    for (const item of list) {
      if (typeof item !== "string") continue;
      const trimmed = item.trim();
      if (trimmed && !seen.has(trimmed)) {
        seen.add(trimmed);
        result.push(trimmed);
      }
    }
  }
  return result;
}

function resolveNextGenerationNotice(currentNotice, snapshot, jobId = null) {
  const notices = mergeUniqueNotices(
    snapshot?.notices,
    snapshot?.stage === "reasoning_stepdown" && snapshot?.detail ? [snapshot.detail] : null,
  );
  if (!notices.length) {
    return currentNotice ?? null;
  }
  const latestMessage = notices[notices.length - 1];
  if (currentNotice?.message === latestMessage && currentNotice?.jobId === (jobId ?? null)) {
    return currentNotice;
  }
  return {
    id: `${jobId || "job"}:${latestMessage}`,
    jobId: jobId ?? null,
    message: latestMessage,
  };
}

function reconcileDurableProgress(state, action) {
  const existing = state.generationTasksByKey?.[action.taskKey];
  if (!action.jobId || action.jobId !== existing?.jobId) return action;
  const previous = existing.snapshot;
  const incoming = action.snapshot;
  if (Number.isInteger(previous?.sequence) && Number.isInteger(incoming?.sequence)
      && incoming.sequence < previous.sequence) return null;
  if (isTerminalGenerationStatus(previous?.status) && isGenerationSnapshotActive(incoming)) return null;
  const progress = typeof previous?.progress === "number"
    ? Math.max(previous.progress, incoming?.progress ?? 0) : incoming?.progress;
  const notices = mergeUniqueNotices(previous?.notices, incoming?.notices);
  return {...action, progress, snapshot: {...incoming, progress,
    startedAt: incoming?.startedAt ?? previous?.startedAt,
    ...(notices.length ? { notices } : {})}};
}

export function workspaceReducer(state, action) {
  switch (action.type) {
    case "processing_mode_changed":
      persistProcessingMode(action.mode, state.preferenceStorage);
      return {
        ...state,
        processingMode: action.mode,
      };
    case "workspace_loaded":
      return createWorkspaceLoadedState(action.library, state);
    case "backend_health_ready":
      return {
        ...state,
        backendReady: true,
        error: "",
      };
    case "workspace_active_jobs_updated": {
      const nextJobs = Array.isArray(action.jobs) ? action.jobs : [];
      const nextConnected = typeof action.connected === "boolean"
        ? action.connected
        : Boolean(state.workspaceEventsConnected);
      const prevJobs = state.workspaceActiveJobs ?? [];
      const sameJobs =
        prevJobs.length === nextJobs.length &&
        prevJobs.every((item, idx) => {
          const next = nextJobs[idx];
          return (
            item.job_id === next?.job_id &&
            item.status === next?.status &&
            item.stage === next?.stage &&
            item.progress === next?.progress &&
            item.detail === next?.detail &&
            item.sequence === next?.sequence
          );
        });
      if (sameJobs && Boolean(state.workspaceEventsConnected) === nextConnected) {
        return state;
      }
      return {
        ...state,
        workspaceActiveJobs: sameJobs ? prevJobs : nextJobs,
        workspaceEventsConnected: nextConnected,
      };
    }
    case "workspace_events_connection_changed": {
      const connected = Boolean(action.connected);
      if (Boolean(state.workspaceEventsConnected) === connected && (connected || (state.workspaceActiveJobs ?? []).length === 0)) {
        return state;
      }
      return {
        ...state,
        workspaceEventsConnected: connected,
        workspaceActiveJobs: connected ? (state.workspaceActiveJobs ?? []) : [],
      };
    }
    case "library_home_selected":
      return createLibraryHomeState(state.library, state);
    case "workspace_settings_loaded":
      return {
        ...state,
        ui: mergeSettingsKeepingDrafts(state.ui, action.settings, action.preserveDrafts),
      };
    case "workspace_setting_edited":
      return {
        ...state,
        ui: {
          ...state.ui,
          [action.key]: action.value,
        },
      };
    case "provider_settings_loaded":
      return {
        ...state,
        ui: mergeSettingsKeepingDrafts(state.ui, action.settings, action.preserveDrafts),
      };
    case "provider_usage_loading_started":
      return {
        ...state,
        providerUsageRange: action.range,
        providerUsageLoading: true,
        providerUsageError: "",
      };
    case "provider_usage_range_changed":
      return {
        ...state,
        providerUsageRange: action.range,
      };
    case "provider_usage_loaded":
      return {
        ...state,
        providerUsageRange: action.range,
        providerUsage: action.usage,
        providerUsageLoading: false,
        providerUsageError: "",
      };
    case "provider_usage_load_failed":
      return {
        ...state,
        providerUsageLoading: false,
        providerUsageError: action.message,
      };
    case "faster_whisper_models_loading_started":
      return {
        ...state,
        fasterWhisperModelsLoading: true,
      };
    case "faster_whisper_model_download_started":
      {
        const modelDownloadsById = setModelDownloadForId(state.modelDownloadsById, action.modelId, {
          status: "running",
          progress: 0,
          error: null,
        });
        return {
        ...state,
        modelDownloadsById,
        downloadingModelId: action.modelId,
        modelDownloadStatus: "running",
        modelDownloadProgress: 0,
        modelDownloadErrorModelId: null,
        modelDownloadError: null,
        fasterWhisperModels: syncFasterWhisperModelDownloads(state.fasterWhisperModels, modelDownloadsById),
        fasterWhisperModelsLoading: false,
        error: "",
      };
      }
    case "faster_whisper_model_download_cancel_requested":
      {
        const currentDownload = state.modelDownloadsById?.[action.modelId] ?? {};
        const modelDownloadsById = setModelDownloadForId(state.modelDownloadsById, action.modelId, {
          status: "cancelling",
          progress: typeof currentDownload.progress === "number" ? currentDownload.progress : state.modelDownloadProgress,
          error: null,
        });
        return {
        ...state,
        modelDownloadsById,
        downloadingModelId: action.modelId,
        modelDownloadStatus: "cancelling",
        modelDownloadProgress: typeof currentDownload.progress === "number" ? currentDownload.progress : state.modelDownloadProgress,
        modelDownloadErrorModelId: null,
        modelDownloadError: null,
        fasterWhisperModels: syncFasterWhisperModelDownloads(state.fasterWhisperModels, modelDownloadsById),
      };
      }
    case "faster_whisper_model_download_progress_updated":
      {
        const status = action.status ?? state.modelDownloadsById?.[action.modelId]?.status ?? state.modelDownloadStatus;
        const progress = action.progress == null ? null : Math.max(0, Math.min(100, action.progress));
        const isTerminal = isTerminalDownloadStatus(status);
        const modelDownloadsById = isTerminalDownloadStatus(status)
          ? removeModelDownloadForId(state.modelDownloadsById, action.modelId)
          : setModelDownloadForId(state.modelDownloadsById, action.modelId, {
              status,
              progress,
              error: null,
            });
        // Keep the model list in step with the live stream so the setup health
        // card does not keep saying "missing" until the next poll, and so a
        // completed/cancelled job stops showing as running immediately.
        const fasterWhisperModels = Array.isArray(state.fasterWhisperModels)
          ? state.fasterWhisperModels.map((model) => {
              if (model.id !== action.modelId) {
                return model;
              }
              if (isTerminal) {
                return {
                  ...model,
                  status: status === "completed" ? "idle" : status,
                  progress: status === "completed" ? 100 : null,
                  error: null,
                };
              }
              return {
                ...model,
                status: status ?? model.status,
                progress: progress == null ? model.progress ?? null : progress,
                error: null,
              };
            })
          : state.fasterWhisperModels;
        return {
        ...state,
        modelDownloadsById,
        downloadingModelId: isTerminal ? null : action.modelId,
        modelDownloadStatus: isTerminal ? null : status,
        modelDownloadProgress: isTerminal
          ? null
          : mergeDownloadProgress(
              state.modelDownloadsById?.[action.modelId]?.progress ?? state.modelDownloadProgress,
              progress,
            ),
        modelDownloadErrorModelId: null,
        modelDownloadError: null,
        fasterWhisperModels,
      };
      }
    case "faster_whisper_model_download_failed":
      {
        const modelDownloadsById = setModelDownloadForId(state.modelDownloadsById, action.modelId, {
          status: "failed",
          progress: null,
          error: action.message,
        });
        return {
        ...state,
        modelDownloadsById,
        downloadingModelId: null,
        modelDownloadStatus: "failed",
        modelDownloadProgress: null,
        modelDownloadErrorModelId: action.modelId,
        modelDownloadError: action.message,
        fasterWhisperModels: Array.isArray(state.fasterWhisperModels)
          ? state.fasterWhisperModels.map((model) => (
              model.id === action.modelId
                ? { ...model, status: "failed", progress: null, error: action.message }
                : model
            ))
          : state.fasterWhisperModels,
        fasterWhisperModelsLoading: false,
      };
      }
    case "faster_whisper_model_download_failure_cleared":
      {
        const modelDownloadsById = state.modelDownloadsById?.[action.modelId]?.status === "failed"
          ? removeModelDownloadForId(state.modelDownloadsById, action.modelId)
          : state.modelDownloadsById;
        return state.modelDownloadStatus === "failed" && state.modelDownloadErrorModelId === action.modelId
          ? {
              ...state,
              modelDownloadsById,
              modelDownloadStatus: null,
              modelDownloadProgress: null,
              modelDownloadErrorModelId: null,
              modelDownloadError: null,
            }
          : {
              ...state,
              modelDownloadsById,
            };
      }
    case "faster_whisper_models_loaded":
      {
        // The 1s poll is a lagging snapshot: it can report `progress: null` or
        // an older percentage than the live SSE stream, and `"running"` even
        // after the user pressed cancel. Merge instead of overwrite, then
        // derive the scalar download fields from whatever is still active.
        const mergedDownloads = mergeFasterWhisperDownloads(
          state.modelDownloadsById,
          state.downloadingModelId,
          action.models,
        );
      return {
        ...state,
        fasterWhisperModels: syncFasterWhisperModelDownloads(action.models, mergedDownloads.modelDownloadsById),
        fasterWhisperModelsLoading: false,
        modelDownloadsById: mergedDownloads.modelDownloadsById,
        downloadingModelId: mergedDownloads.downloadingModelId,
        modelDownloadStatus: mergedDownloads.modelDownloadStatus,
        modelDownloadProgress: mergedDownloads.modelDownloadProgress,
        modelDownloadErrorModelId: null,
        modelDownloadError: null,
      };
      }
    case "rag_models_loading_started":
      return {
        ...state,
        ragModelsLoading: true,
      };
    case "rag_model_download_started":
      {
        const downloadingRagModelKeys = addDownloadingKey(state.downloadingRagModelKeys, action.modelKey);
        return {
        ...state,
        downloadingRagModelKeys,
        downloadingRagModelKey: resolveDownloadingKey(downloadingRagModelKeys),
        ragModelsLoading: true,
        ragModels: state.ragModels.map((model) => model.key === action.modelKey
          ? {
            ...model,
            status: "running",
            progress: 0,
            error: null,
          }
          : model),
        error: "",
      };
      }
    case "rag_model_download_progress_updated":
      {
        const downloadingRagModelKeys = isTerminalDownloadStatus(action.status)
          ? removeDownloadingKey(state.downloadingRagModelKeys, action.modelKey)
          : addDownloadingKey(state.downloadingRagModelKeys, action.modelKey);
        return {
        ...state,
        downloadingRagModelKeys,
        downloadingRagModelKey: resolveDownloadingKey(downloadingRagModelKeys),
        ragModelsLoading: false,
        ragModels: state.ragModels.map((model) => model.key === action.modelKey
          ? {
            ...model,
            status: action.status ?? model.status,
            progress: action.progress == null ? null : Math.max(0, Math.min(100, action.progress)),
            detail: action.detail ?? model.detail,
            error: action.error ?? model.error,
          }
          : model),
      };
      }
    case "rag_model_download_cancel_requested":
      return {
        ...state,
        ragModels: state.ragModels.map((model) => model.key === action.modelKey
          ? {
            ...model,
            status: "cancelling",
            error: null,
          }
          : model),
      };
    case "rag_model_download_failed":
      {
        const downloadingRagModelKeys = removeDownloadingKey(state.downloadingRagModelKeys, action.modelKey);
        return {
        ...state,
        downloadingRagModelKeys,
        downloadingRagModelKey: resolveDownloadingKey(downloadingRagModelKeys),
        ragModelsLoading: false,
        ragModels: state.ragModels.map((model) => model.key === action.modelKey
          ? {
            ...model,
            status: "failed",
            progress: null,
            error: action.message,
          }
          : model),
      };
      }
    case "rag_model_download_failure_cleared":
      return {
        ...state,
        ragModels: state.ragModels.map((model) => model.key === action.modelKey && model.status === "failed"
          ? {
              ...model,
              status: "idle",
              progress: null,
              detail: null,
              error: null,
            }
          : model),
      };
    case "rag_models_loaded":
      {
        // Same lagging-poll problem as the ASR list: keep local status,
        // monotonic progress and the live detail for models still downloading
        // here, instead of letting the poll rewind them to `null`.
        const ragModels = mergeRagModels(state.ragModels, action.models);
        const downloadingRagModelKeys = ragModels
          .filter((model) => isActiveDownloadStatus(model.status))
          .map((model) => model.key);
      return {
        ...state,
        ragModels,
        ragModelsLoading: false,
        downloadingRagModelKeys,
        downloadingRagModelKey: resolveDownloadingKey(downloadingRagModelKeys),
      };
      }
    case "load_failed":
      if (!matchesLoadScope(state, action)) {
        return state;
      }
      return {
        ...state,
        loading: false,
        toolsLoading: false,
        summaryLoading: false,
        mindmapLoading: false,
        knowledgeCardsLoading: false,
        knowledgeCardsGenerating: false,
        knowledgeCardsGenerationProgress: null,
        notesLoading: false,
        savingNote: false,
        generatingVideoKey: null,
        generatingSeriesId: null,
        generationMode: null,
        generatingMindmapKey: null,
        seriesMindmapLoading: false,
        seriesOverviewLoading: false,
        generatingSeriesMindmap: false,
        generationProgress: null,
        generationSnapshot: null,
        downloadingVideoKey: null,
        videoDownloadProgress: null,
        contextUsageLoading: false,
        aiSummaryLoading: false,
        error: action.message,
        fasterWhisperModelsLoading: false,
        ragModelsLoading: false,
      };
    case "error_cleared":
      return {
        ...state,
        error: "",
        videoDownloadError: null,
        videoDownloadErrorKey: null,
      };
    case "series_selected": {
      const chatBaseScopeKey = buildChatScopeKey("series", action.seriesId, null);
      const chatSessionScope = resolveChatSessionsForScope(
        state.chatSessionIdsByScope,
        state.chatSessionListsByScope,
        chatBaseScopeKey,
      );
      persistChatSessionIdsByScope(chatSessionScope.chatSessionIdsByScope, chatSessionScope.chatSessionListsByScope, state.preferenceStorage);
      const chatScopeKey = chatSessionScope.activeSessionId;
      return {
        ...state,
        tools: null,
        aiSummary: null,
        generatingAiSummary: false,
        selectedSeriesId: action.seriesId,
        selectedVideoId: null,
        selectedContextType: "series",
        summary: null,
        mindmap: null,
        knowledgeCards: null,
        knowledgeCardsGenerating: false,
        knowledgeCardsGenerationProgress: null,
        knowledgeCardsFeedback: null,
        notes: null,
        selectedChapterId: null,
        selectedNodeId: null,
        playerSeekRequest: null,
        // A transcript jump belongs to the scope it was requested in, not the next one opened.
        citationFocus: null,
        generationProgress: null,
        generationSnapshot: null,
        generatingSeriesId: null,
        generationMode: null,
        generatingSeriesMindmap: false,
        mindmapGenerationProgress: null,
        generatingMindmapKey: null,
        savingNote: false,
        chatBaseScopeKey,
        chatScopeKey,
        chatSessionIdsByScope: chatSessionScope.chatSessionIdsByScope,
        chatSessionListsByScope: chatSessionScope.chatSessionListsByScope,
        chatMessages: getChatMessagesForScope(state.chatThreads, chatScopeKey),
        chatPending: false,
        contextUsage: getContextUsageForScope(state.contextUsageByScope, chatScopeKey),
        contextUsageLoading: false,
      };
    }
    case "playground_selected":
      return {
        ...state,
        error: "",
        selectedSeriesId: action.seriesId ?? PLAYGROUND_SERIES_ID,
        selectedVideoId: null,
        selectedContextType: "playground",
        tools: null,
        aiSummary: null,
        generatingAiSummary: false,
        summary: null,
        mindmap: null,
        knowledgeCards: null,
        knowledgeCardsGenerating: false,
        knowledgeCardsGenerationProgress: null,
        knowledgeCardsFeedback: null,
        notes: null,
        selectedChapterId: null,
        selectedNodeId: null,
        playerSeekRequest: null,
        // A transcript jump belongs to the scope it was requested in, not the next one opened.
        citationFocus: null,
        generationProgress: null,
        generationSnapshot: null,
        generatingSeriesId: null,
        generationMode: null,
        generatingSeriesMindmap: false,
        mindmapGenerationProgress: null,
        generatingMindmapKey: null,
        savingNote: false,
        downloadingVideoKey: null,
        videoDownloadProgress: null,
        chatBaseScopeKey: null,
        chatScopeKey: null,
        chatMessages: [],
        chatPending: false,
        chatRecoveryLoading: false,
        contextUsage: null,
        contextUsageLoading: false,
      };
    case "video_selected": {
      if (
        state.selectedContextType === "video" &&
        state.selectedSeriesId === action.seriesId &&
        state.selectedVideoId === action.videoId
      ) {
        const seekRequest = buildPlayerSeekRequest(action.seek, action.videoId);
        const seekChapterId = action.seek?.chapterId ?? action.seek?.chapter_id ?? action.chapterId;
        if (!seekRequest && seekChapterId == null) {
          return state;
        }
        // Re-selecting the current video for a timestamp (e.g. a study-plan or
        // courseware jump) only moves the seek request; loaded content stays.
        return {
          ...state,
          ...(seekRequest ? { playerSeekRequest: seekRequest } : {}),
          ...(seekChapterId != null ? { selectedChapterId: seekChapterId } : {}),
        };
      }
      const chatBaseScopeKey = buildChatScopeKey("video", action.seriesId, action.videoId);
      const chatSessionScope = resolveChatSessionsForScope(
        state.chatSessionIdsByScope,
        state.chatSessionListsByScope,
        chatBaseScopeKey,
      );
      persistChatSessionIdsByScope(chatSessionScope.chatSessionIdsByScope, chatSessionScope.chatSessionListsByScope, state.preferenceStorage);
      const chatScopeKey = chatSessionScope.activeSessionId;
      return {
        ...state,
        selectedSeriesId: action.seriesId,
        selectedVideoId: action.videoId,
        selectedContextType: "video",
        tools: null,
        aiSummary: null,
        generatingAiSummary: false,
        summary: null,
        mindmap: null,
        knowledgeCards: null,
        knowledgeCardsFeedback: null,
        notes: null,
        selectedChapterId: action.seek?.chapterId ?? action.seek?.chapter_id ?? action.chapterId ?? null,
        selectedNodeId: null,
        playerSeekRequest: buildPlayerSeekRequest(action.seek, action.videoId),
        // A transcript jump belongs to the scope it was requested in, not the next one opened.
        citationFocus: null,
        generationProgress: null,
        generationSnapshot: null,
        generatingSeriesId: null,
        generationMode: null,
        generatingSeriesMindmap: false,
        mindmapGenerationProgress: null,
        generatingMindmapKey: null,
        savingNote: false,
        downloadingVideoKey: null,
        videoDownloadProgress: null,
        chatBaseScopeKey,
        chatScopeKey,
        chatSessionIdsByScope: chatSessionScope.chatSessionIdsByScope,
        chatSessionListsByScope: chatSessionScope.chatSessionListsByScope,
        chatMessages: getChatMessagesForScope(state.chatThreads, chatScopeKey),
        chatPending: false,
        contextUsage: getContextUsageForScope(state.contextUsageByScope, chatScopeKey),
        contextUsageLoading: false,
      };
    }
    case "citation_focus_requested":
      return {
        ...state,
        citationFocus: action.focus,
      };
    case "overview_focus_requested":
      return {
        ...state,
        citationFocus: {
          seconds: action.seconds,
          requestId: action.requestId,
        },
        error: "",
      };
    case "series_context_selected": {
      const chatBaseScopeKey = buildChatScopeKey("series", state.selectedSeriesId, null);
      const chatSessionScope = resolveChatSessionsForScope(
        state.chatSessionIdsByScope,
        state.chatSessionListsByScope,
        chatBaseScopeKey,
      );
      persistChatSessionIdsByScope(chatSessionScope.chatSessionIdsByScope, chatSessionScope.chatSessionListsByScope, state.preferenceStorage);
      const chatScopeKey = chatSessionScope.activeSessionId;
      return {
        ...state,
        selectedContextType: "series",
        selectedVideoId: null,
        tools: null,
        summary: null,
        mindmap: null,
        knowledgeCards: null,
        knowledgeCardsFeedback: null,
        notes: null,
        selectedChapterId: null,
        selectedNodeId: null,
        playerSeekRequest: null,
        // A transcript jump belongs to the scope it was requested in, not the next one opened.
        citationFocus: null,
        generationProgress: null,
        generationSnapshot: null,
        generatingSeriesMindmap: false,
        mindmapGenerationProgress: null,
        generatingMindmapKey: null,
        savingNote: false,
        downloadingVideoKey: null,
        videoDownloadProgress: null,
        chatBaseScopeKey,
        chatScopeKey,
        chatSessionIdsByScope: chatSessionScope.chatSessionIdsByScope,
        chatSessionListsByScope: chatSessionScope.chatSessionListsByScope,
        chatMessages: getChatMessagesForScope(state.chatThreads, chatScopeKey),
        chatPending: false,
        contextUsage: getContextUsageForScope(state.contextUsageByScope, chatScopeKey),
        contextUsageLoading: false,
      };
    }
    case "tools_loading_started":
      return {
        ...state,
        toolsLoading: true,
        error: "",
      };
    case "tools_loaded":
      if (!matchesLoadScope(state, action)) {
        return state;
      }
      return {
        ...state,
        tools: action.tools,
        toolsLoading: false,
        error: "",
      };
    case "video_generation_content_refreshed": {
      const isCurrentVideo =
        state.selectedContextType === "video" &&
        state.selectedSeriesId === action.seriesId &&
        state.selectedVideoId === action.videoId;
      return {
        ...state,
        library: action.library,
        tools: isCurrentVideo ? action.tools : state.tools,
        toolsLoading: isCurrentVideo ? false : state.toolsLoading,
        summary: isCurrentVideo && action.summary !== undefined ? action.summary : state.summary,
        summaryLoading: isCurrentVideo ? false : state.summaryLoading,
        aiSummary: isCurrentVideo && action.aiSummary !== undefined ? action.aiSummary : state.aiSummary,
        aiSummaryLoading: isCurrentVideo ? false : state.aiSummaryLoading,
        generatingAiSummary: isCurrentVideo ? false : state.generatingAiSummary,
      };
    }
    case "summary_loading_started":
      return {
        ...state,
        summaryLoading: true,
        error: "",
      };
    case "summary_loaded":
      if (!matchesLoadScope(state, action)) {
        return state;
      }
      return createSummaryLoadedState(action.summary, {
        ...state,
        error: "",
      });
    case "summary_cleared":
      return {
        ...state,
        summary: null,
        summaryLoading: false,
        selectedChapterId: null,
      };
    case "series_overview_loading_started":
      return {
        ...state,
        seriesOverviewSummariesByVideoId: {},
        seriesOverviewLoading: true,
        error: "",
      };
    case "series_overview_loaded":
      if (!matchesLoadScope(state, action)) {
        return state;
      }
      return {
        ...state,
        seriesOverviewSummariesByVideoId: action.summariesByVideoId,
        seriesOverviewLoading: false,
        error: "",
      };
    case "series_overview_cleared":
      return {
        ...state,
        seriesOverviewSummariesByVideoId: {},
        seriesOverviewLoading: false,
      };
    case "mindmap_loading_started":
      return {
        ...state,
        mindmapLoading: true,
        error: "",
      };
    case "mindmap_loaded":
      if (!matchesLoadScope(state, action)) {
        return state;
      }
      return createMindmapLoadedState(action.mindmap, {
        ...state,
        error: "",
      });
    case "mindmap_cleared":
      return {
        ...state,
        mindmap: null,
        mindmapLoading: false,
        selectedNodeId: null,
      };
    case "knowledge_cards_loading_started":
      return {
        ...state,
        knowledgeCardsLoading: true,
        knowledgeCardsGenerating: false,
        knowledgeCardsGenerationProgress: null,
        error: "",
      };
    case "knowledge_cards_generation_started":
      return {
        ...state,
        knowledgeCardsLoading: true,
        knowledgeCardsGenerating: true,
        knowledgeCardsGenerationProgress: {
          ...createRunningSnapshot("正在准备生成知识卡片"),
          startedAt: action.startedAt,
        },
        knowledgeCardsFeedback: null,
        error: "",
      };
    case "knowledge_cards_generation_progress_updated":
      if (!matchesLoadScope(state, action)) {
        return state;
      }
      return {
        ...state,
        generationNotice: resolveNextGenerationNotice(state.generationNotice, action.snapshot, action.jobId),
        knowledgeCardsGenerationProgress: {
          ...action.snapshot,
          startedAt: action.snapshot.startedAt ?? state.knowledgeCardsGenerationProgress?.startedAt,
        },
      };
    case "knowledge_cards_loaded":
      if (!matchesLoadScope(state, action)) {
        return state;
      }
      return {
        ...state,
        knowledgeCards: action.cards,
        knowledgeCardsLoading: false,
        knowledgeCardsGenerating: false,
        knowledgeCardsGenerationProgress: null,
        knowledgeCardsFeedback:
          action.feedbackMessage == null
            ? state.knowledgeCardsFeedback
            : {
              tone: action.feedbackTone ?? "success",
              message: action.feedbackMessage,
            },
        tools: state.tools == null
          ? state.tools
          : {
            ...state.tools,
            knowledgeCards: {
              ...state.tools.knowledgeCards,
              available: true,
              generated: true,
              status: "ready",
            },
          },
      };
    case "knowledge_cards_cleared":
      return {
        ...state,
        knowledgeCards: null,
        knowledgeCardsLoading: false,
        knowledgeCardsGenerating: false,
        knowledgeCardsGenerationProgress: null,
        knowledgeCardsFeedback: null,
      };
    case "knowledge_cards_feedback_cleared":
      return {
        ...state,
        knowledgeCardsFeedback: null,
      };
    case "notes_loading_started":
      return {
        ...state,
        notesLoading: true,
        error: "",
      };
    case "notes_loaded":
      if (!matchesLoadScope(state, action)) {
        return state;
      }
      return {
        ...state,
        notes: action.notes,
        notesLoading: false,
        error: "",
      };
    case "notes_cleared":
      return {
        ...state,
        notes: null,
        notesLoading: false,
      };
    case "note_save_started":
      return {
        ...state,
        savingNote: true,
        error: "",
      };
    case "ai_summary_loading_started":
      return { ...state, aiSummaryLoading: true, error: "" };
    case "ai_summary_loaded":
      if (!matchesLoadScope(state, action)) {
        return state;
      }
      return { ...state, aiSummary: action.summary, aiSummaryLoading: false, generatingAiSummary: false, error: "" };
    case "ai_summary_cleared":
      return { ...state, aiSummary: null, aiSummaryLoading: false, generatingAiSummary: false };
    case "ai_summary_generation_started":
      return { ...state, generatingAiSummary: true, error: "" };
    case "ai_summary_generation_failed":
      if (!matchesLoadScope(state, action)) {
        return state;
      }
      return { ...state, aiSummaryLoading: false, generatingAiSummary: false, error: action.message };
    case "note_created":
      if (!matchesLoadScope(state, action)) {
        return state;
      }
      return {
        ...state,
        savingNote: false,
        notes: state.notes == null
          ? {
            seriesId: action.seriesId,
            videoId: action.videoId,
            title: action.videoTitle,
            notes: [action.note],
          }
          : {
            ...state.notes,
            notes: [action.note, ...state.notes.notes],
          },
      };
    case "note_updated":
      if (!matchesLoadScope(state, action)) {
        return state;
      }
      return {
        ...state,
        savingNote: false,
        notes: state.notes == null
          ? state.notes
          : {
            ...state.notes,
            notes: state.notes.notes.map((note) => (note.id === action.note.id ? action.note : note)),
          },
      };
    case "note_deleted":
      if (!matchesLoadScope(state, action)) {
        return state;
      }
      return {
        ...state,
        savingNote: false,
        notes: state.notes == null
          ? state.notes
          : {
            ...state.notes,
            notes: state.notes.notes.filter((note) => note.id !== action.noteId),
          },
      };
    case "chapter_selected":
      return {
        ...state,
        selectedChapterId: action.chapterId,
      };
    case "node_selected":
      return {
        ...state,
        selectedNodeId: action.nodeId,
        selectedChapterId: action.chapterId ?? state.selectedChapterId,
      };
    case "player_seek_requested":
      return {
        ...state,
        playerSeekRequest: {
          seconds: action.seconds,
          endSeconds: action.endSeconds ?? null,
          query: action.query ?? "",
          matchedText: action.matchedText ?? "",
          chapterTitle: action.chapterTitle ?? "",
          requestId: action.requestId,
          // Asks the page to open the player if no preview panel is showing.
          ...(action.reveal === true ? { reveal: true } : {}),
        },
      };
    case "chat_drawer_toggled":
      return { ...state, chatDrawerOpen: !state.chatDrawerOpen };
    case "chat_drawer_opened":
      return { ...state, chatDrawerOpen: true };
    case "chat_drawer_closed":
      return { ...state, chatDrawerOpen: false };
    case "settings_panel_toggled":
      return {
        ...state,
        settingsPanelOpen: !state.settingsPanelOpen,
        settingsPanelInitialTab: "general",
      };
    case "settings_panel_opened":
      return {
        ...state,
        settingsPanelOpen: true,
        settingsPanelInitialTab: action.initialTab ?? "general",
      };
    case "chat_request_started": {
      const nextState = appendChatThreadMessage(state, action.chatScopeKey, {
        id: action.userMessageId,
        role: "user",
        content: action.message,
        meta: "你 • 刚刚",
      }, true);
      const nextSessionListsByScope = updateChatSessionMetaForScope(
        nextState.chatSessionListsByScope,
        nextState.chatBaseScopeKey,
        action.chatScopeKey,
        {
          title: resolveNextSessionTitle(nextState.chatSessionListsByScope, nextState.chatBaseScopeKey, action.chatScopeKey, action.message),
          updatedAt: Date.now(),
        },
      );
      persistChatSessionIdsByScope(nextState.chatSessionIdsByScope, nextSessionListsByScope, state.preferenceStorage);
      return {
        ...nextState,
        chatSessionListsByScope: nextSessionListsByScope,
      };
    }
    case "chat_stream_event_received":
      return applyChatStreamEvent(state, action.chatScopeKey, action.requestId, action.event);
    case "chat_response_received":
      return appendChatThreadMessage(state, action.chatScopeKey, {
        id: action.assistantMessageId,
        role: "assistant",
        content: action.message,
        meta: action.meta ?? "助手 • 刚刚",
      }, false);
    case "chat_tool_trace_recorded":
      return appendChatThreadMessage(state, action.chatScopeKey, {
        id: action.messageId,
        role: "assistant",
        kind: "tool-trace",
        content: action.summary,
        toolTrace: {
          steps: action.steps,
          durationMs: action.durationMs,
        },
        meta: action.meta ?? "助手 • 工具调用",
      }, true);
    case "settings_panel_closed":
      return {
        ...state,
        settingsPanelOpen: false,
      };
    case "usage_page_opened":
      return {
        ...state,
        usagePageOpen: true,
      };
    case "usage_page_closed":
      return {
        ...state,
        usagePageOpen: false,
      };
    case "generation_started":
      return {
        ...state,
        generatingVideoKey: action.videoKey,
        generatingSeriesId: null,
        generationMode: "video",
        generationProgress: 0,
        generationSnapshot: createRunningSnapshot("任务已开始"),
        generationTasksByKey: setGenerationTaskForKey(
          state.generationTasksByKey,
          createGenerationTaskRecord({
            taskKey: buildVideoGenerationTaskKey(action.seriesId, action.videoId),
            mode: "video",
            seriesId: action.seriesId,
            videoId: action.videoId,
            snapshot: createRunningSnapshot("任务已开始"),
          }),
        ),
        error: "",
      };
    case "video_generation_cancelling": {
      const taskKey = buildVideoGenerationTaskKey(action.seriesId, action.videoId);
      const existing = state.generationTasksByKey?.[taskKey];
      if (!existing) return state;
      return {
        ...state,
        generationTasksByKey: setGenerationTaskForKey(
          state.generationTasksByKey,
          createGenerationTaskRecord({
            ...existing,
            snapshot: { ...(existing.snapshot ?? {}), status: "cancelling", detail: "正在停止当前任务" },
          }),
        ),
      };
    }
    case "series_generation_queue_started":
      return {
        ...state,
        seriesGenerationQueue: {
          runId: action.runId ?? null,
          seriesId: action.seriesId,
          total: action.total,
          completed: 0,
          currentIndex: 0,
          currentVideoId: null,
          currentVideoTitle: null,
          activeVideos: [],
          downloadVideoId: null,
          downloadVideoTitle: null,
          detail: `已完成 0/${action.total}`,
          status: "running",
        },
        error: "",
      };
    case "series_generation_queue_item_started":
      return {
        ...state,
        seriesGenerationQueue:
          !matchesSeriesQueueRun(state.seriesGenerationQueue, action)
            ? state.seriesGenerationQueue
            : {
                ...state.seriesGenerationQueue,
                currentIndex: action.currentIndex,
                currentVideoId: action.videoId,
                currentVideoTitle: action.videoTitle,
                activeVideos: [
                  ...(state.seriesGenerationQueue.activeVideos ?? []).filter((video) => video.id !== action.videoId),
                  { id: action.videoId, title: action.videoTitle, index: action.currentIndex },
                ],
                status: "running",
              },
      };
    case "series_generation_queue_item_finished":
      return {
        ...state,
        seriesGenerationQueue:
          !matchesSeriesQueueRun(state.seriesGenerationQueue, action)
            ? state.seriesGenerationQueue
            : {
                ...state.seriesGenerationQueue,
                activeVideos: (state.seriesGenerationQueue.activeVideos ?? []).filter(
                  (video) => video.id !== action.videoId,
                ),
              },
      };
    case "series_generation_queue_item_completed":
      return {
        ...state,
        seriesGenerationQueue:
          !matchesSeriesQueueRun(state.seriesGenerationQueue, action)
            ? state.seriesGenerationQueue
            : {
                ...state.seriesGenerationQueue,
                completed: Math.min(state.seriesGenerationQueue.total, state.seriesGenerationQueue.completed + 1),
              },
      };
    case "series_generation_queue_detail_updated":
      return {
        ...state,
        seriesGenerationQueue:
          !matchesSeriesQueueRun(state.seriesGenerationQueue, action)
            ? state.seriesGenerationQueue
            : {
                ...state.seriesGenerationQueue,
                detail: action.detail,
              },
      };
    case "series_generation_queue_download_started":
      return {
        ...state,
        seriesGenerationQueue:
          !matchesSeriesQueueRun(state.seriesGenerationQueue, action)
            ? state.seriesGenerationQueue
            : {
                ...state.seriesGenerationQueue,
                downloadVideoId: action.videoId,
                downloadVideoTitle: action.videoTitle,
                detail: action.detail,
              },
      };
    case "series_generation_queue_download_finished":
      return {
        ...state,
        seriesGenerationQueue:
          !matchesSeriesQueueRun(state.seriesGenerationQueue, action)
            ? state.seriesGenerationQueue
            : {
                ...state.seriesGenerationQueue,
                downloadVideoId:
                  state.seriesGenerationQueue.downloadVideoId === action.videoId
                    ? null
                    : state.seriesGenerationQueue.downloadVideoId,
                downloadVideoTitle:
                  state.seriesGenerationQueue.downloadVideoId === action.videoId
                    ? null
                    : state.seriesGenerationQueue.downloadVideoTitle,
              },
      };
    case "series_generation_queue_cancelling":
      return {
        ...state,
        seriesGenerationQueue:
          !matchesSeriesQueueRun(state.seriesGenerationQueue, action)
            ? state.seriesGenerationQueue
            : {
                ...state.seriesGenerationQueue,
                status: "cancelling",
              },
      };
    case "series_generation_queue_finished":
      {
        const downloadVideoId = state.seriesGenerationQueue?.downloadVideoId ?? null;
        const clearDownloadState =
          matchesSeriesQueueRun(state.seriesGenerationQueue, action) &&
          action.status === "cancelled" &&
          downloadVideoId != null;
        return {
        ...state,
        downloadingVideoKey: clearDownloadState ? null : state.downloadingVideoKey,
        videoDownloadProgress: clearDownloadState ? null : state.videoDownloadProgress,
        library: clearDownloadState
          ? updateVideoCardInLibrary(
              state.library,
              action.seriesId,
              downloadVideoId,
              (video) => ({
                ...video,
                status: video.isLinked ? "linked" : video.status,
              }),
            )
          : state.library,
        seriesGenerationQueue:
          !matchesSeriesQueueRun(state.seriesGenerationQueue, action)
            ? state.seriesGenerationQueue
            : {
                ...state.seriesGenerationQueue,
                status: action.status ?? "completed",
                currentVideoId: null,
                currentVideoTitle: null,
                downloadVideoId: null,
                downloadVideoTitle: null,
                detail: action.detail ?? state.seriesGenerationQueue.detail,
              },
        };
      }
    case "series_generation_started":
      return {
        ...state,
        generatingSeriesId: action.seriesId,
        generatingVideoKey: null,
        generationMode: "series",
        generationProgress: 0,
        generationSnapshot: createRunningSnapshot("系列任务已开始"),
        generationTasksByKey: setGenerationTaskForKey(
          state.generationTasksByKey,
          createGenerationTaskRecord({
            taskKey: buildSeriesGenerationTaskKey(action.seriesId),
            mode: "series",
            seriesId: action.seriesId,
            runId: action.runId ?? null,
            snapshot: createRunningSnapshot("系列任务已开始"),
          }),
        ),
        error: "",
      };
    case "generation_progress_updated":
      {
        action = reconcileDurableProgress(state, action);
        if (!action) return state;
        const boundedProgress = action.progress == null ? null : Math.max(0, Math.min(100, action.progress));
        const isCurrentSelection = matchesCurrentGenerationSelection(state, action);
        const isTerminal = isTerminalGenerationStatus(action.snapshot?.status);
        if (isStaleSeriesRunAction(state, action)) {
          return state;
        }
        const nextState = {
          ...state,
          generatingVideoKey:
            isCurrentSelection && isTerminal && action.mode === "video"
              ? null
              : state.generatingVideoKey,
          generatingSeriesId:
            isCurrentSelection && isTerminal && action.mode === "series"
              ? null
              : state.generatingSeriesId,
          generationMode:
            isCurrentSelection && isTerminal
              ? null
              : state.generationMode,
          generationProgress:
            isCurrentSelection && isTerminal ? null : boundedProgress,
          generationSnapshot:
            isCurrentSelection && isTerminal ? null : action.snapshot,
          generationNotice: resolveNextGenerationNotice(state.generationNotice, action.snapshot, action.jobId),
          generationTasksByKey: setGenerationTaskForKey(
            state.generationTasksByKey,
            createGenerationTaskRecord({
              taskKey: action.taskKey,
              mode: action.mode,
              seriesId: action.seriesId,
              videoId: action.videoId ?? null,
              runId: action.runId ?? null,
              jobId: action.jobId ?? null,
              snapshot: action.snapshot,
              subscriptionActive: action.subscriptionActive ?? false,
            }),
          ),
        };
        if (action.mode !== "series" || !matchesSeriesQueueRun(state.seriesGenerationQueue, action)) {
          return nextState;
        }
        const total = state.seriesGenerationQueue.total;
        const completedFromDetail = parseSeriesCompletedCount(action.snapshot?.detail);
        const completed = completedFromDetail == null
          ? state.seriesGenerationQueue.completed
          : Math.min(total, completedFromDetail);
        return {
          ...nextState,
          seriesGenerationQueue: {
            ...state.seriesGenerationQueue,
            completed,
            detail: `已完成 ${completed}/${total}`,
            status: resolveSeriesQueueStatus(action.snapshot?.status, state.seriesGenerationQueue.status),
            currentVideoId: isTerminal ? null : state.seriesGenerationQueue.currentVideoId,
            currentVideoTitle: isTerminal ? null : state.seriesGenerationQueue.currentVideoTitle,
            downloadVideoId: isTerminal ? null : state.seriesGenerationQueue.downloadVideoId,
            downloadVideoTitle: isTerminal ? null : state.seriesGenerationQueue.downloadVideoTitle,
          },
        };
      }
    case "generation_status_loaded":
      {
        action = reconcileDurableProgress(state, action);
        if (!action) return state;
        const existing = state.generationTasksByKey?.[action.taskKey];
        if (existing?.snapshot?.status === "failed" && action.snapshot?.status === "idle") {
          return state;
        }
        if (isGenerationSnapshotActive(existing?.snapshot) && action.snapshot?.status === "idle" && !action.jobId) {
          return state;
        }
        const isTerminal = isTerminalGenerationStatus(action.snapshot?.status);
        const isCurrentSelection = matchesCurrentGenerationSelection(state, action);
        if (isStaleSeriesRunAction(state, action)) {
          return state;
        }
        return {
          ...state,
          generatingVideoKey:
            isTerminal && isCurrentSelection && action.mode === "video"
              ? null
              : state.generatingVideoKey,
          generatingSeriesId:
            isTerminal && isCurrentSelection && action.mode === "series"
              ? null
              : state.generatingSeriesId,
          generationMode:
            isTerminal && isCurrentSelection ? null : state.generationMode,
          generationProgress:
            isTerminal && isCurrentSelection ? null : state.generationProgress,
          generationSnapshot:
            isTerminal && isCurrentSelection ? null : state.generationSnapshot,
          generationNotice: resolveNextGenerationNotice(state.generationNotice, action.snapshot, action.jobId),
          seriesGenerationQueue:
            action.mode === "series" &&
            matchesSeriesQueueRun(state.seriesGenerationQueue, action) &&
            isTerminal
              ? {
                  ...state.seriesGenerationQueue,
                  status: action.snapshot?.status ?? state.seriesGenerationQueue.status,
                  currentVideoId: null,
                  currentVideoTitle: null,
                }
              : state.seriesGenerationQueue,
          generationTasksByKey: setGenerationTaskForKey(
            state.generationTasksByKey,
            createGenerationTaskRecord({
              taskKey: action.taskKey,
              mode: action.mode,
              seriesId: action.seriesId,
              videoId: action.videoId ?? null,
              runId: action.runId ?? null,
              jobId: action.jobId ?? existing?.jobId ?? null,
              snapshot: action.snapshot,
              subscriptionActive: Boolean(action.subscriptionActive),
            }),
          ),
        };
      }
    case "generation_cancelled":
      if (isStaleSeriesRunAction(state, action)) {
        return state;
      }
      return {
        ...state,
        generatingVideoKey: null,
        generatingSeriesId: null,
        generationMode: null,
        generationProgress: null,
        generationSnapshot: null,
        seriesGenerationQueue:
          action.mode === "series" && state.seriesGenerationQueue?.seriesId === action.seriesId
            ? {
                ...state.seriesGenerationQueue,
                status: "cancelled",
                currentVideoId: null,
                currentVideoTitle: null,
              }
            : state.seriesGenerationQueue,
        generationTasksByKey: setGenerationTaskForKey(
          state.generationTasksByKey,
          createGenerationTaskRecord({
            taskKey: action.taskKey,
            mode: action.mode,
            seriesId: action.seriesId,
            videoId: action.videoId ?? null,
            runId: action.runId ?? null,
            snapshot: action.snapshot ?? { status: "cancelled", stage: "cancelled", progress: null, detail: "任务已取消", error: null },
            subscriptionActive: false,
          }),
        ),
      };
    case "generation_succeeded":
      {
        const isCurrentVideo =
          state.selectedContextType === "video" &&
          state.selectedSeriesId === action.seriesId &&
          state.selectedVideoId === action.videoId;
        const transcriptOnly = action.processingMode === "transcript";
        const nextState = {
          ...state,
          library: action.library ?? markVideoAsReady(state.library, action.seriesId, action.videoId),
          tools: transcriptOnly || !isCurrentVideo || state.tools == null
            ? state.tools
            : {
              ...state.tools,
              overview: {
                ...state.tools.overview,
                generated: true,
                status: "ready",
              },
              mindmap: {
                ...state.tools.mindmap,
                available: true,
                generated: false,
                status: "available",
              },
              knowledgeCards: {
                ...state.tools.knowledgeCards,
                available: true,
                generated: false,
                status: "available",
              },
            },
          generatingVideoKey: null,
          generatingSeriesId: null,
          generationMode: null,
          generationProgress: null,
          generationSnapshot: null,
          generationTasksByKey: setGenerationTaskForKey(
            state.generationTasksByKey,
            createGenerationTaskRecord({
              taskKey: action.taskKey ?? buildVideoGenerationTaskKey(action.seriesId, action.videoId),
              mode: "video",
              seriesId: action.seriesId,
              videoId: action.videoId,
              snapshot: {
                status: "completed",
                stage: "completed",
                progress: 100,
                detail: transcriptOnly ? "字幕已获取" : "AI 概括已生成",
                error: null,
              },
              subscriptionActive: false,
            }),
          ),
        };
        return isCurrentVideo && !transcriptOnly ? createSummaryLoadedState(action.summary, nextState) : nextState;
      }
    case "series_generation_succeeded":
      if (isStaleSeriesRunAction(state, { ...action, mode: "series" })) {
        return state;
      }
      return {
        ...state,
        library: action.library ?? state.library,
        generatingSeriesId: null,
        generatingVideoKey: null,
        generationMode: null,
        generationProgress: null,
        generationSnapshot: null,
        generationTasksByKey: setGenerationTaskForKey(
          state.generationTasksByKey,
          createGenerationTaskRecord({
            taskKey: action.taskKey ?? buildSeriesGenerationTaskKey(action.seriesId),
            mode: "series",
            jobId: action.jobId ?? state.generationTasksByKey[buildSeriesGenerationTaskKey(action.seriesId)]?.jobId ?? null,
            seriesId: action.seriesId,
            runId: action.runId ?? null,
            snapshot: {
              status: "completed",
              stage: "completed",
              progress: 100,
              detail: "系列任务已完成",
              error: null,
            },
            subscriptionActive: false,
          }),
        ),
      };
    case "video_download_started":
      return {
        ...state,
        downloadingVideoKey: buildVideoKey(action.seriesId, action.videoId),
        videoDownloadProgress: null,
        videoDownloadError: null,
        videoDownloadErrorKey: null,
        library: updateVideoCardInLibrary(
          state.library,
          action.seriesId,
          action.videoId,
          (video) => ({
            ...video,
            status: "downloading",
          }),
        ),
        error: "",
      };
    case "video_download_progress_updated":
      return state.downloadingVideoKey !== buildVideoKey(action.seriesId, action.videoId)
        ? state
        : {
            ...state,
            videoDownloadProgress:
              action.progress == null ? state.videoDownloadProgress : Math.max(0, Math.min(100, action.progress)),
          };
    case "video_download_completed":
      return {
        ...state,
        downloadingVideoKey: null,
        videoDownloadProgress: null,
        videoDownloadError: null,
        videoDownloadErrorKey: null,
        library: action.library,
      };
    case "video_download_failed":
      return {
        ...state,
        downloadingVideoKey: null,
        videoDownloadProgress: null,
        videoDownloadError: action.error ?? null,
        videoDownloadErrorKey: buildVideoKey(action.seriesId, action.videoId),
        library: updateVideoCardInLibrary(
          state.library,
          action.seriesId,
          action.videoId,
          restoreLinkedDownloadStatus,
        ),
      };
    case "video_download_cancel_requested":
      return state.downloadingVideoKey !== buildVideoKey(action.seriesId, action.videoId)
        ? state
        : {
            ...state,
            videoDownloadProgress: null,
          };
    case "video_download_cancelled":
      return {
        ...state,
        downloadingVideoKey: null,
        videoDownloadProgress: null,
        videoDownloadError: null,
        videoDownloadErrorKey: null,
        library: updateVideoCardInLibrary(
          state.library,
          action.seriesId,
          action.videoId,
          restoreLinkedDownloadStatus,
        ),
      };
    case "mindmap_generation_started":
      return {
        ...state,
        generatingMindmapKey: action.videoKey,
        mindmapGenerationProgress: { ...createRunningSnapshot("正在准备生成思维导图"), startedAt: action.startedAt },
        error: "",
      };
    case "mindmap_generation_succeeded":
      if (!matchesLoadScope(state, action)) {
        return state;
      }
      return createMindmapLoadedState(action.mindmap, {
        ...state,
        tools: state.tools == null
          ? state.tools
          : {
            ...state.tools,
            mindmap: {
              ...state.tools.mindmap,
              available: true,
              generated: true,
              status: "ready",
            },
          },
        generatingMindmapKey: null,
      });
    case "chat_pending_cleared":
      return {
        ...state,
        chatPending: false,
      };
    case "chat_recovery_started":
      return {
        ...state,
        chatRecoveryLoading: true,
      };
    case "chat_recovery_loaded": {
      const nextMessages =
        action.restored && action.messages.length ? action.messages : getChatMessagesForScope(state.chatThreads, action.chatScopeKey);
      return {
        ...state,
        chatRecoveryLoading: false,
        chatRecoveryByScope: setRecoveredChatScope(state.chatRecoveryByScope, action.chatScopeKey, true),
        chatThreads: action.restored && action.messages.length
          ? setChatMessagesForScope(state.chatThreads, action.chatScopeKey, action.messages)
          : state.chatThreads,
        chatMessages: state.chatScopeKey === action.chatScopeKey ? nextMessages : state.chatMessages,
      };
    }
    case "chat_session_started": {
      const chatSessionIdsByScope = setChatSessionIdForScope(
        state.chatSessionIdsByScope,
        action.chatBaseScopeKey,
        action.sessionId,
      );
      const chatSessionListsByScope = appendChatSessionForScope(
        state.chatSessionListsByScope,
        action.chatBaseScopeKey,
        action.sessionMeta,
      );
      persistChatSessionIdsByScope(chatSessionIdsByScope, chatSessionListsByScope, state.preferenceStorage);
      return {
        ...state,
        chatSessionIdsByScope,
        chatSessionListsByScope,
        chatBaseScopeKey: action.chatBaseScopeKey,
        chatScopeKey: action.sessionId,
        chatMessages: createWelcomeChatMessages(),
        chatThreads: setChatMessagesForScope(state.chatThreads, action.sessionId, createWelcomeChatMessages()),
        chatRecoveryByScope: setRecoveredChatScope(state.chatRecoveryByScope, action.sessionId, true),
        chatPending: false,
        contextUsage: null,
        contextUsageLoading: false,
        error: "",
      };
    }
    case "chat_session_selected": {
      const chatSessionIdsByScope = setChatSessionIdForScope(
        state.chatSessionIdsByScope,
        action.chatBaseScopeKey,
        action.sessionId,
      );
      persistChatSessionIdsByScope(chatSessionIdsByScope, state.chatSessionListsByScope, state.preferenceStorage);
      return {
        ...state,
        chatSessionIdsByScope,
        chatBaseScopeKey: action.chatBaseScopeKey,
        chatScopeKey: action.sessionId,
        chatMessages: getChatMessagesForScope(state.chatThreads, action.sessionId),
        chatPending: false,
        chatRecoveryLoading: false,
        contextUsage: getContextUsageForScope(state.contextUsageByScope, action.sessionId),
        contextUsageLoading: false,
      };
    }
    case "chat_session_removed": {
      const nextSessionListsByScope = removeChatSessionForScope(
        state.chatSessionListsByScope,
        action.chatBaseScopeKey,
        action.sessionId,
      );
      const nextChatThreads = removeScopedValue(state.chatThreads, action.sessionId);
      const nextChatRecoveryByScope = removeScopedValue(state.chatRecoveryByScope, action.sessionId);
      const nextContextUsageByScope = removeScopedValue(state.contextUsageByScope, action.sessionId);
      const resolvedSessions = resolveChatSessionsForScope(
        state.chatSessionIdsByScope,
        nextSessionListsByScope,
        action.chatBaseScopeKey,
      );
      persistChatSessionIdsByScope(resolvedSessions.chatSessionIdsByScope, resolvedSessions.chatSessionListsByScope, state.preferenceStorage);
      return {
        ...state,
        chatPending: false,
        chatSessionIdsByScope: resolvedSessions.chatSessionIdsByScope,
        chatSessionListsByScope: resolvedSessions.chatSessionListsByScope,
        chatScopeKey: resolvedSessions.activeSessionId,
        chatMessages: getChatMessagesForScope(nextChatThreads, resolvedSessions.activeSessionId),
        chatThreads: nextChatThreads,
        chatRecoveryByScope: nextChatRecoveryByScope,
        contextUsageByScope: nextContextUsageByScope,
        contextUsage: getContextUsageForScope(nextContextUsageByScope, resolvedSessions.activeSessionId),
        contextUsageLoading: false,
        chatRecoveryLoading: false,
        error: "",
      };
    }
    case "context_usage_loading_started":
      return {
        ...state,
        contextUsageLoading: state.chatScopeKey != null,
      };
    case "context_usage_loaded": {
      const matchesLiveScope = state.chatScopeKey === action.chatScopeKey;
      const clearLoading = matchesLiveScope || state.chatScopeKey == null;
      return {
        ...state,
        // A late response for a scope that is no longer open must not clear the
        // loading flag or usage of the scope that is open now.
        contextUsageLoading: clearLoading ? false : state.contextUsageLoading,
        contextUsage: matchesLiveScope ? action.usage : state.contextUsage,
        contextUsageByScope: setContextUsageForScope(state.contextUsageByScope, action.chatScopeKey, action.usage),
      };
    }
    case "knowledge_memory_status_loaded":
      return {
        ...state,
        knowledgeMemorySnapshot: action.snapshot,
      };
    case "series_mindmap_loading_started":
      return { ...state, seriesMindmapLoading: true, error: "" };

    case "series_mindmap_loaded":
      if (!matchesLoadScope(state, action)) {
        return state;
      }
      return {
        ...state,
        seriesMindmap: action.mindmap,
        seriesMindmapLoading: false,
        seriesSelectedNodeId: action.mindmap?.children?.[0]?.id ?? action.mindmap?.id ?? null,
      };

    case "series_mindmap_cleared":
      return {
        ...state,
        seriesMindmap: null,
        seriesMindmapLoading: false,
        generatingSeriesMindmap: false,
        seriesSelectedNodeId: null,
      };

    case "series_mindmap_generation_started":
      return {
        ...state,
        generatingSeriesMindmap: true,
        mindmapGenerationProgress: { ...createRunningSnapshot("正在准备生成系列思维导图"), startedAt: action.startedAt },
        error: "",
      };

    case "series_mindmap_generation_succeeded":
      if (!matchesLoadScope(state, action)) {
        return state;
      }
      return {
        ...state,
        seriesMindmap: action.mindmap,
        generatingSeriesMindmap: false,
        seriesSelectedNodeId: action.mindmap?.children?.[0]?.id ?? action.mindmap?.id ?? null,
      };
    case "mindmap_generation_progress_updated":
      if (!matchesLoadScope(state, action)) {
        return state;
      }
      return {
        ...state,
        generationNotice: resolveNextGenerationNotice(state.generationNotice, action.snapshot, action.jobId),
        mindmapGenerationProgress: {
          ...action.snapshot,
          startedAt: action.snapshot.startedAt ?? state.mindmapGenerationProgress?.startedAt,
        },
      };

    case "mindmap_generation_progress_cleared":
      if (!matchesLoadScope(state, action)) {
        return state;
      }
      return { ...state, mindmapGenerationProgress: null };
    case "generation_notice_recorded":
      if (!matchesLoadScope(state, action)) {
        return state;
      }
      return {
        ...state,
        generationNotice: resolveNextGenerationNotice(
          state.generationNotice,
          action.snapshot ?? { notices: action.message ? [action.message] : [] },
          action.jobId,
        ),
      };
    case "generation_notice_dismissed":
      return { ...state, generationNotice: null };
    default:
      return state;
  }
}
