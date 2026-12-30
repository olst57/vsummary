import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { WorkspaceProvider } from "@workspace/runtime/WorkspaceProvider";
import { useWorkspaceController } from "@workspace/workspace/model/useWorkspaceController";
import { WorkspacePage } from "@workspace/workspace/ui/WorkspacePage";
import { WorkspaceReadingPane } from "@workspace/workspace/ui/WorkspaceReadingPane";
import { WorkspaceVideoScopePane } from "@workspace/workspace/ui/WorkspaceVideoScopePane";
import { buildWorkspacePageModel } from "@workspace/workspace/ui/workspacePageModel";
import { buildWorkspaceToolExportActions } from "@workspace/workspace/ui/workspaceToolExports";
import { WorkspaceOverviewView } from "@workspace/workspace/ui/views/WorkspaceOverviewView";

const mockPlayerColumnProps = vi.hoisted(() => ({ current: null }));

vi.mock("@workspace/workspace/ui/WorkspacePlayerColumn", () => ({
  WorkspacePlayerColumn: (props) => {
    mockPlayerColumnProps.current = props;
    return (
      <div
        data-testid="mock-player-column"
        data-video-source={props.videoSource ?? ""}
        data-subtitle-source={props.subtitleSource ?? ""}
      />
    );
  },
}));
vi.mock("@workspace/workspace/ui/WorkspaceLibraryHomePane", () => ({
  WorkspaceLibraryHomePane: () => null,
}));
vi.mock("@workspace/workspace/ui/WorkspaceLibraryPanel", () => ({
  WorkspaceLibraryPanel: () => <div data-testid="mock-library-panel" />,
}));
vi.mock("@workspace/workspace/ui/ChatDrawer", () => ({
  ChatDrawer: () => null,
}));
vi.mock("@workspace/workspace/ui/WorkspaceFinishedToast", () => ({
  WorkspaceFinishedToast: () => null,
}));

function createStorageStub() {
  const map = new Map();
  return {
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => {
      map.set(key, String(value));
    },
    removeItem: (key) => {
      map.delete(key);
    },
  };
}

function createHostStub({ api = {}, features = undefined, storage = createStorageStub() } = {}) {
  return {
    api: {
      resourceUrl: (path) => path,
      fetchJson: vi.fn().mockResolvedValue({ kinds: {} }),
      dispose: vi.fn(),
      getVideoPreviewUrl: (seriesId, videoId) => `/api/videos/${seriesId}/${videoId}/preview`,
      checkBackendHealth: vi.fn().mockResolvedValue({ status: "ok" }),
      loadWorkspaceLibrary: vi.fn().mockResolvedValue({ workspace: { id: "ws", title: "WS" }, series: [] }),
      loadAgentMemoryStatus: vi.fn().mockResolvedValue({ status: "idle", indexState: "ready", videoStates: {} }),
      loadAgentContextUsage: vi.fn().mockResolvedValue(null),
      loadAgentSessionRecovery: vi.fn().mockResolvedValue({ restored: false, messages: [] }),
      loadVideoGenerationStatus: vi.fn().mockResolvedValue({ snapshot: { status: "idle" }, jobId: null }),
      loadSeriesGenerationStatus: vi.fn().mockResolvedValue({ snapshot: { status: "idle" }, jobId: null }),
      loadVideoTools: vi.fn().mockResolvedValue({
        overview: { id: "overview", available: true, generated: false, status: "available" },
        aiSummary: { id: "ai-summary", available: false, generated: false, status: "blocked" },
        mindmap: { id: "mindmap", available: false, generated: false, status: "blocked" },
        knowledgeCards: { id: "knowledge-cards", available: false, generated: false, status: "blocked" },
        studyPlan: { id: "study-plan", available: false, generated: false, status: "blocked" },
        courseware: { id: "courseware", available: false, generated: false, status: "blocked" },
        preview: { id: "preview", available: true, generated: true, status: "ready", previewUrl: null, subtitleUrl: null },
      }),
      loadVideoSummary: vi.fn().mockResolvedValue(null),
      loadVideoAiSummary: vi.fn().mockResolvedValue(null),
      loadVideoMindmap: vi.fn().mockResolvedValue(null),
      loadSeriesMindmap: vi.fn().mockResolvedValue(null),
      loadVideoKnowledgeCards: vi.fn().mockResolvedValue(null),
      loadVideoNotes: vi.fn().mockResolvedValue({ notes: [] }),
      loadWorkspaceSettings: vi.fn().mockResolvedValue({}),
      loadRuntimeStatus: vi.fn().mockResolvedValue({}),
      loadActiveJobs: vi.fn().mockResolvedValue([]),
      subscribeWorkspaceEvents: vi.fn(() => () => {}),
      subscribeDurableJobProgress: vi.fn(() => () => {}),
      subscribeSeriesGenerationProgress: vi.fn(() => () => {}),
      ...api,
    },
    storage,
    ...(features !== undefined ? { features } : {}),
  };
}

function renderWithHost(ui, hostOptions = {}) {
  const host = createHostStub(hostOptions);
  const result = render(<WorkspaceProvider host={host}>{ui}</WorkspaceProvider>);
  return { ...result, host };
}

const sampleSummary = {
  title: "测试视频",
  core_problem: "核心问题",
  key_takeaways: ["要点 1"],
  has_manual_transcript: false,
  chapters: [
    {
      id: "ch-1",
      title: "第一章",
      start_seconds: 0,
      end_seconds: 30,
      summary: "摘要",
      key_points: ["点 1"],
      transcript_segments: [{ start_seconds: 0, end_seconds: 10, text: "段落内容" }],
    },
  ],
};

beforeEach(() => {
  mockPlayerColumnProps.current = null;
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("M7: subtitleUrl wrapped with api.resourceUrl", () => {
  it("wraps non-empty subtitleUrl in WorkspaceReadingPane preview and passes null when empty", async () => {
    const resourceUrl = vi.fn((path) => `https://cdn.example${path}`);
    const baseProps = {
      ui: { showTakeaways: true },
      chat: null,
      summary: null,
      aiSummary: null,
      mindmap: null,
      knowledgeCards: null,
      knowledgeCardsGenerating: false,
      knowledgeCardsFeedback: null,
      notes: null,
      activeSeries: { id: "s1", title: "课程", videos: [{ id: "v1", title: "第一讲", processed: true }] },
      selectedVideo: { id: "v1", title: "第一讲", status: "ready", processed: true },
      selectedContextType: "video",
      selectedNode: null,
      toolId: "preview",
      selectedChapterId: null,
      summaryLoading: false,
      mindmapLoading: false,
      knowledgeCardsLoading: false,
      notesLoading: false,
      savingNote: false,
      isGeneratingMindmapSelectedVideo: false,
      isGeneratingSelectedVideo: false,
      onSelectTool: vi.fn(),
      onFocusNode: vi.fn(),
      onSeek: vi.fn(),
      onGenerateMindmap: vi.fn(),
      onGenerateKnowledgeCards: vi.fn(),
      onClearKnowledgeCardsFeedback: vi.fn(),
      onCreateNote: vi.fn(),
      onUpdateNote: vi.fn(),
      onDeleteNote: vi.fn(),
    };

    const { container, rerender, host } = renderWithHost(
      <WorkspaceReadingPane
        {...baseProps}
        tools={{
          preview: {
            previewUrl: "/api/videos/s1/v1/preview",
            subtitleUrl: "/api/videos/s1/v1/subtitles.vtt?v=3",
          },
        }}
      />,
      { api: { resourceUrl } },
    );

    await waitFor(() => {
      const track = container.querySelector("track");
      expect(track).not.toBeNull();
      expect(track.getAttribute("src")).toBe("https://cdn.example/api/videos/s1/v1/subtitles.vtt?v=3");
    });
    expect(resourceUrl).toHaveBeenCalledWith("/api/videos/s1/v1/subtitles.vtt?v=3");

    resourceUrl.mockClear();
    rerender(
      <WorkspaceProvider host={host}>
        <WorkspaceReadingPane
          {...baseProps}
          tools={{
            preview: {
              previewUrl: "/api/videos/s1/v1/preview",
              subtitleUrl: "",
            },
          }}
        />
      </WorkspaceProvider>,
    );

    await waitFor(() => {
      expect(container.querySelector("track")).toBeNull();
    });
    expect(resourceUrl).not.toHaveBeenCalledWith("");
  });

  it("wraps non-empty subtitleUrl in WorkspacePage player pane and passes null when empty", () => {
    const resourceUrl = vi.fn((path) => `https://cdn.example${path}`);
    const storage = createStorageStub();
    const activeSeries = {
      id: "s1",
      title: "课程",
      kind: "standard",
      videos: [{ id: "v1", title: "第一讲", status: "ready", processed: true }],
    };

    function makePage(subtitleUrl) {
      const controller = {
        state: {
          loading: false,
          backendReady: true,
          error: "",
          settingsPanelOpen: false,
          usagePageOpen: false,
          settingsPanelInitialTab: "general",
          library: { workspace: { id: "ws", title: "WS" }, series: [activeSeries] },
          tools: {
            preview: {
              previewUrl: "/api/videos/s1/v1/preview",
              subtitleUrl,
            },
          },
          summary: null,
          summaryLoading: false,
          summaryLoadError: "",
          mindmap: null,
          mindmapLoadError: "",
          seriesMindmap: null,
          seriesMindmapAvailable: false,
          seriesMindmapLoadError: "",
          knowledgeCards: null,
          knowledgeCardsLoadError: "",
          knowledgeCardsGenerating: false,
          knowledgeCardsFeedback: null,
          notes: null,
          selectedSeriesId: "s1",
          selectedVideoId: "v1",
          selectedContextType: "video",
          selectedNodeId: null,
          previewUrl: "/api/videos/s1/v1/preview",
          playerSeekRequest: null,
          citationFocus: null,
          chatDrawerOpen: false,
          ui: { theme: "light" },
          preferenceStorage: storage,
        },
        ui: { theme: "light" },
        activeSeries,
        selectedVideo: activeSeries.videos[0],
        selectedContextType: "video",
        selectedNode: null,
        previewUrl: "/api/videos/s1/v1/preview",
        playerSeekRequest: null,
        citationFocus: null,
        tools: {
          preview: {
            previewUrl: "/api/videos/s1/v1/preview",
            subtitleUrl,
          },
        },
        summary: null,
        summaryLoadError: "",
        mindmap: null,
        mindmapLoadError: "",
        seriesMindmap: null,
        seriesMindmapAvailable: false,
        seriesMindmapLoadError: "",
        knowledgeCards: null,
        knowledgeCardsLoadError: "",
        notes: null,
        aiSummary: null,
        chatMessages: [],
        chatSessions: [],
        activeChatSessionId: null,
        chatPending: false,
        chatDrawerOpen: false,
        onSeekToTime: vi.fn(),
        onRetryLoadSummary: vi.fn(),
      };
      return buildWorkspacePageModel(controller);
    }

    const { rerender, host } = renderWithHost(
      <WorkspacePage page={makePage("/api/videos/s1/v1/subtitles.vtt?v=9")} />,
      { api: { resourceUrl }, storage },
    );

    const playerEl = screen.getByTestId("mock-player-column");
    expect(playerEl).toHaveAttribute("data-video-source", "https://cdn.example/api/videos/s1/v1/preview");
    expect(playerEl).toHaveAttribute("data-subtitle-source", "https://cdn.example/api/videos/s1/v1/subtitles.vtt?v=9");
    expect(mockPlayerColumnProps.current?.subtitleSource).toBe("https://cdn.example/api/videos/s1/v1/subtitles.vtt?v=9");

    resourceUrl.mockClear();
    rerender(
      <WorkspaceProvider host={host}>
        <WorkspacePage page={makePage("")} />
      </WorkspaceProvider>,
    );
    expect(mockPlayerColumnProps.current?.subtitleSource).toBeNull();
    expect(resourceUrl).not.toHaveBeenCalledWith("");
  });
});

describe("M8: summaryLoadError wiring and WorkspaceOverviewView error/loading states", () => {
  it("exposes summaryLoadError and onRetryLoadSummary from useWorkspaceController -> buildWorkspacePageModel -> WorkspaceVideoScopePane", async () => {
    let capturedController = null;
    function Harness() {
      const controller = useWorkspaceController();
      capturedController = controller;
      const page = buildWorkspacePageModel(controller);
      return (
        <WorkspaceVideoScopePane
          page={page}
          panelToolId="overview"
          onPanelSelectTool={vi.fn()}
        />
      );
    }

    const library = {
      workspace: { id: "ws", title: "WS" },
      series: [{
        id: "s1",
        title: "课程",
        videos: [{ id: "v1", title: "第一讲", source_name: "a.mp4", status: "ready", processed: true, has_transcript: true }],
      }],
    };
    const fullTools = {
      overview: { id: "overview", title: "逐字稿", available: true, generated: true, status: "ready" },
      aiSummary: { id: "ai-summary", title: "AI 概括", available: true, generated: false, status: "available" },
      mindmap: { id: "mindmap", title: "思维导图", available: true, generated: false, status: "available" },
      knowledgeCards: { id: "knowledge-cards", title: "知识卡片", available: true, generated: false, status: "available" },
      studyPlan: { id: "study-plan", title: "学习计划", available: false, generated: false, status: "blocked" },
      courseware: { id: "courseware", title: "视频课件", available: false, generated: false, status: "blocked" },
      preview: { id: "preview", title: "预览", available: true, generated: true, status: "ready", previewUrl: null, subtitleUrl: null },
      hasTranscript: true,
    };
    const loadVideoSummary = vi.fn(() => new Promise(() => {}));
    renderWithHost(<Harness />, {
      api: {
        loadWorkspaceLibrary: vi.fn().mockResolvedValue(library),
        loadVideoTools: vi.fn().mockResolvedValue(fullTools),
        loadVideoSummary,
        loadVideoAiSummary: vi.fn().mockResolvedValue(null),
        loadVideoNotes: vi.fn().mockResolvedValue({ notes: [] }),
        loadVideoMindmap: vi.fn().mockResolvedValue(null),
        loadVideoKnowledgeCards: vi.fn().mockResolvedValue(null),
        loadVideoGenerationStatus: vi.fn().mockResolvedValue({ snapshot: { status: "idle" }, jobId: null }),
        loadChatSessions: vi.fn().mockResolvedValue([]),
      },
    });

    await waitFor(() => expect(capturedController).not.toBeNull());
    await act(async () => {
      capturedController.dispatch({ type: "workspace_loaded", library });
      capturedController.dispatch({ type: "video_selected", seriesId: "s1", videoId: "v1" });
      capturedController.dispatch({
        type: "tools_loaded",
        seriesId: "s1",
        videoId: "v1",
        tools: fullTools,
      });
    });

    await act(async () => {
      capturedController.dispatch({
        type: "summary_load_failed",
        seriesId: "s1",
        videoId: "v1",
        message: "读取逐字稿超时",
      });
    });

    const pageModel = buildWorkspacePageModel(capturedController);
    expect(pageModel.shell.summaryLoadError).toBe("读取逐字稿超时");
    expect(typeof pageModel.actions.retryLoadSummary).toBe("function");

    expect(await screen.findByText("读取逐字稿超时")).toBeInTheDocument();
    const retryBtn = screen.getByRole("button", { name: "重试加载" });
    const prevNonce = capturedController.state.summaryReloadNonce;

    fireEvent.click(retryBtn);

    expect(capturedController.state.summaryReloadNonce).toBe(prevNonce + 1);
    expect(capturedController.state.summaryLoadError).toBe("");
  });

  it("handles missing tools.overview safely, renders error + retry button, and shows loading instead of blank null", () => {
    const onRetryLoadSummary = vi.fn();

    // 1. tools is {} (no overview property) -> does not throw, shows ungenerated state.
    const { rerender } = renderWithHost(
      <WorkspaceOverviewView
        ui={{ showTakeaways: true }}
        tools={{}}
        summary={null}
        selectedVideo={{ id: "v1", title: "第一讲", status: "ready" }}
        summaryLoading={false}
        isGeneratingSelectedVideo={false}
        onOpenAiSummary={vi.fn()}
      />,
    );
    expect(screen.getByText("逐字稿随 AI 概括一同生成，含章节与时间点。")).toBeInTheDocument();

    // 2. generated=true, summary=null, summaryLoading=false, no error -> clean loading state (not blank null).
    rerender(
      <WorkspaceProvider host={createHostStub()}>
        <WorkspaceOverviewView
          ui={{ showTakeaways: true }}
          tools={{ overview: { generated: true } }}
          summary={null}
          summaryLoadError=""
          selectedVideo={{ id: "v1", title: "第一讲", status: "ready" }}
          summaryLoading={false}
          isGeneratingSelectedVideo={false}
          onRetryLoadSummary={onRetryLoadSummary}
        />
      </WorkspaceProvider>,
    );
    expect(screen.getByText("正在读取已生成的整理逐字稿。")).toBeInTheDocument();

    // 3. generated=true, summary=null, summaryLoadError set -> error state + retry button.
    rerender(
      <WorkspaceProvider host={createHostStub()}>
        <WorkspaceOverviewView
          ui={{ showTakeaways: true }}
          tools={{ overview: { generated: true } }}
          summary={null}
          summaryLoadError="服务返回 503"
          selectedVideo={{ id: "v1", title: "第一讲", status: "ready" }}
          summaryLoading={false}
          isGeneratingSelectedVideo={false}
          onRetryLoadSummary={onRetryLoadSummary}
        />
      </WorkspaceProvider>,
    );
    expect(screen.getByText("逐字稿加载失败")).toBeInTheDocument();
    expect(screen.getByText("服务返回 503")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "重试加载" }));
    expect(onRetryLoadSummary).toHaveBeenCalledTimes(1);
  });
});

describe("M2: SRT upload, restore automatic transcript, and host feature flags", () => {
  it("supports SRT upload in generated and ungenerated states, resets input value, and disables while generating", () => {
    const onUploadSrt = vi.fn();
    const file = new File(["1\n00:00:00,000 --> 00:00:02,000\n你好\n"], "subs.srt", { type: "text/plain" });

    // Ungenerated state
    const { container, rerender } = renderWithHost(
      <WorkspaceOverviewView
        ui={{ showTakeaways: true }}
        tools={{ overview: { generated: false } }}
        summary={null}
        selectedVideo={{ id: "v1", title: "第一讲", status: "ready" }}
        summaryLoading={false}
        isGeneratingSelectedVideo={false}
        onOpenAiSummary={vi.fn()}
        onUploadSrt={onUploadSrt}
      />,
    );
    const ungenUploadBtn = screen.getByRole("button", { name: "上传 SRT" });
    expect(ungenUploadBtn).not.toBeDisabled();
    const ungenInput = container.querySelector('input[type="file"][accept=".srt"]');
    expect(ungenInput).not.toBeNull();
    fireEvent.change(ungenInput, { target: { files: [file] } });
    expect(onUploadSrt).toHaveBeenCalledWith(file);
    expect(ungenInput.value).toBe("");

    // Ungenerated state with source_missing hides upload button
    rerender(
      <WorkspaceProvider host={createHostStub()}>
        <WorkspaceOverviewView
          ui={{ showTakeaways: true }}
          tools={{ overview: { generated: false } }}
          summary={null}
          selectedVideo={{ id: "v1", title: "第一讲", status: "source_missing" }}
          summaryLoading={false}
          isGeneratingSelectedVideo={false}
          onOpenAiSummary={vi.fn()}
          onUploadSrt={onUploadSrt}
        />
      </WorkspaceProvider>,
    );
    expect(screen.queryByRole("button", { name: "上传 SRT" })).not.toBeInTheDocument();

    // Generated state: allows re-uploading same file & disables while generating
    onUploadSrt.mockClear();
    rerender(
      <WorkspaceProvider host={createHostStub()}>
        <WorkspaceOverviewView
          ui={{ showTakeaways: true }}
          tools={{ overview: { generated: true } }}
          summary={sampleSummary}
          selectedVideo={{ id: "v1", title: "第一讲", status: "ready" }}
          summaryLoading={false}
          isGeneratingSelectedVideo={false}
          onUploadSrt={onUploadSrt}
        />
      </WorkspaceProvider>,
    );
    const genInput = container.querySelector('input[type="file"][accept=".srt"]');
    fireEvent.change(genInput, { target: { files: [file] } });
    fireEvent.change(genInput, { target: { files: [file] } });
    expect(onUploadSrt).toHaveBeenCalledTimes(2);
    expect(genInput.value).toBe("");

    rerender(
      <WorkspaceProvider host={createHostStub()}>
        <WorkspaceOverviewView
          ui={{ showTakeaways: true }}
          tools={{ overview: { generated: true } }}
          summary={sampleSummary}
          selectedVideo={{ id: "v1", title: "第一讲", status: "ready" }}
          summaryLoading={false}
          isGeneratingSelectedVideo
          onUploadSrt={onUploadSrt}
        />
      </WorkspaceProvider>,
    );
    expect(screen.getByRole("button", { name: "上传 SRT" })).toBeDisabled();
  });

  it("shows restore automatic transcript only when manual transcript exists and disables for generating/missing/linked videos", () => {
    const onRestore = vi.fn();
    const { rerender } = renderWithHost(
      <WorkspaceOverviewView
        ui={{ showTakeaways: true }}
        tools={{ overview: { generated: true } }}
        summary={{ ...sampleSummary, has_manual_transcript: false }}
        selectedVideo={{ id: "v1", title: "第一讲", status: "ready", hasManualTranscript: false }}
        summaryLoading={false}
        isGeneratingSelectedVideo={false}
        onRestoreAutomaticTranscript={onRestore}
      />,
    );
    expect(screen.queryByRole("button", { name: "恢复自动转写" })).not.toBeInTheDocument();

    // Enabled when summary.has_manual_transcript is true
    rerender(
      <WorkspaceProvider host={createHostStub()}>
        <WorkspaceOverviewView
          ui={{ showTakeaways: true }}
          tools={{ overview: { generated: true } }}
          summary={{ ...sampleSummary, has_manual_transcript: true }}
          selectedVideo={{ id: "v1", title: "第一讲", status: "ready" }}
          summaryLoading={false}
          isGeneratingSelectedVideo={false}
          onRestoreAutomaticTranscript={onRestore}
        />
      </WorkspaceProvider>,
    );
    const restoreBtn = screen.getByRole("button", { name: "恢复自动转写" });
    expect(restoreBtn).not.toBeDisabled();
    fireEvent.click(restoreBtn);
    expect(onRestore).toHaveBeenCalledTimes(1);

    // Disabled when generating, source_missing, isLinked, status=linked, or sourceKind=linked
    for (const variant of [
      { isGeneratingSelectedVideo: true, selectedVideo: { id: "v1", title: "第一讲", status: "ready", hasManualTranscript: true } },
      { isGeneratingSelectedVideo: false, selectedVideo: { id: "v1", title: "第一讲", status: "source_missing", hasManualTranscript: true } },
      { isGeneratingSelectedVideo: false, selectedVideo: { id: "v1", title: "第一讲", status: "ready", isLinked: true, hasManualTranscript: true } },
      { isGeneratingSelectedVideo: false, selectedVideo: { id: "v1", title: "第一讲", status: "linked", hasManualTranscript: true } },
      { isGeneratingSelectedVideo: false, selectedVideo: { id: "v1", title: "第一讲", status: "ready", sourceKind: "linked", hasManualTranscript: true } },
    ]) {
      rerender(
        <WorkspaceProvider host={createHostStub()}>
          <WorkspaceOverviewView
            ui={{ showTakeaways: true }}
            tools={{ overview: { generated: true } }}
            summary={{ ...sampleSummary, has_manual_transcript: false }}
            selectedVideo={variant.selectedVideo}
            summaryLoading={false}
            isGeneratingSelectedVideo={variant.isGeneratingSelectedVideo}
            onRestoreAutomaticTranscript={onRestore}
          />
        </WorkspaceProvider>,
      );
      expect(screen.getByRole("button", { name: "恢复自动转写" })).toBeDisabled();
    }
  });

  it("respects opt-out host.features.contentEditing and host.features.sourceRegeneration in WorkspaceReadingPane", async () => {
    const baseProps = {
      ui: { showTakeaways: true },
      tools: { overview: { generated: true } },
      chat: null,
      summary: { ...sampleSummary, has_manual_transcript: true },
      aiSummary: null,
      mindmap: null,
      knowledgeCards: null,
      knowledgeCardsGenerating: false,
      knowledgeCardsFeedback: null,
      notes: null,
      activeSeries: { id: "s1", title: "课程", videos: [{ id: "v1", title: "第一讲", processed: true }] },
      selectedVideo: { id: "v1", title: "第一讲", status: "ready", processed: true, hasManualTranscript: true },
      selectedContextType: "video",
      selectedNode: null,
      toolId: "overview",
      selectedChapterId: null,
      summaryLoading: false,
      mindmapLoading: false,
      knowledgeCardsLoading: false,
      notesLoading: false,
      savingNote: false,
      isGeneratingMindmapSelectedVideo: false,
      isGeneratingSelectedVideo: false,
      onSelectTool: vi.fn(),
      onFocusNode: vi.fn(),
      onSeek: vi.fn(),
      onGenerateMindmap: vi.fn(),
      onGenerateKnowledgeCards: vi.fn(),
      onClearKnowledgeCardsFeedback: vi.fn(),
      onCreateNote: vi.fn(),
      onUpdateNote: vi.fn(),
      onDeleteNote: vi.fn(),
      onUploadSrt: vi.fn(),
      onRestoreAutomaticTranscript: vi.fn(),
    };

    // Default host (no features set): both opt-out flags default to true.
    const { unmount } = renderWithHost(<WorkspaceReadingPane {...baseProps} />);
    expect(await screen.findByRole("button", { name: "上传 SRT" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "恢复自动转写" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "编辑内容" })).toBeInTheDocument();
    unmount();

    // Opt-out flags disabled: hides upload, edit, and restore.
    renderWithHost(<WorkspaceReadingPane {...baseProps} />, {
      features: { contentEditing: false, sourceRegeneration: false },
    });
    expect(await screen.findByRole("heading", { name: "第一章" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "上传 SRT" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "恢复自动转写" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "编辑内容" })).not.toBeInTheDocument();
  });
});

describe("M2: workspaceToolExports hasTranscript fallback, series srt.zip, and export availability signature", () => {
  it("enables overview transcript/srt exports when tools.hasTranscript is true even if selectedVideo.hasTranscript is false", () => {
    const actions = buildWorkspaceToolExportActions({
      toolId: "overview",
      activeSeries: { id: "s1" },
      selectedVideo: { id: "v1", hasTranscript: false },
      tools: { hasTranscript: true, overview: { generated: false } },
      summary: null,
    });
    const transcript = actions.find((a) => a.href.endsWith("/transcript.md"));
    const srt = actions.find((a) => a.href.endsWith("/subtitles.srt"));
    const summaryExport = actions.find((a) => a.href.endsWith("/summary.md"));
    expect(transcript?.enabled).toBe(true);
    expect(srt?.enabled).toBe(true);
    expect(summaryExport?.enabled).toBe(false);
  });

  it("includes series srt.zip export with availability resolution and transcript fallback", () => {
    // 1. Loading state
    const loadingActions = buildWorkspaceToolExportActions({
      toolId: "series-overview",
      activeSeries: { id: "s1", videos: [{ id: "v1", processed: false, hasTranscript: true }] },
      seriesExportAvailability: { status: "loading", kinds: null },
    });
    const loadingSrt = loadingActions.find((a) => a.href === "/api/series/s1/exports/srt.zip");
    expect(loadingSrt).toEqual({
      href: "/api/series/s1/exports/srt.zip",
      enabled: false,
      label: "SRT 字幕导出",
      disabledReason: "正在检查可导出内容...",
    });

    // 2. Fallback when kinds not yet loaded: transcript-only video enables srt but not mixed
    const fallbackTranscriptOnly = buildWorkspaceToolExportActions({
      toolId: "series-overview",
      activeSeries: { id: "s1", videos: [{ id: "v1", processed: false, hasTranscript: true }] },
      seriesExportAvailability: { status: "error", kinds: null },
    });
    expect(fallbackTranscriptOnly.find((a) => a.href.endsWith("/srt.zip"))?.enabled).toBe(true);
    expect(fallbackTranscriptOnly.find((a) => a.href.endsWith("/mixed.zip"))?.enabled).toBe(false);

    // 3. Fallback when no transcript and no processed videos: disabled with exact reason
    const fallbackNone = buildWorkspaceToolExportActions({
      toolId: "series-overview",
      activeSeries: { id: "s1", videos: [{ id: "v1", processed: false, hasTranscript: false }] },
      seriesExportAvailability: null,
    });
    expect(fallbackNone.find((a) => a.href.endsWith("/srt.zip"))).toEqual({
      href: "/api/series/s1/exports/srt.zip",
      enabled: false,
      label: "SRT 字幕导出",
      disabledReason: "当前系列暂无可导出的 SRT 字幕",
    });

    // 4. Availability ready overrides fallback
    const readyActions = buildWorkspaceToolExportActions({
      toolId: "series-overview",
      activeSeries: { id: "s1", videos: [{ id: "v1", processed: false, hasTranscript: false }] },
      seriesExportAvailability: {
        status: "ready",
        kinds: {
          mixed: { available: 0, total: 1 },
          "knowledge-cards": { available: 0, total: 1 },
          mindmaps: { available: 0, total: 1 },
          srt: { available: 1, total: 1 },
        },
      },
    });
    expect(readyActions.find((a) => a.href.endsWith("/srt.zip"))?.enabled).toBe(true);
    expect(readyActions.find((a) => a.href.endsWith("/mixed.zip"))?.enabled).toBe(false);
  });

  it("re-fetches series export availability when a video's hasTranscript changes in WorkspaceReadingPane", async () => {
    const fetchJson = vi.fn().mockResolvedValue({
      kinds: {
        mixed: { available: 0, total: 1 },
        "knowledge-cards": { available: 0, total: 1 },
        mindmaps: { available: 0, total: 1 },
        srt: { available: 1, total: 1 },
      },
    });
    const baseProps = {
      ui: { showTakeaways: true },
      tools: null,
      chat: null,
      summary: null,
      aiSummary: null,
      mindmap: null,
      knowledgeCards: null,
      knowledgeCardsGenerating: false,
      knowledgeCardsFeedback: null,
      notes: null,
      selectedVideo: null,
      selectedContextType: "series",
      selectedNode: null,
      toolId: "series-overview",
      selectedChapterId: null,
      summaryLoading: false,
      mindmapLoading: false,
      knowledgeCardsLoading: false,
      notesLoading: false,
      savingNote: false,
      isGeneratingMindmapSelectedVideo: false,
      isGeneratingSelectedVideo: false,
      onSelectTool: vi.fn(),
      onFocusNode: vi.fn(),
      onSeek: vi.fn(),
      onGenerateMindmap: vi.fn(),
      onGenerateKnowledgeCards: vi.fn(),
      onClearKnowledgeCardsFeedback: vi.fn(),
      onCreateNote: vi.fn(),
      onUpdateNote: vi.fn(),
      onDeleteNote: vi.fn(),
    };

    const { rerender, host } = renderWithHost(
      <WorkspaceReadingPane
        {...baseProps}
        activeSeries={{
          id: "s1",
          title: "课程",
          videos: [{ id: "v1", title: "第一讲", processed: false, hasTranscript: false }],
        }}
      />,
      { api: { fetchJson } },
    );

    await waitFor(() => expect(fetchJson).toHaveBeenCalledTimes(1));
    expect(fetchJson).toHaveBeenCalledWith("/api/series/s1/exports/availability");

    // Flip hasTranscript from false to true while processed remains false -> must re-fetch!
    rerender(
      <WorkspaceProvider host={host}>
        <WorkspaceReadingPane
          {...baseProps}
          activeSeries={{
            id: "s1",
            title: "课程",
            videos: [{ id: "v1", title: "第一讲", processed: false, hasTranscript: true }],
          }}
        />
      </WorkspaceProvider>,
    );

    await waitFor(() => expect(fetchJson).toHaveBeenCalledTimes(2));
  });
});
