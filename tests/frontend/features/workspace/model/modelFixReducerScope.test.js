import { afterEach, describe, expect, it, vi } from "vitest";

import { createWorkspaceChatActions } from "@workspace/workspace/model/workspaceChatActions";
import { workspaceReducer } from "@workspace/workspace/model/workspaceReducer";
import { createInitialWorkspaceState } from "@workspace/workspace/model/workspaceState";

function baseState(overrides = {}) {
  return {
    ...createInitialWorkspaceState(),
    selectedContextType: "video",
    selectedSeriesId: "series-a",
    selectedVideoId: "video-1",
    ...overrides,
  };
}

function videoState(overrides = {}) {
  return {
    ...baseState({
      tools: {
        overview: { generated: false },
        mindmap: { generated: false },
        knowledgeCards: { available: false, generated: false, status: "unavailable" },
        aiSummary: { generated: false, status: "available" },
        courseware: {},
      },
      toolsLoading: true,
      knowledgeCards: null,
      knowledgeCardsLoading: true,
      ...overrides,
    }),
  };
}

afterEach(() => {
  vi.useRealTimers();
});

describe("context_usage_loaded scope validation", () => {
  it("ignores a stale-scope response instead of clobbering the live scope usage and loading flag", () => {
    const liveUsage = { used_tokens: 200, total_tokens: 1000 };
    const state = baseState({
      chatScopeKey: "video|series-a|video-2",
      contextUsage: liveUsage,
      contextUsageLoading: true,
      contextUsageByScope: { "video|series-a|video-2": liveUsage },
    });

    const next = workspaceReducer(state, {
      type: "context_usage_loaded",
      chatScopeKey: "video|series-a|video-1",
      // Legacy/stale closure field must not decide which scope is live.
      currentScopeKey: "video|series-a|video-1",
      usage: { used_tokens: 999, total_tokens: 1000 },
    });

    expect(next.contextUsage).toEqual(liveUsage);
    expect(next.contextUsageLoading).toBe(true);
    // Cross-scope results are still cached for the scope they belong to.
    expect(next.contextUsageByScope["video|series-a|video-1"]).toEqual({ used_tokens: 999, total_tokens: 1000 });
    expect(next.contextUsageByScope["video|series-a|video-2"]).toEqual(liveUsage);
  });

  it("applies usage and clears loading when the response matches the live scope", () => {
    const usage = { used_tokens: 300, total_tokens: 1000 };
    const state = baseState({
      chatScopeKey: "video|series-a|video-1",
      contextUsage: { used_tokens: 100, total_tokens: 1000 },
      contextUsageLoading: true,
      contextUsageByScope: {},
    });

    const next = workspaceReducer(state, {
      type: "context_usage_loaded",
      chatScopeKey: "video|series-a|video-1",
      usage,
    });

    expect(next.contextUsage).toEqual(usage);
    expect(next.contextUsageLoading).toBe(false);
    expect(next.contextUsageByScope["video|series-a|video-1"]).toEqual(usage);
  });

  it("clears loading when there is no live scope", () => {
    const usage = { used_tokens: 50, total_tokens: 1000 };
    const state = baseState({
      chatScopeKey: null,
      contextUsage: null,
      contextUsageLoading: true,
      contextUsageByScope: {},
    });

    const next = workspaceReducer(state, {
      type: "context_usage_loaded",
      chatScopeKey: "video|series-a|video-1",
      usage,
    });

    expect(next.contextUsage).toBeNull();
    expect(next.contextUsageLoading).toBe(false);
    expect(next.contextUsageByScope["video|series-a|video-1"]).toEqual(usage);
  });

  it("does not send the stale closure currentScopeKey from chat actions", async () => {
    const sessionId = "video|series-a|video-1";
    const library = {
      series: [{ id: "series-a", title: "Series A", videos: [{ id: "video-1", title: "Video 1", processed: true }] }],
    };
    const usage = { used_tokens: 5, total_tokens: 100 };
    const api = {
      streamAgentChat: vi.fn().mockResolvedValue(undefined),
      loadAgentContextUsage: vi.fn().mockResolvedValue(usage),
      clearAgentSession: vi.fn(),
    };
    const dispatch = vi.fn();
    const actions = createWorkspaceChatActions({
      api,
      state: baseState({
        library,
        chatScopeKey: sessionId,
        chatBaseScopeKey: sessionId,
      }),
      dispatch,
      contentActions: {},
      chatAbortControllerRef: { current: null },
    });

    await actions.onSubmitChat("hello");

    const usageAction = dispatch.mock.calls
      .map(([action]) => action)
      .find((action) => action.type === "context_usage_loaded");
    expect(usageAction).toEqual({
      type: "context_usage_loaded",
      chatScopeKey: sessionId,
      usage,
    });
    expect(usageAction).not.toHaveProperty("currentScopeKey");
  });
});

describe("scoped tools_loaded and knowledge_cards_loaded", () => {
  it("ignores tools_loaded for another video", () => {
    const state = videoState();
    const next = workspaceReducer(state, {
      type: "tools_loaded",
      tools: { overview: { generated: true } },
      seriesId: "series-a",
      videoId: "video-2",
    });
    expect(next).toBe(state);
    expect(next.tools).toBe(state.tools);
    expect(next.toolsLoading).toBe(true);
  });

  it("ignores tools_loaded for another series with the same video id", () => {
    const state = videoState();
    const next = workspaceReducer(state, {
      type: "tools_loaded",
      tools: { overview: { generated: true } },
      seriesId: "series-b",
      videoId: "video-1",
    });
    expect(next).toBe(state);
  });

  it("applies tools_loaded for the selected video", () => {
    const state = videoState();
    const tools = { overview: { generated: true } };
    const next = workspaceReducer(state, {
      type: "tools_loaded",
      tools,
      seriesId: "series-a",
      videoId: "video-1",
    });
    expect(next.tools).toBe(tools);
    expect(next.toolsLoading).toBe(false);
    expect(next.error).toBe("");
  });

  it("keeps legacy unscoped tools_loaded working for hosts that have not migrated", () => {
    const state = videoState();
    const tools = { overview: { generated: true } };
    const next = workspaceReducer(state, { type: "tools_loaded", tools });
    expect(next.tools).toBe(tools);
    expect(next.toolsLoading).toBe(false);
  });

  it("ignores knowledge_cards_loaded for another video", () => {
    const state = videoState();
    const cards = { cards: [{ id: "card-1" }] };
    const next = workspaceReducer(state, {
      type: "knowledge_cards_loaded",
      cards,
      seriesId: "series-a",
      videoId: "video-2",
    });
    expect(next).toBe(state);
    expect(next.knowledgeCards).toBeNull();
    expect(next.knowledgeCardsLoading).toBe(true);
  });

  it("applies knowledge_cards_loaded for the selected video", () => {
    const state = videoState();
    const cards = { cards: [{ id: "card-1" }] };
    const next = workspaceReducer(state, {
      type: "knowledge_cards_loaded",
      cards,
      seriesId: "series-a",
      videoId: "video-1",
      feedbackMessage: "已生成 1 张知识卡片",
    });
    expect(next.knowledgeCards).toBe(cards);
    expect(next.knowledgeCardsLoading).toBe(false);
    expect(next.tools.knowledgeCards).toMatchObject({ available: true, generated: true, status: "ready" });
    expect(next.knowledgeCardsFeedback).toEqual({ tone: "success", message: "已生成 1 张知识卡片" });
  });

  it("matches series-scoped actions only while the series scope is selected", () => {
    const state = {
      ...baseState({
        selectedContextType: "series",
        selectedVideoId: null,
        tools: { overview: { generated: false }, knowledgeCards: {} },
        toolsLoading: true,
      }),
      selectedSeriesId: "series-a",
    };
    const tools = { overview: { generated: true } };
    const matching = workspaceReducer(state, {
      type: "tools_loaded",
      tools,
      seriesId: "series-a",
      seriesScope: true,
    });
    expect(matching.tools).toBe(tools);

    const mismatched = workspaceReducer(state, {
      type: "tools_loaded",
      tools,
      seriesId: "series-b",
      seriesScope: true,
    });
    expect(mismatched).toBe(state);
  });
});

describe("video_selected on the already-selected video", () => {
  it("applies a seek request without wiping loaded content", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-06-01T00:00:00.000Z"));
    const loadedTools = { overview: { generated: true } };
    const summary = { title: "已加载概括", chapters: [] };
    const mindmap = { id: "root", children: [] };
    const knowledgeCards = { cards: [{ id: "card-1" }] };
    const notes = { notes: [{ id: "note-1" }] };
    const current = videoState({
      tools: loadedTools,
      toolsLoading: false,
      summary,
      mindmap,
      knowledgeCards,
      notes,
    });

    const next = workspaceReducer(current, {
      type: "video_selected",
      seriesId: "series-a",
      videoId: "video-1",
      seek: { seconds: 42, endSeconds: 50, chapterTitle: "第三章", chapterId: "chapter-3", reveal: true },
    });

    expect(next).not.toBe(current);
    expect(next.playerSeekRequest).toEqual({
      seconds: 42,
      endSeconds: 50,
      query: "",
      matchedText: "",
      chapterTitle: "第三章",
      requestId: expect.any(String),
      reveal: true,
    });
    expect(next.selectedChapterId).toBe("chapter-3");
    expect(next.tools).toBe(loadedTools);
    expect(next.summary).toBe(summary);
    expect(next.mindmap).toBe(mindmap);
    expect(next.knowledgeCards).toBe(knowledgeCards);
    expect(next.notes).toBe(notes);
    expect(next.toolsLoading).toBe(false);
  });

  it("is a no-op without a seek", () => {
    const current = videoState({
      tools: { overview: { generated: true } },
      summary: { title: "已加载概括", chapters: [] },
    });
    const next = workspaceReducer(current, {
      type: "video_selected",
      seriesId: "series-a",
      videoId: "video-1",
    });
    expect(next).toBe(current);
  });

  it("gives repeated same-millisecond seeks distinct request ids", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-06-01T00:00:00.000Z"));
    let state = videoState();

    state = workspaceReducer(state, {
      type: "video_selected",
      seriesId: "series-a",
      videoId: "video-1",
      seek: { seconds: 10 },
    });
    const firstRequestId = state.playerSeekRequest.requestId;

    state = workspaceReducer(state, {
      type: "video_selected",
      seriesId: "series-a",
      videoId: "video-1",
      seek: { seconds: 10 },
    });
    const secondRequestId = state.playerSeekRequest.requestId;

    expect(firstRequestId).toBeTruthy();
    expect(secondRequestId).toBeTruthy();
    expect(secondRequestId).not.toBe(firstRequestId);
  });

  it("also gives fresh request ids to normal video switches with the same timestamp", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-06-01T00:00:00.000Z"));
    const first = workspaceReducer(baseState(), {
      type: "video_selected",
      seriesId: "series-a",
      videoId: "video-2",
      seek: { seconds: 30, chapterTitle: "开场" },
    });
    const second = workspaceReducer(baseState(), {
      type: "video_selected",
      seriesId: "series-a",
      videoId: "video-2",
      seek: { seconds: 30, chapterTitle: "开场" },
    });
    expect(first.playerSeekRequest.requestId).not.toBe(second.playerSeekRequest.requestId);
    expect(first.playerSeekRequest).toMatchObject({ seconds: 30, chapterTitle: "开场", reveal: true });
  });
});

describe("scoped async content completions ignore stale video and series contexts", () => {
  const currentSummary = { title: "B summary", chapters: [{ id: "b-chapter" }] };
  const currentMindmap = { id: "b-root", children: [{ id: "b-child" }] };
  const currentNotes = {
    seriesId: "series-a",
    videoId: "video-2",
    title: "Video 2",
    notes: [{ id: "note-b", title: "B note" }],
  };
  const currentAiSummary = { content: "B AI summary" };

  function videoBState(overrides = {}) {
    return {
      ...baseState({
        selectedContextType: "video",
        selectedSeriesId: "series-a",
        selectedVideoId: "video-2",
        tools: {
          overview: { generated: true },
          mindmap: { generated: true },
          knowledgeCards: { available: true, generated: true, status: "ready" },
          aiSummary: { generated: true, status: "ready" },
        },
        summary: currentSummary,
        mindmap: currentMindmap,
        notes: currentNotes,
        aiSummary: currentAiSummary,
        aiSummaryLoading: false,
        generatingAiSummary: false,
        ...overrides,
      }),
    };
  }

  function seriesAState(overrides = {}) {
    return {
      ...baseState({
        selectedContextType: "series",
        selectedSeriesId: "series-a",
        selectedVideoId: null,
        ...overrides,
      }),
    };
  }

  const staleVideoCases = [
    ["summary_loaded", { type: "summary_loaded", summary: { title: "A summary", chapters: [] } }],
    ["mindmap_loaded", { type: "mindmap_loaded", mindmap: { id: "a-root", children: [] } }],
    ["notes_loaded", { type: "notes_loaded", notes: { seriesId: "series-a", videoId: "video-1", notes: [] } }],
    ["ai_summary_loaded", { type: "ai_summary_loaded", summary: { content: "A AI summary" } }],
    ["ai_summary_generation_failed", { type: "ai_summary_generation_failed", message: "A failed" }],
    ["note_created", {
      type: "note_created",
      seriesId: "series-a",
      videoId: "video-1",
      videoTitle: "Video 1",
      note: { id: "note-a", title: "A note" },
    }],
    ["note_updated", {
      type: "note_updated",
      note: { id: "note-b", title: "A overwrite" },
    }],
    ["note_deleted", { type: "note_deleted", noteId: "note-b" }],
    ["mindmap_generation_succeeded", { type: "mindmap_generation_succeeded", mindmap: { id: "a-root", children: [] } }],
    ["mindmap_generation_progress_updated", { type: "mindmap_generation_progress_updated", snapshot: { status: "running", progress: 40 } }],
    ["mindmap_generation_progress_cleared", { type: "mindmap_generation_progress_cleared" }],
    ["knowledge_cards_generation_progress_updated", {
      type: "knowledge_cards_generation_progress_updated",
      snapshot: { status: "running", progress: 30 },
    }],
    ["generation_notice_recorded", {
      type: "generation_notice_recorded",
      snapshot: { notices: ["A notice"] },
      jobId: "job-a",
    }],
    ["load_failed", { type: "load_failed", message: "A failed" }],
  ];

  it.each(staleVideoCases)("ignores stale %s for another video", (name, action) => {
    const state = videoBState();
    const next = workspaceReducer(state, {
      ...action,
      seriesId: "series-a",
      videoId: "video-1",
    });

    expect(next).toBe(state);
    expect(next.summary).toBe(currentSummary);
    expect(next.mindmap).toBe(currentMindmap);
    expect(next.notes).toBe(currentNotes);
    expect(next.aiSummary).toBe(currentAiSummary);
    expect(next.savingNote).toBe(state.savingNote);
    expect(next.error).toBe(state.error);
  });

  it.each([
    ["series_mindmap_loaded", { type: "series_mindmap_loaded", mindmap: { id: "series-root", children: [] } }],
    ["series_mindmap_generation_succeeded", {
      type: "series_mindmap_generation_succeeded",
      mindmap: { id: "series-root", children: [] },
    }],
    ["series_overview_loaded", { type: "series_overview_loaded", summariesByVideoId: { "video-1": { title: "A" } } }],
    ["mindmap_generation_progress_updated", { type: "mindmap_generation_progress_updated", snapshot: { status: "running", progress: 50 } }],
    ["mindmap_generation_progress_cleared", { type: "mindmap_generation_progress_cleared" }],
    ["load_failed", { type: "load_failed", message: "Series failed" }],
  ])("ignores stale series-scoped %s when another series or video is active", (name, action) => {
    const videoStateB = videoBState();
    const otherSeriesState = seriesAState({ selectedSeriesId: "series-b" });

    for (const state of [videoStateB, otherSeriesState]) {
      const next = workspaceReducer(state, {
        ...action,
        seriesId: "series-a",
        seriesScope: true,
      });
      expect(next).toBe(state);
    }
  });

  it("applies matching video-scoped completions", () => {
    const state = videoBState({
      selectedVideoId: "video-1",
      summary: null,
      mindmap: null,
      notes: null,
      aiSummary: null,
    });
    const summary = { title: "Fresh", chapters: [{ id: "c1" }] };
    const mindmap = { id: "root", children: [{ id: "child" }] };
    const notes = { seriesId: "series-a", videoId: "video-1", title: "Video 1", notes: [] };

    let next = workspaceReducer(state, {
      type: "summary_loaded",
      summary,
      seriesId: "series-a",
      videoId: "video-1",
    });
    expect(next.summary).toBe(summary);

    next = workspaceReducer(next, {
      type: "mindmap_loaded",
      mindmap,
      seriesId: "series-a",
      videoId: "video-1",
    });
    expect(next.mindmap).toBe(mindmap);

    next = workspaceReducer(next, {
      type: "notes_loaded",
      notes,
      seriesId: "series-a",
      videoId: "video-1",
    });
    expect(next.notes).toBe(notes);

    next = workspaceReducer(next, {
      type: "note_created",
      seriesId: "series-a",
      videoId: "video-1",
      videoTitle: "Video 1",
      note: { id: "note-new", title: "New" },
    });
    expect(next.notes.notes[0]).toEqual({ id: "note-new", title: "New" });

    next = workspaceReducer(next, {
      type: "ai_summary_loaded",
      summary: { content: "Fresh AI" },
      seriesId: "series-a",
      videoId: "video-1",
    });
    expect(next.aiSummary).toEqual({ content: "Fresh AI" });
  });

  it("applies matching series-scoped completions", () => {
    const state = seriesAState({ seriesMindmap: null, seriesOverviewSummariesByVideoId: {} });
    const mindmap = { id: "series-root", children: [{ id: "child" }] };

    let next = workspaceReducer(state, {
      type: "series_mindmap_loaded",
      mindmap,
      seriesId: "series-a",
      seriesScope: true,
    });
    expect(next.seriesMindmap).toBe(mindmap);

    next = workspaceReducer(next, {
      type: "series_mindmap_generation_succeeded",
      mindmap: { id: "series-root-2", children: [] },
      seriesId: "series-a",
      seriesScope: true,
    });
    expect(next.seriesMindmap).toEqual({ id: "series-root-2", children: [] });
  });

  it("keeps legacy unscoped completions working for hosts that have not migrated", () => {
    const state = videoBState({ summary: null, aiSummary: null, notes: null });
    const summary = { title: "Legacy", chapters: [] };
    const next = workspaceReducer(state, { type: "summary_loaded", summary });
    expect(next.summary).toBe(summary);
  });

  it("resets stale note/progress state when switching video or returning to series scope", () => {
    const switchingState = videoBState({
      selectedVideoId: "video-1",
      savingNote: true,
      mindmapGenerationProgress: { status: "running", progress: 60 },
      generatingMindmapKey: "series-a::video-1",
    });

    const nextVideo = workspaceReducer(switchingState, {
      type: "video_selected",
      seriesId: "series-a",
      videoId: "video-2",
    });
    expect(nextVideo.savingNote).toBe(false);
    expect(nextVideo.mindmapGenerationProgress).toBeNull();
    expect(nextVideo.generatingMindmapKey).toBeNull();

    const nextSeries = workspaceReducer(switchingState, { type: "series_context_selected" });
    expect(nextSeries.savingNote).toBe(false);
    expect(nextSeries.mindmapGenerationProgress).toBeNull();
    expect(nextSeries.generatingMindmapKey).toBeNull();
  });
});
