import {useWorkspaceRuntime} from "../../runtime/WorkspaceProvider";
import { useEffect, useMemo, useReducer, useRef } from "react";

import { findChapterForNode, findNodeById, hasMindmapTimeAnchor } from "./workspaceTree";
import {
  createInitialWorkspaceState,
  findSeriesById,
  findVideoById,
  getChatSessionListForScope,
  getGenerationTaskForSelection,
  isGenerationSnapshotActive,
} from "./workspaceState";
import { isBilibiliInboxSeries, isPlaygroundSeries, PLAYGROUND_SERIES_ID } from "./workspaceControllerConstants";
import { buildVideoKey } from "./workspaceControllerUtils";
import { workspaceReducer } from "./workspaceReducer";
import { createWorkspaceChatActions } from "./workspaceChatActions";

export function useWorkspaceController() {
  const {host,api,useDataEffects,createContentActions}=useWorkspaceRuntime();
  const [state, dispatch] = useReducer(workspaceReducer, {storage:host.storage, ui:host.initialUi, processingMode:host.initialProcessingMode}, createInitialWorkspaceState);
  const {getVideoPreviewUrl,loadWorkspaceLibrary}=api;
  const chatAbortControllerRef = useRef(new Map());

  useDataEffects(state, dispatch);

  const activeSeries = findSeriesById(state.library, state.selectedSeriesId)
    ?? (state.selectedContextType === "playground" && state.selectedSeriesId === PLAYGROUND_SERIES_ID
      ? { id: PLAYGROUND_SERIES_ID, title: "Playground", videos: [], kind: "playground" }
      : null);
  const selectedVideo = findVideoById(state.library, state.selectedSeriesId, state.selectedVideoId);
  const summary = state.summary;
  const mindmap = state.mindmap;
  const seriesMindmap = state.seriesMindmap;
  const seriesMindmapLoading = state.seriesMindmapLoading;
  const generatingSeriesMindmap = state.generatingSeriesMindmap;
  const mindmapGenerationProgress = state.mindmapGenerationProgress;

  const seriesMindmapAvailable = useMemo(() => {
    if (!activeSeries || isPlaygroundSeries(activeSeries)) return false;
    const videos = activeSeries.videos ?? [];
    if (videos.length === 0) return false;
    return videos.some(v => v.processed === true);
  }, [activeSeries]);

  const tools = state.tools;
  const currentGenerationTask = getGenerationTaskForSelection(state);
  const selectedNode = useMemo(
    () => (state.selectedContextType === "series"
      ? findNodeById(seriesMindmap, state.seriesSelectedNodeId)
      : findNodeById(mindmap, state.selectedNodeId)),
    [state.selectedContextType, seriesMindmap, state.seriesSelectedNodeId, mindmap, state.selectedNodeId],
  );
  const isGeneratingSelectedVideo =
    currentGenerationTask?.mode === "video" &&
    isGenerationSnapshotActive(currentGenerationTask.snapshot);
  const isGeneratingSelectedSeries =
    state.seriesGenerationQueue != null &&
    state.seriesGenerationQueue.seriesId === state.selectedSeriesId &&
    (state.seriesGenerationQueue.status === "running" || state.seriesGenerationQueue.status === "cancelling");
  const isGeneratingMindmapSelectedVideo =
    state.generatingMindmapKey != null &&
    state.generatingMindmapKey === buildVideoKey(state.selectedSeriesId, state.selectedVideoId);
  const selectedVideoIsLinked = selectedVideo?.isLinked === true || selectedVideo?.status === "linked";
  const previewUrl = host.features?.mediaPreview !== false && state.selectedSeriesId && state.selectedVideoId && !selectedVideoIsLinked
    ? getVideoPreviewUrl(state.selectedSeriesId, state.selectedVideoId)
    : null;

  const contentActions = createContentActions({
    state,
    dispatch,
    selectedVideo,
  });
  const contentActionsRef = useRef(null);
  contentActionsRef.current = contentActions;
  const currentChatScopeKeyRef = useRef(state.chatScopeKey);
  currentChatScopeKeyRef.current = state.chatScopeKey;
  useEffect(() => () => {
    // Close any durable job streams and active chat streams when the workspace unmounts.
    contentActionsRef.current?.dispose?.();
    const activeControllers = chatAbortControllerRef.current;
    if (activeControllers instanceof Map) {
      for (const activeRequest of activeControllers.values()) {
        activeRequest.dropPendingDelta?.();
        activeRequest.controller?.abort?.();
      }
      activeControllers.clear();
    } else {
      activeControllers?.controller?.abort?.();
      chatAbortControllerRef.current = null;
    }
  }, []);
  const chatActions = createWorkspaceChatActions({
    api,
    state,
    dispatch,
    contentActions,
    chatAbortControllerRef,
    currentChatScopeKeyRef,
  });
  const settingsActions={
    onToggleSettingsPanel:()=>dispatch({type:'settings_panel_toggled'}),
    onOpenSettingsPanel:initialTab=>dispatch({type:'settings_panel_opened',initialTab}),
    onCloseSettingsPanel:()=>dispatch({type:'settings_panel_closed'}),
    onOpenUsagePage:()=>dispatch({type:'usage_page_opened'}),
    onCloseUsagePage:()=>dispatch({type:'usage_page_closed'}),
    onChangeSetting:(key,value)=>dispatch({type:'workspace_setting_edited',key,value}),
  };

  function onSelectSeries(seriesId) {
    const series = findSeriesById(state.library, seriesId);
    if (seriesId === PLAYGROUND_SERIES_ID || isPlaygroundSeries(series)) {
      dispatch({ type: "playground_selected", seriesId });
      return;
    }
    // A series holding one video has nothing at series level the video does not have; open the video.
    if (series?.videos?.length === 1 && !isBilibiliInboxSeries(series)) {
      dispatch({ type: "video_selected", seriesId, videoId: series.videos[0].id });
      return;
    }
    dispatch({ type: "series_selected", seriesId });
  }

  function onEnterLibraryHome() {
    dispatch({ type: "library_home_selected" });
  }

  // `seek` (optional) opens the video at a time, e.g. a study-plan segment clicked from the series scope.
  function onSelectVideo(seriesId, videoId, seek = null) {
    dispatch({ type: "video_selected", seriesId, videoId, seek });
  }

  function onSelectSeriesContext() {
    if (isPlaygroundSeries(activeSeries)) {
      dispatch({ type: "playground_selected", seriesId: activeSeries.id });
      return;
    }
    dispatch({ type: "series_context_selected" });
  }

  function onFocusNode(node) {
    const anchored = state.selectedContextType === "video" && hasMindmapTimeAnchor(node);
    const chapterId = anchored
      ? findChapterForNode(state.summary?.chapters ?? [], node)?.id ?? null
      : null;
    dispatch({
      type: "node_selected",
      nodeId: node.id,
      chapterId,
    });

    // 复用 citation 的定位通道：让已经打开的「AI 概括」卡片滚动到对应章节与转写段落。
    // 仅在视频作用域且节点具备有效时间锚点时下发（排除系列导图及 0,0 无锚点节点；保留 0..end 第一章与 start===end 钳位点）。
    if (anchored) {
      dispatch({
        type: "citation_focus_requested",
        focus: {
          seconds: node.start_seconds,
          endSeconds: node.end_seconds,
          chapterId,
          requestId: `${Date.now()}-${node.id}`,
        },
      });

      onSeekToTime({
        seconds: node.start_seconds,
        endSeconds: node.end_seconds,
        chapterTitle: node.title,
      });
    }
  }

  function onConsumeToolFocusRequest(requestId = null) {
    dispatch({ type: "tool_focus_consumed", requestId });
  }

  function onClearError() {
    dispatch({ type: "error_cleared" });
  }

  function onRetryLoadSummary() {
    dispatch({ type: "summary_reload_requested" });
  }

  function onRetryLoadMindmap() {
    dispatch({ type: "mindmap_reload_requested" });
  }

  function onRetryLoadSeriesMindmap() {
    dispatch({ type: "series_mindmap_reload_requested" });
  }

  function onRetryLoadKnowledgeCards() {
    dispatch({ type: "knowledge_cards_reload_requested" });
  }

  function onDismissGenerationNotice() {
    dispatch({ type: "generation_notice_dismissed" });
  }

  function onRecordGenerationNotice(snapshot, jobId = null) {
    dispatch({ type: "generation_notice_recorded", snapshot, jobId });
  }

  function onSeekToTime({ seconds, endSeconds = null, chapterTitle = "", reveal = false } = {}) {
    if (!Number.isFinite(seconds)) {
      return;
    }
    if (host.features?.mediaPreview === false) {
      onFocusOverviewAtTime(seconds);
      return;
    }
    dispatch({
      type: "player_seek_requested",
      seconds,
      endSeconds,
      chapterTitle,
      ...(reveal === true ? { reveal: true } : {}),
      requestId: `${Date.now()}-${seconds}`,
    });
  }

  function onFocusOverviewAtTime(seconds) {
    if (!Number.isFinite(seconds)) {
      return;
    }
    dispatch({
      type: "overview_focus_requested",
      seconds,
      requestId: `${Date.now()}-${seconds}`,
    });
  }

  function onToggleChatDrawer() {
    dispatch({ type: "chat_drawer_toggled" });
  }

  function onOpenChatDrawer() {
    dispatch({ type: "chat_drawer_opened" });
  }

  function onCloseChatDrawer() {
    dispatch({ type: "chat_drawer_closed" });
  }

  // A no-argument call means "reload from the host": the library can change in
  // another window (the browser extension importing a video) without this
  // controller dispatching anything. Hosts may still pass a library to adopt.
  async function onRefreshLibrary(library = null) {
    if (library) {
      dispatch({ type: "workspace_loaded", library });
      return library;
    }
    const loaded = await loadWorkspaceLibrary();
    dispatch({ type: "workspace_loaded", library: loaded });
    return loaded;
  }

  const controller = {
    state,
    dispatch,
    processingMode: state.processingMode,
    currentGenerationTask,
    seriesGenerationQueue: state.seriesGenerationQueue,
    ui: state.ui,
    fasterWhisperModels: state.fasterWhisperModels,
    fasterWhisperModelsLoading: state.fasterWhisperModelsLoading,
    ragModels: state.ragModels,
    ragModelsLoading: state.ragModelsLoading,
    downloadingRagModelKey: state.downloadingRagModelKey,
    downloadingModelId: state.downloadingModelId,
    modelDownloadsById: state.modelDownloadsById,
    modelDownloadStatus: state.modelDownloadStatus,
    modelDownloadProgress: state.modelDownloadProgress,
    modelDownloadErrorModelId: state.modelDownloadErrorModelId,
    modelDownloadError: state.modelDownloadError,
    tools,
    summary,
    summaryLoadError: state.summaryLoadError,
    mindmap,
    mindmapLoadError: state.mindmapLoadError,
    seriesMindmap,
    seriesMindmapAvailable,
    seriesMindmapLoading,
    seriesMindmapLoadError: state.seriesMindmapLoadError,
    generatingSeriesMindmap,
    mindmapGenerationProgress,
    knowledgeCards: state.knowledgeCards,
    knowledgeCardsLoadError: state.knowledgeCardsLoadError,
    knowledgeCardsGenerating: state.knowledgeCardsGenerating,
    knowledgeCardsGenerationProgress: state.knowledgeCardsGenerationProgress,
    knowledgeCardsFeedback: state.knowledgeCardsFeedback,
    notes: state.notes,
    activeSeries,
    selectedVideo,
    selectedNode,
    previewUrl,
    playerSeekRequest: state.playerSeekRequest,
    citationFocus: state.citationFocus,
    toolFocusRequest: state.toolFocusRequest,
    chatMessages: state.chatMessages,
    chatSessions: getChatSessionListForScope(state.chatSessionListsByScope, state.chatBaseScopeKey),
    activeChatSessionId: state.chatScopeKey,
    chatPending: state.chatPending,
    chatRecoveryLoading: state.chatRecoveryLoading,
    chatDrawerOpen: state.chatDrawerOpen,
    contextUsage: state.contextUsage,
    contextUsageLoading: state.contextUsageLoading,
    isGeneratingMindmapSelectedVideo,
    isGeneratingSelectedVideo,
    isGeneratingSelectedSeries,
    knowledgeCardsLoading: state.knowledgeCardsLoading,
    notesLoading: state.notesLoading,
    aiSummary: state.aiSummary,
    aiSummaryLoading: state.aiSummaryLoading,
    generatingAiSummary: state.generatingAiSummary,
    aiSummaryGenerationProgress: state.aiSummaryGenerationProgress,
    aiSummarySelectedTemplate: state.aiSummarySelectedTemplate,
    savingNote: state.savingNote,
    selectedContextType: state.selectedContextType,
    onRefreshLibrary,
    disposeContentActions: contentActions.dispose,
    onSelectSeries,
    onEnterLibraryHome,
    onSelectVideo,
    onSelectSeriesContext,
    onFocusNode,
    onConsumeToolFocusRequest,
    onSubmitChat: chatActions.onSubmitChat,
    onCancelChat: chatActions.onCancelChat,
    onStartNewChat: chatActions.onStartNewChat,
    onSelectChatSession: chatActions.onSelectChatSession,
    onOpenSeekReference: chatActions.onOpenSeekReference,
    onOpenCitationReference: chatActions.onOpenCitationReference,
    onClearChat: chatActions.onClearChat,
    onGenerateVideo: contentActions.onGenerateVideo,
    onChangeProcessingMode: contentActions.onChangeProcessingMode,
    onProcessLinkedVideo: contentActions.onProcessLinkedVideo,
    onUploadSrt: contentActions.onUploadSrt,
    onRestoreAutomaticTranscript: contentActions.onRestoreAutomaticTranscript,
    onGenerateMindmap: contentActions.onGenerateMindmap,
    onGenerateSeriesMindmap: contentActions.onGenerateSeriesMindmap,
    onRetryLoadSummary,
    onRetryLoadMindmap,
    onRetryLoadSeriesMindmap,
    onGenerateSeries: contentActions.onGenerateSeries,
    onCancelGeneration: contentActions.onCancelGeneration,
    onGenerateKnowledgeCards: contentActions.onGenerateKnowledgeCards,
    onRetryLoadKnowledgeCards,
    onClearKnowledgeCardsFeedback: contentActions.onClearKnowledgeCardsFeedback,
    onGenerateVideoStudyPlan: contentActions.onGenerateVideoStudyPlan,
    onGenerateSeriesStudyPlan: contentActions.onGenerateSeriesStudyPlan,
    onGenerateVideoCourseware: contentActions.onGenerateVideoCourseware,
    onCreateNote: contentActions.onCreateNote,
    onGenerateAiSummary: contentActions.onGenerateAiSummary,
    onSelectAiSummaryTemplate: contentActions.onSelectAiSummaryTemplate,
    onUpdateAiSummary: contentActions.onUpdateAiSummary,
    onUpdateNote: contentActions.onUpdateNote,
    onDeleteNote: contentActions.onDeleteNote,
    onLoadTranscriptMarkdown: contentActions.onLoadTranscriptMarkdown,
    onLoadSummaryMarkdown: contentActions.onLoadSummaryMarkdown,
    onUpdateSummary: contentActions.onUpdateSummary,
    onUpdateTranscript: contentActions.onUpdateTranscript,
    onToggleSettingsPanel: settingsActions.onToggleSettingsPanel,
    onOpenSettingsPanel: settingsActions.onOpenSettingsPanel,
    onCloseSettingsPanel: settingsActions.onCloseSettingsPanel,
    onOpenUsagePage: settingsActions.onOpenUsagePage,
    onCloseUsagePage: settingsActions.onCloseUsagePage,










    onChangeSetting: settingsActions.onChangeSetting,













    onClearError,
    onDismissGenerationNotice,
    onRecordGenerationNotice,
    onSeekToTime,
    onFocusOverviewAtTime,
    onToggleChatDrawer,
    onOpenChatDrawer,
    onCloseChatDrawer,
    onResolveLinkedSeries: contentActions.onResolveLinkedSeries,
    onResolvePlaygroundVideo: contentActions.onResolvePlaygroundVideo,
    onResolveSeriesVideo: contentActions.onResolveSeriesVideo,
    onResolveBilibiliInboxVideo: contentActions.onResolveBilibiliInboxVideo,
    onDeleteSeries: contentActions.onDeleteSeries,
    onDeleteSeriesByIds: contentActions.onDeleteSeriesByIds,
    onRenameSeries: contentActions.onRenameSeries,
    onDeleteCurrentVideo: contentActions.onDeleteCurrentVideo,
    onRenameCurrentVideo: contentActions.onRenameCurrentVideo,
    onDeleteVideos: contentActions.onDeleteVideos,
    onDownloadVideo: contentActions.onDownloadVideo,
  };
  // Host actions override defaults. Keep the defaults separate so overrides can delegate to them.
  const hostActions=host.createActions?.({state,dispatch,contentActions,coreApi:api,actions:controller})??{};
  return {...controller,...hostActions};
}
