import { describe, expect, it, vi } from "vitest";

import { createWorkspaceContentActionFactory } from "@workspace/workspace/model/workspaceContentActions";
import { createInitialWorkspaceState } from "@workspace/workspace/model/workspaceState";

function createVideoState() {
  const video = { id: "video-1", title: "Video 1", processed: true };
  return {
    state: {
      ...createInitialWorkspaceState(),
      selectedContextType: "video",
      selectedSeriesId: "series-a",
      selectedVideoId: "video-1",
      library: {
        workspace: { id: "workspace" },
        series: [{ id: "series-a", title: "Series A", videos: [video] }],
      },
    },
    selectedVideo: video,
  };
}

function createActions(api) {
  const { state, selectedVideo } = createVideoState();
  const dispatch = vi.fn();
  const createActionsForApi = createWorkspaceContentActionFactory(api);
  const actions = createActionsForApi({ state, dispatch, selectedVideo });
  return { actions, dispatch };
}

describe("scoped content job result dispatches", () => {
  it("scopes generated knowledge cards and unsubscribes on completion", async () => {
    const unsubscribe = vi.fn();
    const api = {
      generateVideoKnowledgeCards: vi.fn().mockResolvedValue({ jobId: "kc-job", status: "queued" }),
      subscribeDurableJobProgress: vi.fn(() => unsubscribe),
      loadVideoKnowledgeCards: vi.fn().mockResolvedValue({ cards: [{ id: "card-1" }] }),
    };
    const { actions, dispatch } = createActions(api);

    await actions.onGenerateKnowledgeCards();
    expect(api.subscribeDurableJobProgress).toHaveBeenCalledWith("kc-job", expect.any(Function));
    const onProgress = api.subscribeDurableJobProgress.mock.calls[0][1];

    await onProgress({ status: "completed" });

    expect(unsubscribe).toHaveBeenCalledTimes(1);
    expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({
      type: "knowledge_cards_loaded",
      cards: { cards: [{ id: "card-1" }] },
      seriesId: "series-a",
      videoId: "video-1",
    }));
  });

  it.each([
    {
      name: "video study plan",
      submit(api) {
        api.generateVideoStudyPlan = vi.fn().mockResolvedValue({ jobId: "sp-job", status: "queued" });
        return (actions) => actions.onGenerateVideoStudyPlan(45);
      },
    },
    {
      name: "courseware",
      submit(api) {
        api.generateVideoCourseware = vi.fn().mockResolvedValue({ jobId: "cw-job", status: "queued" });
        return (actions) => actions.onGenerateVideoCourseware();
      },
    },
    {
      name: "AI summary",
      submit(api) {
        api.generateVideoAiSummary = vi.fn().mockResolvedValue({ jobId: "ai-job", status: "queued" });
        api.loadVideoAiSummary = vi.fn().mockResolvedValue({ content: "generated" });
        return (actions) => actions.onGenerateAiSummary("general");
      },
    },
  ])("scopes tools_loaded when $name completes", async ({ submit }) => {
    const unsubscribe = vi.fn();
    const tools = {
      overview: { generated: true },
      mindmap: { generated: false },
      knowledgeCards: { generated: false },
      aiSummary: { generated: true },
    };
    const api = {
      subscribeDurableJobProgress: vi.fn(() => unsubscribe),
      loadVideoTools: vi.fn().mockResolvedValue(tools),
    };
    const run = submit(api);
    const { actions, dispatch } = createActions(api);

    await run(actions);
    const onProgress = api.subscribeDurableJobProgress.mock.calls[0][1];
    await onProgress({ status: "completed" });

    expect(unsubscribe).toHaveBeenCalledTimes(1);
    expect(dispatch).toHaveBeenCalledWith({
      type: "tools_loaded",
      tools,
      seriesId: "series-a",
      videoId: "video-1",
    });
    actions.dispose();
  });

  it("ignores job callbacks after the action scope is disposed", async () => {
    const unsubscribe = vi.fn();
    const api = {
      generateVideoMindmap: vi.fn().mockResolvedValue({ jobId: "mm-job", status: "queued" }),
      subscribeDurableJobProgress: vi.fn(() => unsubscribe),
    };
    const { actions } = createActions(api);

    await actions.onGenerateMindmap();
    expect(unsubscribe).not.toHaveBeenCalled();

    actions.dispose();
    expect(unsubscribe).toHaveBeenCalledTimes(1);
    actions.dispose();
    expect(unsubscribe).toHaveBeenCalledTimes(1);
  });

  it("does not subscribe when a job submission resolves after dispose", async () => {
    let resolveSubmission;
    const submission = new Promise((resolve) => {
      resolveSubmission = resolve;
    });
    const api = {
      generateVideoCourseware: vi.fn(() => submission),
      subscribeDurableJobProgress: vi.fn(() => vi.fn()),
    };
    const { actions } = createActions(api);

    const pending = actions.onGenerateVideoCourseware();
    actions.dispose();
    resolveSubmission({ jobId: "late-job", status: "queued" });

    await expect(pending).resolves.toEqual({ jobId: "late-job", status: "queued" });
    expect(api.subscribeDurableJobProgress).not.toHaveBeenCalled();
  });
});

describe("download durable subscription disposal", () => {
  it("closes the download subscription and cancels the awaiting action on dispose", async () => {
    const unsubscribe = vi.fn();
    const api = {
      startVideoDownload: vi.fn().mockResolvedValue({ jobId: "dl-job", status: "queued" }),
      subscribeDurableJobProgress: vi.fn(() => unsubscribe),
    };
    const { actions, dispatch } = createActions(api);

    const pending = actions.onDownloadVideo({ id: "video-1" });
    await vi.waitFor(() => expect(api.subscribeDurableJobProgress).toHaveBeenCalledTimes(1));

    actions.dispose();
    await pending;

    expect(unsubscribe).toHaveBeenCalledTimes(1);
    expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({
      type: "video_download_started",
      seriesId: "series-a",
      videoId: "video-1",
    }));
    expect(dispatch).not.toHaveBeenCalledWith(expect.objectContaining({
      type: "video_download_failed",
    }));
  });
});
