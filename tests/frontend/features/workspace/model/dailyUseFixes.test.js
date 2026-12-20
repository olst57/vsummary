import { describe, expect, it, vi } from "vitest";

import { workspaceReducer } from "@workspace/workspace/model/workspaceReducer";
import { createInitialWorkspaceState } from "@workspace/workspace/model/workspaceState";
import { createWorkspaceChatActions } from "@workspace/workspace/model/workspaceChatActions";
import { createWorkspaceContentActionFactory } from "@workspace/workspace/model/workspaceContentActions";
import { createWorkspaceSettingsActions } from "@src/local-features/workspace/model/workspaceSettingsActions";

function baseState(overrides = {}) {
  const initial = createInitialWorkspaceState();
  return {
    ...initial,
    selectedContextType: "video",
    selectedSeriesId: "series-a",
    selectedVideoId: "video-1",
    chatScopeKey: "video:series-a:video-1:s1",
    chatBaseScopeKey: "video:series-a:video-1",
    library: {
      workspace: { id: "ws", title: "WS" },
      series: [
        {
          id: "series-a",
          title: "Series A",
          videos: [{ id: "video-1", title: "V1", processed: true }],
        },
        {
          id: "series-b",
          title: "Series B",
          videos: [{ id: "video-2", title: "V2", processed: true }],
        },
      ],
    },
    ...overrides,
  };
}

describe("Batch 3 daily-use frontend fixes", () => {
  it("preserves state.summary when video_generation_content_refreshed omits summary and updates it when supplied", () => {
    const existingSummary = { title: "Existing", chapters: [] };
    const state = baseState({ summary: existingSummary, summaryLoading: true });

    const kept = workspaceReducer(state, {
      type: "video_generation_content_refreshed",
      seriesId: "series-a",
      videoId: "video-1",
      library: state.library,
      tools: { overview: { generated: true } },
      aiSummary: null,
    });
    expect(kept.summary).toBe(existingSummary);
    expect(kept.summaryLoading).toBe(false);

    const updatedSummary = { title: "Updated", chapters: [{ id: "c1" }] };
    const replaced = workspaceReducer(state, {
      type: "video_generation_content_refreshed",
      seriesId: "series-a",
      videoId: "video-1",
      library: state.library,
      tools: { overview: { generated: true } },
      summary: updatedSummary,
      aiSummary: null,
    });
    expect(replaced.summary).toBe(updatedSummary);
  });

  it("resets generatingSeriesMindmap and generation progress across all scope transitions", () => {
    const generating = baseState({
      selectedContextType: "series",
      selectedVideoId: null,
      generatingSeriesMindmap: true,
      mindmapGenerationProgress: { status: "running", progress: 40 },
      generatingMindmapKey: "series-a:video-1",
      savingNote: true,
      knowledgeCardsGenerating: true,
    });

    for (const action of [
      { type: "series_selected", seriesId: "series-b" },
      { type: "playground_selected", seriesId: "playground" },
      { type: "video_selected", seriesId: "series-a", videoId: "video-1" },
      { type: "series_context_selected" },
      { type: "library_home_selected" },
      { type: "series_mindmap_cleared" },
    ]) {
      const next = workspaceReducer(generating, action);
      expect(next.generatingSeriesMindmap).toBe(false);
    }

    const aiFailed = workspaceReducer(
      baseState({ aiSummaryLoading: true, generatingAiSummary: true }),
      { type: "ai_summary_generation_failed", seriesId: "series-a", videoId: "video-1", message: "boom" },
    );
    expect(aiFailed.aiSummaryLoading).toBe(false);
    expect(aiFailed.generatingAiSummary).toBe(false);
  });

  it("does not let a background chat stream overwrite chatPending for the currently open scope", () => {
    const state = baseState({
      chatScopeKey: "video:series-b:video-2:s1",
      chatPending: false,
    });

    const next = workspaceReducer(state, {
      type: "chat_stream_event_received",
      chatScopeKey: "video:series-a:video-1:s1",
      requestId: 123,
      event: { type: "thinking_delta", payload: { delta: "old stream..." } },
    });
    expect(next.chatPending).toBe(false);
  });

  it("loads fresh workspace settings after Whisper download so concurrent edits are not clobbered", async () => {
    const dispatch = vi.fn();
    const updateWorkspaceSettings = vi.fn().mockImplementation(async (payload) => payload);
    const loadWorkspaceSettings = vi.fn().mockResolvedValue({
      theme: "dark",
      asrModelQuality: "small",
      talkCustomPrompt: "updated during download",
    });

    const actions = createWorkspaceSettingsActions({
      state: {
        ui: {
          theme: "light",
          asrProvider: "faster_whisper",
          asrModelQuality: "medium",
          talkCustomPrompt: "stale prompt",
          runtimeCapabilities: { fasterWhisperAvailable: true },
        },
      },
      dispatch,
      api: {
        downloadFasterWhisperModel: vi.fn().mockResolvedValue({ jobId: "job-1" }),
        loadWorkspaceSettings,
        updateWorkspaceSettings,
        loadFasterWhisperModels: vi.fn().mockResolvedValue([]),
      },
      coreApi: {
        subscribeDurableJobProgress: vi.fn((_jobId, cb) => {
          cb({ status: "completed", progress: 100 });
          return () => {};
        }),
      },
    });

    await actions.onDownloadFasterWhisperModel("medium");

    expect(loadWorkspaceSettings).toHaveBeenCalledTimes(1);
    expect(updateWorkspaceSettings).toHaveBeenCalledWith(
      expect.objectContaining({
        theme: "dark",
        talkCustomPrompt: "updated during download",
        asrModelQuality: "medium",
      }),
    );
  });

  it("skips summary/aiSummary fetches for transcript-only linked videos and catches refresh failures", async () => {
    const dispatch = vi.fn();
    const loadVideoSummary = vi.fn();
    const loadVideoAiSummary = vi.fn();
    const createActions = createWorkspaceContentActionFactory({
      processAgentVideo: vi.fn().mockResolvedValue({ jobId: "job-t", status: "queued" }),
      subscribeDurableJobProgress: vi.fn((_jobId, cb) => {
        queueMicrotask(() => void cb({ status: "completed", progress: 100 }));
        return () => {};
      }),
      loadWorkspaceLibrary: vi.fn().mockResolvedValue({ series: [] }),
      loadVideoTools: vi.fn().mockResolvedValue({
        overview: { generated: false },
        aiSummary: { generated: false },
      }),
      loadVideoSummary,
      loadVideoAiSummary,
    });
    const actions = createActions({
      state: baseState({ processingMode: "transcript" }),
      dispatch,
      selectedVideo: { id: "video-1", title: "V1", isLinked: true },
    });

    await actions.onProcessLinkedVideo();
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(loadVideoSummary).not.toHaveBeenCalled();
    expect(loadVideoAiSummary).not.toHaveBeenCalled();
    expect(dispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "video_generation_content_refreshed",
        summary: null,
        aiSummary: null,
      }),
    );
  });

  it("isolates loadAgentContextUsage errors and ignores tool side effects after switching scopes", async () => {
    const dispatch = vi.fn();
    const currentChatScopeKeyRef = { current: "video:series-a:video-1:s1" };
    const chatAbortControllerRef = { current: null };
    const contentActions = { onGenerateVideo: vi.fn(), onGenerateMindmap: vi.fn() };
    const chatActions = createWorkspaceChatActions({
      api: {
        streamAgentChat: vi.fn(async (_sessionId, _msg, _ctx, onEvent) => {
          // Simulate user switching scope before a tool_completed side effect arrives.
          currentChatScopeKeyRef.current = "video:series-b:video-2:s1";
          await onEvent({ type: "tool_completed", payload: { payload: { seek_seconds: 42 } } });
          await onEvent({ type: "answer_completed", payload: { content: "done" } });
        }),
        loadAgentContextUsage: vi.fn().mockRejectedValue(new Error("usage endpoint down")),
        clearAgentSession: vi.fn(),
      },
      state: baseState(),
      dispatch,
      contentActions,
      chatAbortControllerRef,
      currentChatScopeKeyRef,
    });

    await chatActions.onSubmitChat("hello");

    expect(dispatch).not.toHaveBeenCalledWith(expect.objectContaining({ type: "player_seek_requested" }));
    expect(dispatch).not.toHaveBeenCalledWith(expect.objectContaining({ type: "load_failed" }));
  });

  it("coalesces rapid answer_delta chunks within one animation frame and flushes before completion", async () => {
    const dispatch = vi.fn();
    const queuedFrames = [];
    const origRaf = window.requestAnimationFrame;
    const origCancelRaf = window.cancelAnimationFrame;
    window.requestAnimationFrame = vi.fn((cb) => {
      queuedFrames.push(cb);
      return queuedFrames.length;
    });
    window.cancelAnimationFrame = vi.fn();

    try {
      const chatActions = createWorkspaceChatActions({
        api: {
          streamAgentChat: vi.fn(async (_sessionId, _msg, _ctx, onEvent) => {
            await onEvent({ type: "answer_started", payload: {} });
            await onEvent({ type: "answer_delta", payload: { delta: "Hel" } });
            await onEvent({ type: "answer_delta", payload: { delta: "lo " } });
            await onEvent({ type: "answer_delta", payload: { delta: "world" } });
            expect(dispatch.mock.calls.filter(([action]) => action.event?.type === "answer_delta")).toHaveLength(0);
            queuedFrames.shift()?.();
            expect(dispatch.mock.calls.filter(([action]) => action.event?.type === "answer_delta")).toHaveLength(1);
            await onEvent({ type: "answer_delta", payload: { delta: "!" } });
            await onEvent({ type: "answer_completed", payload: { message: "Hello world!" } });
          }),
          loadAgentContextUsage: vi.fn().mockResolvedValue({}),
          clearAgentSession: vi.fn(),
        },
        state: baseState(),
        dispatch,
        contentActions: { onGenerateVideo: vi.fn(), onGenerateMindmap: vi.fn() },
        chatAbortControllerRef: { current: null },
      });

      await chatActions.onSubmitChat("hi");

      const deltaEvents = dispatch.mock.calls
        .map(([action]) => action)
        .filter((action) => action.type === "chat_stream_event_received" && action.event?.type === "answer_delta")
        .map((action) => action.event.payload.delta);
      expect(deltaEvents).toEqual(["Hello world", "!"]);
    } finally {
      window.requestAnimationFrame = origRaf;
      window.cancelAnimationFrame = origCancelRaf;
    }
  });
});
