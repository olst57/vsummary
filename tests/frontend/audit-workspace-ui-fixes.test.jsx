import { useReducer } from "react";
import { act, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { WorkspaceProvider } from "@workspace/runtime/WorkspaceProvider";
import { buildMarkdownOutline } from "@workspace/workspace/model/markdownOutline";
import { useWorkspaceController } from "@workspace/workspace/model/useWorkspaceController";
import { createWorkspaceDataEffects } from "@workspace/workspace/model/useWorkspaceDataEffects";
import { createWorkspaceChatActions } from "@workspace/workspace/model/workspaceChatActions";
import { createWorkspaceContentActionFactory } from "@workspace/workspace/model/workspaceContentActions";
import { workspaceReducer } from "@workspace/workspace/model/workspaceReducer";
import { createInitialWorkspaceState } from "@workspace/workspace/model/workspaceState";
import { ChatDrawer } from "@workspace/workspace/ui/ChatDrawer";
import { WorkspaceChatPanel } from "@workspace/workspace/ui/WorkspaceChatPanel";
import { WorkspaceLibraryHomePane } from "@workspace/workspace/ui/WorkspaceLibraryHomePane";
import { WorkspacePage } from "@workspace/workspace/ui/WorkspacePage";
import { buildWorkspacePageModel } from "@workspace/workspace/ui/workspacePageModel";
import { WorkspaceAiSummaryView } from "@workspace/workspace/ui/views/WorkspaceAiSummaryView";
import { WorkspaceContentEditorModal } from "@workspace/workspace/ui/views/WorkspaceContentEditorModal";
import { WorkspaceNotesView } from "@workspace/workspace/ui/views/WorkspaceNotesView";

const studioPanelsMock = vi.hoisted(() => ({ shouldThrow: false }));

vi.mock("@workspace/workspace/ui/WorkspaceStudioPanels", () => ({
  WorkspaceStudioPanels: () => {
    if (studioPanelsMock.shouldThrow) {
      throw new Error("Simulated studio panels crash");
    }
    return <div data-testid="studio-panels-ok">Studio panels ready</div>;
  },
}));

vi.mock("@workspace/workspace/ui/WorkspaceLibraryPanel", () => ({
  WorkspaceLibraryPanel: () => <div data-testid="mock-library-panel" />,
}));

vi.mock("@workspace/workspace/ui/WorkspaceFinishedToast", () => ({
  WorkspaceFinishedToast: () => null,
}));

function createHost(overrides = {}) {
  const { api: apiOverrides = {}, features: featureOverrides = {}, ...restOverrides } = overrides;
  return {
    storage: window.localStorage,
    ...restOverrides,
    api: {
      resourceUrl: (url) => url,
      checkBackendHealth: vi.fn(() => new Promise(() => {})),
      loadJobs: vi.fn().mockResolvedValue({ items: [] }),
      getVideoPreviewUrl: vi.fn(() => null),
      loadWorkspaceLibrary: vi.fn().mockResolvedValue({ workspace: { id: "ws", title: "VSummary" }, series: [] }),
      loadAgentContextUsage: vi.fn().mockResolvedValue(null),
      loadAgentMemoryStatus: vi.fn(() => new Promise(() => {})),
      loadAgentSessionRecovery: vi.fn().mockResolvedValue({ restored: false, messages: [] }),
      loadSeriesGenerationStatus: vi.fn().mockResolvedValue({ jobId: null, snapshot: { status: "idle", progress: 0 } }),
      loadSeriesMindmap: vi.fn().mockResolvedValue(null),
      loadVideoKnowledgeCards: vi.fn().mockResolvedValue(null),
      loadVideoAiSummary: vi.fn().mockResolvedValue(null),
      loadVideoGenerationStatus: vi.fn().mockResolvedValue({ jobId: null, snapshot: { status: "idle", progress: 0 } }),
      loadVideoMindmap: vi.fn().mockResolvedValue(null),
      loadVideoNotes: vi.fn().mockResolvedValue(null),
      loadVideoSummary: vi.fn().mockResolvedValue(null),
      loadVideoTools: vi.fn().mockResolvedValue(null),
      subscribeDurableJobProgress: vi.fn(() => vi.fn()),
      subscribeSeriesGenerationProgress: vi.fn(() => vi.fn()),
      dispose: vi.fn(),
      ...apiOverrides,
    },
    features: {
      mediaPreview: false,
      ...featureOverrides,
    },
  };
}

function renderWithHost(ui, hostOverrides = {}) {
  const host = createHost(hostOverrides);
  const view = render(<WorkspaceProvider host={host}>{ui}</WorkspaceProvider>);
  return { ...view, host };
}

function createSampleLibrary() {
  return {
    workspace: { id: "ws", title: "VSummary" },
    series: [
      {
        id: "series-a",
        title: "Series A",
        kind: "standard",
        videos: [
          { id: "video-1", title: "Video 1", status: "ready", processed: true, durationSeconds: 120 },
          { id: "video-2", title: "Video 2", status: "ready", processed: true, durationSeconds: 120 },
        ],
      },
      {
        id: "series-b",
        title: "Series B",
        kind: "standard",
        videos: [
          { id: "video-3", title: "Video 3", status: "ready", processed: true, durationSeconds: 90 },
        ],
      },
    ],
  };
}

function buildPageForVideo({
  videoId = "video-1",
  generationNotice = null,
} = {}) {
  const library = createSampleLibrary();
  const activeSeries = library.series[0];
  const selectedVideo = activeSeries.videos.find((v) => v.id === videoId) ?? activeSeries.videos[0];
  const state = {
    ...createInitialWorkspaceState(),
    library,
    selectedContextType: "video",
    selectedSeriesId: activeSeries.id,
    selectedVideoId: selectedVideo.id,
    generationNotice,
    loading: false,
  };
  return buildWorkspacePageModel({
    state,
    activeSeries,
    selectedVideo,
    selectedContextType: "video",
    tools: {
      overview: { generated: true, available: true, status: "ready" },
      mindmap: { generated: false, available: true, status: "available" },
      knowledgeCards: { generated: false, available: true, status: "available" },
      aiSummary: { generated: false, available: true, status: "available" },
    },
    summary: { title: selectedVideo.title, chapters: [] },
    aiSummary: null,
    mindmap: null,
    seriesMindmap: null,
    seriesMindmapAvailable: true,
    seriesMindmapLoading: false,
    seriesOverviewSummariesByVideoId: {},
    seriesOverviewLoading: false,
    generatingSeriesMindmap: false,
    mindmapGenerationProgress: null,
    knowledgeCards: null,
    knowledgeCardsGenerating: false,
    knowledgeCardsGenerationProgress: null,
    knowledgeCardsFeedback: null,
    notes: null,
    selectedNode: null,
    previewUrl: null,
    playerSeekRequest: null,
    citationFocus: null,
    chatMessages: [],
    chatSessions: [],
    activeChatSessionId: `video|${activeSeries.id}|${selectedVideo.id}`,
    chatPending: false,
    chatRecoveryLoading: false,
    chatDrawerOpen: false,
    contextUsage: null,
    contextUsageLoading: false,
    isGeneratingMindmapSelectedVideo: false,
    isGeneratingSelectedVideo: false,
    isGeneratingSelectedSeries: false,
    knowledgeCardsLoading: false,
    notesLoading: false,
    aiSummaryLoading: false,
    generatingAiSummary: false,
    savingNote: false,
    processingMode: "summary",
    currentGenerationTask: null,
    seriesGenerationQueue: null,
    ui: state.ui,
    fasterWhisperModels: [],
    fasterWhisperModelsLoading: false,
    ragModels: [],
    ragModelsLoading: false,
    downloadingRagModelKey: null,
    downloadingModelId: null,
    modelDownloadsById: {},
    modelDownloadStatus: null,
    modelDownloadProgress: null,
    modelDownloadErrorModelId: null,
    modelDownloadError: null,
    onRefreshLibrary: vi.fn(),
    onSelectSeries: vi.fn(),
    onEnterLibraryHome: vi.fn(),
    onSelectVideo: vi.fn(),
    onSelectSeriesContext: vi.fn(),
    onFocusNode: vi.fn(),
    onSubmitChat: vi.fn(),
    onCancelChat: vi.fn(),
    onStartNewChat: vi.fn(),
    onSelectChatSession: vi.fn(),
    onOpenSeekReference: vi.fn(),
    onOpenCitationReference: vi.fn(),
    onClearChat: vi.fn(),
    onGenerateVideo: vi.fn(),
    onChangeProcessingMode: vi.fn(),
    onProcessLinkedVideo: vi.fn(),
    onUploadSrt: vi.fn(),
    onRestoreAutomaticTranscript: vi.fn(),
    onGenerateMindmap: vi.fn(),
    onGenerateSeriesMindmap: vi.fn(),
    onGenerateSeries: vi.fn(),
    onCancelGeneration: vi.fn(),
    onGenerateKnowledgeCards: vi.fn(),
    onClearKnowledgeCardsFeedback: vi.fn(),
    onGenerateVideoStudyPlan: vi.fn(),
    onGenerateSeriesStudyPlan: vi.fn(),
    onGenerateVideoCourseware: vi.fn(),
    onCreateNote: vi.fn(),
    onGenerateAiSummary: vi.fn(),
    onUpdateAiSummary: vi.fn(),
    onUpdateNote: vi.fn(),
    onDeleteNote: vi.fn(),
    onLoadTranscriptMarkdown: vi.fn(),
    onLoadSummaryMarkdown: vi.fn(),
    onUpdateSummary: vi.fn(),
    onUpdateTranscript: vi.fn(),
    onToggleSettingsPanel: vi.fn(),
    onOpenSettingsPanel: vi.fn(),
    onCloseSettingsPanel: vi.fn(),
    onOpenUsagePage: vi.fn(),
    onCloseUsagePage: vi.fn(),
    onChangeSetting: vi.fn(),
    onClearError: vi.fn(),
    onDismissGenerationNotice: vi.fn(),
    onRecordGenerationNotice: vi.fn(),
    onSeekToTime: vi.fn(),
    onFocusOverviewAtTime: vi.fn(),
    onToggleChatDrawer: vi.fn(),
    onOpenChatDrawer: vi.fn(),
    onCloseChatDrawer: vi.fn(),
    onResolveLinkedSeries: vi.fn(),
    onResolvePlaygroundVideo: vi.fn(),
    onResolveSeriesVideo: vi.fn(),
    onResolveBilibiliInboxVideo: vi.fn(),
    onDeleteSeries: vi.fn(),
    onDeleteSeriesByIds: vi.fn(),
    onRenameSeries: vi.fn(),
    onDeleteCurrentVideo: vi.fn(),
    onRenameCurrentVideo: vi.fn(),
    onDeleteVideos: vi.fn(),
    onDownloadVideo: vi.fn(),
  });
}

beforeEach(() => {
  window.localStorage.clear();
  studioPanelsMock.shouldThrow = false;
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("P0-1 & P0-2 regressions", () => {
  it("P0-1: renders generation notice banner with AlertTriangle icon without ReferenceError", async () => {
    const page = buildPageForVideo({
      generationNotice: { id: "notice-1", message: "当前模型已自动降级为标准推理" },
    });

    renderWithHost(<WorkspacePage page={page} />);

    expect(await screen.findByText("当前模型已自动降级为标准推理")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "关闭降档提示" })).toBeInTheDocument();
  });

  it("P0-2: loads summary markdown only once on mount and preserves user edits across parent rerenders", async () => {
    const firstLoader = vi.fn().mockResolvedValue("# 原始概括");
    const secondLoader = vi.fn().mockResolvedValue("# 被覆盖的概括");

    const { rerender } = render(
      <WorkspaceContentEditorModal
        onClose={vi.fn()}
        onLoadSummaryMarkdown={firstLoader}
        onLoadTranscriptMarkdown={vi.fn()}
        onUpdateSummary={vi.fn()}
        onUpdateTranscript={vi.fn()}
      />,
    );

    const textarea = await screen.findByRole("textbox", { name: "概括 Markdown" });
    expect(textarea).toHaveValue("# 原始概括");

    fireEvent.change(textarea, { target: { value: "# 用户正在编辑的内容" } });

    rerender(
      <WorkspaceContentEditorModal
        onClose={vi.fn()}
        onLoadSummaryMarkdown={secondLoader}
        onLoadTranscriptMarkdown={vi.fn()}
        onUpdateSummary={vi.fn()}
        onUpdateTranscript={vi.fn()}
      />,
    );

    expect(firstLoader).toHaveBeenCalledTimes(1);
    expect(secondLoader).not.toHaveBeenCalled();
    expect(screen.getByRole("textbox", { name: "概括 Markdown" })).toHaveValue("# 用户正在编辑的内容");
  });
});

describe("P1-1: per-session chat AbortController map and scoped pending/error state", () => {
  it("tracks independent AbortControllers per session, cancels only the active session, and aborts on clear", async () => {
    const library = createSampleLibrary();
    const streams = new Map();
    const api = {
      streamAgentChat: vi.fn((sessionId, _message, _context, _onEvent, options) => new Promise((resolve, reject) => {
        streams.set(sessionId, { signal: options.signal, resolve, reject });
        options.signal.addEventListener("abort", () => {
          reject(new DOMException("Aborted", "AbortError"));
        });
      })),
      loadAgentContextUsage: vi.fn().mockResolvedValue({}),
      clearAgentSession: vi.fn().mockResolvedValue(undefined),
    };
    const chatAbortControllerRef = { current: new Map() };
    const currentChatScopeKeyRef = { current: "session-a" };
    const dispatch = vi.fn();

    const makeActions = (sessionId, videoId) => createWorkspaceChatActions({
      api,
      state: {
        ...createInitialWorkspaceState(),
        library,
        selectedContextType: "video",
        selectedSeriesId: "series-a",
        selectedVideoId: videoId,
        chatBaseScopeKey: `video|series-a|${videoId}`,
        chatScopeKey: sessionId,
        chatPending: false,
      },
      dispatch,
      contentActions: {},
      chatAbortControllerRef,
      currentChatScopeKeyRef,
    });

    const pA = makeActions("session-a", "video-1").onSubmitChat("问题 A");
    currentChatScopeKeyRef.current = "session-b";
    const pB = makeActions("session-b", "video-2").onSubmitChat("问题 B");

    expect(chatAbortControllerRef.current).toBeInstanceOf(Map);
    expect(chatAbortControllerRef.current.size).toBe(2);
    expect(streams.get("session-a").signal.aborted).toBe(false);
    expect(streams.get("session-b").signal.aborted).toBe(false);

    // Cancelling while viewing session-b only aborts session-b.
    makeActions("session-b", "video-2").onCancelChat();
    await pB;
    expect(streams.get("session-b").signal.aborted).toBe(true);
    expect(streams.get("session-a").signal.aborted).toBe(false);
    expect(chatAbortControllerRef.current.has("session-a")).toBe(true);

    // Clearing session-a aborts its active stream and removes it from the map.
    currentChatScopeKeyRef.current = "session-a";
    await makeActions("session-a", "video-1").onClearChat();
    await pA;
    expect(streams.get("session-a").signal.aborted).toBe(true);
    expect(chatAbortControllerRef.current.size).toBe(0);
    expect(api.clearAgentSession).toHaveBeenCalledWith("session-a", expect.any(Object));
  });

  it("preserves per-session chatPending across switches and prevents old stream failures from corrupting another active session", async () => {
    const library = createSampleLibrary();
    let state = {
      ...createInitialWorkspaceState(),
      library,
      selectedContextType: "video",
      selectedSeriesId: "series-a",
      selectedVideoId: "video-1",
      chatBaseScopeKey: "video|series-a|video-1",
      chatScopeKey: "session-a",
      chatSessionIdsByScope: { "video|series-a|video-1": "session-a" },
      chatSessionListsByScope: {
        "video|series-a|video-1": [
          { id: "session-a", title: "对话 A", createdAt: 1, updatedAt: 1 },
          { id: "session-b", title: "对话 B", createdAt: 2, updatedAt: 2 },
        ],
      },
    };

    // Start stream in session-a
    state = workspaceReducer(state, {
      type: "chat_request_started",
      chatScopeKey: "session-a",
      userMessageId: "u-a",
      message: "问题 A",
    });
    expect(state.chatPending).toBe(true);
    expect(state.chatPendingByScope["session-a"]).toBe(true);

    // Switch to session-b -> idle
    state = workspaceReducer(state, {
      type: "chat_session_selected",
      chatBaseScopeKey: "video|series-a|video-1",
      sessionId: "session-b",
    });
    expect(state.chatScopeKey).toBe("session-b");
    expect(state.chatPending).toBe(false);

    // Switch back to session-a -> still pending
    state = workspaceReducer(state, {
      type: "chat_session_selected",
      chatBaseScopeKey: "video|series-a|video-1",
      sessionId: "session-a",
    });
    expect(state.chatPending).toBe(true);

    // Switch to session-b and start stream there too
    state = workspaceReducer(state, {
      type: "chat_session_selected",
      chatBaseScopeKey: "video|series-a|video-1",
      sessionId: "session-b",
    });
    state = workspaceReducer(state, {
      type: "chat_request_started",
      chatScopeKey: "session-b",
      userMessageId: "u-b",
      message: "问题 B",
    });
    expect(state.chatPending).toBe(true);

    // Now session-a fails in the background: neither session-b's chatPending nor error should be corrupted.
    state = workspaceReducer(state, {
      type: "chat_stream_event_received",
      chatScopeKey: "session-a",
      requestId: 1,
      event: { type: "error", payload: { message: "Session A failed" } },
    });
    state = workspaceReducer(state, { type: "chat_pending_cleared", chatScopeKey: "session-a" });
    state = workspaceReducer(state, { type: "load_failed", chatScopeKey: "session-a", message: "Session A failed" });

    expect(state.chatScopeKey).toBe("session-b");
    expect(state.chatPending).toBe(true);
    expect(state.chatPendingByScope["session-a"]).toBeUndefined();
    expect(state.chatPendingByScope["session-b"]).toBe(true);
    expect(state.error).toBe("");
  });
});

describe("P1-2: deduplicated generation SSE subscriptions and single completion reload", () => {
  function createSharedApi(overrides = {}) {
    const library = {
      workspace: { id: "ws", title: "VSummary" },
      series: [{
        id: "series-a",
        title: "Series A",
        videos: [{ id: "video-1", title: "Linked Video", processed: false, isLinked: true, status: "linked" }],
      }],
    };
    return {
      checkBackendHealth: vi.fn(() => new Promise(() => {})),
      loadAgentContextUsage: vi.fn().mockResolvedValue(null),
      loadAgentMemoryStatus: vi.fn(() => new Promise(() => {})),
      loadAgentSessionRecovery: vi.fn().mockResolvedValue({ restored: false, messages: [] }),
      loadSeriesGenerationStatus: vi.fn().mockResolvedValue({ jobId: null, snapshot: { status: "idle", progress: 0 } }),
      loadSeriesMindmap: vi.fn().mockResolvedValue(null),
      loadVideoKnowledgeCards: vi.fn().mockResolvedValue(null),
      loadVideoAiSummary: vi.fn().mockResolvedValue({ title: "AI", content: "Done" }),
      loadVideoGenerationStatus: vi.fn().mockResolvedValue({ jobId: null, snapshot: { status: "idle", progress: 0 } }),
      loadVideoMindmap: vi.fn().mockResolvedValue(null),
      loadVideoNotes: vi.fn().mockResolvedValue(null),
      loadVideoSummary: vi.fn().mockResolvedValue({ title: "Summary", chapters: [] }),
      loadVideoTools: vi.fn().mockResolvedValue({
        overview: { generated: true },
        mindmap: { generated: false },
        knowledgeCards: { generated: false },
        aiSummary: { generated: true },
      }),
      loadWorkspaceLibrary: vi.fn().mockResolvedValue(library),
      processAgentVideo: vi.fn().mockResolvedValue({ jobId: "linked-job-1", status: "queued" }),
      generateSeriesSummaries: vi.fn().mockResolvedValue({ jobId: "series-job-1", status: "queued" }),
      subscribeDurableJobProgress: vi.fn(() => vi.fn()),
      subscribeSeriesGenerationProgress: vi.fn(() => vi.fn()),
      ...overrides,
    };
  }

  it("subscribes once and reloads content once for onProcessLinkedVideo when useWorkspaceDataEffects is also mounted", async () => {
    const api = createSharedApi();
    const initialLibrary = await api.loadWorkspaceLibrary();
    api.loadWorkspaceLibrary.mockClear();
    const selectedVideo = initialLibrary.series[0].videos[0];
    const initialState = {
      ...createInitialWorkspaceState(),
      library: initialLibrary,
      selectedContextType: "video",
      selectedSeriesId: "series-a",
      selectedVideoId: "video-1",
    };
    const useEffects = createWorkspaceDataEffects(api);
    const createContentActions = createWorkspaceContentActionFactory(api);

    const hook = renderHook(() => {
      const [state, dispatch] = useReducer(workspaceReducer, initialState);
      useEffects(state, dispatch);
      const actions = createContentActions({ state, dispatch, selectedVideo });
      return { state, actions };
    });

    await waitFor(() => expect(api.loadVideoTools).toHaveBeenCalledTimes(1));
    api.loadVideoTools.mockClear();
    api.loadWorkspaceLibrary.mockClear();
    api.loadVideoSummary.mockClear();
    api.loadVideoAiSummary.mockClear();

    await act(async () => {
      await hook.result.current.actions.onProcessLinkedVideo();
    });

    expect(api.subscribeDurableJobProgress).toHaveBeenCalledTimes(1);
    const [, onProgress] = api.subscribeDurableJobProgress.mock.calls[0];

    await act(async () => {
      await onProgress({ status: "completed", progress: 100 });
    });

    expect(api.subscribeDurableJobProgress).toHaveBeenCalledTimes(1);
    expect(api.loadWorkspaceLibrary).toHaveBeenCalledTimes(1);
    expect(api.loadVideoTools).toHaveBeenCalledTimes(1);
  });

  it("subscribes once and reloads library once for onGenerateSeries when useWorkspaceDataEffects is also mounted", async () => {
    const api = createSharedApi();
    const initialLibrary = await api.loadWorkspaceLibrary();
    api.loadWorkspaceLibrary.mockClear();
    const initialState = {
      ...createInitialWorkspaceState(),
      library: initialLibrary,
      selectedContextType: "series",
      selectedSeriesId: "series-a",
      selectedVideoId: null,
    };
    const useEffects = createWorkspaceDataEffects(api);
    const createContentActions = createWorkspaceContentActionFactory(api);

    const hook = renderHook(() => {
      const [state, dispatch] = useReducer(workspaceReducer, initialState);
      useEffects(state, dispatch);
      const actions = createContentActions({ state, dispatch, selectedVideo: null });
      return { state, actions };
    });

    await act(async () => {
      await hook.result.current.actions.onGenerateSeries();
    });

    expect(api.subscribeSeriesGenerationProgress).toHaveBeenCalledTimes(1);
    const [, , onProgress] = api.subscribeSeriesGenerationProgress.mock.calls[0];

    await act(async () => {
      await onProgress({ status: "completed", progress: 100 });
    });

    expect(api.subscribeSeriesGenerationProgress).toHaveBeenCalledTimes(1);
    expect(api.loadWorkspaceLibrary).toHaveBeenCalledTimes(1);
  });
});

describe("P1-3: WorkspaceLibraryHomePane resets selecting when regularSeries becomes empty", () => {
  it("exits selection mode when the last regular series is removed while a playground video remains", async () => {
    const playgroundSeries = {
      id: "playground",
      title: "Playground",
      kind: "playground",
      videos: [{ id: "p-1", title: "单个测试视频", processed: true, status: "ready", updatedAt: "2026-12-08T00:00:00Z" }],
    };
    const regularSeries = {
      id: "series-1",
      title: "课程一",
      kind: "standard",
      videos: [{ id: "v-1", title: "第一讲", processed: true, status: "ready", updatedAt: "2026-12-08T00:00:00Z" }],
    };

    const { rerender, host } = renderWithHost(
      <WorkspaceLibraryHomePane
        library={{ workspace: { id: "ws", title: "VSummary" }, series: [playgroundSeries, regularSeries] }}
        onSelectSeries={vi.fn()}
        onAddSeries={vi.fn()}
        onRequestBulkDelete={vi.fn()}
      />,
    );

    await waitFor(() => expect(screen.getAllByText("单个视频").length).toBeGreaterThan(0));
    fireEvent.click(screen.getByRole("button", { name: "批量管理" }));
    expect(screen.queryAllByText("单个视频")).toHaveLength(0);

    rerender(
      <WorkspaceProvider host={host}>
        <WorkspaceLibraryHomePane
          library={{ workspace: { id: "ws", title: "VSummary" }, series: [playgroundSeries] }}
          onSelectSeries={vi.fn()}
          onAddSeries={vi.fn()}
          onRequestBulkDelete={vi.fn()}
        />
      </WorkspaceProvider>,
    );

    await waitFor(() => expect(screen.getAllByText("单个视频").length).toBeGreaterThan(0));
  });
});

describe("P1-4: WorkspacePage multi-panel WorkspaceErrorBoundary uses resetKeys", () => {
  it("recovers from a StudioPanels render error when switching videos", async () => {
    studioPanelsMock.shouldThrow = true;
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    const { rerender, host } = renderWithHost(
      <WorkspacePage page={buildPageForVideo({ videoId: "video-1" })} />,
    );

    await waitFor(() => {
      expect(screen.getByText("多面板视图加载失败")).toBeInTheDocument();
    });
    expect(errorSpy).toHaveBeenCalled();

    studioPanelsMock.shouldThrow = false;
    rerender(
      <WorkspaceProvider host={host}>
        <WorkspacePage page={buildPageForVideo({ videoId: "video-2" })} />
      </WorkspaceProvider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId("studio-panels-ok")).toBeInTheDocument();
    });
    expect(screen.queryByText("多面板视图加载失败")).not.toBeInTheDocument();
  });
});

describe("P2-1: AI summary outline anchor IDs survive math expansion and <think> blocks", () => {
  it("excludes headings inside <think> and matches every outline item ID to the rendered DOM heading", () => {
    const markdown = [
      "<think>",
      "## 内部思考标题",
      "这里先推导一下",
      "</think>",
      "",
      "## 第一节 导论",
      "",
      "\\[ E = mc^2 \\]",
      "",
      "### 第二节 公式推导",
      "",
      "<think>中间思考</think>",
      "",
      "## 第三节 结论",
    ].join("\n");

    const outline = buildMarkdownOutline(markdown, "ai-summary-outline");
    expect(outline.items.map((item) => item.label)).toEqual([
      "第一节 导论",
      "第二节 公式推导",
      "第三节 结论",
    ]);

    const { container } = renderWithHost(
      <WorkspaceAiSummaryView
        aiSummary={{ title: "测试概括", content: markdown, citations: [] }}
        loading={false}
        generating={false}
      />,
    );

    const renderedHeadings = Array.from(container.querySelectorAll("h2[id], h3[id]"));
    expect(renderedHeadings).toHaveLength(outline.items.length);
    for (let index = 0; index < outline.items.length; index += 1) {
      const item = outline.items[index];
      const heading = renderedHeadings[index];
      expect(heading.id).toMatch(/^ai-summary-outline-/);
      expect(document.getElementById(heading.id)).toBe(heading);
      expect(heading.tagName).toBe(item.depth === 2 ? "H2" : "H3");
      expect(heading.textContent).toBe(item.label);
    }
  });
});

describe("P2-2: series mindmap node selection and video-only seek guard", () => {
  it("updates seriesSelectedNodeId and selectedNode in series scope without seeking the video player", async () => {
    const library = createSampleLibrary();
    const seriesMindmap = {
      id: "series-root",
      title: "系列根",
      children: [
        { id: "s-node-1", title: "主题一", start_seconds: 10, end_seconds: 25 },
        { id: "s-node-2", title: "主题二", start_seconds: 40, end_seconds: 65 },
      ],
    };
    const videoMindmap = {
      id: "video-root",
      title: "视频根",
      children: [{ id: "v-node-1", title: "知识点一", start_seconds: 15, end_seconds: 30 }],
    };
    const host = createHost({
      features: { mediaPreview: true },
      api: {
        loadSeriesMindmap: vi.fn().mockResolvedValue(seriesMindmap),
        loadVideoTools: vi.fn().mockResolvedValue({
          overview: { generated: true },
          mindmap: { generated: true },
          knowledgeCards: { generated: false },
          aiSummary: { generated: false },
        }),
        loadVideoMindmap: vi.fn().mockResolvedValue(videoMindmap),
        loadVideoSummary: vi.fn().mockResolvedValue({ title: "V1", chapters: [] }),
      },
    });
    const wrapper = ({ children }) => <WorkspaceProvider host={host}>{children}</WorkspaceProvider>;
    const { result } = renderHook(() => useWorkspaceController(), { wrapper });

    await act(async () => {
      result.current.dispatch({ type: "workspace_loaded", library });
      result.current.dispatch({ type: "series_selected", seriesId: "series-a" });
    });

    await waitFor(() => expect(result.current.selectedNode?.id).toBe("s-node-1"));

    await act(async () => {
      result.current.onFocusNode(seriesMindmap.children[1]);
    });

    expect(result.current.state.seriesSelectedNodeId).toBe("s-node-2");
    expect(result.current.selectedNode?.id).toBe("s-node-2");
    expect(result.current.state.playerSeekRequest).toBeNull();
    expect(result.current.state.citationFocus).toBeNull();

    // In video scope, focusing a mindmap node still updates selectedNodeId and triggers seek.
    await act(async () => {
      result.current.dispatch({ type: "video_selected", seriesId: "series-a", videoId: "video-1" });
    });
    await waitFor(() => expect(result.current.mindmap?.id).toBe("video-root"));

    await act(async () => {
      result.current.onFocusNode(videoMindmap.children[0]);
    });

    expect(result.current.state.selectedNodeId).toBe("v-node-1");
    expect(result.current.selectedNode?.id).toBe("v-node-1");
    expect(result.current.state.playerSeekRequest).toMatchObject({ seconds: 15, endSeconds: 30 });
    expect(result.current.state.citationFocus).toMatchObject({ seconds: 15, endSeconds: 30 });
  });
});

describe("P2-3: note and AI summary save actions return boolean and keep drafts on failure", () => {
  it("returns true on success and false on failure from content actions", async () => {
    const library = createSampleLibrary();
    const state = {
      ...createInitialWorkspaceState(),
      library,
      selectedContextType: "video",
      selectedSeriesId: "series-a",
      selectedVideoId: "video-1",
    };
    const selectedVideo = library.series[0].videos[0];
    const dispatch = vi.fn();

    const api = {
      createVideoNote: vi.fn()
        .mockResolvedValueOnce({ id: "n1", title: "T", content: "C" })
        .mockRejectedValueOnce(new Error("create boom")),
      updateVideoNote: vi.fn()
        .mockResolvedValueOnce({ id: "n1", title: "T2", content: "C2" })
        .mockRejectedValueOnce(new Error("update boom")),
      updateVideoAiSummary: vi.fn()
        .mockResolvedValueOnce({ title: "S", content: "Body" })
        .mockRejectedValueOnce(new Error("ai boom")),
    };
    const actions = createWorkspaceContentActionFactory(api)({ state, dispatch, selectedVideo });

    await expect(actions.onCreateNote({ title: "T", content: "C" })).resolves.toEqual({ id: "n1", title: "T", content: "C" });
    await expect(actions.onCreateNote({ title: "T", content: "C" })).resolves.toBe(false);
    await expect(actions.onUpdateNote("n1", { title: "T2", content: "C2" })).resolves.toEqual({ id: "n1", title: "T2", content: "C2" });
    await expect(actions.onUpdateNote("n1", { title: "T2", content: "C2" })).resolves.toBe(false);
    await expect(actions.onUpdateAiSummary({ title: "S", content: "Body" })).resolves.toBe(true);
    await expect(actions.onUpdateAiSummary({ title: "S", content: "Body" })).resolves.toBe(false);
  });

  it("keeps create draft and edit form open in WorkspaceNotesView when save returns false, and closes on true", async () => {
    const onCreateNote = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    const onUpdateNote = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    const existingNote = {
      id: "note-1",
      title: "旧标题",
      content: "旧内容",
      source: "manual",
      createdAt: "2026-09-27T12:00:00Z",
      updatedAt: "2026-09-27T12:00:00Z",
    };

    renderWithHost(
      <WorkspaceNotesView
        notes={{ notes: [existingNote] }}
        notesLoading={false}
        savingNote={false}
        onCreateNote={onCreateNote}
        onUpdateNote={onUpdateNote}
        onDeleteNote={vi.fn()}
      />,
    );

    // Create flow: failure preserves draft & stays in create view
    fireEvent.click(screen.getByRole("button", { name: /记笔记/ }));
    fireEvent.change(screen.getByPlaceholderText("输入标题..."), { target: { value: "草稿标题" } });
    fireEvent.change(screen.getByPlaceholderText("记录重要细节、结论或待办事项..."), { target: { value: "草稿正文" } });
    fireEvent.click(screen.getByRole("button", { name: "保存笔记" }));

    await waitFor(() => expect(onCreateNote).toHaveBeenCalledTimes(1));
    expect(screen.getByPlaceholderText("输入标题...")).toHaveValue("草稿标题");
    expect(screen.getByPlaceholderText("记录重要细节、结论或待办事项...")).toHaveValue("草稿正文");

    // Retry succeeds -> returns to list
    fireEvent.click(screen.getByRole("button", { name: "保存笔记" }));
    await waitFor(() => expect(screen.getByText("全部笔记")).toBeInTheDocument());

    // Edit flow: failure preserves edited values & stays in edit mode
    fireEvent.click(screen.getByText("旧标题"));
    fireEvent.click(screen.getByTitle("编辑"));
    fireEvent.change(screen.getByPlaceholderText("笔记标题"), { target: { value: "修改后标题" } });
    fireEvent.click(screen.getByRole("button", { name: "保存修改" }));

    await waitFor(() => expect(onUpdateNote).toHaveBeenCalledTimes(1));
    expect(screen.getByPlaceholderText("笔记标题")).toHaveValue("修改后标题");

    fireEvent.click(screen.getByRole("button", { name: "保存修改" }));
    await waitFor(() => expect(screen.queryByPlaceholderText("笔记标题")).not.toBeInTheDocument());
  });

  it("keeps WorkspaceAiSummaryView in edit mode when onUpdate returns false, and exits on true", async () => {
    const onUpdate = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    renderWithHost(
      <WorkspaceAiSummaryView
        aiSummary={{ title: "原概括", content: "## 段落\n正文", citations: [] }}
        loading={false}
        generating={false}
        onUpdate={onUpdate}
      />,
    );

    fireEvent.click(screen.getByTitle("编辑 AI 概括"));
    const titleInput = screen.getByDisplayValue("原概括");
    fireEvent.change(titleInput, { target: { value: "未保存的新标题" } });
    fireEvent.click(screen.getByRole("button", { name: "保存" }));

    await waitFor(() => expect(onUpdate).toHaveBeenCalledTimes(1));
    expect(screen.getByDisplayValue("未保存的新标题")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "保存" }));
    await waitFor(() => expect(screen.queryByDisplayValue("未保存的新标题")).not.toBeInTheDocument());
  });
});

describe("P2-4: WorkspaceChatSessionManager outside pointer-up and Escape layering", () => {
  it("closes on Escape with stopPropagation, restores trigger focus without closing ChatDrawer, and closes on outside pointerup", async () => {
    const onCloseDrawer = vi.fn();
    renderWithHost(
      <ChatDrawer
        isOpen
        onClose={onCloseDrawer}
        width={420}
        onWidthChange={vi.fn()}
        selectedContextType="video"
        activeSeries={{ id: "series-a", title: "Series A" }}
        selectedVideo={{ id: "video-1", title: "Video 1", processed: true }}
        chatSessions={[
          { id: "s1", title: "对话 1" },
          { id: "s2", title: "对话 2" },
        ]}
        activeSessionId="s1"
        onSelectChatSession={vi.fn()}
        onStartNewChat={vi.fn()}
        onSubmitChat={vi.fn()}
      />,
    );

    const trigger = screen.getByRole("button", { name: "展开对话管理" });
    fireEvent.click(trigger);
    expect(trigger).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByRole("button", { name: "新建话题" })).toBeInTheDocument();

    const notCanceled = fireEvent.keyDown(document.body, { key: "Escape" });
    expect(notCanceled).toBe(false);
    expect(onCloseDrawer).not.toHaveBeenCalled();
    expect(trigger).toHaveAttribute("aria-expanded", "false");
    expect(trigger).toHaveFocus();
    await waitFor(() => {
      expect(screen.queryByRole("button", { name: "新建话题" })).not.toBeInTheDocument();
    });

    // Reopen and close via outside pointer gesture
    fireEvent.click(trigger);
    expect(screen.getByRole("button", { name: "新建话题" })).toBeInTheDocument();
    fireEvent.pointerDown(document.body);
    fireEvent.pointerUp(document.body);
    await waitFor(() => {
      expect(screen.queryByRole("button", { name: "新建话题" })).not.toBeInTheDocument();
    });
  });
});

describe("P2-5: WorkspaceChatPanel pending indicator on multi-turn chats", () => {
  const baseChatProps = {
    selectedContextType: "video",
    activeSeries: { id: "series-a", title: "Series A" },
    selectedVideo: { id: "video-1", title: "Video 1", processed: true },
    onSubmitChat: vi.fn(),
  };

  it("shows '正在思考…' after a new user turn even when earlier turns contained trace messages, and hides once reply/trace arrives", () => {
    const turn1Messages = [
      { id: "u-1", role: "user", content: "第一个问题", meta: "你 • 刚刚" },
      {
        id: "thought-1",
        role: "assistant",
        kind: "thought-trace",
        content: "思路已完成",
        thoughtTrace: { status: "completed", summary: "先查字幕", stages: [] },
        meta: "助手 • 思路完成",
      },
      { id: "a-1", role: "assistant", content: "第一个回答", meta: "助手 • 刚刚" },
      { id: "u-2", role: "user", content: "第二个问题", meta: "你 • 刚刚" },
    ];

    const { rerender, host } = renderWithHost(
      <WorkspaceChatPanel {...baseChatProps} chatMessages={turn1Messages} chatPending />,
    );

    expect(screen.getByText("正在思考…")).toBeInTheDocument();

    // Once a trace or assistant reply arrives after the latest user message, hide the generic indicator.
    rerender(
      <WorkspaceProvider host={host}>
        <WorkspaceChatPanel
          {...baseChatProps}
          chatMessages={[
            ...turn1Messages,
            {
              id: "thought-2",
              role: "assistant",
              kind: "thought-trace",
              content: "思考中",
              thoughtTrace: { status: "running", summary: "分析第二问", stages: [] },
              meta: "助手 • 思考中",
            },
          ]}
          chatPending
        />
      </WorkspaceProvider>,
    );
    expect(screen.queryByText("正在思考…")).not.toBeInTheDocument();

    // Also hide when a direct assistant answer starts without a trace message.
    rerender(
      <WorkspaceProvider host={host}>
        <WorkspaceChatPanel
          {...baseChatProps}
          chatMessages={[
            ...turn1Messages,
            { id: "a-2", role: "assistant", content: "第二问回答中", streamingStatus: "running", meta: "助手 • 输出中" },
          ]}
          chatPending
        />
      </WorkspaceProvider>,
    );
    expect(screen.queryByText("正在思考…")).not.toBeInTheDocument();
  });
});
