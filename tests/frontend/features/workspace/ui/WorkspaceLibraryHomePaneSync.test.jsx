import { act, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { WorkspaceProvider } from "@workspace/runtime/WorkspaceProvider";
import { WorkspaceLibraryHomePane } from "@workspace/workspace/ui/WorkspaceLibraryHomePane";

const emptyLibrary = {
  workspace: { id: "workspace", title: "VSummary" },
  series: [],
};

function libraryWithVideo(title = "示例视频") {
  return {
    workspace: { id: "workspace", title: "VSummary" },
    series: [{
      id: "series-1",
      title: "系列 1",
      kind: "standard",
      isLinked: false,
      videos: [{
        id: "video-1",
        title,
        sourceName: "video-1.mp4",
        sourceType: "video",
        processed: false,
        hasTranscript: false,
        status: "pending",
        coreProblem: "",
        isLinked: false,
        sourceId: "",
        itemIndex: 0,
        sourceUrl: "",
        provider: "",
        coverUrl: "",
        durationSeconds: 60,
        updatedAt: "2026-12-08T00:00:00Z",
      }],
    }],
  };
}

function makeHost({ liveLibrarySync = false, loadJobs = vi.fn().mockResolvedValue({ items: [] }) } = {}) {
  return {
    api: {
      loadJobs,
      resourceUrl: (path) => path,
      dispose: vi.fn(),
    },
    storage: window.localStorage,
    features: liveLibrarySync ? { liveLibrarySync: true } : {},
  };
}

afterEach(() => {
  vi.useRealTimers();
});

describe("WorkspaceLibraryHomePane active job polling", () => {
  it("does not enter a tight loop when an active job remains unknown after library refresh", async () => {
    vi.useFakeTimers();
    const loadJobs = vi.fn().mockResolvedValue({
      items: [{
        job_id: "job-orphan",
        resource: { type: "video", id: "video-missing" },
        status: "running",
      }],
    });
    const host = makeHost({ liveLibrarySync: true, loadJobs });
    let view;
    const onRefreshLibrary = vi.fn(async () => {
      // Simulate returning a fresh library object reference that still lacks video-missing.
      view.rerender(
        <WorkspaceProvider host={host}>
          <WorkspaceLibraryHomePane
            library={{ workspace: { id: "workspace", title: "VSummary" }, series: [] }}
            onSelectSeries={vi.fn()}
            onAddSeries={vi.fn()}
            onRefreshLibrary={onRefreshLibrary}
          />
        </WorkspaceProvider>,
      );
    });

    view = render(
      <WorkspaceProvider host={host}>
        <WorkspaceLibraryHomePane
          library={emptyLibrary}
          onSelectSeries={vi.fn()}
          onAddSeries={vi.fn()}
          onRefreshLibrary={onRefreshLibrary}
        />
      </WorkspaceProvider>,
    );

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(loadJobs).toHaveBeenCalledTimes(1);
    expect(onRefreshLibrary).toHaveBeenCalledTimes(1);

    // Rerendering with a new library reference must not restart tick() immediately.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(4999);
    });
    expect(loadJobs).toHaveBeenCalledTimes(1);

    // At 5s the next scheduled poll runs, but does not re-refresh the same unknown job_id.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(loadJobs).toHaveBeenCalledTimes(2);
    expect(onRefreshLibrary).toHaveBeenCalledTimes(1);

    view.unmount();
  });

  it("preserves tracked job history across library updates and refreshes when the job disappears", async () => {
    vi.useFakeTimers();
    const loadJobs = vi.fn()
      .mockResolvedValueOnce({
        items: [{
          job_id: "job-1",
          resource: { type: "video", id: "video-1" },
          status: "running",
        }],
      })
      .mockResolvedValueOnce({ items: [] });
    const host = makeHost({ liveLibrarySync: true, loadJobs });
    const onRefreshLibrary = vi.fn().mockResolvedValue(undefined);

    const view = render(
      <WorkspaceProvider host={host}>
        <WorkspaceLibraryHomePane
          library={libraryWithVideo("初始标题")}
          onSelectSeries={vi.fn()}
          onAddSeries={vi.fn()}
          onRefreshLibrary={onRefreshLibrary}
        />
      </WorkspaceProvider>,
    );

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(loadJobs).toHaveBeenCalledTimes(1);
    expect(onRefreshLibrary).not.toHaveBeenCalled();

    // Another sync updates the library prop before job-1 finishes.
    view.rerender(
      <WorkspaceProvider host={host}>
        <WorkspaceLibraryHomePane
          library={libraryWithVideo("更新后的标题")}
          onSelectSeries={vi.fn()}
          onAddSeries={vi.fn()}
          onRefreshLibrary={onRefreshLibrary}
        />
      </WorkspaceProvider>,
    );
    expect(loadJobs).toHaveBeenCalledTimes(1);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000);
    });
    expect(loadJobs).toHaveBeenCalledTimes(2);
    expect(onRefreshLibrary).toHaveBeenCalledTimes(1);

    view.unmount();
  });

  it("refreshes active jobs immediately when the window regains focus", async () => {
    vi.useFakeTimers();
    const loadJobs = vi.fn()
      .mockResolvedValueOnce({ items: [] })
      .mockResolvedValue({
        items: [{
          job_id: "job-1",
          resource: { type: "video", id: "video-1" },
          status: "running",
        }],
      });
    const host = makeHost({ liveLibrarySync: true, loadJobs });
    const view = render(
      <WorkspaceProvider host={host}>
        <WorkspaceLibraryHomePane
          library={libraryWithVideo("示例视频")}
          onSelectSeries={vi.fn()}
          onAddSeries={vi.fn()}
          onRefreshLibrary={vi.fn()}
        />
      </WorkspaceProvider>,
    );

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(loadJobs).toHaveBeenCalledTimes(1);
    expect(view.queryByText("处理中 1")).not.toBeInTheDocument();

    await act(async () => {
      window.dispatchEvent(new Event("focus"));
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(loadJobs).toHaveBeenCalledTimes(2);
    expect(view.getByText("处理中 1")).toBeInTheDocument();

    // The 5s poll was rescheduled after the focus refresh instead of firing twice.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(4999);
    });
    expect(loadJobs).toHaveBeenCalledTimes(2);

    view.unmount();
  });

  it("does not poll jobs on an empty library for non-local hosts without liveLibrarySync", async () => {
    vi.useFakeTimers();
    const loadJobs = vi.fn().mockResolvedValue({ items: [] });
    const host = makeHost({ liveLibrarySync: false, loadJobs });

    const view = render(
      <WorkspaceProvider host={host}>
        <WorkspaceLibraryHomePane
          library={emptyLibrary}
          onSelectSeries={vi.fn()}
          onAddSeries={vi.fn()}
          onRefreshLibrary={vi.fn()}
        />
      </WorkspaceProvider>,
    );

    await act(async () => {
      await vi.advanceTimersByTimeAsync(25000);
    });
    expect(loadJobs).not.toHaveBeenCalled();

    view.unmount();
  });

  it("renders live SSE progress without polling /api/jobs when liveJobsConnected is true", async () => {
    vi.useFakeTimers();
    const loadJobs = vi.fn().mockResolvedValue({ items: [] });
    const host = makeHost({ liveLibrarySync: true, loadJobs });
    const liveJobs = [{
      job_id: "job-live-1",
      resource: { type: "video", id: "video-1" },
      status: "running",
      stage: "transcribe",
      progress: 42.4,
      detail: "正在识别讲话并转换为文字",
    }];

    const view = render(
      <WorkspaceProvider host={host}>
        <WorkspaceLibraryHomePane
          library={libraryWithVideo("SSE 同步视频")}
          liveJobs={liveJobs}
          liveJobsConnected
          onSelectSeries={vi.fn()}
          onAddSeries={vi.fn()}
          onRefreshLibrary={vi.fn()}
        />
      </WorkspaceProvider>,
    );

    await act(async () => {
      await vi.advanceTimersByTimeAsync(15000);
    });
    expect(loadJobs).not.toHaveBeenCalled();
    expect(view.getByText("处理中 1")).toBeInTheDocument();
    expect(view.getByText("42%")).toBeInTheDocument();
    expect(view.getByText("正在识别讲话并转换为文字")).toBeInTheDocument();

    view.unmount();
  });
});
