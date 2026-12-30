import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createBrowserTransport } from "@workspace/runtime/browserTransport";
import { createWorkspaceApi } from "@workspace/workspace/model/workspaceApi";
import { workspaceReducer } from "@workspace/workspace/model/workspaceReducer";
import {
  buildSeriesGenerationTaskKey,
  buildVideoGenerationTaskKey,
  createInitialWorkspaceState,
} from "@workspace/workspace/model/workspaceState";
import { WorkspaceVideoPlayer } from "@workspace/workspace/ui/WorkspaceVideoPlayer";
import { WorkspaceContentEditorModal } from "@workspace/workspace/ui/views/WorkspaceContentEditorModal";
import { WorkspacePreviewView } from "@workspace/workspace/ui/views/WorkspacePreviewView";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function createSseStreamResponse(chunks, { errorAfterChunks = null, keepOpen = false } = {}) {
  let index = 0;
  const encoder = new TextEncoder();
  const body = {
    getReader() {
      return {
        read: vi.fn(async () => {
          if (index < chunks.length) {
            const value = encoder.encode(chunks[index]);
            index += 1;
            return { done: false, value };
          }
          if (errorAfterChunks) {
            throw errorAfterChunks;
          }
          if (keepOpen) {
            return new Promise(() => {});
          }
          return { done: true, value: undefined };
        }),
        cancel: vi.fn(async () => {}),
        releaseLock: vi.fn(),
      };
    },
  };
  return {
    ok: true,
    status: 200,
    headers: new Headers({ "content-type": "text/event-stream" }),
    body,
  };
}

describe("M9: browserTransport SSE Last-Event-ID and compatibility", () => {
  it("tracks last received message.id and sends Last-Event-ID header on reconnect fetches", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(
        createSseStreamResponse(
          ['id: 17\nevent: progress\ndata: {"sequence":17}\n\n'],
          { errorAfterChunks: new TypeError("transient drop") },
        ),
      )
      .mockResolvedValueOnce(
        createSseStreamResponse(
          ['id: 18\nevent: progress\ndata: {"sequence":18}\n\n'],
          { keepOpen: true },
        ),
      );
    vi.stubGlobal("fetch", fetchMock);

    const transport = createBrowserTransport({
      baseUrl: "http://localhost:8000",
      headers: () => ({ Authorization: "Bearer token-1" }),
    });
    const connection = transport.subscribe("/api/jobs/job-1/events");
    const received = [];
    const errors = [];
    connection.addEventListener("progress", (event) => received.push(event));
    connection.onerror = (err) => errors.push(err);

    await waitFor(() => expect(received).toHaveLength(1));
    expect(received[0]).toEqual({ data: '{"sequence":17}', lastEventId: "17" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][1].headers.get("Last-Event-ID")).toBeNull();
    expect(fetchMock.mock.calls[0][1].headers.get("Authorization")).toBe("Bearer token-1");

    // fetchEventSource reconnects after ~1000ms default retry interval and sends Last-Event-ID: 17.
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2), { timeout: 3000 });
    expect(fetchMock.mock.calls[1][1].headers.get("Last-Event-ID")).toBe("17");
    await waitFor(() => expect(received).toHaveLength(2));
    expect(received[1]).toEqual({ data: '{"sequence":18}', lastEventId: "18" });
    expect(errors.length).toBeGreaterThanOrEqual(1);

    connection.close();
    transport.dispose();
  });

  it("keeps subscribeWorkspaceEvents and subscribeSeriesGenerationProgress compatible", async () => {
    const fetchMock = vi.fn((url) => {
      if (String(url).includes("/api/workspace/events")) {
        return Promise.resolve(
          createSseStreamResponse(
            [`id: 1\nevent: workspace\ndata: ${JSON.stringify({ library_version: "v1", jobs_version: "j1", active_jobs: [] })}\n\n`],
            { keepOpen: true },
          ),
        );
      }
      return Promise.resolve(
        createSseStreamResponse(
          [`id: 2\nevent: progress\ndata: ${JSON.stringify({ status: "running", progress: 55 })}\n\n`],
          { keepOpen: true },
        ),
      );
    });
    vi.stubGlobal("fetch", fetchMock);

    const transport = createBrowserTransport();
    const api = createWorkspaceApi(transport);
    const workspaceListener = vi.fn();
    const seriesListener = vi.fn();

    const unsubWs = api.subscribeWorkspaceEvents(workspaceListener);
    const unsubSeries = api.subscribeSeriesGenerationProgress("series-1", "batch-1", seriesListener);

    await waitFor(() => expect(workspaceListener).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(seriesListener).toHaveBeenCalledTimes(1));

    expect(workspaceListener).toHaveBeenCalledWith({
      libraryVersion: "v1",
      jobsVersion: "j1",
      activeJobs: [],
    });
    expect(seriesListener).toHaveBeenCalledWith(expect.objectContaining({ status: "running", progress: 55 }));

    unsubWs();
    unsubSeries();
    transport.dispose();
  });
});

describe("M9: subscribeDurableJobProgress resilience", () => {
  function createMockTransport() {
    const listeners = {};
    const connection = {
      readyState: 1,
      onerror: null,
      close: vi.fn(),
      addEventListener: (name, cb) => {
        listeners[name] = cb;
      },
    };
    const transport = {
      fetch: vi.fn(),
      subscribe: vi.fn(() => connection),
      CLOSED: 2,
    };
    return { transport, connection, listeners };
  }

  it("drops duplicate/replayed sequence events and ignores events after terminal", () => {
    const { transport, connection, listeners } = createMockTransport();
    const api = createWorkspaceApi(transport);
    const listener = vi.fn();

    api.subscribeDurableJobProgress("job-seq", listener);

    listeners.progress({ data: JSON.stringify({ status: "running", stage: "transcribe", progress: 30, sequence: 3 }) });
    // Duplicate and older replayed sequences must be dropped.
    listeners.progress({ data: JSON.stringify({ status: "running", stage: "transcribe", progress: 30, sequence: 3 }) });
    listeners.progress({ data: JSON.stringify({ status: "running", stage: "prepare", progress: 10, sequence: 2 }) });
    // Newer sequence passes through.
    listeners.progress({ data: JSON.stringify({ status: "succeeded", stage: "complete", progress: 100, sequence: 4 }) });
    // Post-terminal event must be ignored.
    listeners.progress({ data: JSON.stringify({ status: "failed", stage: "failed", progress: 100, sequence: 5 }) });

    expect(listener.mock.calls.map(([s]) => [s.sequence, s.status])).toEqual([
      [3, "running"],
      [4, "completed"],
    ]);
    expect(connection.close).toHaveBeenCalledTimes(1);
  });

  it("preserves cancelling and queued statuses on transient reconnect errors", () => {
    const { transport, connection, listeners } = createMockTransport();
    const api = createWorkspaceApi(transport);
    const listener = vi.fn();

    api.subscribeDurableJobProgress("job-status", listener);

    listeners.progress({ data: JSON.stringify({ status: "queued", stage: "queued", progress: 0, sequence: 1 }) });
    connection.readyState = 0;
    connection.onerror();
    expect(listener.mock.calls.at(-1)[0]).toMatchObject({ status: "queued", stage: "reconnecting" });

    listeners.progress({ data: JSON.stringify({ status: "cancelling", stage: "cancelling", progress: 40, sequence: 2 }) });
    connection.onerror();
    expect(listener.mock.calls.at(-1)[0]).toMatchObject({ status: "cancelling", stage: "reconnecting" });
    expect(connection.close).not.toHaveBeenCalled();
  });

  it("queries loadJob on unexpected stream close and emits true terminal snapshot without fake failure", async () => {
    const { transport, connection, listeners } = createMockTransport();
    transport.fetch.mockResolvedValue({
      ok: true,
      json: async () => ({ status: "succeeded", stage: "complete", progress: 100, detail: "全部完成" }),
    });
    const api = createWorkspaceApi(transport);
    const listener = vi.fn();

    api.subscribeDurableJobProgress("job-close-done", listener);
    listeners.progress({ data: JSON.stringify({ status: "running", stage: "summarize", progress: 70, sequence: 4 }) });

    connection.readyState = transport.CLOSED;
    connection.onerror();

    await waitFor(() => expect(listener).toHaveBeenCalledTimes(2));
    expect(transport.fetch).toHaveBeenCalledWith("/api/jobs/job-close-done", undefined);
    expect(listener.mock.calls[1][0]).toMatchObject({
      status: "completed",
      progress: 100,
      error: null,
    });
    expect(connection.close).toHaveBeenCalled();
  });

  it("falls back to bounded polling when stream closes while job is still running and stops on terminal", async () => {
    vi.useFakeTimers();
    const { transport, connection, listeners } = createMockTransport();
    transport.fetch
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ status: "running", stage: "summarize", progress: 65, detail: "仍在处理" }),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ status: "succeeded", stage: "complete", progress: 100, detail: "处理完成" }),
      });

    const api = createWorkspaceApi(transport);
    const listener = vi.fn();

    api.subscribeDurableJobProgress("job-poll", listener);
    listeners.progress({ data: JSON.stringify({ status: "running", stage: "transcribe", progress: 40, sequence: 2 }) });

    connection.readyState = transport.CLOSED;
    connection.onerror();

    // Flush immediate loadJob call.
    await vi.advanceTimersByTimeAsync(0);
    expect(transport.fetch).toHaveBeenCalledTimes(1);
    expect(listener.mock.calls.at(-1)[0]).toMatchObject({ status: "running", progress: 65 });

    // Advance 2500ms for next poll.
    await vi.advanceTimersByTimeAsync(2500);
    expect(transport.fetch).toHaveBeenCalledTimes(2);
    expect(listener.mock.calls.at(-1)[0]).toMatchObject({ status: "completed", progress: 100 });

    // No further polls after terminal.
    await vi.advanceTimersByTimeAsync(10000);
    expect(transport.fetch).toHaveBeenCalledTimes(2);
  });

  it("emits failure after repeated polling failures and stops polling", async () => {
    vi.useFakeTimers();
    const { transport, connection } = createMockTransport();
    transport.fetch.mockRejectedValue(new Error("network down"));

    const api = createWorkspaceApi(transport);
    const listener = vi.fn();

    api.subscribeDurableJobProgress("job-poll-fail", listener);
    connection.readyState = transport.CLOSED;
    connection.onerror();

    await vi.advanceTimersByTimeAsync(0);
    expect(listener).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(2500);
    expect(listener).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(2500);

    expect(transport.fetch).toHaveBeenCalledTimes(3);
    expect(listener).toHaveBeenCalledTimes(1);
    expect(listener.mock.calls[0][0]).toMatchObject({ status: "failed", error: "生成进度连接已关闭" });

    await vi.advanceTimersByTimeAsync(10000);
    expect(transport.fetch).toHaveBeenCalledTimes(3);
  });

  it("guards async listener rejections without unhandled rejection", async () => {
    const { transport, listeners } = createMockTransport();
    const api = createWorkspaceApi(transport);
    const unhandled = vi.fn();
    const onUnhandledRejection = (event) => unhandled(event);
    window.addEventListener("unhandledrejection", onUnhandledRejection);

    try {
      const listener = vi.fn().mockRejectedValue(new Error("async listener boom"));
      api.subscribeDurableJobProgress("job-reject", listener);
      listeners.progress({ data: JSON.stringify({ status: "running", stage: "transcribe", progress: 20, sequence: 1 }) });
      await Promise.resolve();
      await new Promise((resolve) => setTimeout(resolve, 10));
      expect(listener).toHaveBeenCalledTimes(1);
      expect(unhandled).not.toHaveBeenCalled();
    } finally {
      window.removeEventListener("unhandledrejection", onUnhandledRejection);
    }
  });
});

describe("M11: WorkspaceContentEditorModal safeguards", () => {
  it("does not refetch transcript after clearing it to empty string and switching tabs", async () => {
    const onLoadSummaryMarkdown = vi.fn().mockResolvedValue("# Summary");
    const onLoadTranscriptMarkdown = vi.fn().mockResolvedValue("Original transcript");

    render(
      <WorkspaceContentEditorModal
        onClose={vi.fn()}
        onLoadSummaryMarkdown={onLoadSummaryMarkdown}
        onLoadTranscriptMarkdown={onLoadTranscriptMarkdown}
        onUpdateSummary={vi.fn()}
        onUpdateTranscript={vi.fn()}
      />,
    );

    await screen.findByRole("textbox", { name: "概括 Markdown" });
    fireEvent.click(screen.getByRole("button", { name: "转写" }));
    const transcriptBox = await screen.findByRole("textbox", { name: "转写 Markdown" });
    expect(transcriptBox).toHaveValue("Original transcript");
    expect(onLoadTranscriptMarkdown).toHaveBeenCalledTimes(1);

    fireEvent.change(transcriptBox, { target: { value: "" } });
    expect(screen.getByRole("button", { name: "保存" })).toBeDisabled();

    fireEvent.click(screen.getByRole("button", { name: "概括" }));
    fireEvent.click(screen.getByRole("button", { name: "转写" }));

    expect(onLoadTranscriptMarkdown).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("textbox", { name: "转写 Markdown" })).toHaveValue("");
  });

  it("guards Escape, backdrop click, X button, and Cancel when dirty and requires discard confirmation", async () => {
    const onClose = vi.fn();
    render(
      <WorkspaceContentEditorModal
        onClose={onClose}
        onLoadSummaryMarkdown={vi.fn().mockResolvedValue("# Initial")}
        onLoadTranscriptMarkdown={vi.fn().mockResolvedValue("Transcript")}
        onUpdateSummary={vi.fn()}
        onUpdateTranscript={vi.fn()}
      />,
    );

    const summaryBox = await screen.findByRole("textbox", { name: "概括 Markdown" });
    fireEvent.change(summaryBox, { target: { value: "# Dirty draft" } });

    // 1. Escape triggers inline confirm rather than closing.
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByText(/未保存的修改/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "继续编辑" }));
    expect(screen.queryByText(/未保存的修改/)).not.toBeInTheDocument();

    // 2. Backdrop click triggers inline confirm.
    const backdrop = screen.getByRole("presentation");
    fireEvent.pointerDown(backdrop, { button: 0 });
    fireEvent.pointerUp(backdrop);
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByText(/未保存的修改/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "继续编辑" }));

    // 3. X button triggers inline confirm.
    fireEvent.click(screen.getByRole("button", { name: "关闭编辑器" }));
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByText(/未保存的修改/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "继续编辑" }));

    // 4. Cancel button triggers inline confirm, and confirming discard closes.
    fireEvent.click(screen.getByRole("button", { name: "取消" }));
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "放弃修改" }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("keeps modal open on Save when the other tab has unsaved edits, then closes once both are saved", async () => {
    const onClose = vi.fn();
    const onUpdateSummary = vi.fn().mockResolvedValue(undefined);
    const onUpdateTranscript = vi.fn().mockResolvedValue(undefined);

    render(
      <WorkspaceContentEditorModal
        onClose={onClose}
        onLoadSummaryMarkdown={vi.fn().mockResolvedValue("# Summary 1")}
        onLoadTranscriptMarkdown={vi.fn().mockResolvedValue("Transcript 1")}
        onUpdateSummary={onUpdateSummary}
        onUpdateTranscript={onUpdateTranscript}
      />,
    );

    const summaryBox = await screen.findByRole("textbox", { name: "概括 Markdown" });
    fireEvent.change(summaryBox, { target: { value: "# Summary 2" } });

    fireEvent.click(screen.getByRole("button", { name: "转写" }));
    const transcriptBox = await screen.findByRole("textbox", { name: "转写 Markdown" });
    fireEvent.change(transcriptBox, { target: { value: "Transcript 2" } });

    // Switch back to summary and save while transcript is dirty -> stays open with saved notice.
    fireEvent.click(screen.getByRole("button", { name: "概括" }));
    fireEvent.click(screen.getByRole("button", { name: "保存" }));

    await waitFor(() => expect(onUpdateSummary).toHaveBeenCalledWith("# Summary 2"));
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByRole("status")).toHaveTextContent("概括已保存");

    // Switch to transcript -> edits preserved; saving transcript now closes modal.
    fireEvent.click(screen.getByRole("button", { name: "转写" }));
    expect(screen.getByRole("textbox", { name: "转写 Markdown" })).toHaveValue("Transcript 2");
    fireEvent.click(screen.getByRole("button", { name: "保存" }));

    await waitFor(() => expect(onUpdateTranscript).toHaveBeenCalledWith("Transcript 2"));
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
  });

  it("shows error + retry instead of textarea on load failure, disables save for whitespace, and keeps draft on save failure", async () => {
    const onClose = vi.fn();
    const onLoadSummaryMarkdown = vi.fn()
      .mockRejectedValueOnce(new Error("读取失败 500"))
      .mockResolvedValueOnce("# Recovered");
    const onUpdateSummary = vi.fn().mockRejectedValue(new Error("409 内容冲突"));

    render(
      <WorkspaceContentEditorModal
        onClose={onClose}
        onLoadSummaryMarkdown={onLoadSummaryMarkdown}
        onLoadTranscriptMarkdown={vi.fn().mockResolvedValue("ok")}
        onUpdateSummary={onUpdateSummary}
        onUpdateTranscript={vi.fn()}
      />,
    );

    expect(await screen.findByText("读取失败 500")).toBeInTheDocument();
    expect(screen.queryByRole("textbox", { name: "概括 Markdown" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "保存" })).toBeDisabled();

    // Retry loads successfully.
    fireEvent.click(screen.getByRole("button", { name: "重试加载" }));
    const summaryBox = await screen.findByRole("textbox", { name: "概括 Markdown" });
    expect(summaryBox).toHaveValue("# Recovered");

    // Whitespace-only disables Save.
    fireEvent.change(summaryBox, { target: { value: "   \n\t  " } });
    expect(screen.getByRole("button", { name: "保存" })).toBeDisabled();

    // Save error preserves user draft and stays open.
    fireEvent.change(summaryBox, { target: { value: "# Unsaved draft" } });
    expect(screen.getByRole("button", { name: "保存" })).not.toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "保存" }));

    expect(await screen.findByText("409 内容冲突")).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByRole("textbox", { name: "概括 Markdown" })).toHaveValue("# Unsaved draft");
  });
});

describe("M8 & L2: workspaceState and workspaceReducer contracts", () => {
  it("tracks summaryLoadError and summaryReloadNonce across load failure, reload, load, and scope switches", () => {
    const initial = createInitialWorkspaceState();
    expect(initial.summaryLoadError).toBe("");
    expect(initial.summaryReloadNonce).toBe(0);

    let state = {
      ...initial,
      selectedContextType: "video",
      selectedSeriesId: "series-a",
      selectedVideoId: "video-1",
      summaryLoading: true,
    };

    // Out-of-scope failure is ignored.
    const ignored = workspaceReducer(state, {
      type: "summary_load_failed",
      seriesId: "series-a",
      videoId: "video-other",
      message: "wrong video",
    });
    expect(ignored).toBe(state);

    // Matching scope sets summaryLoadError and stops loading.
    state = workspaceReducer(state, {
      type: "summary_load_failed",
      seriesId: "series-a",
      videoId: "video-1",
      message: "读取超时",
    });
    expect(state.summaryLoading).toBe(false);
    expect(state.summaryLoadError).toBe("读取超时");

    // Default fallback message when omitted.
    const fallbackErr = workspaceReducer(state, {
      type: "summary_load_failed",
      seriesId: "series-a",
      videoId: "video-1",
    });
    expect(fallbackErr.summaryLoadError).toBe("逐字稿与概括加载失败");

    // Reload requested clears error and bumps nonce.
    state = workspaceReducer(state, { type: "summary_reload_requested" });
    expect(state.summaryLoadError).toBe("");
    expect(state.summaryReloadNonce).toBe(1);

    // Loading started and summary loaded clear summaryLoadError.
    state = workspaceReducer(
      { ...state, summaryLoadError: "stale error" },
      { type: "summary_loading_started" },
    );
    expect(state.summaryLoadError).toBe("");

    state = workspaceReducer(
      { ...state, summaryLoadError: "stale error" },
      { type: "summary_loaded", seriesId: "series-a", videoId: "video-1", summary: { chapters: [] } },
    );
    expect(state.summaryLoadError).toBe("");

    // Video switch and library home reset clear summaryLoadError.
    const afterSwitch = workspaceReducer(
      { ...state, summaryLoadError: "err" },
      { type: "video_selected", seriesId: "series-a", videoId: "video-2" },
    );
    expect(afterSwitch.summaryLoadError).toBe("");

    const afterHome = workspaceReducer(
      { ...state, summaryLoadError: "err" },
      { type: "library_home_selected" },
    );
    expect(afterHome.summaryLoadError).toBe("");
  });

  it("clears generatingVideoKey and generatingSeriesId by matching key regardless of current selection", () => {
    const baseState = {
      ...createInitialWorkspaceState(),
      selectedContextType: "video",
      selectedSeriesId: "series-a",
      selectedVideoId: "video-2",
      generatingVideoKey: "series-a/video-1",
      generatingSeriesId: "series-b",
    };

    // Terminal progress for video-2 (selected) must NOT clear video-1's generatingVideoKey.
    let next = workspaceReducer(baseState, {
      type: "generation_progress_updated",
      taskKey: buildVideoGenerationTaskKey("series-a", "video-2"),
      mode: "video",
      seriesId: "series-a",
      videoId: "video-2",
      progress: 100,
      snapshot: { status: "completed", progress: 100 },
    });
    expect(next.generatingVideoKey).toBe("series-a/video-1");

    // Terminal progress for background video-1 DOES clear generatingVideoKey.
    next = workspaceReducer(baseState, {
      type: "generation_progress_updated",
      taskKey: buildVideoGenerationTaskKey("series-a", "video-1"),
      mode: "video",
      seriesId: "series-a",
      videoId: "video-1",
      progress: 100,
      snapshot: { status: "completed", progress: 100 },
    });
    expect(next.generatingVideoKey).toBeNull();

    // Terminal generation_status_loaded for background video-1 ALSO clears generatingVideoKey.
    next = workspaceReducer(baseState, {
      type: "generation_status_loaded",
      taskKey: buildVideoGenerationTaskKey("series-a", "video-1"),
      mode: "video",
      seriesId: "series-a",
      videoId: "video-1",
      snapshot: { status: "failed", error: "boom" },
    });
    expect(next.generatingVideoKey).toBeNull();

    // Terminal generation_status_loaded for different video-2 does NOT clear video-1.
    next = workspaceReducer(baseState, {
      type: "generation_status_loaded",
      taskKey: buildVideoGenerationTaskKey("series-a", "video-2"),
      mode: "video",
      seriesId: "series-a",
      videoId: "video-2",
      snapshot: { status: "completed", progress: 100 },
    });
    expect(next.generatingVideoKey).toBe("series-a/video-1");

    // Terminal series updates match generatingSeriesId by seriesId even while viewing video scope.
    next = workspaceReducer(baseState, {
      type: "generation_progress_updated",
      taskKey: buildSeriesGenerationTaskKey("series-a"),
      mode: "series",
      seriesId: "series-a",
      progress: 100,
      snapshot: { status: "completed", progress: 100 },
    });
    expect(next.generatingSeriesId).toBe("series-b");

    next = workspaceReducer(baseState, {
      type: "generation_status_loaded",
      taskKey: buildSeriesGenerationTaskKey("series-b"),
      mode: "series",
      seriesId: "series-b",
      snapshot: { status: "completed", progress: 100 },
    });
    expect(next.generatingSeriesId).toBeNull();
  });
});

describe("M7: track and subtitle overlay remount on subtitleSource change", () => {
  beforeEach(() => {
    vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
  });

  it("remounts <track> and subtitle overlay in WorkspaceVideoPlayer when subtitleSource changes", () => {
    const firstTrack = new EventTarget();
    firstTrack.mode = "showing";
    firstTrack.activeCues = [{ text: "旧字幕内容" }];

    const { container, rerender } = render(
      <WorkspaceVideoPlayer
        videoSource="/api/videos/s1/v1/preview"
        subtitleSource="/api/videos/s1/v1/subtitles.vtt?v=1"
        subtitlesEnabled
      />,
    );

    const trackEl1 = container.querySelector("track");
    expect(trackEl1).not.toBeNull();
    Object.defineProperty(trackEl1, "track", { value: firstTrack, configurable: true });

    // Rerender with same subtitleSource to bind subtitle display to mocked track and show cue.
    rerender(
      <WorkspaceVideoPlayer
        videoSource="/api/videos/s1/v1/preview"
        subtitleSource="/api/videos/s1/v1/subtitles.vtt?v=1"
        subtitlesEnabled={false}
      />,
    );
    rerender(
      <WorkspaceVideoPlayer
        videoSource="/api/videos/s1/v1/preview"
        subtitleSource="/api/videos/s1/v1/subtitles.vtt?v=1"
        subtitlesEnabled
      />,
    );
    expect(screen.getByText("旧字幕内容")).toBeInTheDocument();

    // Changing subtitleSource remounts both <track> and WorkspaceSubtitleDisplay, clearing stale cue text.
    rerender(
      <WorkspaceVideoPlayer
        videoSource="/api/videos/s1/v1/preview"
        subtitleSource="/api/videos/s1/v1/subtitles.vtt?v=2"
        subtitlesEnabled
      />,
    );

    const trackEl2 = container.querySelector("track");
    expect(trackEl2).not.toBeNull();
    expect(trackEl2).not.toBe(trackEl1);
    expect(trackEl2.getAttribute("src")).toBe("/api/videos/s1/v1/subtitles.vtt?v=2");
    expect(screen.queryByText("旧字幕内容")).not.toBeInTheDocument();
  });

  it("remounts <track> and subtitle overlay in WorkspacePreviewView when previewSubtitleSource changes", () => {
    const firstTrack = new EventTarget();
    firstTrack.mode = "showing";
    firstTrack.activeCues = [{ text: "旧预览字幕" }];

    const { container, rerender } = render(
      <WorkspacePreviewView
        previewSource="/api/videos/s1/v1/preview"
        previewSubtitleSource="/api/videos/s1/v1/subtitles.vtt?v=1"
        seriesId="s1"
        videoId="v1"
      />,
    );

    const trackEl1 = container.querySelector("track");
    expect(trackEl1).not.toBeNull();
    Object.defineProperty(trackEl1, "track", { value: firstTrack, configurable: true });

    // Trigger toggle to bind mocked track and render stale cue text.
    act(() => {
      fireEvent.click(screen.getByRole("button", { name: "字幕设置" }));
    });
    const toggle = screen.getByRole("button", { name: "显示或隐藏字幕" });
    fireEvent.click(toggle);
    fireEvent.click(toggle);
    expect(screen.getByText("旧预览字幕")).toBeInTheDocument();

    // Update previewSubtitleSource -> remounts <track> and overlay, clearing stale cue text.
    rerender(
      <WorkspacePreviewView
        previewSource="/api/videos/s1/v1/preview"
        previewSubtitleSource="/api/videos/s1/v1/subtitles.vtt?v=2"
        seriesId="s1"
        videoId="v1"
      />,
    );

    const trackEl2 = container.querySelector("track");
    expect(trackEl2).not.toBeNull();
    expect(trackEl2).not.toBe(trackEl1);
    expect(trackEl2.getAttribute("src")).toBe("/api/videos/s1/v1/subtitles.vtt?v=2");
    expect(screen.queryByText("旧预览字幕")).not.toBeInTheDocument();
  });
});
