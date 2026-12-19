import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { WorkspaceStudyPlanView } from "@workspace/workspace/ui/views/WorkspaceStudyPlanView";

const runtime = vi.hoisted(() => ({ current: null }));
vi.mock("@workspace/runtime/WorkspaceProvider", () => ({
  useWorkspaceRuntime: () => runtime.current,
}));

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function planFor(segments, overrides = {}) {
  return {
    id: "plan-1",
    daily_minutes: 45,
    total_minutes: 45,
    video_minutes: 45,
    overview: "Course plan",
    sessions: [
      {
        index: 1,
        title: "Day 1",
        study_minutes: 45,
        watch_minutes: 45,
        segments,
      },
    ],
    progress: {},
    ...overrides,
  };
}

beforeEach(() => {
  runtime.current = null;
});

afterEach(() => {
  vi.clearAllMocks();
});

describe("WorkspaceStudyPlanView cross-scope generation", () => {
  it("unsubscribes immediately and ignores stale job progress after switching series", async () => {
    const unsubscribe = vi.fn();
    const secondPlan = deferred();
    const fetchJson = vi.fn((url) => {
      if (url.includes("/series-b/")) return secondPlan.promise;
      return Promise.resolve(null);
    });
    const api = {
      fetchJson,
      subscribeDurableJobProgress: vi.fn(() => unsubscribe),
    };
    runtime.current = { api };
    const onGenerate = vi.fn().mockResolvedValue({ jobId: "plan-job", status: "queued" });

    const { rerender } = render(
      <WorkspaceStudyPlanView scope="series" seriesId="series-a" available onGenerate={onGenerate} />,
    );
    await screen.findByText("还没有学习计划");

    fireEvent.click(screen.getByRole("button", { name: "制定学习计划" }));
    fireEvent.click(screen.getByRole("button", { name: "生成计划" }));
    await waitFor(() =>
      expect(api.subscribeDurableJobProgress).toHaveBeenCalledWith("plan-job", expect.any(Function)),
    );
    const onOldProgress = api.subscribeDurableJobProgress.mock.calls[0][1];
    await act(async () => {
      await onOldProgress({ status: "running", progress: 20 });
    });
    expect(screen.getByText("正在安排学习计划")).toBeInTheDocument();

    rerender(
      <WorkspaceStudyPlanView scope="series" seriesId="series-b" available onGenerate={onGenerate} />,
    );

    expect(unsubscribe).toHaveBeenCalledTimes(1);
    expect(screen.getByText("载入学习计划")).toBeInTheDocument();
    expect(screen.queryByText("正在安排学习计划")).not.toBeInTheDocument();

    const fetchesBeforeStaleCallback = fetchJson.mock.calls.length;
    await act(async () => {
      await onOldProgress({ status: "completed", progress: 100 });
    });
    expect(fetchJson).toHaveBeenCalledTimes(fetchesBeforeStaleCallback);
    expect(fetchJson.mock.calls.filter(([url]) => url.includes("/series-a/"))).toHaveLength(1);
    expect(screen.getByText("载入学习计划")).toBeInTheDocument();
    expect(screen.queryByText("正在安排学习计划")).not.toBeInTheDocument();

    await act(async () => {
      secondPlan.resolve(null);
      await Promise.resolve();
    });
    expect(await screen.findByText("还没有学习计划")).toBeInTheDocument();
  });

  it("does not attach a job stream when onGenerate resolves after switching series", async () => {
    const submission = deferred();
    const api = {
      fetchJson: vi.fn().mockResolvedValue(null),
      subscribeDurableJobProgress: vi.fn(() => vi.fn()),
    };
    runtime.current = { api };
    const onGenerate = vi.fn(() => submission.promise);

    const { rerender } = render(
      <WorkspaceStudyPlanView scope="series" seriesId="series-a" available onGenerate={onGenerate} />,
    );
    await screen.findByText("还没有学习计划");
    fireEvent.click(screen.getByRole("button", { name: "制定学习计划" }));
    fireEvent.click(screen.getByRole("button", { name: "生成计划" }));

    rerender(
      <WorkspaceStudyPlanView scope="series" seriesId="series-b" available onGenerate={onGenerate} />,
    );
    await act(async () => {
      submission.resolve({ jobId: "plan-late", status: "queued" });
      await Promise.resolve();
    });

    expect(api.subscribeDurableJobProgress).not.toHaveBeenCalled();
    expect(screen.queryByText("正在安排学习计划")).not.toBeInTheDocument();
  });
});

describe("WorkspaceStudyPlanView stale progress write", () => {
  it("ignores a progress save that resolves after switching video", async () => {
    const videoOneSegment = {
      video_id: "video-1",
      video_title: "Video 1",
      chapter_title: "Chapter 1",
      start_seconds: 0,
      end_seconds: 30,
    };
    const videoTwoSegment = {
      video_id: "video-2",
      video_title: "Video 2",
      chapter_title: "Chapter 2",
      start_seconds: 30,
      end_seconds: 60,
    };
    const plan = planFor([videoOneSegment]);
    const saved = deferred();
    const fetchJson = vi.fn((url) => {
      if (url.endsWith("/progress")) return saved.promise;
      return Promise.resolve(plan);
    });
    runtime.current = { api: { fetchJson } };

    const { rerender } = render(
      <WorkspaceStudyPlanView scope="video" seriesId="series-a" videoId="video-1" available />,
    );
    fireEvent.click(await screen.findByRole("button", { name: /学完了/ }));
    await waitFor(() => expect(fetchJson).toHaveBeenCalledWith(
      "/api/series/series-a/study-plan/progress",
      expect.objectContaining({ method: "PUT" }),
    ));

    rerender(
      <WorkspaceStudyPlanView scope="video" seriesId="series-a" videoId="video-2" available />,
    );
    expect(await screen.findByText("此视频未纳入课程计划")).toBeInTheDocument();

    await act(async () => {
      saved.resolve(planFor([videoOneSegment, videoTwoSegment], {
        overview: "STALE PROGRESS",
        progress: { "1": "2026-06-01" },
      }));
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(screen.getByText("此视频未纳入课程计划")).toBeInTheDocument();
    expect(screen.queryByText("STALE PROGRESS")).not.toBeInTheDocument();
    expect(screen.queryByText(/Day 1/)).not.toBeInTheDocument();
  });
});
