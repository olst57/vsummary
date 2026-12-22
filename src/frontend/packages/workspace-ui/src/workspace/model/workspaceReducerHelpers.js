import {
  buildChatSessionTitleFromMessage,
  getChatSessionMetaForScope,
  isGenerationSnapshotActive,
  normalizeUiSettings,
} from "./workspaceState";

let nextSeekRequestSequence = 0;

export function buildPlayerSeekRequest(seek, videoId) {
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
    || Object.prototype.hasOwnProperty.call(action, "seriesScope")
    || Object.prototype.hasOwnProperty.call(action, "chatScopeKey");
}

export function matchesLoadScope(state, action) {
  if (!hasLoadScope(action)) {
    // Legacy unscoped dispatches keep working; every in-package dispatch site
    // now sends its scope so late cross-video responses can be ignored.
    return true;
  }
  if (Object.prototype.hasOwnProperty.call(action, "chatScopeKey")) {
    return (state.chatScopeKey ?? null) === (action.chatScopeKey ?? null);
  }
  const seriesId = action.seriesId ?? null;
  if (action.seriesScope === true) {
    return state.selectedContextType === "series" && (state.selectedSeriesId ?? null) === seriesId;
  }
  const videoId = action.videoId ?? null;
  return (state.selectedSeriesId ?? null) === seriesId && (state.selectedVideoId ?? null) === videoId;
}

export function resolveNextSessionTitle(chatSessionListsByScope, chatBaseScopeKey, sessionId, message) {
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

export function createRunningSnapshot(detail) {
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

export function addDownloadingKey(keys, key) {
  const nextKeys = Array.isArray(keys) ? keys : [];
  return nextKeys.includes(key) ? nextKeys : [...nextKeys, key];
}

export function removeDownloadingKey(keys, key) {
  return Array.isArray(keys) ? keys.filter((item) => item !== key) : [];
}

export function resolveDownloadingKey(keys) {
  return Array.isArray(keys) && keys.length ? keys[0] : null;
}

export function isTerminalDownloadStatus(status) {
  return status === "completed" || status === "failed" || status === "cancelled";
}

export function isActiveDownloadStatus(status) {
  return status === "running" || status === "cancelling";
}

/**
 * Progress only moves forward while one download is active. A 1s poll can
 * report `null` (not started reporting yet) or an older percentage than the
 * live SSE stream; neither may wipe or rewind the bar.
 */
export function mergeDownloadProgress(previous, incoming) {
  const previousProgress = typeof previous === "number" ? previous : null;
  const incomingProgress = typeof incoming === "number" ? incoming : null;
  if (previousProgress == null) return incomingProgress;
  if (incomingProgress == null) return previousProgress;
  return Math.max(previousProgress, incomingProgress);
}

/**
 * Merge a fresh `faster_whisper_models_loaded` poll into the live per-model
 * download map.
 */
export function mergeFasterWhisperDownloads(previousDownloadsById, previousDownloadingModelId, models) {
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
 * Merge a `rag_models_loaded` poll into the live RAG model list.
 */
export function mergeRagModels(previousModels, models) {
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
export function syncFasterWhisperModelDownloads(models, modelDownloadsById) {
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

export function restoreLinkedDownloadStatus(video) {
  return {
    ...video,
    status: video.isLinked || video.status === "downloading" ? "linked" : video.status,
  };
}

export function setModelDownloadForId(downloadsById, modelId, download) {
  if (!modelId) {
    return { ...(downloadsById ?? {}) };
  }
  return {
    ...(downloadsById ?? {}),
    [modelId]: download,
  };
}

export function removeModelDownloadForId(downloadsById, modelId) {
  const nextDownloads = { ...(downloadsById ?? {}) };
  delete nextDownloads[modelId];
  return nextDownloads;
}

export function resolveSeriesQueueStatus(snapshotStatus, currentStatus) {
  if (snapshotStatus === "cancelling") {
    return "cancelling";
  }
  if (snapshotStatus === "completed" || snapshotStatus === "failed" || snapshotStatus === "cancelled") {
    return snapshotStatus;
  }
  return currentStatus;
}

export function parseSeriesCompletedCount(detail) {
  if (typeof detail !== "string") {
    return null;
  }
  const match = detail.match(/已完成\s+(\d+)\s*\/\s*\d+/);
  return match ? Number.parseInt(match[1], 10) : null;
}

export function matchesCurrentGenerationSelection(state, action) {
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

export function isTerminalGenerationStatus(status) {
  return status === "completed" || status === "failed" || status === "cancelled";
}

export function matchesSeriesQueueRun(queue, action) {
  if (queue?.seriesId !== action.seriesId) {
    return false;
  }
  if (queue.runId != null) {
    return action.runId === queue.runId;
  }
  return action.runId == null;
}

export function isStaleSeriesRunAction(state, action) {
  return (
    action.mode === "series" &&
    state.seriesGenerationQueue?.seriesId === action.seriesId &&
    state.seriesGenerationQueue.runId != null &&
    action.runId !== state.seriesGenerationQueue.runId
  );
}

/**
 * A provider-settings save/reload must never discard a key the user has typed
 * but not saved yet.
 */
export function mergeSettingsKeepingDrafts(currentUi, settings, preserveDrafts) {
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

export function resolveNextGenerationNotice(currentNotice, snapshot, jobId = null) {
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

export function reconcileDurableProgress(state, action) {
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
  return {
    ...action,
    progress,
    snapshot: {
      ...incoming,
      progress,
      startedAt: incoming?.startedAt ?? previous?.startedAt,
      ...(notices.length ? { notices } : {}),
    },
  };
}
