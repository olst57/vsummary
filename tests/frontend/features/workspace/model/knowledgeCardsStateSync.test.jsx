import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useReducer } from "react";
import { describe, expect, it, vi } from "vitest";

import { createWorkspaceChatActions } from "@workspace/workspace/model/workspaceChatActions";
import { createWorkspaceContentActionFactory } from "@workspace/workspace/model/workspaceContentActions";
import { createWorkspaceDataEffects } from "@workspace/workspace/model/useWorkspaceDataEffects";
import { workspaceReducer } from "@workspace/workspace/model/workspaceReducer";
import { createInitialWorkspaceState } from "@workspace/workspace/model/workspaceState";
import { buildWorkspaceToolExportActions } from "@workspace/workspace/ui/workspaceToolExports";
import { toWorkspaceKnowledgeCards } from "@workspace/workspace/model/workspaceViewModel";
import {
  WorkspaceKnowledgeCardsView,
  buildCardMarkdown,
  formatKnowledgeCardKind,
} from "@workspace/workspace/ui/views/WorkspaceKnowledgeCardsView";

function createApiStub(overrides = {}) {
  return {
    checkBackendHealth: vi.fn().mockResolvedValue({ status: "ok" }),
    loadWorkspaceLibrary: vi.fn().mockResolvedValue({ series: [] }),
    loadAgentMemoryStatus: vi.fn().mockResolvedValue({ status: "idle", indexState: "ready", videoStates: {} }),
    loadAgentContextUsage: vi.fn().mockResolvedValue(null),
    loadAgentSessionRecovery: vi.fn().mockResolvedValue({ restored: false, messages: [] }),
    loadVideoGenerationStatus: vi.fn().mockResolvedValue({ snapshot: { status: "idle" }, jobId: null }),
    loadSeriesGenerationStatus: vi.fn().mockResolvedValue({ snapshot: { status: "idle" }, jobId: null }),
    loadVideoTools: vi.fn().mockResolvedValue({
      overview: { id: "overview", available: true, generated: true, status: "ready" },
      mindmap: { id: "mindmap", available: true, generated: false, status: "available" },
      knowledgeCards: { id: "knowledge-cards", available: true, generated: false, status: "available" },
      aiSummary: { id: "ai-summary", available: true, generated: false, status: "available" },
      studyPlan: { id: "study-plan", available: true, generated: false, status: "available" },
    }),
    loadVideoSummary: vi.fn().mockResolvedValue({ title: "S", chapters: [] }),
    loadVideoAiSummary: vi.fn().mockResolvedValue(null),
    loadVideoMindmap: vi.fn().mockResolvedValue(null),
    loadSeriesMindmap: vi.fn().mockResolvedValue(null),
    loadVideoKnowledgeCards: vi.fn().mockResolvedValue({
      seriesId: "s1",
      videoId: "v1",
      title: "Video 1",
      cards: [{ id: "c1", title: "Card 1", kind: "concept", summary: "Summary", details: "Details", tags: [], keywords: [], relatedCardIds: [] }],
    }),
    loadVideoNotes: vi.fn().mockResolvedValue({ notes: [] }),
    subscribeDurableJobProgress: vi.fn(() => () => {}),
    subscribeSeriesGenerationProgress: vi.fn(() => () => {}),
    generateVideoKnowledgeCards: vi.fn().mockResolvedValue({ jobId: "job-kc-1", status: "queued" }),
    updateVideoSummary: vi.fn().mockResolvedValue({ title: "Updated", chapters: [] }),
    updateVideoTranscript: vi.fn().mockResolvedValue({ status: "ok" }),
    ...overrides,
  };
}

describe("Knowledge cards state isolation, recovery, invalidation, export gating, and error retry (Batch 1)", () => {
  it("isolates generating state across video/series switches, restores on switch-back, tracks jobId, deduplicates SSE, and preserves out-of-scope reference identity (BUG-02)", async () => {
    let sseCount = 0;
    const listeners = [];
    const api = createApiStub({
      subscribeDurableJobProgress: (jobId, cb) => {
        sseCount += 1;
        listeners.push({ jobId, cb });
        return () => {};
      },
    });

    let state = {
      ...createInitialWorkspaceState(),
      selectedContextType: "video",
      selectedSeriesId: "s1",
      selectedVideoId: "v1",
      tools: {
        overview: { id: "overview", available: true, generated: true, status: "ready" },
        knowledgeCards: { id: "knowledge-cards", available: true, generated: false, status: "available" },
      },
    };
    const dispatch = (action) => {
      state = workspaceReducer(state, action);
    };
    const createActions = createWorkspaceContentActionFactory(api);

    await createActions({ state, dispatch, selectedVideo: { id: "v1" } }).onGenerateKnowledgeCards();
    expect(state.knowledgeCardsGenerating).toBe(true);
    expect(sseCount).toBe(1);

    // Switching to another video or series must NOT bleed v1's generating state.
    dispatch({ type: "video_selected", seriesId: "s1", videoId: "v2" });
    expect(state.knowledgeCardsGenerating).toBe(false);
    expect(state.knowledgeCardsGenerationProgress).toBeNull();

    dispatch({ type: "series_context_selected" });
    expect(state.knowledgeCardsGenerating).toBe(false);
    expect(state.knowledgeCardsGenerationProgress).toBeNull();

    // Clearing loaded cards on v2/series must NOT wipe v1's tracked generation.
    dispatch({ type: "knowledge_cards_cleared" });

    // Switching back to v1 restores generating state immediately.
    dispatch({ type: "video_selected", seriesId: "s1", videoId: "v1" });
    expect(state.knowledgeCardsGenerating).toBe(true);
    expect(state.knowledgeCardsGenerationProgress?.status).toBe("running");

    // Live SSE progress updates generationNotice with real jobId and keeps generating true.
    await listeners[0].cb({
      status: "running",
      stage: "reasoning_stepdown",
      progress: 50,
      detail: "已降级思考强度",
      notices: ["已降级思考强度"],
    });
    expect(state.knowledgeCardsGenerating).toBe(true);
    expect(state.generationNotice?.jobId).toBe("job-kc-1");

    // Clicking Generate again for the same jobId must NOT open a duplicate SSE stream.
    await createActions({ state, dispatch, selectedVideo: { id: "v1" } }).onGenerateKnowledgeCards();
    expect(sseCount).toBe(1);

    // Out-of-scope progress for an untracked video must preserve strict reference identity.
    const beforeUntracked = state;
    const afterUntracked = workspaceReducer(state, {
      type: "knowledge_cards_generation_progress_updated",
      seriesId: "s1",
      videoId: "v-untracked",
      jobId: "job-other",
      snapshot: { status: "running", progress: 10 },
    });
    expect(afterUntracked).toBe(beforeUntracked);

    // Completing v1 while viewing v2 cleans v1's tracked entry without touching v2.
    dispatch({ type: "video_selected", seriesId: "s1", videoId: "v2" });
    await listeners[0].cb({ status: "completed", stage: "completed", progress: 100 });
    expect(state.knowledgeCardsGenerationByKey["video:s1/v1"]).toBeUndefined();
    expect(state.knowledgeCardsGenerating).toBe(false);

    // Subsequent regeneration on v1 can open a fresh SSE subscription cleanly.
    dispatch({ type: "video_selected", seriesId: "s1", videoId: "v1" });
    await createActions({ state, dispatch, selectedVideo: { id: "v1" } }).onGenerateKnowledgeCards();
    expect(sseCount).toBe(2);

    // Switching away to v2 and having v1 fail in background clears v1's tracked key while leaving v2 untouched.
    dispatch({ type: "video_selected", seriesId: "s1", videoId: "v2" });
    expect(state.knowledgeCardsGenerationByKey["video:s1/v1"]).toBeDefined();
    const prevV2Error = state.error;
    await listeners[1].cb({ status: "failed", stage: "failed", error: "后台失败" });
    expect(state.knowledgeCardsGenerationByKey["video:s1/v1"]).toBeUndefined();
    expect(state.knowledgeCardsGenerating).toBe(false);
    expect(state.error).toBe(prevV2Error);

    // Clearing an untracked out-of-scope video must keep strict state reference identity.
    const beforeClearedUntracked = state;
    const afterClearedUntracked = workspaceReducer(state, {
      type: "knowledge_cards_generation_progress_cleared",
      seriesId: "s1",
      videoId: "v-untracked",
    });
    expect(afterClearedUntracked).toBe(beforeClearedUntracked);
  });

  it("recovers running generate_video_knowledge_cards job from workspaceActiveJobs and does not wipe generating state on knowledge_cards_cleared (BUG-03)", async () => {
    const sseListeners = [];
    const library = {
      series: [{ id: "s1", title: "S1", videos: [{ id: "v1", title: "V1", processed: true }] }],
    };
    const api = createApiStub({
      loadWorkspaceLibrary: vi.fn().mockResolvedValue(library),
      subscribeDurableJobProgress: vi.fn((jobId, cb) => {
        sseListeners.push({ jobId, cb });
        return () => {};
      }),
      loadVideoTools: vi.fn().mockResolvedValue({
        overview: { id: "overview", available: true, generated: true, status: "ready" },
        knowledgeCards: { id: "knowledge-cards", available: true, generated: false, status: "running" },
        mindmap: { id: "mindmap", available: true, generated: false, status: "available" },
        aiSummary: { id: "ai-summary", available: true, generated: false, status: "available" },
      }),
    });
    const useEffects = createWorkspaceDataEffects(api);
    let latestState = null;

    function Harness() {
      const [state, dispatch] = useReducer(workspaceReducer, {
        ...createInitialWorkspaceState(),
        backendReady: true,
        library,
        selectedContextType: "video",
        selectedSeriesId: "s1",
        selectedVideoId: "v1",
        workspaceActiveJobs: [
          {
            job_id: "job-kc-recovered",
            operation: "generate_video_knowledge_cards",
            resource: { type: "video", id: "v1" },
            status: "running",
          },
        ],
      });
      latestState = state;
      useEffects(state, dispatch);
      return null;
    }

    render(<Harness />);

    await waitFor(() => {
      expect(api.subscribeDurableJobProgress).toHaveBeenCalledWith("job-kc-recovered", expect.any(Function));
    });

    await act(async () => {
      await sseListeners[0].cb({ status: "running", stage: "generate", progress: 40, detail: "生成中" });
    });
    expect(latestState.knowledgeCardsGenerating).toBe(true);

    // Even after tools load with generated:false (triggering knowledge_cards_cleared), generating state stays active.
    await waitFor(() => {
      expect(latestState.tools?.knowledgeCards?.status).toBe("running");
    });
    expect(latestState.knowledgeCardsGenerating).toBe(true);

    await act(async () => {
      await sseListeners[0].cb({ status: "completed", stage: "completed", progress: 100 });
    });
    await waitFor(() => {
      expect(latestState.knowledgeCardsGenerating).toBe(false);
      expect(latestState.knowledgeCards?.cards).toHaveLength(1);
    });
  });

  it("clears stale knowledgeCards and mindmap and refreshes tools after onUpdateSummary and onUpdateTranscript (BUG-04)", async () => {
    const library = {
      series: [{ id: "s1", title: "S1", videos: [{ id: "v1", title: "V1", processed: true }] }],
    };
    const refreshedTools = {
      overview: { id: "overview", available: true, generated: true, status: "ready" },
      knowledgeCards: { id: "knowledge-cards", available: true, generated: false, status: "available" },
      mindmap: { id: "mindmap", available: true, generated: false, status: "available" },
      studyPlan: { id: "study-plan", available: true, generated: false, status: "available" },
    };
    const api = createApiStub({
      loadWorkspaceLibrary: vi.fn().mockResolvedValue(library),
      loadVideoTools: vi.fn().mockResolvedValue(refreshedTools),
    });

    let state = {
      ...createInitialWorkspaceState(),
      library,
      selectedContextType: "video",
      selectedSeriesId: "s1",
      selectedVideoId: "v1",
      tools: {
        overview: { id: "overview", available: true, generated: true, status: "ready" },
        knowledgeCards: { id: "knowledge-cards", available: true, generated: true, status: "ready" },
        mindmap: { id: "mindmap", available: true, generated: true, status: "ready" },
        studyPlan: { id: "study-plan", available: true, generated: true, status: "ready" },
      },
      knowledgeCards: {
        seriesId: "s1",
        videoId: "v1",
        title: "V1",
        cards: [{ id: "c1", title: "Stale", kind: "concept", summary: "S", details: "D", tags: [], keywords: [], relatedCardIds: [] }],
      },
      mindmap: { id: "root", title: "Stale Map", children: [] },
    };
    const dispatch = (action) => {
      state = workspaceReducer(state, action);
    };
    const createActions = createWorkspaceContentActionFactory(api);

    await createActions({ state, dispatch, selectedVideo: library.series[0].videos[0] }).onUpdateSummary("# Updated");
    expect(state.knowledgeCards).toBeNull();
    expect(state.mindmap).toBeNull();
    expect(state.tools.knowledgeCards.generated).toBe(false);
    expect(state.tools.mindmap.generated).toBe(false);
    expect(state.tools.studyPlan.generated).toBe(false);
    expect(api.loadVideoTools).toHaveBeenCalledWith("s1", "v1");

    const exportActions = buildWorkspaceToolExportActions({
      activeSeries: library.series[0],
      selectedVideo: library.series[0].videos[0],
      tools: state.tools,
      knowledgeCards: state.knowledgeCards,
      toolId: "knowledge-cards",
    });
    expect(exportActions[0].enabled).toBe(false);

    // Repeat verification for onUpdateTranscript.
    state = {
      ...state,
      tools: {
        ...state.tools,
        knowledgeCards: { id: "knowledge-cards", available: true, generated: true, status: "ready" },
      },
      knowledgeCards: { seriesId: "s1", videoId: "v1", title: "V1", cards: [{ id: "c2", title: "Old" }] },
    };
    await createActions({ state, dispatch, selectedVideo: library.series[0].videos[0] }).onUpdateTranscript("00:00 hello");
    expect(state.knowledgeCards).toBeNull();
    expect(state.tools.knowledgeCards.generated).toBe(false);
  });

  it("disables exports when loaded cards are empty or series export availability reports zero artifacts (BUG-07)", () => {
    let state = {
      ...createInitialWorkspaceState(),
      selectedContextType: "video",
      selectedSeriesId: "s1",
      selectedVideoId: "v1",
      tools: {
        knowledgeCards: { id: "knowledge-cards", available: true, generated: false, status: "available" },
      },
    };
    state = workspaceReducer(state, {
      type: "knowledge_cards_loaded",
      seriesId: "s1",
      videoId: "v1",
      cards: { seriesId: "s1", videoId: "v1", title: "V1", cards: [] },
    });
    expect(state.tools.knowledgeCards.generated).toBe(false);

    const singleExport = buildWorkspaceToolExportActions({
      activeSeries: { id: "s1", title: "S1", videos: [{ id: "v1", processed: true }] },
      selectedVideo: { id: "v1", title: "V1" },
      tools: { knowledgeCards: { available: true, generated: true } },
      knowledgeCards: { seriesId: "s1", videoId: "v1", title: "V1", cards: [] },
      toolId: "knowledge-cards",
    });
    expect(singleExport[0].enabled).toBe(false);

    const emptySeriesExports = buildWorkspaceToolExportActions({
      activeSeries: { id: "s1", title: "Empty", videos: [{ id: "v1", processed: false }] },
      toolId: "series-overview",
    });
    expect(emptySeriesExports.every((item) => item.enabled === false)).toBe(true);

    const availabilityExports = buildWorkspaceToolExportActions({
      activeSeries: { id: "s1", title: "S1", videos: [{ id: "v1", processed: true }] },
      seriesExportAvailability: {
        status: "ready",
        kinds: {
          mixed: { available: 1, total: 1 },
          "knowledge-cards": { available: 0, total: 1 },
          mindmaps: { available: 0, total: 1 },
        },
      },
      toolId: "series-overview",
    });
    expect(availabilityExports.find((a) => a.href.endsWith("/mixed.zip"))?.enabled).toBe(true);
    expect(availabilityExports.find((a) => a.href.endsWith("/knowledge-cards.zip"))?.enabled).toBe(false);
    expect(availabilityExports.find((a) => a.href.endsWith("/mindmaps.zip"))?.enabled).toBe(false);
  });

  it("shows dedicated load error with manual retry nonce without auto-looping, avoids tools-loading flash, and resets stale feedback on content refresh (BUG-08 / BUG-11)", async () => {
    const library = {
      series: [{ id: "s1", title: "S1", videos: [{ id: "v1", title: "V1", processed: true }] }],
    };
    const loadVideoKnowledgeCards = vi
      .fn()
      .mockRejectedValueOnce(new Error("网络异常"))
      .mockResolvedValueOnce({
        seriesId: "s1",
        videoId: "v1",
        title: "V1",
        cards: [{ id: "c1", title: "Recovered", kind: "concept", summary: "S", details: "D", tags: [], keywords: [], relatedCardIds: [] }],
      });
    const api = createApiStub({
      loadWorkspaceLibrary: vi.fn().mockResolvedValue(library),
      loadVideoKnowledgeCards,
      loadVideoTools: vi.fn().mockResolvedValue({
        overview: { id: "overview", available: true, generated: true, status: "ready" },
        knowledgeCards: { id: "knowledge-cards", available: false, generated: true, status: "ready" },
        mindmap: { id: "mindmap", available: true, generated: false, status: "available" },
        aiSummary: { id: "ai-summary", available: true, generated: false, status: "available" },
      }),
    });
    const useEffects = createWorkspaceDataEffects(api);
    let latestState = null;

    function Harness() {
      const [state, dispatch] = useReducer(workspaceReducer, {
        ...createInitialWorkspaceState(),
        backendReady: true,
        library,
        selectedContextType: "video",
        selectedSeriesId: "s1",
        selectedVideoId: "v1",
      });
      latestState = state;
      useEffects(state, dispatch);
      return (
        <WorkspaceKnowledgeCardsView
          tools={state.tools}
          toolsLoading={state.toolsLoading}
          knowledgeCards={state.knowledgeCards}
          knowledgeCardsLoadError={state.knowledgeCardsLoadError}
          knowledgeCardsGenerating={state.knowledgeCardsGenerating}
          knowledgeCardsGenerationProgress={state.knowledgeCardsGenerationProgress}
          knowledgeCardsFeedback={state.knowledgeCardsFeedback}
          knowledgeCardsLoading={state.knowledgeCardsLoading}
          onGenerateKnowledgeCards={() => {}}
          onRetryLoadKnowledgeCards={() => dispatch({ type: "knowledge_cards_reload_requested" })}
          onClearKnowledgeCardsFeedback={() => dispatch({ type: "knowledge_cards_feedback_cleared" })}
        />
      );
    }

    render(<Harness />);

    await waitFor(() => {
      expect(screen.getByText("知识卡片加载失败")).toBeTruthy();
      expect(screen.getByText("网络异常")).toBeTruthy();
    });
    // Must NOT loop automatically after failure.
    expect(loadVideoKnowledgeCards).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: "重试加载" }));
    await waitFor(() => {
      expect(screen.getByText("Recovered")).toBeTruthy();
    });
    expect(loadVideoKnowledgeCards).toHaveBeenCalledTimes(2);

    // BUG-11: video_generation_content_refreshed resets stale knowledgeCardsFeedback & generating state.
    const refreshed = workspaceReducer(
      {
        ...latestState,
        knowledgeCardsGenerating: true,
        knowledgeCardsGenerationProgress: { status: "running", progress: 80 },
        knowledgeCardsFeedback: { tone: "success", message: "旧提示" },
      },
      {
        type: "video_generation_content_refreshed",
        seriesId: "s1",
        videoId: "v1",
        library: latestState.library,
        tools: latestState.tools,
        knowledgeCards: { seriesId: "s1", videoId: "v1", title: "V1", cards: [] },
        knowledgeCardsError: "",
      },
    );
    expect(refreshed.knowledgeCardsFeedback).toBeNull();
    expect(refreshed.knowledgeCardsGenerating).toBe(false);
    expect(refreshed.knowledgeCardsGenerationProgress).toBeNull();
  });

  it("renders loading state instead of '需要先生成 AI 概括' while tools are still loading (BUG-08)", () => {
    render(
      <WorkspaceKnowledgeCardsView
        tools={null}
        toolsLoading
        knowledgeCards={null}
        knowledgeCardsLoadError=""
        knowledgeCardsGenerating={false}
        knowledgeCardsGenerationProgress={null}
        knowledgeCardsFeedback={null}
        knowledgeCardsLoading={false}
        onGenerateKnowledgeCards={() => {}}
        onRetryLoadKnowledgeCards={() => {}}
        onClearKnowledgeCardsFeedback={() => {}}
      />,
    );
    expect(screen.getByText("载入知识卡片")).toBeTruthy();
    expect(screen.queryByText("需要先生成 AI 概括")).toBeNull();
  });

  it("flattens single-line newlines in buildCardMarkdown and tolerates legacy empty summary/details in toWorkspaceKnowledgeCards (BUG-05 / BUG-06)", () => {
    const md = buildCardMarkdown({
      title: "主标题\n## 伪造标题",
      kind: "concept\n- 注入",
      tags: ["标签1\n- 注入"],
      keywords: ["关键词1\n第二行"],
      summary: "摘要内容",
      details: "第一段\n\n- 列表项",
    });
    expect(md).toContain("## 主标题 ## 伪造标题");
    expect(md).toContain("- 类型：concept - 注入");
    expect(md).toContain("- 标签：标签1 - 注入");
    expect(md).toContain("- 关键词：关键词1 第二行");
    expect(md).toContain("第一段\n\n- 列表项");

    expect(formatKnowledgeCardKind("concept")).toBe("概念");
    expect(formatKnowledgeCardKind("METHOD")).toBe("方法");
    expect(formatKnowledgeCardKind("insight")).toBe("观点");
    expect(formatKnowledgeCardKind("custom")).toBe("custom");
    expect(formatKnowledgeCardKind("   ")).toBe("");

    expect(buildCardMarkdown({ title: "概念卡", kind: "concept", summary: "S", details: "D" })).toContain("- 类型：概念");
    expect(buildCardMarkdown({ title: "方法卡", kind: "method", summary: "S", details: "D" })).toContain("- 类型：方法");
    expect(buildCardMarkdown({ title: "观点卡", kind: "insight", summary: "S", details: "D" })).toContain("- 类型：观点");

    const parsed = toWorkspaceKnowledgeCards({
      series_id: "s1",
      video_id: "v1",
      title: "旧视频",
      cards: [
        {
          id: "c-legacy",
          title: "旧卡片",
          kind: "",
          summary: "",
          details: "",
          tags: "单标签",
          keywords: [123, null, "有效词"],
          related_card_ids: null,
        },
      ],
    });
    expect(parsed.cards).toHaveLength(1);
    expect(parsed.cards[0].kind).toBe("concept");
    expect(parsed.cards[0].tags).toEqual(["单标签"]);
    expect(parsed.cards[0].keywords).toEqual(["有效词"]);
  });

  it("triggers tool_focus_requested('knowledge-cards') with unique nonce and consumes cleanly on Agent open_knowledge_cards (BUG-09)", async () => {
    let state = {
      ...createInitialWorkspaceState(),
      selectedContextType: "video",
      selectedSeriesId: "s1",
      selectedVideoId: "v1",
      chatScopeKey: "video|s1|v1",
      chatBaseScopeKey: "video|s1|v1",
      library: {
        series: [{ id: "s1", title: "S1", videos: [{ id: "v1", title: "V1", processed: true }] }],
      },
    };
    const dispatch = (action) => {
      state = workspaceReducer(state, action);
    };
    const makeChat = (toolPayload) => createWorkspaceChatActions({
      api: {
        streamAgentChat: async (_sid, _msg, _ctx, onEvent) => {
          await onEvent({
            type: "tool_completed",
            payload: toolPayload,
          });
          await onEvent({ type: "answer_completed", payload: { content: "done" } });
        },
        loadAgentContextUsage: async () => null,
        clearAgentSession: async () => {},
      },
      state,
      dispatch,
      contentActions: {},
      chatAbortControllerRef: { current: new Map() },
      currentChatScopeKeyRef: { current: state.chatScopeKey },
    });

    // Error status must NOT trigger focus.
    await makeChat({ tool_name: "open_knowledge_cards", status: "error", payload: { action: "open_knowledge_cards" } }).onSubmitChat("打开");
    expect(state.toolFocusRequest).toBeNull();

    // Success status dispatches focus request with unique nonce.
    await makeChat({ tool_name: "open_knowledge_cards", status: "ok", payload: { action: "open_knowledge_cards" } }).onSubmitChat("打开知识卡片");
    const firstReq = state.toolFocusRequest;
    expect(firstReq?.toolId).toBe("knowledge-cards");
    expect(typeof firstReq?.requestId).toBe("string");

    dispatch({ type: "tool_focus_consumed", requestId: firstReq.requestId });
    expect(state.toolFocusRequest).toBeNull();

    await makeChat({ tool_name: "open_knowledge_cards", status: "ok", payload: { action: "open_knowledge_cards" } }).onSubmitChat("再次打开知识卡片");
    const secondReq = state.toolFocusRequest;
    expect(secondReq?.toolId).toBe("knowledge-cards");
    expect(secondReq?.requestId).not.toBe(firstReq.requestId);
  });

  it("applies narrow-pane overflow protection and renders compact safe Markdown details without XSS (BUG-10)", () => {
    const { container } = render(
      <WorkspaceKnowledgeCardsView
        tools={{ knowledgeCards: { available: true, generated: true, status: "ready" } }}
        knowledgeCards={{
          seriesId: "s1",
          videoId: "v1",
          title: "Demo",
          cards: [
            {
              id: "c-md",
              title: "VeryLongUnbreakableIdentifierForNarrowMosaicPaneCheck",
              kind: "concept",
              summary: "第一行摘要\n第二行摘要",
              details:
                "包含 **加粗术语** 与 `inline_code`。\n\n- 要点一\n- [安全链接](https://example.com/very/long/path/segment)\n- [恶意链接](javascript:alert(1))\n\n| 列一 | 列二 | 列三 |\n| --- | --- | --- |\n| VeryLongCellValue1 | VeryLongCellValue2 | VeryLongCellValue3 |\n\n```python\nprint('long_code_block_line')\n```\n\n<script>window.__xss=1</script>",
              tags: ["VeryLongTagNameWithoutSpacesForOverflowProtection"],
              keywords: [],
              relatedCardIds: [],
            },
            {
              id: "c-method",
              title: "方法论卡片",
              kind: "method",
              summary: "方法摘要",
              details: "方法详情",
              tags: [],
              keywords: [],
              relatedCardIds: [],
            },
            {
              id: "c-insight",
              title: "观点卡片",
              kind: "insight",
              summary: "观点摘要",
              details: "观点详情",
              tags: [],
              keywords: [],
              relatedCardIds: [],
            },
          ],
        }}
        knowledgeCardsGenerating={false}
        knowledgeCardsGenerationProgress={null}
        knowledgeCardsFeedback={null}
        knowledgeCardsLoading={false}
        onGenerateKnowledgeCards={() => {}}
        onClearKnowledgeCardsFeedback={() => {}}
      />,
    );

    expect(screen.getByText("概念")).toBeTruthy();
    expect(screen.getByText("方法")).toBeTruthy();
    expect(screen.getByText("观点")).toBeTruthy();
    expect(screen.queryByText("concept")).toBeNull();
    expect(screen.queryByText("method")).toBeNull();
    expect(screen.queryByText("insight")).toBeNull();

    const article = container.querySelector("article");
    expect(article?.className).toContain("min-w-0");
    expect(article?.className).toContain("overflow-hidden");

    const heading = container.querySelector("h3");
    expect(heading?.className).toContain("break-words");

    expect(container.querySelector("strong")?.textContent).toBe("加粗术语");
    expect(container.querySelector("code")?.textContent).toBe("inline_code");
    expect(container.querySelectorAll("li").length).toBe(3);

    // Raw HTML <script> must NEVER be injected into the DOM, and javascript: links must be neutralized.
    expect(container.querySelector("script")).toBeNull();
    const safeLink = screen.getByRole("link", { name: "安全链接" });
    expect(safeLink.getAttribute("href")).toBe("https://example.com/very/long/path/segment");
    expect(safeLink.getAttribute("target")).toBe("_blank");
    expect(safeLink.getAttribute("rel")).toBe("noopener noreferrer");
    const links = Array.from(container.querySelectorAll("a"));
    expect(links.some((a) => (a.getAttribute("href") || "").toLowerCase().startsWith("javascript:"))).toBe(false);

    // Code block <pre> and GFM <table> must have horizontal scroll protection inside overflow-hidden cards.
    const pre = container.querySelector("pre");
    expect(pre?.className).toContain("overflow-x-auto");
    const table = container.querySelector("table");
    expect(table).toBeTruthy();
    expect(table?.parentElement?.className).toContain("overflow-x-auto");
  });
});
