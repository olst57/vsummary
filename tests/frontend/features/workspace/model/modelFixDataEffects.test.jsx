import { useReducer } from "react";
import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createWorkspaceDataEffects } from "@workspace/workspace/model/useWorkspaceDataEffects";
import { workspaceReducer } from "@workspace/workspace/model/workspaceReducer";
import { createInitialWorkspaceState } from "@workspace/workspace/model/workspaceState";

function createTools(overrides = {}) {
  return {
    overview: { generated: false },
    mindmap: { generated: false },
    knowledgeCards: { generated: false },
    aiSummary: { generated: false },
    courseware: {},
    ...overrides,
  };
}

function createApi(overrides = {}) {
  const tools = createTools({
    overview: { generated: true },
    mindmap: { generated: true },
    knowledgeCards: { generated: true },
    aiSummary: { generated: true },
  });
  return {
    checkBackendHealth: vi.fn(() => new Promise(() => {})),
    loadAgentContextUsage: vi.fn().mockResolvedValue({ used_tokens: 10, total_tokens: 100 }),
    loadAgentMemoryStatus: vi.fn().mockResolvedValue({ status: "ready", indexState: "ready", videoStates: {} }),
    loadAgentSessionRecovery: vi.fn().mockResolvedValue({ restored: false, messages: [] }),
    loadSeriesGenerationStatus: vi.fn().mockResolvedValue({ jobId: null, snapshot: { status: "idle", progress: 0 } }),
    loadSeriesMindmap: vi.fn().mockResolvedValue(null),
    loadVideoKnowledgeCards: vi.fn().mockResolvedValue({ cards: [] }),
    loadVideoAiSummary: vi.fn().mockResolvedValue({ content: "summary" }),
    loadVideoGenerationStatus: vi.fn().mockResolvedValue({ jobId: null, snapshot: { status: "idle", progress: 0 } }),
    loadVideoMindmap: vi.fn().mockResolvedValue({ id: "root", children: [] }),
    loadVideoNotes: vi.fn().mockResolvedValue({ notes: [] }),
    loadVideoSummary: vi.fn().mockResolvedValue({ title: "summary", chapters: [] }),
    loadVideoTools: vi.fn().mockResolvedValue(tools),
    loadWorkspaceLibrary: vi.fn().mockResolvedValue({ series: [] }),
    subscribeSeriesGenerationProgress: vi.fn(() => vi.fn()),
    subscribeDurableJobProgress: vi.fn(() => vi.fn()),
    ...overrides,
  };
}

function libraryWithVideos(videoIds, { processed = true, title = "Series A" } = {}) {
  return {
    workspace: { id: "workspace" },
    series: [
      {
        id: "series-a",
        title,
        videos: videoIds.map((id) => ({
          id,
          title: `Video ${id}`,
          processed,
        })),
      },
    ],
  };
}

function setupEffects(api, initialState) {
  const useEffects = createWorkspaceDataEffects(api);
  return renderHook(() => {
    const [state, dispatch] = useReducer(workspaceReducer, initialState);
    useEffects(state, dispatch);
    return { state, dispatch };
  });
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const originalVisibilityDescriptor = Object.getOwnPropertyDescriptor(document, "visibilityState");

function setVisibility(value) {
  Object.defineProperty(document, "visibilityState", {
    configurable: true,
    get: () => value,
  });
}

afterEach(() => {
  vi.useRealTimers();
  if (originalVisibilityDescriptor) {
    Object.defineProperty(document, "visibilityState", originalVisibilityDescriptor);
  } else {
    delete document.visibilityState;
  }
});

describe("narrowed data effect dependencies", () => {
  it("does not refetch selected video or chat data when unrelated library facts change", async () => {
    const library = libraryWithVideos(["video-1"]);
    const api = createApi({
      loadWorkspaceLibrary: vi.fn().mockResolvedValue(library),
      loadAgentMemoryStatus: vi.fn(() => new Promise(() => {})),
    });
    const state = {
      ...createInitialWorkspaceState(),
      backendReady: true,
      library,
      selectedContextType: "video",
      selectedSeriesId: "series-a",
      selectedVideoId: "video-1",
      chatScopeKey: "video|series-a|video-1",
      chatBaseScopeKey: "video|series-a|video-1",
    };

    const hook = setupEffects(api, state);

    await waitFor(() => expect(api.loadAgentSessionRecovery).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(api.loadAgentContextUsage).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(api.loadVideoGenerationStatus).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(api.loadVideoTools).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(api.loadVideoSummary).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(api.loadVideoMindmap).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(api.loadVideoKnowledgeCards).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(api.loadVideoAiSummary).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(api.loadVideoNotes).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(hook.result.current.state.notes).not.toBeNull());

    // Replace the library with an unrelated fact change while the selected video,
    // its title/processed flag, and the chat context stay identical.
    const nextLibrary = {
      workspace: { id: "workspace" },
      series: [
        {
          ...library.series[0],
          videos: [
            ...library.series[0].videos,
            { id: "video-2", title: "Video 2", processed: true },
          ],
          summaryProgress: 60,
        },
        { id: "series-b", title: "Series B", videos: [] },
      ],
    };
    await act(async () => {
      hook.result.current.dispatch({ type: "workspace_loaded", library: nextLibrary });
    });

    expect(hook.result.current.state.library).toBe(nextLibrary);
    expect(api.loadAgentSessionRecovery).toHaveBeenCalledTimes(1);
    expect(api.loadAgentContextUsage).toHaveBeenCalledTimes(1);
    expect(api.loadVideoTools).toHaveBeenCalledTimes(1);
    expect(api.loadVideoSummary).toHaveBeenCalledTimes(1);
    expect(api.loadVideoMindmap).toHaveBeenCalledTimes(1);
    expect(api.loadVideoKnowledgeCards).toHaveBeenCalledTimes(1);
    expect(api.loadVideoAiSummary).toHaveBeenCalledTimes(1);
    expect(api.loadVideoNotes).toHaveBeenCalledTimes(1);
    expect(api.loadVideoGenerationStatus).toHaveBeenCalledTimes(1);
    expect(api.loadWorkspaceLibrary).toHaveBeenCalledTimes(1);
  });

  it("refetches selected video data when the selected video processed fact changes", async () => {
    const library = libraryWithVideos(["video-1"], { processed: false });
    const processedLibrary = libraryWithVideos(["video-1"], { processed: true });
    const api = createApi({
      loadWorkspaceLibrary: vi.fn().mockResolvedValue(library),
      loadAgentMemoryStatus: vi.fn(() => new Promise(() => {})),
    });
    const state = {
      ...createInitialWorkspaceState(),
      backendReady: true,
      library,
      selectedContextType: "video",
      selectedSeriesId: "series-a",
      selectedVideoId: "video-1",
      chatScopeKey: "video|series-a|video-1",
      chatBaseScopeKey: "video|series-a|video-1",
    };

    const hook = setupEffects(api, state);
    await waitFor(() => expect(api.loadVideoNotes).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(api.loadVideoGenerationStatus).toHaveBeenCalledTimes(1));

    await act(async () => {
      hook.result.current.dispatch({ type: "workspace_loaded", library: processedLibrary });
    });

    await waitFor(() => expect(api.loadVideoTools).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(api.loadVideoGenerationStatus).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(api.loadVideoSummary).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(api.loadVideoMindmap).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(api.loadVideoKnowledgeCards).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(api.loadVideoAiSummary).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(api.loadVideoNotes).toHaveBeenCalledTimes(2));
  });
});

describe("series overview loading", () => {
  it("defers episode summary loading to on-demand expansion instead of prefetching on series selection", async () => {
    const library = libraryWithVideos(["video-1", "video-2", "video-3"]);
    const api = createApi({
      loadWorkspaceLibrary: vi.fn().mockResolvedValue(library),
      loadVideoSummary: vi.fn(async (seriesId, videoId) => ({ title: `Summary ${videoId}`, chapters: [] })),
    });
    const state = {
      ...createInitialWorkspaceState(),
      backendReady: true,
      library,
      selectedContextType: "series",
      selectedSeriesId: "series-a",
    };

    setupEffects(api, state);
    await waitFor(() => expect(api.loadWorkspaceLibrary).toHaveBeenCalledTimes(1));
    expect(api.loadVideoSummary).not.toHaveBeenCalled();
  });
});

describe("memory status polling", () => {
  async function flushMicrotasks() {
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
  }

  it("pauses while the page is hidden, resumes on visibility, and cleans up on unmount", async () => {
    vi.useFakeTimers();
    const library = libraryWithVideos(["video-1"]);
    const api = createApi({
      loadWorkspaceLibrary: vi.fn().mockResolvedValue(library),
      loadAgentMemoryStatus: vi.fn().mockResolvedValue({ status: "idle", indexState: "ready", videoStates: {} }),
    });
    const state = {
      ...createInitialWorkspaceState(),
      backendReady: true,
      library,
      selectedContextType: "series",
      selectedSeriesId: "series-a",
    };

    setVisibility("hidden");
    const hook = setupEffects(api, state);
    await flushMicrotasks();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(api.loadAgentMemoryStatus).not.toHaveBeenCalled();

    setVisibility("visible");
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await flushMicrotasks();
    expect(api.loadAgentMemoryStatus).toHaveBeenCalledTimes(1);
    expect(api.loadAgentMemoryStatus).toHaveBeenCalledWith("series-a");

    // Idle status schedules a five second poll.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(4_999);
    });
    expect(api.loadAgentMemoryStatus).toHaveBeenCalledTimes(1);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    await flushMicrotasks();
    expect(api.loadAgentMemoryStatus).toHaveBeenCalledTimes(2);

    // Becoming hidden cancels the scheduled timer and suppresses further polling.
    setVisibility("hidden");
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(api.loadAgentMemoryStatus).toHaveBeenCalledTimes(2);

    setVisibility("visible");
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await flushMicrotasks();
    expect(api.loadAgentMemoryStatus).toHaveBeenCalledTimes(3);

    hook.unmount();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(api.loadAgentMemoryStatus).toHaveBeenCalledTimes(3);

    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    expect(api.loadAgentMemoryStatus).toHaveBeenCalledTimes(3);
  });

  it("backs off exponentially after consecutive failures and resets after success", async () => {
    vi.useFakeTimers();
    const library = libraryWithVideos(["video-1"]);
    const api = createApi({
      loadWorkspaceLibrary: vi.fn().mockResolvedValue(library),
    });
    api.loadAgentMemoryStatus = vi.fn()
      .mockRejectedValueOnce(new Error("down 1"))
      .mockRejectedValueOnce(new Error("down 2"))
      .mockResolvedValueOnce({ status: "idle", indexState: "ready", videoStates: {} })
      .mockRejectedValueOnce(new Error("down 3"))
      .mockResolvedValueOnce({ status: "running", indexState: "ready", videoStates: {} })
      .mockResolvedValue({ status: "running", indexState: "ready", videoStates: {} });
    const state = {
      ...createInitialWorkspaceState(),
      backendReady: true,
      library,
      selectedContextType: "series",
      selectedSeriesId: "series-a",
    };

    setVisibility("visible");
    const hook = setupEffects(api, state);
    await flushMicrotasks();
    expect(api.loadAgentMemoryStatus).toHaveBeenCalledTimes(1);

    // First failure backs off 5 seconds.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(4_999);
    });
    expect(api.loadAgentMemoryStatus).toHaveBeenCalledTimes(1);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    await flushMicrotasks();
    expect(api.loadAgentMemoryStatus).toHaveBeenCalledTimes(2);

    // Second consecutive failure doubles the delay to 10 seconds.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(9_999);
    });
    expect(api.loadAgentMemoryStatus).toHaveBeenCalledTimes(2);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    await flushMicrotasks();
    expect(api.loadAgentMemoryStatus).toHaveBeenCalledTimes(3);

    // Success resets backoff: idle continues at the five second interval.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5_000);
    });
    await flushMicrotasks();
    expect(api.loadAgentMemoryStatus).toHaveBeenCalledTimes(4);

    // A failure after the reset starts at five seconds again rather than 20/40.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(4_999);
    });
    expect(api.loadAgentMemoryStatus).toHaveBeenCalledTimes(4);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    await flushMicrotasks();
    expect(api.loadAgentMemoryStatus).toHaveBeenCalledTimes(5);

    // Running status polls every second.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000);
    });
    await flushMicrotasks();
    expect(api.loadAgentMemoryStatus).toHaveBeenCalledTimes(6);

    hook.unmount();
  });
});
