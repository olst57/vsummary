import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { WorkspaceCoursewareView } from "@workspace/workspace/ui/views/WorkspaceCoursewareView";

const runtime = vi.hoisted(() => ({ current: null }));
vi.mock("@workspace/runtime/WorkspaceProvider", () => ({
  useWorkspaceRuntime: () => runtime.current,
}));

const deckFor = (label) => ({
  can_regenerate: true,
  slides: [
    {
      id: `${label}-slide-1`,
      ordinal: 1,
      start_seconds: 0,
      end_seconds: 10,
      image_url: `/${label}/1.png`,
    },
    {
      id: `${label}-slide-2`,
      ordinal: 2,
      start_seconds: 10,
      end_seconds: 20,
      image_url: `/${label}/2.png`,
    },
  ],
});

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function createApi(overrides = {}) {
  return {
    resourceUrl: (url) => url,
    fetchJson: vi.fn().mockResolvedValue(null),
    subscribeDurableJobProgress: vi.fn(() => vi.fn()),
    ...overrides,
  };
}

beforeEach(() => {
  runtime.current = null;
});

afterEach(() => {
  vi.clearAllMocks();
});

describe("WorkspaceCoursewareView cross-scope generation", () => {
  it("unsubscribes immediately and ignores stale job progress after switching video", async () => {
    const unsubscribe = vi.fn();
    const secondDeck = deferred();
    const fetchJson = vi.fn((url) => {
      if (url.includes("/video-2/")) return secondDeck.promise;
      return Promise.resolve(deckFor("video-1"));
    });
    const api = createApi({
      fetchJson,
      subscribeDurableJobProgress: vi.fn(() => unsubscribe),
    });
    runtime.current = { api };
    const onGenerate = vi.fn().mockResolvedValue({ jobId: "job-old", status: "queued" });

    const { rerender } = render(
      <WorkspaceCoursewareView
        seriesId="series-a"
        videoId="video-1"
        tools={{}}
        onGenerate={onGenerate}
      />,
    );
    await screen.findByText("共 2 页课件");

    fireEvent.click(screen.getByRole("button", { name: /重新提取/ }));
    await waitFor(() =>
      expect(api.subscribeDurableJobProgress).toHaveBeenCalledWith("job-old", expect.any(Function)),
    );
    const onOldProgress = api.subscribeDurableJobProgress.mock.calls[0][1];
    await act(async () => {
      await onOldProgress({ status: "running", progress: 30 });
    });
    expect(screen.getByText("正在提取视频课件")).toBeInTheDocument();

    rerender(
      <WorkspaceCoursewareView
        seriesId="series-a"
        videoId="video-2"
        tools={{}}
        onGenerate={onGenerate}
      />,
    );

    expect(unsubscribe).toHaveBeenCalledTimes(1);
    expect(screen.getByText("载入视频课件")).toBeInTheDocument();
    expect(screen.queryByText("正在提取视频课件")).not.toBeInTheDocument();
    const fetchesBeforeStaleCallback = fetchJson.mock.calls.length;

    await act(async () => {
      await onOldProgress({ status: "completed", progress: 100 });
    });
    expect(fetchJson).toHaveBeenCalledTimes(fetchesBeforeStaleCallback);
    expect(screen.getByText("载入视频课件")).toBeInTheDocument();
    expect(screen.queryByText("正在提取视频课件")).not.toBeInTheDocument();

    const callsForVideo1 = fetchJson.mock.calls.filter(([url]) => url.includes("/video-1/"));
    expect(callsForVideo1).toHaveLength(1);

    await act(async () => {
      secondDeck.resolve(deckFor("video-2"));
      await Promise.resolve();
    });
    expect(await screen.findByText("共 2 页课件")).toBeInTheDocument();
    expect(screen.getByRole("img", { name: "课件第 1 页" })).toHaveAttribute("src", "/video-2/1.png");
  });

  it("does not attach a job stream when onGenerate resolves after the video switched", async () => {
    const submission = deferred();
    const api = createApi({ fetchJson: vi.fn().mockResolvedValue(null) });
    runtime.current = { api };
    const onGenerate = vi.fn(() => submission.promise);

    const { rerender } = render(
      <WorkspaceCoursewareView
        seriesId="series-a"
        videoId="video-1"
        tools={{}}
        onGenerate={onGenerate}
      />,
    );
    await screen.findByText("视频课件尚未生成");

    fireEvent.click(screen.getByRole("button", { name: /提取视频课件/ }));
    rerender(
      <WorkspaceCoursewareView
        seriesId="series-a"
        videoId="video-2"
        tools={{}}
        onGenerate={onGenerate}
      />,
    );

    await act(async () => {
      submission.resolve({ jobId: "job-late", status: "queued" });
      await Promise.resolve();
    });

    expect(api.subscribeDurableJobProgress).not.toHaveBeenCalled();
    expect(screen.queryByText("正在提取视频课件")).not.toBeInTheDocument();
  });

  it("closes its durable job subscription on unmount", async () => {
    const unsubscribe = vi.fn();
    const api = createApi({
      fetchJson: vi.fn().mockResolvedValue(deckFor("video-1")),
      subscribeDurableJobProgress: vi.fn(() => unsubscribe),
    });
    runtime.current = { api };

    const { unmount } = render(
      <WorkspaceCoursewareView
        seriesId="series-a"
        videoId="video-1"
        tools={{}}
        onGenerate={vi.fn().mockResolvedValue({ jobId: "job-unmount", status: "queued" })}
      />,
    );
    await screen.findByText("共 2 页课件");

    fireEvent.click(screen.getByRole("button", { name: /重新提取/ }));
    await waitFor(() =>
      expect(api.subscribeDurableJobProgress).toHaveBeenCalledWith("job-unmount", expect.any(Function)),
    );

    unmount();
    expect(unsubscribe).toHaveBeenCalledTimes(1);
  });
});

describe("WorkspaceCoursewareView keyboard handling", () => {
  it("ignores editable targets and IME input, respects higher layers, and consumes Escape", async () => {
    const api = createApi({
      fetchJson: vi.fn().mockResolvedValue(deckFor("video-1")),
    });
    runtime.current = { api };

    render(
      <>
        <WorkspaceCoursewareView seriesId="series-a" videoId="video-1" tools={{}} />
        <input aria-label="probe input" />
        <textarea aria-label="probe textarea" />
        <select aria-label="probe select">
          <option value="a">A</option>
        </select>
        <div contentEditable suppressContentEditableWarning data-testid="probe editable">
          editable
        </div>
      </>,
    );
    await screen.findByText("共 2 页课件");

    fireEvent.click(screen.getByRole("button", { name: /大图精读/ }));
    expect(screen.getByText("1 / 2")).toBeInTheDocument();

    fireEvent.keyDown(window, { key: "ArrowRight" });
    expect(screen.getByText("2 / 2")).toBeInTheDocument();

    fireEvent.keyDown(screen.getByLabelText("probe input"), { key: "ArrowLeft" });
    fireEvent.keyDown(screen.getByLabelText("probe textarea"), { key: "ArrowLeft" });
    fireEvent.keyDown(screen.getByLabelText("probe select"), { key: "ArrowLeft" });
    fireEvent.keyDown(screen.getByTestId("probe editable"), { key: "ArrowLeft" });
    expect(screen.getByText("2 / 2")).toBeInTheDocument();

    const imeEvent = new KeyboardEvent("keydown", {
      key: "ArrowLeft",
      bubbles: true,
      cancelable: true,
    });
    Object.defineProperty(imeEvent, "isComposing", { value: true });
    act(() => {
      window.dispatchEvent(imeEvent);
    });
    expect(screen.getByText("2 / 2")).toBeInTheDocument();

    const handledEvent = new KeyboardEvent("keydown", {
      key: "Escape",
      bubbles: true,
      cancelable: true,
    });
    handledEvent.preventDefault();
    act(() => {
      window.dispatchEvent(handledEvent);
    });
    expect(screen.getByText("2 / 2")).toBeInTheDocument();

    fireEvent.keyDown(screen.getByLabelText("probe input"), { key: "Escape" });
    expect(screen.getByText("2 / 2")).toBeInTheDocument();

    const notCanceled = fireEvent.keyDown(window, { key: "Escape" });
    expect(notCanceled).toBe(false);
    expect(screen.queryByText("2 / 2")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /大图精读/ })).toBeInTheDocument();
  });

  it("stands down while a higher dialog or menu layer is open", async () => {
    const api = createApi({
      fetchJson: vi.fn().mockResolvedValue(deckFor("video-1")),
    });
    runtime.current = { api };

    render(
      <>
        <WorkspaceCoursewareView seriesId="series-a" videoId="video-1" tools={{}} />
        <div role="dialog" aria-label="higher layer dialog">
          <button type="button">dialog action</button>
        </div>
      </>,
    );
    await screen.findByText("共 2 页课件");

    fireEvent.click(screen.getByRole("button", { name: /大图精读/ }));
    expect(screen.getByText("1 / 2")).toBeInTheDocument();

    fireEvent.keyDown(screen.getByRole("button", { name: "dialog action" }), { key: "Escape" });
    expect(screen.getByText("1 / 2")).toBeInTheDocument();

    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.getByText("1 / 2")).toBeInTheDocument();

    fireEvent.keyDown(window, { key: "ArrowRight" });
    expect(screen.getByText("1 / 2")).toBeInTheDocument();
  });
});

describe("WorkspaceCoursewareView + WorkspacePlayerColumn arrow layering", () => {
  function playerProps(onSeek) {
    return {
      seriesId: "series-a",
      videoId: "video-1",
      selectedVideo: { id: "video-1", title: "Video 1", sourceType: "video", durationSeconds: 120 },
      hostRenderVideoPlayer: () => <div data-testid="stage-empty" />,
      onSeek,
      shortcutsEnabled: true,
      playerVisible: true,
      anyModalOpen: false,
    };
  }

  it("navigates active big-slide pages without seeking the player, regardless of listener target", async () => {
    const { WorkspacePlayerColumn } = await import("@workspace/workspace/ui/WorkspacePlayerColumn");
    const api = createApi({ fetchJson: vi.fn().mockResolvedValue(deckFor("video-1")) });
    runtime.current = { api };
    const onSeek = vi.fn();

    render(
      <>
        <WorkspacePlayerColumn {...playerProps(onSeek)} />
        <WorkspaceCoursewareView seriesId="series-a" videoId="video-1" tools={{}} onSeek={onSeek} />
      </>,
    );
    await screen.findByText("共 2 页课件");

    // Without the big slide open, the player still owns bare arrow keys.
    fireEvent.keyDown(document.body, { key: "ArrowRight" });
    expect(onSeek).toHaveBeenCalledTimes(1);
    expect(onSeek).toHaveBeenLastCalledWith(expect.objectContaining({ seconds: 5 }));
    onSeek.mockClear();

    fireEvent.click(screen.getByRole("button", { name: /大图精读/ }));
    expect(screen.getByText("1 / 2")).toBeInTheDocument();

    // Dispatch on body (the target after the clicked slide card unmounts) and on window.
    fireEvent.keyDown(document.body, { key: "ArrowRight" });
    expect(screen.getByText("2 / 2")).toBeInTheDocument();
    fireEvent.keyDown(window, { key: "ArrowLeft" });
    expect(screen.getByText("1 / 2")).toBeInTheDocument();
    fireEvent.keyDown(document.body, { key: "ArrowLeft" });
    expect(screen.getByText("1 / 2")).toBeInTheDocument();
    expect(onSeek).not.toHaveBeenCalled();

    // Closing the big slide returns arrow ownership to the player.
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByText("1 / 2")).not.toBeInTheDocument();
    fireEvent.keyDown(document.body, { key: "ArrowRight" });
    expect(onSeek).toHaveBeenCalledTimes(1);
    expect(onSeek).toHaveBeenLastCalledWith(expect.objectContaining({ seconds: 5 }));
  });

  it("does not steal arrows from focused resize separators or tab widgets while a slide is open", async () => {
    const api = createApi({ fetchJson: vi.fn().mockResolvedValue(deckFor("video-1")) });
    runtime.current = { api };

    render(
      <>
        <WorkspaceCoursewareView seriesId="series-a" videoId="video-1" tools={{}} />
        <div role="separator" tabIndex={0} aria-label="resize separator" data-testid="separator" />
        <div role="tablist" data-testid="tablist">
          <button type="button" role="tab">tab one</button>
        </div>
      </>,
    );
    await screen.findByText("共 2 页课件");
    fireEvent.click(screen.getByRole("button", { name: /大图精读/ }));
    expect(screen.getByText("1 / 2")).toBeInTheDocument();

    const separatorResult = fireEvent.keyDown(screen.getByTestId("separator"), { key: "ArrowRight" });
    expect(separatorResult).toBe(true);
    expect(screen.getByText("1 / 2")).toBeInTheDocument();

    const tabResult = fireEvent.keyDown(screen.getByRole("tab"), { key: "ArrowRight" });
    expect(tabResult).toBe(true);
    expect(screen.getByText("1 / 2")).toBeInTheDocument();

    fireEvent.keyDown(document.body, { key: "ArrowRight" });
    expect(screen.getByText("2 / 2")).toBeInTheDocument();
  });
});
