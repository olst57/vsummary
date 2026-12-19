import { describe, expect, it, vi } from "vitest";

import { createWorkspaceContentActionFactory } from "@workspace/workspace/model/workspaceContentActions";
import { workspaceReducer } from "@workspace/workspace/model/workspaceReducer";
import { createInitialWorkspaceState } from "@workspace/workspace/model/workspaceState";

const videoA = { id: "video-1", title: "Video 1", processed: true, durationSeconds: 120 };
const videoB = { id: "video-2", title: "Video 2", processed: true, durationSeconds: 120 };
const library = {
  workspace: { id: "workspace" },
  series: [
    { id: "series-a", title: "Series A", videos: [videoA, videoB] },
    { id: "series-b", title: "Series B", videos: [{ id: "video-3", title: "Video 3", processed: true }] },
  ],
};

function videoState({ seriesId = "series-a", videoId = "video-2", context = "video", ...overrides } = {}) {
  return {
    ...createInitialWorkspaceState(),
    library,
    selectedContextType: context,
    selectedSeriesId: seriesId,
    selectedVideoId: videoId,
    tools: {
      overview: { generated: true },
      mindmap: { available: true, generated: true, status: "ready" },
      knowledgeCards: { available: true, generated: true, status: "ready" },
      aiSummary: { generated: true, status: "ready" },
      courseware: {},
    },
    summary: { title: "B summary", chapters: [] },
    mindmap: { id: "b-root", children: [] },
    aiSummary: { content: "B AI summary" },
    notes: {
      seriesId: "series-a",
      videoId: "video-2",
      title: "Video 2",
      notes: [{ id: "note-b", title: "B note", content: "keep me" }],
    },
    ...overrides,
  };
}

function seriesState({ seriesId = "series-a", ...overrides } = {}) {
  return {
    ...createInitialWorkspaceState(),
    library,
    selectedContextType: "series",
    selectedSeriesId: seriesId,
    selectedVideoId: null,
    seriesMindmap: { id: "current-series-root", children: [] },
    ...overrides,
  };
}

function createActions(api, state = videoState({ videoId: "video-1" })) {
  const selectedVideo = library.series
    .flatMap((series) => series.videos)
    .find((video) => video.id === state.selectedVideoId) ?? null;
  const dispatch = vi.fn();
  const actions = createWorkspaceContentActionFactory(api)({ state, dispatch, selectedVideo });
  return { actions, dispatch };
}

function dispatchedActions(dispatch) {
  return dispatch.mock.calls.map(([action]) => action);
}

function applyActions(state, actions) {
  return actions.reduce((current, action) => workspaceReducer(current, action), state);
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

describe("late video-scoped content completions cannot bleed into the next video", () => {
  it("scopes AI summary progress/result and ignores the late completion for video B", async () => {
    const unsubscribe = vi.fn();
    const api = {
      generateVideoAiSummary: vi.fn().mockResolvedValue({ jobId: "ai-job", status: "queued" }),
      subscribeDurableJobProgress: vi.fn(() => unsubscribe),
      loadVideoAiSummary: vi.fn().mockResolvedValue({ content: "A AI summary" }),
      loadVideoTools: vi.fn().mockResolvedValue({ overview: { generated: true } }),
    };
    const { actions, dispatch } = createActions(api);

    await actions.onGenerateAiSummary("general");
    dispatch.mockClear();
    const onProgress = api.subscribeDurableJobProgress.mock.calls[0][1];
    await onProgress({ status: "completed", notices: ["A notice"] });

    const late = dispatchedActions(dispatch);
    expect(late).toContainEqual(expect.objectContaining({
      type: "ai_summary_loaded",
      summary: { content: "A AI summary" },
      seriesId: "series-a",
      videoId: "video-1",
    }));
    expect(late).toContainEqual(expect.objectContaining({
      type: "tools_loaded",
      seriesId: "series-a",
      videoId: "video-1",
    }));
    expect(late).toContainEqual(expect.objectContaining({
      type: "generation_notice_recorded",
      seriesId: "series-a",
      videoId: "video-1",
    }));

    const stateB = videoState();
    const afterLateB = applyActions(stateB, late);
    expect(afterLateB).toBe(stateB);
    expect(afterLateB.aiSummary).toBe(stateB.aiSummary);

    const stateA = videoState({ videoId: "video-1", tools: null, aiSummary: null });
    const afterLateA = applyActions(stateA, late);
    expect(afterLateA.aiSummary).toEqual({ content: "A AI summary" });
    expect(afterLateA.tools).toEqual({ overview: { generated: true } });
  });

  it("scopes AI summary failure paths so they cannot clobber video B", async () => {
    const submission = deferred();
    const api = {
      generateVideoAiSummary: vi.fn(() => submission.promise),
      subscribeDurableJobProgress: vi.fn(() => vi.fn()),
    };
    const { actions, dispatch } = createActions(api);

    const pending = actions.onGenerateAiSummary("general");
    dispatch.mockClear();
    submission.reject(new Error("A submission failed"));
    await pending;

    const stateB = videoState({ generatingAiSummary: true, error: "" });
    const afterLateB = applyActions(stateB, dispatchedActions(dispatch));
    expect(afterLateB).toBe(stateB);
    expect(afterLateB.error).toBe("");
    expect(afterLateB.generatingAiSummary).toBe(true);
  });

  it("scopes mindmap progress, success and failure and ignores them for video B", async () => {
    const api = {
      generateVideoMindmap: vi.fn().mockResolvedValue({ jobId: "mm-job", status: "queued" }),
      subscribeDurableJobProgress: vi.fn(() => vi.fn()),
      loadVideoMindmap: vi.fn().mockResolvedValue({ id: "a-root", children: [{ id: "a-child" }] }),
    };
    const { actions, dispatch } = createActions(api);

    await actions.onGenerateMindmap();
    dispatch.mockClear();
    const onProgress = api.subscribeDurableJobProgress.mock.calls[0][1];
    await onProgress({ status: "running", progress: 40 });
    await onProgress({ status: "completed" });

    const late = dispatchedActions(dispatch);
    expect(late).toContainEqual(expect.objectContaining({
      type: "mindmap_generation_succeeded",
      mindmap: { id: "a-root", children: [{ id: "a-child" }] },
      seriesId: "series-a",
      videoId: "video-1",
    }));
    expect(late.every((action) => action.seriesId === "series-a" && action.videoId === "video-1")).toBe(true);

    const stateB = videoState();
    const afterLateB = applyActions(stateB, late);
    expect(afterLateB).toBe(stateB);
    expect(afterLateB.mindmap).toBe(stateB.mindmap);
    expect(afterLateB.mindmapGenerationProgress).toBeNull();

    const stateA = videoState({ videoId: "video-1", mindmap: null });
    const afterLateA = applyActions(stateA, late);
    expect(afterLateA.mindmap).toEqual({ id: "a-root", children: [{ id: "a-child" }] });
  });

  it("scopes mindmap failure progress/clear so video B stays intact", async () => {
    const api = {
      generateVideoMindmap: vi.fn().mockResolvedValue({ jobId: "mm-job", status: "queued" }),
      subscribeDurableJobProgress: vi.fn(() => vi.fn()),
    };
    const { actions, dispatch } = createActions(api);

    await actions.onGenerateMindmap();
    dispatch.mockClear();
    const onProgress = api.subscribeDurableJobProgress.mock.calls[0][1];
    await onProgress({ status: "failed", error: "A mindmap failed" });

    const stateB = videoState({ error: "" });
    const afterLateB = applyActions(stateB, dispatchedActions(dispatch));
    expect(afterLateB).toBe(stateB);
    expect(afterLateB.error).toBe("");
  });

  it("scopes note create/update/delete completions and failures for video A", async () => {
    const createSubmission = deferred();
    const updateSubmission = deferred();
    const deleteSubmission = deferred();
    const api = {
      createVideoNote: vi.fn(() => createSubmission.promise),
      updateVideoNote: vi.fn(() => updateSubmission.promise),
      deleteVideoNote: vi.fn(() => deleteSubmission.promise),
    };
    const { actions, dispatch } = createActions(api);

    const createPending = actions.onCreateNote({ title: "A note", content: "body" });
    dispatch.mockClear();
    createSubmission.resolve({ id: "note-a", title: "A note", content: "body" });
    await createPending;
    const createLate = dispatchedActions(dispatch);
    expect(createLate).toEqual([expect.objectContaining({
      type: "note_created",
      seriesId: "series-a",
      videoId: "video-1",
      note: { id: "note-a", title: "A note", content: "body" },
    })]);

    dispatch.mockClear();
    const updatePending = actions.onUpdateNote("note-b", { title: "A overwrite", content: "x" });
    dispatch.mockClear();
    updateSubmission.resolve({ id: "note-b", title: "A overwrite", content: "x" });
    await updatePending;
    const updateLate = dispatchedActions(dispatch);
    expect(updateLate).toEqual([expect.objectContaining({
      type: "note_updated",
      seriesId: "series-a",
      videoId: "video-1",
    })]);

    dispatch.mockClear();
    const deletePending = actions.onDeleteNote("note-b");
    dispatch.mockClear();
    deleteSubmission.resolve(undefined);
    await deletePending;
    const deleteLate = dispatchedActions(dispatch);
    expect(deleteLate).toEqual([expect.objectContaining({
      type: "note_deleted",
      noteId: "note-b",
      seriesId: "series-a",
      videoId: "video-1",
    })]);

    const stateB = videoState();
    for (const late of [createLate, updateLate, deleteLate]) {
      const afterLateB = applyActions(stateB, late);
      expect(afterLateB).toBe(stateB);
      expect(afterLateB.notes).toBe(stateB.notes);
    }
  });

  it("scopes note failure paths so a failed save for video A leaves video B untouched", async () => {
    const submission = deferred();
    const api = { createVideoNote: vi.fn(() => submission.promise) };
    const { actions, dispatch } = createActions(api);

    const pending = actions.onCreateNote({ title: "A note", content: "body" });
    dispatch.mockClear();
    submission.reject(new Error("A save failed"));
    await pending;

    const stateB = videoState({ savingNote: true, error: "" });
    const afterLateB = applyActions(stateB, dispatchedActions(dispatch));
    expect(afterLateB).toBe(stateB);
    expect(afterLateB.error).toBe("");
    expect(afterLateB.savingNote).toBe(true);
  });

  it("scopes manual AI summary, summary and transcript updates after switching videos", async () => {
    const aiSubmission = deferred();
    const summarySubmission = deferred();
    const transcriptSubmission = deferred();
    const api = {
      updateVideoAiSummary: vi.fn(() => aiSubmission.promise),
      updateVideoSummary: vi.fn(() => summarySubmission.promise),
      updateVideoTranscript: vi.fn(() => transcriptSubmission.promise),
      loadVideoSummary: vi.fn().mockResolvedValue({ title: "A refreshed summary", chapters: [] }),
      loadWorkspaceLibrary: vi.fn().mockResolvedValue(library),
    };
    const { actions, dispatch } = createActions(api);

    const aiPending = actions.onUpdateAiSummary({ content: "A updated AI" });
    dispatch.mockClear();
    aiSubmission.resolve({ content: "A updated AI" });
    await aiPending;
    const aiLate = dispatchedActions(dispatch);
    expect(aiLate).toEqual([expect.objectContaining({
      type: "ai_summary_loaded",
      seriesId: "series-a",
      videoId: "video-1",
    })]);

    dispatch.mockClear();
    const summaryPending = actions.onUpdateSummary({ title: "A updated" });
    dispatch.mockClear();
    summarySubmission.resolve({ title: "A updated", chapters: [] });
    await summaryPending;
    const summaryLate = dispatchedActions(dispatch).filter((action) => action.type === "summary_loaded");
    expect(summaryLate).toEqual([expect.objectContaining({
      type: "summary_loaded",
      seriesId: "series-a",
      videoId: "video-1",
    })]);

    dispatch.mockClear();
    const transcriptPending = actions.onUpdateTranscript("A transcript");
    dispatch.mockClear();
    transcriptSubmission.resolve(undefined);
    await transcriptPending;
    const transcriptLate = dispatchedActions(dispatch).filter((action) => action.type === "summary_loaded");
    expect(transcriptLate).toEqual([expect.objectContaining({
      type: "summary_loaded",
      seriesId: "series-a",
      videoId: "video-1",
      summary: { title: "A refreshed summary", chapters: [] },
    })]);

    const stateB = videoState();
    for (const late of [aiLate, summaryLate, transcriptLate]) {
      const afterLateB = applyActions(stateB, late);
      expect(afterLateB.summary).toBe(stateB.summary);
      expect(afterLateB.aiSummary).toBe(stateB.aiSummary);
    }
  });
});

describe("late series-scoped mindmap completions cannot bleed into another series or video view", () => {
  it("scopes series mindmap progress, success and failure to the selected series context", async () => {
    const api = {
      generateSeriesMindmap: vi.fn().mockResolvedValue({ jobId: "series-mm-job", status: "queued" }),
      subscribeDurableJobProgress: vi.fn(() => vi.fn()),
      loadSeriesMindmap: vi.fn().mockResolvedValue({ id: "series-a-root", children: [] }),
    };
    const { actions, dispatch } = createActions(api, seriesState({ seriesId: "series-a" }));

    await actions.onGenerateSeriesMindmap();
    dispatch.mockClear();
    const onProgress = api.subscribeDurableJobProgress.mock.calls[0][1];
    await onProgress({ status: "running", progress: 50 });
    await onProgress({ status: "completed" });

    const late = dispatchedActions(dispatch);
    expect(late).toContainEqual(expect.objectContaining({
      type: "series_mindmap_generation_succeeded",
      mindmap: { id: "series-a-root", children: [] },
      seriesId: "series-a",
      seriesScope: true,
    }));
    expect(late.every((action) => action.seriesId === "series-a" && action.seriesScope === true)).toBe(true);

    const otherSeriesState = seriesState({ seriesId: "series-b" });
    expect(applyActions(otherSeriesState, late)).toBe(otherSeriesState);

    const videoStateB = videoState();
    const afterVideoB = applyActions(videoStateB, late);
    expect(afterVideoB).toBe(videoStateB);
    expect(afterVideoB.seriesMindmap).toBe(videoStateB.seriesMindmap);

    const sameSeriesState = seriesState({ seriesId: "series-a", seriesMindmap: null, generatingSeriesMindmap: true });
    const afterSameSeries = applyActions(sameSeriesState, late);
    expect(afterSameSeries.seriesMindmap).toEqual({ id: "series-a-root", children: [] });
    expect(afterSameSeries.generatingSeriesMindmap).toBe(false);
  });

  it("scopes series mindmap failure so another series keeps its error state", async () => {
    const api = {
      generateSeriesMindmap: vi.fn().mockResolvedValue({ jobId: "series-mm-job", status: "queued" }),
      subscribeDurableJobProgress: vi.fn(() => vi.fn()),
    };
    const { actions, dispatch } = createActions(api, seriesState({ seriesId: "series-a" }));

    await actions.onGenerateSeriesMindmap();
    dispatch.mockClear();
    const onProgress = api.subscribeDurableJobProgress.mock.calls[0][1];
    await onProgress({ status: "failed", error: "A series mindmap failed" });

    const otherSeriesState = seriesState({ seriesId: "series-b", error: "" });
    const afterLateB = applyActions(otherSeriesState, dispatchedActions(dispatch));
    expect(afterLateB).toBe(otherSeriesState);
    expect(afterLateB.error).toBe("");
  });
});
