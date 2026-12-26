import { act, render, waitFor } from "@testing-library/react";
import { useReducer } from "react";
import { describe, expect, it, vi } from "vitest";

import { createWorkspaceChatActions } from "@workspace/workspace/model/workspaceChatActions";
import { createWorkspaceContentActionFactory } from "@workspace/workspace/model/workspaceContentActions";
import { createWorkspaceDataEffects } from "@workspace/workspace/model/useWorkspaceDataEffects";
import { workspaceReducer } from "@workspace/workspace/model/workspaceReducer";
import { createInitialWorkspaceState } from "@workspace/workspace/model/workspaceState";
import { findChapterForNode, hasMindmapTimeAnchor } from "@workspace/workspace/model/workspaceTree";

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
      overview: { available: true, generated: true },
      mindmap: { available: true, generated: true },
      knowledgeCards: { available: true, generated: false },
      aiSummary: { available: true, generated: false },
    }),
    loadVideoSummary: vi.fn().mockResolvedValue({ title: "S", chapters: [] }),
    loadVideoAiSummary: vi.fn().mockResolvedValue(null),
    loadVideoMindmap: vi.fn().mockResolvedValue({ id: "r1", title: "Old", children: [] }),
    loadSeriesMindmap: vi.fn().mockResolvedValue(null),
    loadVideoKnowledgeCards: vi.fn().mockResolvedValue([]),
    loadVideoNotes: vi.fn().mockResolvedValue({ notes: [] }),
    subscribeDurableJobProgress: vi.fn(() => () => {}),
    subscribeSeriesGenerationProgress: vi.fn(() => () => {}),
    generateVideoMindmap: vi.fn().mockResolvedValue({ jobId: "job-mm-1", status: "queued" }),
    generateSeriesMindmap: vi.fn().mockResolvedValue({ jobId: "job-smm-1", status: "queued" }),
    ...overrides,
  };
}

describe("Mindmap state sync, retry safety, and SSE deduplication (BUG-03 / BUG-04 / BUG-08)", () => {
  it("preserves generating state across video switches and deduplicates SSE subscriptions for the same jobId", async () => {
    let sseCount = 0;
    const listeners = [];
    const api = createApiStub({
      subscribeDurableJobProgress: (jobId, cb) => {
        sseCount += 1;
        listeners.push({ jobId, cb });
        return () => {};
      },
      loadVideoMindmap: vi.fn().mockResolvedValue({ id: "root", title: "Done", children: [] }),
    });

    let state = {
      ...createInitialWorkspaceState(),
      selectedContextType: "video",
      selectedSeriesId: "s1",
      selectedVideoId: "v1",
    };
    const dispatch = (action) => {
      state = workspaceReducer(state, action);
    };
    const createActions = createWorkspaceContentActionFactory(api);

    await createActions({ state, dispatch, selectedVideo: { id: "v1" } }).onGenerateMindmap();
    expect(state.generatingMindmapKey).toBe("s1/v1");
    expect(sseCount).toBe(1);

    // Switch away to v2 and back to v1 while job is still running.
    dispatch({ type: "video_selected", seriesId: "s1", videoId: "v2" });
    expect(state.generatingMindmapKey).toBeNull();
    dispatch({ type: "video_selected", seriesId: "s1", videoId: "v1" });
    expect(state.generatingMindmapKey).toBe("s1/v1");

    // Live SSE progress arrives and keeps/restores generatingMindmapKey.
    await listeners[0].cb({ status: "running", stage: "generate", progress: 50, detail: "正在生成思维导图" });
    expect(state.mindmapGenerationProgress.progress).toBe(50);
    expect(state.generatingMindmapKey).toBe("s1/v1");

    // Clicking generate again for the same jobId must NOT open a duplicate SSE stream.
    await createActions({ state, dispatch, selectedVideo: { id: "v1" } }).onGenerateMindmap();
    expect(sseCount).toBe(1);

    // Completing the job clears generating state and releases the dedup key.
    await listeners[0].cb({ status: "completed", stage: "completed", progress: 100 });
    expect(state.generatingMindmapKey).toBeNull();
    expect(state.mindmap?.title).toBe("Done");

    // A subsequent regeneration can subscribe cleanly again.
    await createActions({ state, dispatch, selectedVideo: { id: "v1" } }).onGenerateMindmap();
    expect(sseCount).toBe(2);
  });

  it("preserves series mindmap generating state across scope switches and deduplicates SSE", async () => {
    let sseCount = 0;
    const listeners = [];
    const api = createApiStub({
      subscribeDurableJobProgress: (jobId, cb) => {
        sseCount += 1;
        listeners.push({ jobId, cb });
        return () => {};
      },
      loadSeriesMindmap: vi.fn().mockResolvedValue({ id: "sroot", title: "Series Map", children: [] }),
    });

    let state = {
      ...createInitialWorkspaceState(),
      selectedContextType: "series",
      selectedSeriesId: "s1",
      selectedVideoId: null,
    };
    const dispatch = (action) => {
      state = workspaceReducer(state, action);
    };
    const createActions = createWorkspaceContentActionFactory(api);

    await createActions({ state, dispatch, selectedVideo: null }).onGenerateSeriesMindmap();
    expect(state.generatingSeriesMindmap).toBe(true);
    expect(sseCount).toBe(1);

    dispatch({ type: "video_selected", seriesId: "s1", videoId: "v1" });
    expect(state.generatingSeriesMindmap).toBe(false);
    dispatch({ type: "series_context_selected" });
    expect(state.generatingSeriesMindmap).toBe(true);

    await createActions({ state, dispatch, selectedVideo: null }).onGenerateSeriesMindmap();
    expect(sseCount).toBe(1);

    await listeners[0].cb({ status: "completed", stage: "completed", progress: 100 });
    expect(state.generatingSeriesMindmap).toBe(false);
    expect(state.seriesMindmap?.title).toBe("Series Map");
  });

  it("reloads mindmap when a completed content job updates and never enters an infinite retry loop on load failure", async () => {
    let mindmapCall = 0;
    const loadVideoMindmap = vi.fn().mockImplementation(async () => {
      mindmapCall += 1;
      if (mindmapCall === 1) {
        return { id: "r1", title: "Old Mindmap", children: [] };
      }
      if (mindmapCall === 2) {
        throw new Error("mindmap.title 缺失或不是有效文本。");
      }
      return { id: "r2", title: "Fresh Mindmap", children: [] };
    });

    const library = {
      series: [{ id: "s1", title: "S1", videos: [{ id: "v1", title: "V1", processed: true }] }],
    };
    const api = createApiStub({
      loadWorkspaceLibrary: vi.fn().mockResolvedValue(library),
      loadVideoMindmap,
    });
    const useDataEffects = createWorkspaceDataEffects(api);

    let latestState = null;
    let latestDispatch = null;
    function Harness() {
      const [state, dispatch] = useReducer(workspaceReducer, undefined, () => ({
        ...createInitialWorkspaceState(),
        backendReady: false,
        library,
        selectedContextType: "video",
        selectedSeriesId: "s1",
        selectedVideoId: "v1",
        tools: {
          overview: { available: true, generated: true },
          mindmap: { available: true, generated: true },
          knowledgeCards: { available: true, generated: false },
          aiSummary: { available: true, generated: false },
        },
      }));
      useDataEffects(state, dispatch);
      latestState = state;
      latestDispatch = dispatch;
      return null;
    }

    render(<Harness />);

    await waitFor(() => {
      expect(latestState.mindmap?.title).toBe("Old Mindmap");
    });
    expect(loadVideoMindmap).toHaveBeenCalledTimes(1);

    // Simulate a completed series/video content job without contentRefreshed -> must trigger mindmap reload.
    act(() => {
      latestDispatch({
        type: "generation_status_loaded",
        taskKey: "video:s1/v1",
        mode: "video",
        seriesId: "s1",
        videoId: "v1",
        jobId: "job-regen-1",
        snapshot: { status: "completed", stage: "completed", progress: 100 },
        subscriptionActive: false,
        contentRefreshed: false,
      });
    });

    // Call #2 fails -> records mindmapLoadError and MUST NOT loop.
    await waitFor(() => {
      expect(latestState.mindmapLoadError).toBe("mindmap.title 缺失或不是有效文本。");
    });
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(loadVideoMindmap).toHaveBeenCalledTimes(2);

    // Explicit manual retry increments nonce and fetches call #3.
    act(() => {
      latestDispatch({ type: "mindmap_reload_requested" });
    });

    await waitFor(() => {
      expect(latestState.mindmap?.title).toBe("Fresh Mindmap");
      expect(latestState.mindmapLoadError).toBe("");
    });
    expect(loadVideoMindmap).toHaveBeenCalledTimes(3);
  });

  it("refreshes mindmap atomically on video_generation_content_refreshed", () => {
    const baseState = {
      ...createInitialWorkspaceState(),
      selectedContextType: "video",
      selectedSeriesId: "s1",
      selectedVideoId: "v1",
      mindmap: { id: "old", title: "Old Mindmap", children: [] },
    };
    const next = workspaceReducer(baseState, {
      type: "video_generation_content_refreshed",
      seriesId: "s1",
      videoId: "v1",
      library: { series: [] },
      tools: { overview: { generated: true }, mindmap: { generated: true } },
      summary: { title: "New", chapters: [] },
      aiSummary: null,
      mindmap: { id: "new", title: "New Mindmap", children: [] },
      knowledgeCards: [{ id: "kc1" }],
    });
    expect(next.mindmap?.title).toBe("New Mindmap");
    expect(next.selectedNodeId).toBe("new");
    expect(next.knowledgeCards).toEqual([{ id: "kc1" }]);
  });
});

describe("Mindmap node anchors, cross-chapter matching, and Agent tool focus (BUG-13 / BUG-16)", () => {
  it("guards unanchored (0, 0) / null / NaN nodes while allowing Chapter 1 (0, end > 0) and clamped (start > 0, start)", () => {
    expect(hasMindmapTimeAnchor(null)).toBe(false);
    expect(hasMindmapTimeAnchor({ start_seconds: null, end_seconds: 10 })).toBe(false);
    expect(hasMindmapTimeAnchor({ start_seconds: Number.NaN, end_seconds: 10 })).toBe(false);
    expect(hasMindmapTimeAnchor({ start_seconds: 0, end_seconds: 0 })).toBe(false);
    expect(hasMindmapTimeAnchor({ start_seconds: 0, end_seconds: null })).toBe(false);
    expect(hasMindmapTimeAnchor({ start_seconds: 0, end_seconds: 120 })).toBe(true);
    expect(hasMindmapTimeAnchor({ start_seconds: 42, end_seconds: 42 })).toBe(true);
    expect(hasMindmapTimeAnchor({ start_seconds: 15, end_seconds: 30 })).toBe(true);

    const chapters = [
      { id: "ch1", start_seconds: 0, end_seconds: 100 },
      { id: "ch2", start_seconds: 100, end_seconds: 200 },
    ];
    expect(findChapterForNode(chapters, { start_seconds: 0, end_seconds: 0 })).toBeNull();
    expect(findChapterForNode(chapters, { start_seconds: 0, end_seconds: 60 })?.id).toBe("ch1");
    expect(findChapterForNode(chapters, { start_seconds: 50, end_seconds: 50 })?.id).toBe("ch1");
    expect(findChapterForNode(chapters, { start_seconds: 50, end_seconds: 150 })?.id).toBe("ch1");
    expect(findChapterForNode(chapters, { start_seconds: 120, end_seconds: 250 })?.id).toBe("ch2");
  });

  it("focuses mindmap panel on successful open_mindmap/generate_mindmap with unique nonce and ignores failed tools", async () => {
    const dispatched = [];
    const onGenerateMindmap = vi.fn();
    const onGenerateSeriesMindmap = vi.fn();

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
      dispatched.push(action);
      state = workspaceReducer(state, action);
    };

    const makeChatActions = (streamEvents) =>
      createWorkspaceChatActions({
        api: {
          streamAgentChat: vi.fn(async (_sessionId, _message, _ctx, onEvent) => {
            for (const event of streamEvents) {
              await onEvent(event);
            }
          }),
          loadAgentContextUsage: vi.fn().mockResolvedValue(null),
          clearAgentSession: vi.fn(),
        },
        state,
        dispatch,
        contentActions: { onGenerateMindmap, onGenerateSeriesMindmap, onGenerateVideo: vi.fn() },
        chatAbortControllerRef: { current: new Map() },
        currentChatScopeKeyRef: { current: state.chatScopeKey },
      });

    // 1. Failed tool must NOT trigger focus or generation.
    await makeChatActions([
      { type: "tool_completed", payload: { tool_name: "open_mindmap", status: "error", payload: { action: "open_mindmap" } } },
      { type: "tool_completed", payload: { tool_name: "generate_mindmap", status: "error", payload: { action: "generate_mindmap" } } },
      { type: "answer_completed", payload: { content: "failed" } },
    ]).onSubmitChat("打开导图");
    expect(state.toolFocusRequest).toBeNull();
    expect(onGenerateMindmap).not.toHaveBeenCalled();

    // 2. Successful open_mindmap in video scope sets toolFocusRequest with unique nonce, and consumption clears it.
    await makeChatActions([
      { type: "tool_completed", payload: { tool_name: "open_mindmap", status: "ok", payload: { action: "open_mindmap" } } },
      { type: "answer_completed", payload: { content: "opened" } },
    ]).onSubmitChat("打开思维导图");
    expect(state.toolFocusRequest?.toolId).toBe("mindmap");
    const firstNonce = state.toolFocusRequest?.requestId;
    expect(typeof firstNonce).toBe("string");

    // Stale consume requestId does not clear current request; matching requestId clears it.
    dispatch({ type: "tool_focus_consumed", requestId: "wrong-id" });
    expect(state.toolFocusRequest?.requestId).toBe(firstNonce);
    dispatch({ type: "tool_focus_consumed", requestId: firstNonce });
    expect(state.toolFocusRequest).toBeNull();

    // 3. Successful generate_mindmap in video scope focuses "mindmap" and triggers onGenerateMindmap.
    await makeChatActions([
      { type: "tool_completed", payload: { tool_name: "generate_mindmap", status: "ok", payload: { action: "generate_mindmap" } } },
      { type: "answer_completed", payload: { content: "generating" } },
    ]).onSubmitChat("生成思维导图");
    expect(state.toolFocusRequest?.toolId).toBe("mindmap");
    expect(state.toolFocusRequest?.requestId).not.toBe(firstNonce);
    expect(onGenerateMindmap).toHaveBeenCalledTimes(1);

    // 4. Series scope targets "series-mindmap" and triggers onGenerateSeriesMindmap.
    state = {
      ...state,
      selectedContextType: "series",
      selectedVideoId: null,
      chatScopeKey: "series|s1",
      chatBaseScopeKey: "series|s1",
      toolFocusRequest: null,
    };
    await makeChatActions([
      { type: "tool_completed", payload: { tool_name: "generate_mindmap", status: "ok", payload: { action: "generate_mindmap" } } },
      { type: "answer_completed", payload: { content: "series generating" } },
    ]).onSubmitChat("生成系列导图");
    expect(state.toolFocusRequest?.toolId).toBe("series-mindmap");
    expect(onGenerateSeriesMindmap).toHaveBeenCalledTimes(1);
  });
});
