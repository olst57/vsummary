import {
  appendChatSessionForScope,
  buildSeriesGenerationTaskKey,
  buildChatScopeKey,
  buildVideoGenerationTaskKey,
  createGenerationTaskRecord,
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
  isChatScopePending,
  isGenerationSnapshotActive,
  markVideoAsReady,
  normalizeUiSettings,
  persistChatSessionIdsByScope,
  persistProcessingMode,
  removeChatSessionForScope,
  removeScopedValue,
  resolveChatSessionsForScope,
  setChatMessagesForScope,
  setChatScopePending,
  setChatSessionIdForScope,
  setContextUsageForScope,
  setGenerationTaskForKey,
  setRecoveredChatScope,
  updateChatSessionMetaForScope,
} from "./workspaceState";
import { applyChatStreamEvent, appendChatThreadMessage } from "./workspaceChatState";
import { PLAYGROUND_SERIES_ID } from "./workspaceControllerConstants";
import { buildVideoKey, updateVideoCardInLibrary } from "./workspaceControllerUtils";
import {
  addDownloadingKey,
  buildPlayerSeekRequest,
  createRunningSnapshot,
  isActiveDownloadStatus,
  isStaleSeriesRunAction,
  isTerminalDownloadStatus,
  isTerminalGenerationStatus,
  matchesCurrentGenerationSelection,
  matchesLoadScope,
  matchesSeriesQueueRun,
  mergeDownloadProgress,
  mergeFasterWhisperDownloads,
  mergeRagModels,
  mergeSettingsKeepingDrafts,
  parseSeriesCompletedCount,
  reconcileDurableProgress,
  removeDownloadingKey,
  removeModelDownloadForId,
  resolveDownloadingKey,
  resolveNextGenerationNotice,
  resolveNextSessionTitle,
  resolveSeriesQueueStatus,
  restoreLinkedDownloadStatus,
  setModelDownloadForId,
  syncFasterWhisperModelDownloads,
} from "./workspaceReducerHelpers";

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
      const activeSeriesMindmap = state.mindmapGenerationByKey?.[`series:${action.seriesId}`] ?? null;
      const restoringSeriesMindmap = Boolean(activeSeriesMindmap && isGenerationSnapshotActive(activeSeriesMindmap.snapshot));
      return {
        ...state,
        tools: null,
        aiSummary: null,
        generatingAiSummary: false,
        aiSummaryGenerationProgress: null,
        aiSummarySelectedTemplate: null,
        selectedSeriesId: action.seriesId,
        selectedVideoId: null,
        selectedContextType: "series",
        summary: null,
        summaryLoadError: "",
        mindmap: null,
        mindmapLoadError: "",
        seriesMindmapLoadError: "",
        knowledgeCards: null,
        knowledgeCardsLoading: false,
        knowledgeCardsLoadError: "",
        knowledgeCardsGenerating: false,
        knowledgeCardsGenerationProgress: null,
        knowledgeCardsFeedback: null,
        notes: null,
        selectedChapterId: null,
        selectedNodeId: null,
        playerSeekRequest: null,
        // A transcript jump belongs to the scope it was requested in, not the next one opened.
        citationFocus: null,
        toolFocusRequest: null,
        generationProgress: null,
        generationSnapshot: null,
        generatingSeriesId: null,
        generationMode: null,
        generatingSeriesMindmap: restoringSeriesMindmap,
        mindmapGenerationProgress: restoringSeriesMindmap ? activeSeriesMindmap.snapshot : null,
        generatingMindmapKey: null,
        savingNote: false,
        chatBaseScopeKey,
        chatScopeKey,
        chatSessionIdsByScope: chatSessionScope.chatSessionIdsByScope,
        chatSessionListsByScope: chatSessionScope.chatSessionListsByScope,
        chatMessages: getChatMessagesForScope(state.chatThreads, chatScopeKey),
        chatPending: isChatScopePending(state.chatPendingByScope, chatScopeKey),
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
        aiSummaryGenerationProgress: null,
        aiSummarySelectedTemplate: null,
        summary: null,
        summaryLoadError: "",
        mindmap: null,
        mindmapLoadError: "",
        seriesMindmapLoadError: "",
        knowledgeCards: null,
        knowledgeCardsLoading: false,
        knowledgeCardsLoadError: "",
        knowledgeCardsGenerating: false,
        knowledgeCardsGenerationProgress: null,
        knowledgeCardsFeedback: null,
        notes: null,
        selectedChapterId: null,
        selectedNodeId: null,
        playerSeekRequest: null,
        // A transcript jump belongs to the scope it was requested in, not the next one opened.
        citationFocus: null,
        toolFocusRequest: null,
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
      const targetVideoKey = buildVideoKey(action.seriesId, action.videoId);
      const activeVideoMindmap = targetVideoKey ? state.mindmapGenerationByKey?.[`video:${targetVideoKey}`] ?? null : null;
      const restoringVideoMindmap = Boolean(activeVideoMindmap && isGenerationSnapshotActive(activeVideoMindmap.snapshot));
      const activeVideoKnowledgeCards = targetVideoKey ? state.knowledgeCardsGenerationByKey?.[`video:${targetVideoKey}`] ?? null : null;
      const restoringVideoKnowledgeCards = Boolean(activeVideoKnowledgeCards && isGenerationSnapshotActive(activeVideoKnowledgeCards.snapshot));
      return {
        ...state,
        selectedSeriesId: action.seriesId,
        selectedVideoId: action.videoId,
        selectedContextType: "video",
        tools: null,
        aiSummary: null,
        generatingAiSummary: false,
        aiSummaryGenerationProgress: null,
        aiSummarySelectedTemplate: null,
        summary: null,
        summaryLoadError: "",
        mindmap: null,
        mindmapLoadError: "",
        seriesMindmapLoadError: "",
        knowledgeCards: null,
        knowledgeCardsLoading: false,
        knowledgeCardsLoadError: "",
        knowledgeCardsGenerating: restoringVideoKnowledgeCards,
        knowledgeCardsGenerationProgress: restoringVideoKnowledgeCards ? activeVideoKnowledgeCards.snapshot : null,
        knowledgeCardsFeedback: null,
        notes: null,
        selectedChapterId: action.seek?.chapterId ?? action.seek?.chapter_id ?? action.chapterId ?? null,
        selectedNodeId: null,
        playerSeekRequest: buildPlayerSeekRequest(action.seek, action.videoId),
        // A transcript jump belongs to the scope it was requested in, not the next one opened.
        citationFocus: null,
        toolFocusRequest: null,
        generationProgress: null,
        generationSnapshot: null,
        generatingSeriesId: null,
        generationMode: null,
        generatingSeriesMindmap: false,
        mindmapGenerationProgress: restoringVideoMindmap ? activeVideoMindmap.snapshot : null,
        generatingMindmapKey: restoringVideoMindmap ? targetVideoKey : null,
        savingNote: false,
        downloadingVideoKey: null,
        videoDownloadProgress: null,
        chatBaseScopeKey,
        chatScopeKey,
        chatSessionIdsByScope: chatSessionScope.chatSessionIdsByScope,
        chatSessionListsByScope: chatSessionScope.chatSessionListsByScope,
        chatMessages: getChatMessagesForScope(state.chatThreads, chatScopeKey),
        chatPending: isChatScopePending(state.chatPendingByScope, chatScopeKey),
        contextUsage: getContextUsageForScope(state.contextUsageByScope, chatScopeKey),
        contextUsageLoading: false,
      };
    }
    case "citation_focus_requested":
      return {
        ...state,
        citationFocus: action.focus,
      };
    case "tool_focus_requested":
      return {
        ...state,
        toolFocusRequest: action.toolId
          ? { toolId: action.toolId, requestId: action.requestId ?? `${Date.now()}-${action.toolId}` }
          : null,
      };
    case "tool_focus_consumed":
      if (action.requestId != null && state.toolFocusRequest?.requestId !== action.requestId) {
        return state;
      }
      if (state.toolFocusRequest == null) {
        return state;
      }
      return {
        ...state,
        toolFocusRequest: null,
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
      const activeSeriesMindmap = state.selectedSeriesId
        ? state.mindmapGenerationByKey?.[`series:${state.selectedSeriesId}`] ?? null
        : null;
      const restoringSeriesMindmap = Boolean(activeSeriesMindmap && isGenerationSnapshotActive(activeSeriesMindmap.snapshot));
      return {
        ...state,
        selectedContextType: "series",
        selectedVideoId: null,
        tools: null,
        aiSummary: null,
        generatingAiSummary: false,
        aiSummaryGenerationProgress: null,
        aiSummarySelectedTemplate: null,
        summary: null,
        summaryLoadError: "",
        mindmap: null,
        mindmapLoadError: "",
        seriesMindmapLoadError: "",
        knowledgeCards: null,
        knowledgeCardsLoading: false,
        knowledgeCardsLoadError: "",
        knowledgeCardsGenerating: false,
        knowledgeCardsGenerationProgress: null,
        knowledgeCardsFeedback: null,
        notes: null,
        selectedChapterId: null,
        selectedNodeId: null,
        playerSeekRequest: null,
        // A transcript jump belongs to the scope it was requested in, not the next one opened.
        citationFocus: null,
        toolFocusRequest: null,
        generationProgress: null,
        generationSnapshot: null,
        generatingSeriesMindmap: restoringSeriesMindmap,
        mindmapGenerationProgress: restoringSeriesMindmap ? activeSeriesMindmap.snapshot : null,
        generatingMindmapKey: null,
        savingNote: false,
        downloadingVideoKey: null,
        videoDownloadProgress: null,
        chatBaseScopeKey,
        chatScopeKey,
        chatSessionIdsByScope: chatSessionScope.chatSessionIdsByScope,
        chatSessionListsByScope: chatSessionScope.chatSessionListsByScope,
        chatMessages: getChatMessagesForScope(state.chatThreads, chatScopeKey),
        chatPending: isChatScopePending(state.chatPendingByScope, chatScopeKey),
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
      const refreshedCardsScopeKey = action.seriesId && action.videoId
        ? `video:${buildVideoKey(action.seriesId, action.videoId)}`
        : null;
      const nextCardsByKey =
        refreshedCardsScopeKey &&
        action.knowledgeCards !== undefined &&
        Object.prototype.hasOwnProperty.call(state.knowledgeCardsGenerationByKey ?? {}, refreshedCardsScopeKey)
          ? removeScopedValue(state.knowledgeCardsGenerationByKey, refreshedCardsScopeKey)
          : (state.knowledgeCardsGenerationByKey ?? {});
      return {
        ...state,
        library: action.library,
        tools: isCurrentVideo ? action.tools : state.tools,
        toolsLoading: isCurrentVideo ? false : state.toolsLoading,
        summary: isCurrentVideo && action.summary !== undefined ? action.summary : state.summary,
        summaryLoading: isCurrentVideo ? false : state.summaryLoading,
        summaryLoadError: isCurrentVideo && action.summary !== undefined
          ? (action.summary === null && action.tools?.overview?.generated ? (action.summaryError || "逐字稿与概括加载失败") : "")
          : state.summaryLoadError,
        aiSummary: isCurrentVideo && action.aiSummary !== undefined ? action.aiSummary : state.aiSummary,
        aiSummaryLoading: isCurrentVideo ? false : state.aiSummaryLoading,
        generatingAiSummary: isCurrentVideo ? false : state.generatingAiSummary,
        aiSummaryGenerationProgress: isCurrentVideo ? null : state.aiSummaryGenerationProgress,
        aiSummarySelectedTemplate: isCurrentVideo ? null : state.aiSummarySelectedTemplate,
        mindmap: isCurrentVideo && action.mindmap !== undefined ? action.mindmap : state.mindmap,
        mindmapLoading: isCurrentVideo && action.mindmap !== undefined ? false : state.mindmapLoading,
        mindmapLoadError: isCurrentVideo && action.mindmap !== undefined
          ? (action.mindmap === null && action.tools?.mindmap?.generated ? (action.mindmapError || "思维导图加载失败") : "")
          : state.mindmapLoadError,
        selectedNodeId: isCurrentVideo && action.mindmap !== undefined
          ? (action.mindmap?.children?.[0]?.id ?? action.mindmap?.id ?? null)
          : state.selectedNodeId,
        knowledgeCards: isCurrentVideo && action.knowledgeCards !== undefined ? action.knowledgeCards : state.knowledgeCards,
        knowledgeCardsLoading: isCurrentVideo && action.knowledgeCards !== undefined ? false : state.knowledgeCardsLoading,
        knowledgeCardsLoadError: isCurrentVideo && action.knowledgeCards !== undefined
          ? (action.knowledgeCards === null && action.tools?.knowledgeCards?.generated ? (action.knowledgeCardsError || "知识卡片加载失败") : "")
          : state.knowledgeCardsLoadError,
        knowledgeCardsGenerating: isCurrentVideo && action.knowledgeCards !== undefined ? false : state.knowledgeCardsGenerating,
        knowledgeCardsGenerationProgress: isCurrentVideo && action.knowledgeCards !== undefined ? null : state.knowledgeCardsGenerationProgress,
        knowledgeCardsFeedback: isCurrentVideo && action.knowledgeCards !== undefined ? null : state.knowledgeCardsFeedback,
        knowledgeCardsGenerationByKey: nextCardsByKey,
      };
    }
    case "video_derived_artifacts_invalidated": {
      if (!matchesLoadScope(state, action)) {
        return state;
      }
      const nextTools = state.tools == null
        ? state.tools
        : {
          ...state.tools,
          ...(state.tools.knowledgeCards
            ? {
              knowledgeCards: {
                ...state.tools.knowledgeCards,
                generated: false,
                status: state.tools.knowledgeCards.available ? "available" : "blocked",
              },
            }
            : {}),
          ...(state.tools.mindmap
            ? {
              mindmap: {
                ...state.tools.mindmap,
                generated: false,
                status: state.tools.mindmap.available ? "available" : "blocked",
              },
            }
            : {}),
          ...(state.tools.studyPlan
            ? {
              studyPlan: {
                ...state.tools.studyPlan,
                generated: false,
                status: state.tools.studyPlan.available ? "available" : "blocked",
              },
            }
            : {}),
        };
      return {
        ...state,
        tools: nextTools,
        knowledgeCards: null,
        knowledgeCardsLoading: false,
        knowledgeCardsLoadError: "",
        knowledgeCardsFeedback: null,
        mindmap: null,
        mindmapLoading: false,
        mindmapLoadError: "",
        selectedNodeId: null,
      };
    }
    case "summary_loading_started":
      return {
        ...state,
        summaryLoading: true,
        summaryLoadError: "",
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
    case "summary_load_failed":
      if (!matchesLoadScope(state, action)) {
        return state;
      }
      return {
        ...state,
        summaryLoading: false,
        summaryLoadError: action.message || "逐字稿与概括加载失败",
        error: action.message || "逐字稿与概括加载失败",
      };
    case "summary_reload_requested":
      return {
        ...state,
        summaryLoadError: "",
        summaryReloadNonce: (state.summaryReloadNonce ?? 0) + 1,
      };
    case "summary_cleared":
      return {
        ...state,
        summary: null,
        summaryLoading: false,
        summaryLoadError: "",
        selectedChapterId: null,
      };
    case "mindmap_loading_started":
      return {
        ...state,
        mindmapLoading: true,
        mindmapLoadError: "",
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
    case "mindmap_load_failed":
      if (!matchesLoadScope(state, action)) {
        return state;
      }
      return {
        ...state,
        mindmapLoading: false,
        mindmapLoadError: action.message || "思维导图加载失败",
        error: action.message || "思维导图加载失败",
      };
    case "mindmap_reload_requested":
      return {
        ...state,
        mindmapLoadError: "",
        mindmapReloadNonce: (state.mindmapReloadNonce ?? 0) + 1,
      };
    case "mindmap_cleared":
      return {
        ...state,
        mindmap: null,
        mindmapLoading: false,
        mindmapLoadError: "",
        selectedNodeId: null,
      };
    case "knowledge_cards_loading_started":
      return {
        ...state,
        knowledgeCardsLoading: true,
        knowledgeCardsLoadError: "",
        error: "",
      };
    case "knowledge_cards_generation_started": {
      const initialSnapshot = {
        ...createRunningSnapshot("正在准备生成知识卡片"),
        startedAt: action.startedAt,
      };
      const seriesId = action.seriesId ?? state.selectedSeriesId;
      const videoId = action.videoId ?? state.selectedVideoId;
      const scopeKey = seriesId && videoId ? `video:${buildVideoKey(seriesId, videoId)}` : null;
      const nextByKey = scopeKey
        ? { ...(state.knowledgeCardsGenerationByKey ?? {}), [scopeKey]: { jobId: action.jobId ?? null, snapshot: initialSnapshot } }
        : (state.knowledgeCardsGenerationByKey ?? {});
      return {
        ...state,
        knowledgeCardsLoading: true,
        knowledgeCardsLoadError: "",
        knowledgeCardsGenerating: true,
        knowledgeCardsGenerationByKey: nextByKey,
        knowledgeCardsGenerationProgress: initialSnapshot,
        knowledgeCardsFeedback: null,
        error: "",
      };
    }
    case "knowledge_cards_generation_progress_updated": {
      const scopeKey = action.seriesId && action.videoId ? `video:${buildVideoKey(action.seriesId, action.videoId)}` : null;
      const hasTracked = Boolean(scopeKey && Object.prototype.hasOwnProperty.call(state.knowledgeCardsGenerationByKey ?? {}, scopeKey));
      const prevEntry = hasTracked ? state.knowledgeCardsGenerationByKey[scopeKey] : null;
      const mergedSnapshot = {
        ...action.snapshot,
        startedAt: action.snapshot.startedAt ?? prevEntry?.snapshot?.startedAt ?? state.knowledgeCardsGenerationProgress?.startedAt,
      };
      const active = isGenerationSnapshotActive(mergedSnapshot);
      if (!matchesLoadScope(state, action)) {
        if (!hasTracked) {
          return state;
        }
        const nextByKey = active
          ? { ...(state.knowledgeCardsGenerationByKey ?? {}), [scopeKey]: { jobId: action.jobId ?? prevEntry?.jobId ?? null, snapshot: mergedSnapshot } }
          : removeScopedValue(state.knowledgeCardsGenerationByKey, scopeKey);
        return {
          ...state,
          knowledgeCardsGenerationByKey: nextByKey,
        };
      }
      const nextByKey = scopeKey
        ? (active
          ? { ...(state.knowledgeCardsGenerationByKey ?? {}), [scopeKey]: { jobId: action.jobId ?? prevEntry?.jobId ?? null, snapshot: mergedSnapshot } }
          : (hasTracked ? removeScopedValue(state.knowledgeCardsGenerationByKey, scopeKey) : (state.knowledgeCardsGenerationByKey ?? {})))
        : (state.knowledgeCardsGenerationByKey ?? {});
      return {
        ...state,
        knowledgeCardsGenerationByKey: nextByKey,
        knowledgeCardsGenerating: active,
        knowledgeCardsLoadError: "",
        generationNotice: resolveNextGenerationNotice(state.generationNotice, action.snapshot, action.jobId),
        knowledgeCardsGenerationProgress: mergedSnapshot,
      };
    }
    case "knowledge_cards_generation_progress_cleared": {
      const scopeKey = action.seriesId && action.videoId ? `video:${buildVideoKey(action.seriesId, action.videoId)}` : null;
      const hasTracked = Boolean(scopeKey && Object.prototype.hasOwnProperty.call(state.knowledgeCardsGenerationByKey ?? {}, scopeKey));
      if (!matchesLoadScope(state, action)) {
        if (!hasTracked) {
          return state;
        }
        return {
          ...state,
          knowledgeCardsGenerationByKey: removeScopedValue(state.knowledgeCardsGenerationByKey, scopeKey),
        };
      }
      const nextByKey = hasTracked
        ? removeScopedValue(state.knowledgeCardsGenerationByKey, scopeKey)
        : (state.knowledgeCardsGenerationByKey ?? {});
      return {
        ...state,
        knowledgeCardsGenerationByKey: nextByKey,
        knowledgeCardsLoading: false,
        knowledgeCardsGenerating: false,
        knowledgeCardsGenerationProgress: null,
      };
    }
    case "knowledge_cards_loaded": {
      const scopeKey = action.seriesId && action.videoId ? `video:${buildVideoKey(action.seriesId, action.videoId)}` : null;
      const hasTracked = Boolean(scopeKey && Object.prototype.hasOwnProperty.call(state.knowledgeCardsGenerationByKey ?? {}, scopeKey));
      if (!matchesLoadScope(state, action)) {
        if (!hasTracked) {
          return state;
        }
        return {
          ...state,
          knowledgeCardsGenerationByKey: removeScopedValue(state.knowledgeCardsGenerationByKey, scopeKey),
        };
      }
      const nextByKey = hasTracked
        ? removeScopedValue(state.knowledgeCardsGenerationByKey, scopeKey)
        : (state.knowledgeCardsGenerationByKey ?? {});
      const hasCards = Array.isArray(action.cards?.cards) && action.cards.cards.length > 0;
      return {
        ...state,
        knowledgeCards: action.cards,
        knowledgeCardsLoading: false,
        knowledgeCardsLoadError: "",
        knowledgeCardsGenerating: false,
        knowledgeCardsGenerationByKey: nextByKey,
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
              available: hasCards ? true : Boolean(state.tools.knowledgeCards?.available),
              generated: hasCards,
              status: hasCards ? "ready" : (state.tools.knowledgeCards?.available ? "available" : "blocked"),
            },
          },
      };
    }
    case "knowledge_cards_load_failed":
      if (!matchesLoadScope(state, action)) {
        return state;
      }
      return {
        ...state,
        knowledgeCardsLoading: false,
        knowledgeCardsLoadError: action.message || "知识卡片加载失败",
        error: action.message || "知识卡片加载失败",
      };
    case "knowledge_cards_reload_requested":
      return {
        ...state,
        knowledgeCardsLoadError: "",
        knowledgeCardsReloadNonce: (state.knowledgeCardsReloadNonce ?? 0) + 1,
      };
    case "knowledge_cards_cleared": {
      const currentVideoKey =
        state.selectedContextType === "video" && state.selectedSeriesId && state.selectedVideoId
          ? `video:${buildVideoKey(state.selectedSeriesId, state.selectedVideoId)}`
          : null;
      const activeEntry = currentVideoKey ? state.knowledgeCardsGenerationByKey?.[currentVideoKey] ?? null : null;
      const keepGenerating = !action.resetGenerating && Boolean(activeEntry && isGenerationSnapshotActive(activeEntry.snapshot));
      return {
        ...state,
        knowledgeCards: null,
        knowledgeCardsLoading: false,
        knowledgeCardsLoadError: "",
        knowledgeCardsGenerating: keepGenerating,
        knowledgeCardsGenerationProgress: keepGenerating ? activeEntry.snapshot : null,
        knowledgeCardsFeedback: null,
      };
    }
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
    case "ai_summary_loaded": {
      if (!matchesLoadScope(state, action)) {
        return state;
      }
      if (action.source === "edit") {
        return {
          ...state,
          aiSummary: action.summary,
          aiSummaryLoading: false,
          error: "",
        };
      }
      const isGenerationComplete = action.source === "generation";
      const stillGenerating = !isGenerationComplete
        && (state.generatingAiSummary || state.tools?.aiSummary?.status === "running");
      const nextTools = isGenerationComplete && state.tools?.aiSummary?.status === "running"
        ? {
            ...state.tools,
            aiSummary: {
              ...state.tools.aiSummary,
              available: true,
              generated: true,
              status: "ready",
            },
          }
        : state.tools;
      return {
        ...state,
        aiSummary: action.summary,
        aiSummaryLoading: false,
        tools: nextTools,
        generatingAiSummary: stillGenerating ? state.generatingAiSummary : false,
        aiSummaryGenerationProgress: stillGenerating ? state.aiSummaryGenerationProgress : null,
        aiSummarySelectedTemplate: stillGenerating ? state.aiSummarySelectedTemplate : null,
        error: "",
      };
    }
    case "ai_summary_cleared":
      return {
        ...state,
        aiSummary: null,
        aiSummaryLoading: false,
        generatingAiSummary: action.resetGenerating ? false : state.generatingAiSummary,
        aiSummaryGenerationProgress: action.resetGenerating ? null : state.aiSummaryGenerationProgress,
        aiSummarySelectedTemplate: action.resetGenerating ? null : state.aiSummarySelectedTemplate,
      };
    case "ai_summary_generation_started":
      return {
        ...state,
        generatingAiSummary: true,
        aiSummaryGenerationProgress: {
          stage: "queued",
          progress: 0,
          detail: state.aiSummary ? "任务已进入队列，正在准备重新生成…" : "任务已进入队列，正在准备生成…",
          template: typeof action.template === "string" && action.template.trim() ? action.template.trim() : null,
        },
        error: "",
      };
    case "ai_summary_generation_progress_updated":
      if (!matchesLoadScope(state, action)) {
        return state;
      }
      return {
        ...state,
        generatingAiSummary: true,
        aiSummaryGenerationProgress: {
          stage: action.snapshot?.stage ?? state.aiSummaryGenerationProgress?.stage ?? null,
          progress: typeof action.snapshot?.progress === "number"
            ? action.snapshot.progress
            : (state.aiSummaryGenerationProgress?.progress ?? null),
          detail: action.snapshot?.detail ?? state.aiSummaryGenerationProgress?.detail ?? null,
          template: typeof action.template === "string" && action.template.trim()
            ? action.template.trim()
            : (state.aiSummaryGenerationProgress?.template ?? null),
        },
      };
    case "ai_summary_generation_failed": {
      if (!matchesLoadScope(state, action)) {
        return state;
      }
      const nextTools = state.tools?.aiSummary?.status === "running"
        ? {
            ...state.tools,
            aiSummary: {
              ...state.tools.aiSummary,
              status: state.tools.aiSummary.generated ? "ready" : "available",
            },
          }
        : state.tools;
      return {
        ...state,
        tools: nextTools,
        aiSummaryLoading: false,
        generatingAiSummary: false,
        aiSummaryGenerationProgress: null,
        error: action.message,
      };
    }
    case "ai_summary_update_failed":
      if (!matchesLoadScope(state, action)) {
        return state;
      }
      return {
        ...state,
        aiSummaryLoading: false,
        error: action.message,
      };
    case "ai_summary_template_selected":
      return {
        ...state,
        aiSummarySelectedTemplate: typeof action.template === "string" && action.template.trim()
          ? action.template.trim()
          : null,
      };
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
      if (state.selectedContextType === "series") {
        return {
          ...state,
          seriesSelectedNodeId: action.nodeId,
        };
      }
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
        const actionVideoKey = action.mode === "video" ? buildVideoKey(action.seriesId, action.videoId) : null;
        const matchesGeneratingVideo =
          action.mode === "video" &&
          state.generatingVideoKey != null &&
          ((actionVideoKey != null && state.generatingVideoKey === actionVideoKey) ||
            (action.taskKey != null && state.generatingVideoKey === action.taskKey));
        const matchesGeneratingSeries =
          action.mode === "series" &&
          action.seriesId != null &&
          state.generatingSeriesId === action.seriesId;
        const nextState = {
          ...state,
          generatingVideoKey:
            isTerminal && matchesGeneratingVideo
              ? null
              : state.generatingVideoKey,
          generatingSeriesId:
            isTerminal && matchesGeneratingSeries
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
              contentRefreshed: Boolean(action.contentRefreshed),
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
        const actionVideoKey = action.mode === "video" ? buildVideoKey(action.seriesId, action.videoId) : null;
        const matchesGeneratingVideo =
          action.mode === "video" &&
          state.generatingVideoKey != null &&
          ((actionVideoKey != null && state.generatingVideoKey === actionVideoKey) ||
            (action.taskKey != null && state.generatingVideoKey === action.taskKey));
        const matchesGeneratingSeries =
          action.mode === "series" &&
          action.seriesId != null &&
          state.generatingSeriesId === action.seriesId;
        return {
          ...state,
          generatingVideoKey:
            isTerminal && matchesGeneratingVideo
              ? null
              : state.generatingVideoKey,
          generatingSeriesId:
            isTerminal && matchesGeneratingSeries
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
              contentRefreshed: Boolean(action.contentRefreshed),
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
    case "mindmap_generation_started": {
      const initialSnapshot = { ...createRunningSnapshot("正在准备生成思维导图"), startedAt: action.startedAt };
      const nextByKey = action.videoKey
        ? { ...(state.mindmapGenerationByKey ?? {}), [`video:${action.videoKey}`]: { jobId: action.jobId ?? null, snapshot: initialSnapshot } }
        : (state.mindmapGenerationByKey ?? {});
      return {
        ...state,
        generatingMindmapKey: action.videoKey,
        mindmapLoadError: "",
        mindmapGenerationByKey: nextByKey,
        mindmapGenerationProgress: initialSnapshot,
        error: "",
      };
    }
    case "mindmap_generation_succeeded": {
      const scopeKey = action.seriesId && action.videoId ? `video:${buildVideoKey(action.seriesId, action.videoId)}` : null;
      const hasTracked = Boolean(scopeKey && Object.prototype.hasOwnProperty.call(state.mindmapGenerationByKey ?? {}, scopeKey));
      if (!matchesLoadScope(state, action)) {
        if (!hasTracked) {
          return state;
        }
        return {
          ...state,
          mindmapGenerationByKey: removeScopedValue(state.mindmapGenerationByKey, scopeKey),
        };
      }
      const nextByKey = hasTracked
        ? removeScopedValue(state.mindmapGenerationByKey, scopeKey)
        : (state.mindmapGenerationByKey ?? {});
      return createMindmapLoadedState(action.mindmap, {
        ...state,
        mindmapGenerationByKey: nextByKey,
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
    }
    case "chat_pending_cleared": {
      const scopeKey = action.chatScopeKey;
      if (scopeKey == null) {
        return {
          ...state,
          chatPending: false,
        };
      }
      const nextChatPendingByScope = setChatScopePending(state.chatPendingByScope, scopeKey, false);
      return {
        ...state,
        chatPendingByScope: nextChatPendingByScope,
        chatPending: state.chatScopeKey === scopeKey ? false : state.chatPending,
      };
    }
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
        chatPending: isChatScopePending(state.chatPendingByScope, action.sessionId),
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
      const nextChatPendingByScope = removeScopedValue(state.chatPendingByScope, action.sessionId);
      const nextChatRecoveryByScope = removeScopedValue(state.chatRecoveryByScope, action.sessionId);
      const nextContextUsageByScope = removeScopedValue(state.contextUsageByScope, action.sessionId);
      const resolvedSessions = resolveChatSessionsForScope(
        state.chatSessionIdsByScope,
        nextSessionListsByScope,
        action.chatBaseScopeKey,
      );
      persistChatSessionIdsByScope(resolvedSessions.chatSessionIdsByScope, resolvedSessions.chatSessionListsByScope, state.preferenceStorage);
      if (state.chatBaseScopeKey !== action.chatBaseScopeKey) {
        return {
          ...state,
          chatPendingByScope: nextChatPendingByScope,
          chatSessionIdsByScope: resolvedSessions.chatSessionIdsByScope,
          chatSessionListsByScope: resolvedSessions.chatSessionListsByScope,
          chatThreads: nextChatThreads,
          chatRecoveryByScope: nextChatRecoveryByScope,
          contextUsageByScope: nextContextUsageByScope,
        };
      }
      return {
        ...state,
        chatPendingByScope: nextChatPendingByScope,
        chatPending: isChatScopePending(nextChatPendingByScope, resolvedSessions.activeSessionId),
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
      return { ...state, seriesMindmapLoading: true, seriesMindmapLoadError: "", error: "" };

    case "series_mindmap_loaded":
      if (!matchesLoadScope(state, action)) {
        return state;
      }
      return {
        ...state,
        seriesMindmap: action.mindmap,
        seriesMindmapLoading: false,
        seriesMindmapLoadError: "",
        seriesSelectedNodeId: action.mindmap?.children?.[0]?.id ?? action.mindmap?.id ?? null,
      };

    case "series_mindmap_load_failed":
      if (!matchesLoadScope(state, action)) {
        return state;
      }
      return {
        ...state,
        seriesMindmapLoading: false,
        seriesMindmapLoadError: action.message || "加载系列导图失败",
        error: action.message || "加载系列导图失败",
      };

    case "series_mindmap_reload_requested":
      return {
        ...state,
        seriesMindmapLoadError: "",
        seriesMindmapReloadNonce: (state.seriesMindmapReloadNonce ?? 0) + 1,
      };

    case "series_mindmap_cleared":
      return {
        ...state,
        seriesMindmap: null,
        seriesMindmapLoading: false,
        seriesMindmapLoadError: "",
        generatingSeriesMindmap: false,
        seriesSelectedNodeId: null,
      };

    case "series_mindmap_generation_started": {
      const initialSnapshot = { ...createRunningSnapshot("正在准备生成系列思维导图"), startedAt: action.startedAt };
      const seriesId = action.seriesId ?? state.selectedSeriesId;
      const nextByKey = seriesId
        ? { ...(state.mindmapGenerationByKey ?? {}), [`series:${seriesId}`]: { jobId: action.jobId ?? null, snapshot: initialSnapshot } }
        : (state.mindmapGenerationByKey ?? {});
      return {
        ...state,
        generatingSeriesMindmap: true,
        seriesMindmapLoadError: "",
        mindmapGenerationByKey: nextByKey,
        mindmapGenerationProgress: initialSnapshot,
        error: "",
      };
    }

    case "series_mindmap_generation_succeeded": {
      const scopeKey = action.seriesId ? `series:${action.seriesId}` : null;
      const hasTracked = Boolean(scopeKey && Object.prototype.hasOwnProperty.call(state.mindmapGenerationByKey ?? {}, scopeKey));
      if (!matchesLoadScope(state, action)) {
        if (!hasTracked) {
          return state;
        }
        return {
          ...state,
          mindmapGenerationByKey: removeScopedValue(state.mindmapGenerationByKey, scopeKey),
        };
      }
      const nextByKey = hasTracked
        ? removeScopedValue(state.mindmapGenerationByKey, scopeKey)
        : (state.mindmapGenerationByKey ?? {});
      return {
        ...state,
        seriesMindmap: action.mindmap,
        seriesMindmapLoadError: "",
        generatingSeriesMindmap: false,
        mindmapGenerationByKey: nextByKey,
        seriesSelectedNodeId: action.mindmap?.children?.[0]?.id ?? action.mindmap?.id ?? null,
      };
    }
    case "mindmap_generation_progress_updated": {
      const scopeKey = action.seriesScope
        ? (action.seriesId ? `series:${action.seriesId}` : null)
        : (action.seriesId && action.videoId ? `video:${buildVideoKey(action.seriesId, action.videoId)}` : null);
      const hasTracked = Boolean(scopeKey && Object.prototype.hasOwnProperty.call(state.mindmapGenerationByKey ?? {}, scopeKey));
      const prevEntry = hasTracked ? state.mindmapGenerationByKey[scopeKey] : null;
      const mergedSnapshot = {
        ...action.snapshot,
        startedAt: action.snapshot.startedAt ?? prevEntry?.snapshot?.startedAt ?? state.mindmapGenerationProgress?.startedAt,
      };
      const active = isGenerationSnapshotActive(mergedSnapshot);
      if (!matchesLoadScope(state, action)) {
        if (!hasTracked) {
          return state;
        }
        const nextByKey = active
          ? { ...(state.mindmapGenerationByKey ?? {}), [scopeKey]: { jobId: action.jobId ?? prevEntry?.jobId ?? null, snapshot: mergedSnapshot } }
          : removeScopedValue(state.mindmapGenerationByKey, scopeKey);
        return {
          ...state,
          mindmapGenerationByKey: nextByKey,
        };
      }
      const nextByKey = scopeKey
        ? (active
          ? { ...(state.mindmapGenerationByKey ?? {}), [scopeKey]: { jobId: action.jobId ?? prevEntry?.jobId ?? null, snapshot: mergedSnapshot } }
          : (hasTracked ? removeScopedValue(state.mindmapGenerationByKey, scopeKey) : (state.mindmapGenerationByKey ?? {})))
        : (state.mindmapGenerationByKey ?? {});
      const nextGeneratingMindmapKey = !action.seriesScope
        ? (active && action.seriesId && action.videoId ? buildVideoKey(action.seriesId, action.videoId) : null)
        : state.generatingMindmapKey;
      const nextGeneratingSeriesMindmap = action.seriesScope
        ? active
        : state.generatingSeriesMindmap;
      return {
        ...state,
        mindmapGenerationByKey: nextByKey,
        generatingMindmapKey: nextGeneratingMindmapKey,
        generatingSeriesMindmap: nextGeneratingSeriesMindmap,
        generationNotice: resolveNextGenerationNotice(state.generationNotice, action.snapshot, action.jobId),
        mindmapGenerationProgress: mergedSnapshot,
      };
    }

    case "mindmap_generation_progress_cleared": {
      const scopeKey = action.seriesScope
        ? (action.seriesId ? `series:${action.seriesId}` : null)
        : (action.seriesId && action.videoId ? `video:${buildVideoKey(action.seriesId, action.videoId)}` : null);
      const hasTracked = Boolean(scopeKey && Object.prototype.hasOwnProperty.call(state.mindmapGenerationByKey ?? {}, scopeKey));
      if (!matchesLoadScope(state, action)) {
        if (!hasTracked) {
          return state;
        }
        return {
          ...state,
          mindmapGenerationByKey: removeScopedValue(state.mindmapGenerationByKey, scopeKey),
        };
      }
      const nextByKey = hasTracked
        ? removeScopedValue(state.mindmapGenerationByKey, scopeKey)
        : (state.mindmapGenerationByKey ?? {});
      return {
        ...state,
        mindmapGenerationByKey: nextByKey,
        mindmapGenerationProgress: null,
        generatingMindmapKey: action.seriesScope ? state.generatingMindmapKey : null,
        generatingSeriesMindmap: action.seriesScope ? false : state.generatingSeriesMindmap,
      };
    }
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
