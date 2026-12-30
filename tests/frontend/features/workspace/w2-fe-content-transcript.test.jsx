import { useReducer } from "react";
import { render } from "@src/testing/renderWorkspace";
import { act, fireEvent, renderHook, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createWorkspaceDataEffects } from "@workspace/workspace/model/useWorkspaceDataEffects";
import { workspaceReducer } from "@workspace/workspace/model/workspaceReducer";
import {
  buildSeriesGenerationTaskKey,
  buildVideoGenerationTaskKey,
  createInitialWorkspaceState,
} from "@workspace/workspace/model/workspaceState";
import {
  findPlaybackTarget,
  WorkspaceOverviewContent,
} from "@workspace/workspace/ui/views/WorkspaceOverviewContent";

const sampleSummary = {
  title: "测试视频",
  core_problem: "超长核心问题https://example.com/very-long-unbreakable-url-segment-for-320px-split-pane",
  key_takeaways: [
    "关键收获https://example.com/takeaway-unbreakable-identifier-1234567890",
  ],
  chapters: [
    {
      id: "ch-1",
      title: "第一章VeryLongUnbreakableChapterTitleToken1234567890",
      start_seconds: 5,
      end_seconds: 30,
      summary: "章节概括VeryLongUnbreakableSummaryToken1234567890",
      key_points: ["核心要点VeryLongUnbreakablePointToken1234567890"],
      transcript_segments: [
        { start_seconds: 5, end_seconds: 10, text: "第一段内容VeryLongUnbreakableTranscriptToken" },
        { start_seconds: 12, end_seconds: 18, text: "第二段内容" },
        { start_seconds: 20, end_seconds: 26, text: "第三段内容" },
      ],
    },
    {
      id: "ch-2",
      title: "第二章 进阶",
      start_seconds: 30,
      end_seconds: 60,
      summary: "第二章概括",
      key_points: ["点 2A"],
      transcript_segments: [
        { start_seconds: 30, end_seconds: 40, text: "二章一段" },
        { start_seconds: 45, end_seconds: 55, text: "二章二段" },
      ],
    },
  ],
};

function stubBrowserScrollApis({ reducedMotion = false } = {}) {
  const scrollIntoView = vi.fn();
  const scrollTo = vi.fn();
  const prevScrollIntoView = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "scrollIntoView");
  const prevScrollTo = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "scrollTo");
  const prevRaf = window.requestAnimationFrame;
  const prevCancelRaf = window.cancelAnimationFrame;
  const prevMatchMedia = window.matchMedia;

  Object.defineProperty(HTMLElement.prototype, "scrollIntoView", {
    configurable: true,
    value: scrollIntoView,
  });
  Object.defineProperty(HTMLElement.prototype, "scrollTo", {
    configurable: true,
    value: scrollTo,
  });
  window.requestAnimationFrame = (callback) => {
    callback();
    return 1;
  };
  window.cancelAnimationFrame = vi.fn();
  window.matchMedia = vi.fn((query) => ({
    matches: query === "(prefers-reduced-motion: reduce)" ? reducedMotion : false,
    media: query,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }));

  return {
    scrollIntoView,
    scrollTo,
    restore() {
      window.requestAnimationFrame = prevRaf;
      window.cancelAnimationFrame = prevCancelRaf;
      window.matchMedia = prevMatchMedia;
      if (prevScrollIntoView) {
        Object.defineProperty(HTMLElement.prototype, "scrollIntoView", prevScrollIntoView);
      } else {
        delete HTMLElement.prototype.scrollIntoView;
      }
      if (prevScrollTo) {
        Object.defineProperty(HTMLElement.prototype, "scrollTo", prevScrollTo);
      } else {
        delete HTMLElement.prototype.scrollTo;
      }
    },
  };
}

function createApi(overrides = {}) {
  return {
    checkBackendHealth: vi.fn(() => new Promise(() => {})),
    loadAgentContextUsage: vi.fn().mockResolvedValue({ used_tokens: 10, total_tokens: 100 }),
    loadAgentMemoryStatus: vi.fn(() => new Promise(() => {})),
    loadAgentSessionRecovery: vi.fn().mockResolvedValue({ restored: false, messages: [] }),
    loadSeriesGenerationStatus: vi.fn().mockResolvedValue({ jobId: null, snapshot: { status: "idle", progress: 0 } }),
    loadSeriesMindmap: vi.fn().mockResolvedValue(null),
    loadVideoKnowledgeCards: vi.fn().mockResolvedValue({ cards: [] }),
    loadVideoAiSummary: vi.fn().mockResolvedValue({ content: "AI 概括" }),
    loadVideoGenerationStatus: vi.fn().mockResolvedValue({ jobId: null, snapshot: { status: "idle", progress: 0 } }),
    loadVideoMindmap: vi.fn().mockResolvedValue({ id: "root", children: [] }),
    loadVideoNotes: vi.fn().mockResolvedValue({ notes: [] }),
    loadVideoSummary: vi.fn().mockResolvedValue(sampleSummary),
    loadVideoTools: vi.fn().mockResolvedValue({
      overview: { generated: true },
      mindmap: { generated: true },
      knowledgeCards: { generated: true },
      aiSummary: { generated: true },
    }),
    loadWorkspaceLibrary: vi.fn().mockResolvedValue({
      workspace: { id: "workspace" },
      series: [{ id: "series-a", videos: [{ id: "video-1", title: "Video 1", processed: true }] }],
    }),
    subscribeSeriesGenerationProgress: vi.fn(() => vi.fn()),
    subscribeDurableJobProgress: vi.fn(() => vi.fn()),
    ...overrides,
  };
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("M3: WorkspaceTranscriptList duplicate timestamp keys", () => {
  it("renders duplicate and overlapping timestamp segments without key collision warnings", () => {
    const consoleErrorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const onSeek = vi.fn();
    const dupSummary = {
      ...sampleSummary,
      chapters: [
        {
          ...sampleSummary.chapters[0],
          transcript_segments: [
            { start_seconds: 10, end_seconds: 15, text: "重复时间戳 A" },
            { start_seconds: 10, end_seconds: 15, text: "重复时间戳 B" },
            { start_seconds: 10, end_seconds: 15, text: "重复时间戳 C" },
          ],
        },
      ],
    };

    render(
      <WorkspaceOverviewContent
        ui={{ showTakeaways: true }}
        summary={dupSummary}
        onSeek={onSeek}
      />,
    );

    fireEvent.click(screen.getByText("查看本章原文"));

    expect(screen.getByRole("button", { name: /重复时间戳 A/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /重复时间戳 B/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /重复时间戳 C/ })).toBeInTheDocument();

    const keyWarnings = consoleErrorSpy.mock.calls.filter((args) =>
      args.some((arg) => typeof arg === "string" && arg.includes("same key")),
    );
    expect(keyWarnings).toHaveLength(0);
  });
});

describe("M10: findPlaybackTarget hardening", () => {
  it("validates non-finite playbackTime and malformed timestamps", () => {
    expect(findPlaybackTarget(sampleSummary, null)).toBeNull();
    expect(findPlaybackTarget(sampleSummary, undefined)).toBeNull();
    expect(findPlaybackTarget(sampleSummary, Number.NaN)).toBeNull();
    expect(findPlaybackTarget(sampleSummary, Number.POSITIVE_INFINITY)).toBeNull();
    expect(findPlaybackTarget(null, 10)).toBeNull();

    const dirtySummary = {
      chapters: [
        {
          id: "ch-bad",
          start_seconds: Number.NaN,
          end_seconds: 20,
          transcript_segments: [
            { start_seconds: undefined, end_seconds: 10, text: "bad" },
            { start_seconds: 15, end_seconds: 10, text: "inverted" },
          ],
        },
        {
          id: "ch-good",
          start_seconds: 20,
          end_seconds: 40,
          transcript_segments: [
            { start_seconds: 22, end_seconds: 28, text: "good" },
          ],
        },
      ],
    };

    expect(findPlaybackTarget(dirtySummary, 12)).toBeNull();
    expect(findPlaybackTarget(dirtySummary, 25)).toEqual({ chapterId: "ch-good", segmentIndex: 0 });
  });

  it("matches zero-duration segments cleanly at exact start and within epsilon", () => {
    const zeroDurSummary = {
      chapters: [
        {
          id: "ch-1",
          start_seconds: 0,
          end_seconds: 30,
          transcript_segments: [
            { start_seconds: 5, end_seconds: 5, text: "零时长段落" },
            { start_seconds: 10, end_seconds: 15, text: "正常段落" },
          ],
        },
      ],
    };

    expect(findPlaybackTarget(zeroDurSummary, 5)).toEqual({ chapterId: "ch-1", segmentIndex: 0 });
    expect(findPlaybackTarget(zeroDurSummary, 5.02)).toEqual({ chapterId: "ch-1", segmentIndex: 0 });
    // Silence gap after zero-duration segment keeps it highlighted rather than flickering to null.
    expect(findPlaybackTarget(zeroDurSummary, 7)).toEqual({ chapterId: "ch-1", segmentIndex: 0 });
    expect(findPlaybackTarget(zeroDurSummary, 11)).toEqual({ chapterId: "ch-1", segmentIndex: 1 });
  });

  it("keeps nearest preceding segment highlighted during inter-segment silence gaps", () => {
    // Gap between [5, 10] and [12, 18] inside ch-1 [5, 30].
    expect(findPlaybackTarget(sampleSummary, 11)).toEqual({ chapterId: "ch-1", segmentIndex: 0 });
    // Gap between [12, 18] and [20, 26].
    expect(findPlaybackTarget(sampleSummary, 19)).toEqual({ chapterId: "ch-1", segmentIndex: 1 });
    // Before first segment inside a chapter starting at 0 still returns null segmentIndex.
    const introChapterSummary = {
      chapters: [
        {
          id: "ch-intro",
          start_seconds: 0,
          end_seconds: 30,
          transcript_segments: [{ start_seconds: 5, end_seconds: 10, text: "开场" }],
        },
      ],
    };
    expect(findPlaybackTarget(introChapterSummary, 2)).toEqual({ chapterId: "ch-intro", segmentIndex: null });
  });

  it("clamps at end of video/last chapter instead of returning null, while returning null before first chapter", () => {
    expect(findPlaybackTarget(sampleSummary, 2)).toBeNull();
    expect(findPlaybackTarget(sampleSummary, 60)).toEqual({ chapterId: "ch-2", segmentIndex: 1 });
    expect(findPlaybackTarget(sampleSummary, 120)).toEqual({ chapterId: "ch-2", segmentIndex: 1 });
  });
});

describe("M10: outer scroll pause, decoupled chapter scrolling, and prefers-reduced-motion", () => {
  it("pauses auto-follow on passive wheel and touchmove on the outer scroll container only while following", () => {
    const onFollowOverviewPlaybackChange = vi.fn();
    const { container, rerender } = render(
      <div data-testid="outer-scroll" style={{ overflowY: "auto", height: "400px" }}>
        <WorkspaceOverviewContent
          ui={{ showTakeaways: true }}
          summary={sampleSummary}
          playbackTime={6}
          followOverviewPlayback={true}
          onFollowOverviewPlaybackChange={onFollowOverviewPlaybackChange}
        />
      </div>,
    );

    const outerScroll = container.querySelector('[data-testid="outer-scroll"]');
    fireEvent.wheel(outerScroll);
    expect(onFollowOverviewPlaybackChange).toHaveBeenCalledTimes(1);
    expect(onFollowOverviewPlaybackChange).toHaveBeenLastCalledWith(false);

    fireEvent.touchMove(outerScroll);
    expect(onFollowOverviewPlaybackChange).toHaveBeenCalledTimes(2);
    expect(onFollowOverviewPlaybackChange).toHaveBeenLastCalledWith(false);

    // Turning off follow removes listeners.
    onFollowOverviewPlaybackChange.mockClear();
    rerender(
      <div data-testid="outer-scroll" style={{ overflowY: "auto", height: "400px" }}>
        <WorkspaceOverviewContent
          ui={{ showTakeaways: true }}
          summary={sampleSummary}
          playbackTime={6}
          followOverviewPlayback={false}
          onFollowOverviewPlaybackChange={onFollowOverviewPlaybackChange}
        />
      </div>,
    );
    fireEvent.wheel(outerScroll);
    fireEvent.touchMove(outerScroll);
    expect(onFollowOverviewPlaybackChange).not.toHaveBeenCalled();
  });

  it("does not re-scroll outer chapter on intra-chapter segment ticks, but scrolls on chapter change or follow re-enable", () => {
    const env = stubBrowserScrollApis({ reducedMotion: false });
    try {
      const { rerender } = render(
        <WorkspaceOverviewContent
          ui={{ showTakeaways: true }}
          summary={sampleSummary}
          playbackTime={6}
          followOverviewPlayback={true}
        />,
      );

      expect(env.scrollIntoView).toHaveBeenCalledTimes(1);
      expect(env.scrollIntoView).toHaveBeenLastCalledWith({ behavior: "smooth", block: "center" });

      // Advance through multiple segments within ch-1: outer scrollIntoView must NOT fire again.
      rerender(
        <WorkspaceOverviewContent
          ui={{ showTakeaways: true }}
          summary={sampleSummary}
          playbackTime={14}
          followOverviewPlayback={true}
        />,
      );
      rerender(
        <WorkspaceOverviewContent
          ui={{ showTakeaways: true }}
          summary={sampleSummary}
          playbackTime={22}
          followOverviewPlayback={true}
        />,
      );
      expect(env.scrollIntoView).toHaveBeenCalledTimes(1);

      // Advance into ch-2: outer scrollIntoView fires once for the new chapter.
      rerender(
        <WorkspaceOverviewContent
          ui={{ showTakeaways: true }}
          summary={sampleSummary}
          playbackTime={32}
          followOverviewPlayback={true}
        />,
      );
      expect(env.scrollIntoView).toHaveBeenCalledTimes(2);

      // Pause and re-enable follow on the same chapter: false -> true scrolls outer container again.
      rerender(
        <WorkspaceOverviewContent
          ui={{ showTakeaways: true }}
          summary={sampleSummary}
          playbackTime={32}
          followOverviewPlayback={false}
        />,
      );
      rerender(
        <WorkspaceOverviewContent
          ui={{ showTakeaways: true }}
          summary={sampleSummary}
          playbackTime={32}
          followOverviewPlayback={true}
        />,
      );
      expect(env.scrollIntoView).toHaveBeenCalledTimes(3);
    } finally {
      env.restore();
    }
  });

  it("uses behavior 'auto' when prefers-reduced-motion: reduce is active", () => {
    const env = stubBrowserScrollApis({ reducedMotion: true });
    try {
      render(
        <WorkspaceOverviewContent
          ui={{ showTakeaways: true }}
          summary={sampleSummary}
          playbackTime={6}
          followOverviewPlayback={true}
        />,
      );

      expect(env.scrollIntoView).toHaveBeenCalledWith({ behavior: "auto", block: "center" });
    } finally {
      env.restore();
    }
  });

  it("remains safe when rendered without playbackTime or follow callbacks (WorkspaceSeriesOverviewView mode)", () => {
    render(
      <WorkspaceOverviewContent
        ui={{ showTakeaways: true }}
        summary={sampleSummary}
        sectionHeadingLevel={3}
        contentScopeId="episode-1"
      />,
    );

    expect(screen.getByText(sampleSummary.core_problem)).toBeInTheDocument();
  });
});

describe("L3: narrow split-pane wrapping in WorkspaceOverviewContent", () => {
  it("applies break-words and min-w-0 on core_problem, takeaway, chapter.title, chapter.summary, point, and segment.text", () => {
    render(
      <WorkspaceOverviewContent
        ui={{ showTakeaways: true }}
        summary={sampleSummary}
      />,
    );

    const coreProblemEl = screen.getByText(sampleSummary.core_problem);
    expect(coreProblemEl).toHaveClass("break-words");

    const takeawayEl = screen.getByText(sampleSummary.key_takeaways[0]);
    expect(takeawayEl).toHaveClass("break-words", "min-w-0");

    const chapterTitleEl = screen.getByRole("heading", { name: sampleSummary.chapters[0].title });
    expect(chapterTitleEl).toHaveClass("break-words");
    expect(chapterTitleEl.parentElement).toHaveClass("min-w-0");

    const chapterSummaryEl = screen.getByText(sampleSummary.chapters[0].summary);
    expect(chapterSummaryEl).toHaveClass("break-words");

    const keyPointEl = screen.getByText(sampleSummary.chapters[0].key_points[0]);
    expect(keyPointEl).toHaveClass("break-words", "min-w-0");

    fireEvent.click(screen.getAllByText("查看本章原文")[0]);
    const segmentTextEl = screen.getByText(sampleSummary.chapters[0].transcript_segments[0].text);
    expect(segmentTextEl).toHaveClass("break-words");
  });
});

describe("M8: summary error recovery & refreshCompletedVideoContent resilience", () => {
  it("dispatches summary_load_failed on loadVideoSummary error and retries when summary_reload_requested fires", async () => {
    const library = {
      workspace: { id: "workspace" },
      series: [{ id: "series-a", videos: [{ id: "video-1", title: "Video 1", processed: true }] }],
    };
    const api = createApi({
      loadWorkspaceLibrary: vi.fn().mockResolvedValue(library),
      loadVideoSummary: vi.fn()
        .mockRejectedValueOnce(new Error("逐字稿读取超时"))
        .mockResolvedValueOnce(sampleSummary),
    });

    const initialState = {
      ...createInitialWorkspaceState(),
      backendReady: true,
      library,
      selectedContextType: "video",
      selectedSeriesId: "series-a",
      selectedVideoId: "video-1",
    };

    const useEffects = createWorkspaceDataEffects(api);
    const hook = renderHook(() => {
      const [state, dispatch] = useReducer(workspaceReducer, initialState);
      useEffects(state, dispatch);
      return { state, dispatch };
    });

    await waitFor(() => expect(hook.result.current.state.summaryLoadError).toBe("逐字稿读取超时"));
    expect(hook.result.current.state.summary).toBeNull();
    expect(api.loadVideoSummary).toHaveBeenCalledTimes(1);

    await act(async () => {
      hook.result.current.dispatch({ type: "summary_reload_requested" });
    });

    await waitFor(() => expect(hook.result.current.state.summary?.title).toBe("测试视频"));
    expect(hook.result.current.state.summaryLoadError).toBe("");
    expect(api.loadVideoSummary).toHaveBeenCalledTimes(2);
  });

  it("isolates loadVideoSummary failure inside refreshCompletedVideoContent without aborting other tools", async () => {
    const library = {
      workspace: { id: "workspace" },
      series: [{ id: "series-a", videos: [{ id: "video-1", title: "Video 1", processed: true }] }],
    };
    let progressListener = null;
    const api = createApi({
      loadWorkspaceLibrary: vi.fn().mockResolvedValue(library),
      loadVideoSummary: vi.fn().mockRejectedValue(new Error("刷新逐字稿失败")),
      loadVideoAiSummary: vi.fn().mockResolvedValue({ content: "最新 AI 概括" }),
      loadVideoMindmap: vi.fn().mockResolvedValue({ id: "root", children: [] }),
      loadVideoKnowledgeCards: vi.fn().mockResolvedValue({ cards: [{ id: "c1" }] }),
      subscribeDurableJobProgress: vi.fn((_jobId, listener) => {
        progressListener = listener;
        return vi.fn();
      }),
    });

    const taskKey = buildVideoGenerationTaskKey("series-a", "video-1");
    const initialState = {
      ...createInitialWorkspaceState(),
      backendReady: false,
      library,
      selectedContextType: "video",
      selectedSeriesId: "series-a",
      selectedVideoId: "video-1",
      tools: {
        overview: { generated: true },
        aiSummary: { generated: true },
        mindmap: { generated: true },
        knowledgeCards: { generated: true },
      },
      generationTasksByKey: {
        [taskKey]: {
          taskKey,
          mode: "video",
          seriesId: "series-a",
          videoId: "video-1",
          jobId: "job-refresh-1",
          snapshot: { status: "running", progress: 50 },
        },
      },
    };

    const useEffects = createWorkspaceDataEffects(api);
    const hook = renderHook(() => {
      const [state, dispatch] = useReducer(workspaceReducer, initialState);
      useEffects(state, dispatch);
      return { state, dispatch };
    });

    await waitFor(() => expect(progressListener).toBeTypeOf("function"));

    await act(async () => {
      progressListener({ status: "completed", progress: 100 });
    });

    await waitFor(() => expect(hook.result.current.state.aiSummary?.content).toBe("最新 AI 概括"));
    expect(hook.result.current.state.mindmap?.id).toBe("root");
    expect(hook.result.current.state.knowledgeCards?.cards).toHaveLength(1);
    expect(hook.result.current.state.summaryLoadError).toBe("刷新逐字稿失败");
  });

  it("isolates loadVideoAiSummary failure inside refreshCompletedVideoContent without aborting summary", async () => {
    const library = {
      workspace: { id: "workspace" },
      series: [{ id: "series-a", videos: [{ id: "video-1", title: "Video 1", processed: true }] }],
    };
    let progressListener = null;
    const api = createApi({
      loadWorkspaceLibrary: vi.fn().mockResolvedValue(library),
      loadVideoSummary: vi.fn().mockResolvedValue(sampleSummary),
      loadVideoAiSummary: vi.fn().mockRejectedValue(new Error("AI 概括刷新失败")),
      loadVideoMindmap: vi.fn().mockResolvedValue({ id: "root", children: [] }),
      loadVideoKnowledgeCards: vi.fn().mockResolvedValue({ cards: [{ id: "c1" }] }),
      subscribeDurableJobProgress: vi.fn((_jobId, listener) => {
        progressListener = listener;
        return vi.fn();
      }),
    });

    const taskKey = buildVideoGenerationTaskKey("series-a", "video-1");
    const initialState = {
      ...createInitialWorkspaceState(),
      backendReady: false,
      library,
      selectedContextType: "video",
      selectedSeriesId: "series-a",
      selectedVideoId: "video-1",
      tools: {
        overview: { generated: true },
        aiSummary: { generated: true },
        mindmap: { generated: true },
        knowledgeCards: { generated: true },
      },
      generationTasksByKey: {
        [taskKey]: {
          taskKey,
          mode: "video",
          seriesId: "series-a",
          videoId: "video-1",
          jobId: "job-refresh-ai-err",
          snapshot: { status: "running", progress: 50 },
        },
      },
    };

    const useEffects = createWorkspaceDataEffects(api);
    const hook = renderHook(() => {
      const [state, dispatch] = useReducer(workspaceReducer, initialState);
      useEffects(state, dispatch);
      return { state, dispatch };
    });

    await waitFor(() => expect(progressListener).toBeTypeOf("function"));

    await act(async () => {
      progressListener({ status: "completed", progress: 100 });
    });

    await waitFor(() => expect(hook.result.current.state.summary?.title).toBe("测试视频"));
    expect(hook.result.current.state.summaryLoadError).toBe("");
    expect(hook.result.current.state.mindmap?.id).toBe("root");
    expect(hook.result.current.state.knowledgeCards?.cards).toHaveLength(1);
    expect(hook.result.current.state.error).toBe("AI 概括刷新失败");
  });

  it("resets contentRefreshed and surfaces error when refreshCompletedVideoContent fails before content fetch", async () => {
    const library = {
      workspace: { id: "workspace" },
      series: [{ id: "series-a", videos: [{ id: "video-1", title: "Video 1", processed: true }] }],
    };
    let progressListener = null;
    const api = createApi({
      loadWorkspaceLibrary: vi.fn().mockRejectedValue(new Error("网络中断")),
      loadVideoTools: vi.fn().mockRejectedValue(new Error("网络中断")),
      subscribeDurableJobProgress: vi.fn((_jobId, listener) => {
        progressListener = listener;
        return vi.fn();
      }),
    });

    const taskKey = buildVideoGenerationTaskKey("series-a", "video-1");
    const initialState = {
      ...createInitialWorkspaceState(),
      backendReady: false,
      library,
      selectedContextType: "video",
      selectedSeriesId: "series-a",
      selectedVideoId: "video-1",
      generationTasksByKey: {
        [taskKey]: {
          taskKey,
          mode: "video",
          seriesId: "series-a",
          videoId: "video-1",
          jobId: "job-refresh-err",
          snapshot: { status: "running", progress: 50 },
        },
      },
    };

    const useEffects = createWorkspaceDataEffects(api);
    const hook = renderHook(() => {
      const [state, dispatch] = useReducer(workspaceReducer, initialState);
      useEffects(state, dispatch);
      return { state, dispatch };
    });

    await waitFor(() => expect(progressListener).toBeTypeOf("function"));

    await act(async () => {
      progressListener({ status: "completed", progress: 100 });
    });

    await waitFor(() => expect(hook.result.current.state.error).toBe("网络中断"));
    expect(hook.result.current.state.generationTasksByKey[taskKey]?.contentRefreshed).toBeUndefined();
    expect(api.loadVideoTools.mock.calls.length).toBeGreaterThanOrEqual(2);
  });
});

describe("L3: stop idle 60-second video generation status polling", () => {
  async function flushMicrotasks() {
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
  }

  it.each([
    {
      name: "idle unprocessed video without active batch",
      video: { id: "video-1", title: "Video 1", processed: false, hasTranscript: false, status: "ready" },
      extraState: {},
    },
    {
      name: "transcript-only video even with active series batch",
      video: { id: "video-1", title: "Video 1", processed: false, hasTranscript: true, status: "ready" },
      extraState: {
        generatingSeriesId: "series-a",
        seriesGenerationQueue: { seriesId: "series-a", status: "running", total: 2, completed: 0 },
      },
    },
    {
      name: "source_missing video even with active series batch",
      video: { id: "video-1", title: "Video 1", processed: false, hasTranscript: false, status: "source_missing" },
      extraState: {
        generatingSeriesId: "series-a",
        seriesGenerationQueue: { seriesId: "series-a", status: "running", total: 2, completed: 0 },
      },
    },
  ])("performs only a single initial status probe (no 60s retry polling) for $name", async ({ video, extraState }) => {
    vi.useFakeTimers();
    const library = {
      workspace: { id: "workspace" },
      series: [{ id: "series-a", videos: [video] }],
    };
    const api = createApi({
      loadWorkspaceLibrary: vi.fn().mockResolvedValue(library),
      loadVideoTools: vi.fn().mockResolvedValue({
        overview: { generated: false },
        mindmap: { generated: false },
        knowledgeCards: { generated: false },
        aiSummary: { generated: false },
      }),
      loadVideoGenerationStatus: vi.fn().mockResolvedValue({ jobId: null, snapshot: { status: "idle", progress: 0 } }),
    });

    const initialState = {
      ...createInitialWorkspaceState(),
      backendReady: true,
      library,
      selectedContextType: "video",
      selectedSeriesId: "series-a",
      selectedVideoId: "video-1",
      ...extraState,
    };

    const useEffects = createWorkspaceDataEffects(api);
    const hook = renderHook(() => {
      const [state, dispatch] = useReducer(workspaceReducer, initialState);
      useEffects(state, dispatch);
      return { state, dispatch };
    });

    await flushMicrotasks();
    expect(api.loadVideoGenerationStatus).toHaveBeenCalledTimes(1);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(65_000);
    });
    await flushMicrotasks();

    expect(api.loadVideoGenerationStatus).toHaveBeenCalledTimes(1);
    hook.unmount();
  });

  it("retries loadVideoGenerationStatus when unprocessed video is part of an active series batch until jobId appears", async () => {
    vi.useFakeTimers();
    const library = {
      workspace: { id: "workspace" },
      series: [{ id: "series-a", videos: [{ id: "video-1", title: "Video 1", processed: false, hasTranscript: false }] }],
    };
    const api = createApi({
      loadWorkspaceLibrary: vi.fn().mockResolvedValue(library),
      loadVideoTools: vi.fn().mockResolvedValue({
        overview: { generated: false },
        mindmap: { generated: false },
        knowledgeCards: { generated: false },
        aiSummary: { generated: false },
      }),
      loadVideoGenerationStatus: vi.fn()
        .mockResolvedValueOnce({ jobId: null, snapshot: { status: "idle", progress: 0 } })
        .mockResolvedValueOnce({ jobId: "batch-video-job-1", snapshot: { status: "running", progress: 10 } }),
    });

    const seriesTaskKey = buildSeriesGenerationTaskKey("series-a");
    const initialState = {
      ...createInitialWorkspaceState(),
      backendReady: true,
      library,
      selectedContextType: "video",
      selectedSeriesId: "series-a",
      selectedVideoId: "video-1",
      generationTasksByKey: {
        [seriesTaskKey]: {
          taskKey: seriesTaskKey,
          mode: "series",
          seriesId: "series-a",
          jobId: "series-batch-1",
          snapshot: { status: "running", progress: 20 },
        },
      },
    };

    const useEffects = createWorkspaceDataEffects(api);
    const hook = renderHook(() => {
      const [state, dispatch] = useReducer(workspaceReducer, initialState);
      useEffects(state, dispatch);
      return { state, dispatch };
    });

    await flushMicrotasks();
    expect(api.loadVideoGenerationStatus).toHaveBeenCalledTimes(1);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(3_000);
    });
    await flushMicrotasks();

    expect(api.loadVideoGenerationStatus).toHaveBeenCalledTimes(2);
    expect(api.subscribeDurableJobProgress).toHaveBeenCalledWith("batch-video-job-1", expect.any(Function));

    // Once jobId was found, no further polling occurs.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(30_000);
    });
    expect(api.loadVideoGenerationStatus).toHaveBeenCalledTimes(2);
    hook.unmount();
  });
});
