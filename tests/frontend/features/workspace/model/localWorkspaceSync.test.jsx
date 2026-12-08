import { act, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createLocalWorkspaceEffects, workspaceLibrarySignature } from "@src/local-features/workspace/model/LocalWorkspaceEffects";
import { defaultLocalUiSettings } from "@src/local-features/workspace/model/localUiSettings";

const emptyLibrary = {
  workspace: { id: "workspace", title: "Local" },
  series: [],
};

const importedLibrary = {
  workspace: { id: "workspace", title: "Local" },
  series: [{
    id: "series-bilibili",
    title: "B站导入",
    kind: "bilibili_inbox",
    isLinked: true,
    videos: [{
      id: "video-1",
      title: "另一个窗口导入的视频",
      sourceName: "video-1.mp4",
      sourceType: "video",
      processed: false,
      hasTranscript: false,
      status: "linked",
      coreProblem: "",
      isLinked: true,
      sourceId: "BV1test",
      itemIndex: 1,
      sourceUrl: "https://www.bilibili.com/video/BV1test",
      provider: "bilibili",
      coverUrl: "",
      durationSeconds: 120,
      updatedAt: "2026-12-08T00:00:00Z",
    }],
  }],
};

function makeState(overrides = {}) {
  return {
    backendReady: true,
    library: emptyLibrary,
    ui: defaultLocalUiSettings,
    settingsPanelOpen: false,
    usagePageOpen: false,
    providerUsageRange: "7d",
    downloadingRagModelKey: null,
    ...overrides,
  };
}

function makeLocalApi() {
  return {
    loadRagModels: vi.fn().mockResolvedValue([]),
    loadFasterWhisperModels: vi.fn().mockResolvedValue([]),
    loadWorkspaceSettings: vi.fn().mockResolvedValue(defaultLocalUiSettings),
    loadProviderSettings: vi.fn().mockResolvedValue({}),
    loadProviderUsage: vi.fn().mockResolvedValue(null),
  };
}

function workspaceLoadedCalls(dispatch) {
  return dispatch.mock.calls.filter(([action]) => action.type === "workspace_loaded");
}

afterEach(() => {
  vi.useRealTimers();
});

describe("local workspace library sync", () => {
  it("reloads the library when another process changes it, and ignores updatedAt-only churn", async () => {
    vi.useFakeTimers();
    const dispatch = vi.fn();
    const coreApi = { loadWorkspaceLibrary: vi.fn().mockResolvedValue(emptyLibrary) };
    const Effects = createLocalWorkspaceEffects(makeLocalApi(), coreApi);

    const view = render(<Effects state={makeState()} dispatch={dispatch} />);
    await act(async () => {
      await Promise.resolve();
    });
    expect(workspaceLoadedCalls(dispatch)).toHaveLength(0);

    const touchedOnly = {
      ...emptyLibrary,
      series: [{
        id: "series-bilibili",
        title: "B站导入",
        kind: "bilibili_inbox",
        videos: [{ ...importedLibrary.series[0].videos[0], updatedAt: "2026-12-08T00:00:05Z" }],
      }],
    };
    coreApi.loadWorkspaceLibrary.mockResolvedValue(touchedOnly);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000);
    });
    expect(workspaceLoadedCalls(dispatch)).toHaveLength(1);

    coreApi.loadWorkspaceLibrary.mockResolvedValue({
      ...touchedOnly,
      series: [{
        ...touchedOnly.series[0],
        videos: [{ ...touchedOnly.series[0].videos[0], updatedAt: "2026-12-08T00:00:10Z" }],
      }],
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000);
    });
    expect(workspaceLoadedCalls(dispatch)).toHaveLength(1);

    const processedLibrary = {
      ...importedLibrary,
      series: [{
        ...importedLibrary.series[0],
        videos: [{ ...importedLibrary.series[0].videos[0], processed: true, status: "ready" }],
      }],
    };
    coreApi.loadWorkspaceLibrary.mockResolvedValue(processedLibrary);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000);
    });
    expect(workspaceLoadedCalls(dispatch)).toHaveLength(2);
    expect(workspaceLoadedCalls(dispatch)[1][0]).toEqual({
      type: "workspace_loaded",
      library: processedLibrary,
    });

    view.unmount();
  });

  it("does not poll while the document is hidden and refreshes immediately on focus", async () => {
    vi.useFakeTimers();
    let visibility = "hidden";
    const visibilitySpy = vi.spyOn(document, "visibilityState", "get").mockImplementation(() => visibility);
    const dispatch = vi.fn();
    const coreApi = { loadWorkspaceLibrary: vi.fn().mockResolvedValue(importedLibrary) };
    const Effects = createLocalWorkspaceEffects(makeLocalApi(), coreApi);

    const view = render(<Effects state={makeState()} dispatch={dispatch} />);
    await act(async () => {
      await Promise.resolve();
    });
    expect(coreApi.loadWorkspaceLibrary).not.toHaveBeenCalled();

    visibility = "visible";
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(coreApi.loadWorkspaceLibrary).toHaveBeenCalledTimes(1);
    expect(workspaceLoadedCalls(dispatch)).toHaveLength(1);

    view.unmount();
    visibilitySpy.mockRestore();
  });

  it("fingerprints visible fields but not updatedAt", () => {
    const first = {
      ...importedLibrary,
      series: [{
        ...importedLibrary.series[0],
        videos: [{ ...importedLibrary.series[0].videos[0], updatedAt: "2026-12-08T00:00:00Z" }],
      }],
    };
    const touched = {
      ...first,
      series: [{
        ...first.series[0],
        videos: [{ ...first.series[0].videos[0], updatedAt: "2026-12-08T00:00:10Z" }],
      }],
    };
    const processed = {
      ...touched,
      series: [{
        ...touched.series[0],
        videos: [{ ...touched.series[0].videos[0], processed: true, status: "ready" }],
      }],
    };
    expect(workspaceLibrarySignature(first)).toBe(workspaceLibrarySignature(touched));
    expect(workspaceLibrarySignature(first)).not.toBe(workspaceLibrarySignature(processed));
  });

  it("refreshes immediately on visibilitychange from hidden to visible", async () => {
    vi.useFakeTimers();
    let visibility = "hidden";
    const visibilitySpy = vi.spyOn(document, "visibilityState", "get").mockImplementation(() => visibility);
    const dispatch = vi.fn();
    const coreApi = { loadWorkspaceLibrary: vi.fn().mockResolvedValue(importedLibrary) };
    const Effects = createLocalWorkspaceEffects(makeLocalApi(), coreApi);

    const view = render(<Effects state={makeState()} dispatch={dispatch} />);
    await act(async () => {
      await Promise.resolve();
    });
    expect(coreApi.loadWorkspaceLibrary).not.toHaveBeenCalled();

    visibility = "visible";
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(coreApi.loadWorkspaceLibrary).toHaveBeenCalledTimes(1);
    expect(workspaceLoadedCalls(dispatch)).toHaveLength(1);

    view.unmount();
    visibilitySpy.mockRestore();
  });

  it("applies exponential backoff on failures and resets to 5s after recovery", async () => {
    vi.useFakeTimers();
    const dispatch = vi.fn();
    const coreApi = { loadWorkspaceLibrary: vi.fn().mockRejectedValue(new Error("offline")) };
    const Effects = createLocalWorkspaceEffects(makeLocalApi(), coreApi);

    const view = render(<Effects state={makeState()} dispatch={dispatch} />);
    await act(async () => {
      await Promise.resolve();
    });
    expect(coreApi.loadWorkspaceLibrary).toHaveBeenCalledTimes(1);

    // failure #1 -> 10s backoff (not at 5s)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000);
    });
    expect(coreApi.loadWorkspaceLibrary).toHaveBeenCalledTimes(1);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000);
    });
    expect(coreApi.loadWorkspaceLibrary).toHaveBeenCalledTimes(2);

    // failure #2 -> 20s backoff
    await act(async () => {
      await vi.advanceTimersByTimeAsync(19999);
    });
    expect(coreApi.loadWorkspaceLibrary).toHaveBeenCalledTimes(2);
    coreApi.loadWorkspaceLibrary.mockResolvedValue(importedLibrary);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(coreApi.loadWorkspaceLibrary).toHaveBeenCalledTimes(3);
    expect(workspaceLoadedCalls(dispatch)).toHaveLength(1);

    // recovered -> back to 5s interval
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000);
    });
    expect(coreApi.loadWorkspaceLibrary).toHaveBeenCalledTimes(4);

    view.unmount();
  });

  it("queues an immediate follow-up sync when focus arrives during an in-flight poll", async () => {
    vi.useFakeTimers();
    let resolveFirst;
    const firstPoll = new Promise((resolve) => {
      resolveFirst = resolve;
    });
    const dispatch = vi.fn();
    const coreApi = {
      loadWorkspaceLibrary: vi.fn()
        .mockReturnValueOnce(firstPoll)
        .mockResolvedValueOnce(importedLibrary),
    };
    const Effects = createLocalWorkspaceEffects(makeLocalApi(), coreApi);

    const view = render(<Effects state={makeState()} dispatch={dispatch} />);
    expect(coreApi.loadWorkspaceLibrary).toHaveBeenCalledTimes(1);

    // Focus fires before the stale request finishes.
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
    });
    expect(coreApi.loadWorkspaceLibrary).toHaveBeenCalledTimes(1);

    await act(async () => {
      resolveFirst(emptyLibrary);
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(coreApi.loadWorkspaceLibrary).toHaveBeenCalledTimes(2);
    expect(workspaceLoadedCalls(dispatch)).toHaveLength(1);

    view.unmount();
  });

  it("defers the first sync poll when initial library is still null on mount", async () => {
    vi.useFakeTimers();
    const dispatch = vi.fn();
    const coreApi = { loadWorkspaceLibrary: vi.fn().mockResolvedValue(emptyLibrary) };
    const Effects = createLocalWorkspaceEffects(makeLocalApi(), coreApi);

    const view = render(<Effects state={makeState({ library: null })} dispatch={dispatch} />);
    await act(async () => {
      await Promise.resolve();
    });
    expect(coreApi.loadWorkspaceLibrary).not.toHaveBeenCalled();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000);
    });
    expect(coreApi.loadWorkspaceLibrary).toHaveBeenCalledTimes(1);

    view.unmount();
  });

  it("detects externally reprocessed video metadata changes", async () => {
    vi.useFakeTimers();
    const processedInitial = {
      ...importedLibrary,
      series: [{
        ...importedLibrary.series[0],
        videos: [{
          ...importedLibrary.series[0].videos[0],
          processed: true,
          hasTranscript: true,
          status: "ready",
          coreProblem: "旧问题",
        }],
      }],
    };
    const reprocessed = {
      ...processedInitial,
      series: [{
        ...processedInitial.series[0],
        videos: [{
          ...processedInitial.series[0].videos[0],
          coreProblem: "新总结的核心问题",
        }],
      }],
    };
    const dispatch = vi.fn();
    const coreApi = { loadWorkspaceLibrary: vi.fn().mockResolvedValue(reprocessed) };
    const Effects = createLocalWorkspaceEffects(makeLocalApi(), coreApi);

    const view = render(<Effects state={makeState({ library: processedInitial })} dispatch={dispatch} />);
    await act(async () => {
      await Promise.resolve();
    });
    expect(workspaceLoadedCalls(dispatch)).toHaveLength(1);
    expect(workspaceLoadedCalls(dispatch)[0][0]).toEqual({
      type: "workspace_loaded",
      library: reprocessed,
    });

    view.unmount();
  });
});
