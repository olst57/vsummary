import { WorkspaceVideoScopeEmbed } from "@src/local-features/workspace/ui/WorkspaceVideoScopeEmbed";
import { render } from "@src/testing/renderWorkspace";
import { fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { isVideoScopeMessage } from "@src/local-features/workspace/ui/WorkspaceVideoScopeEmbed";
import { useWorkspaceController } from "@alpha03123/vsummary-workspace-ui";
import { createInitialWorkspaceState } from "@workspace/workspace/model/workspaceState";

vi.mock("@alpha03123/vsummary-workspace-ui", async (importOriginal) => ({
  ...(await importOriginal()),
  useWorkspaceController: vi.fn(),
  ChatDrawer: () => null,
}));

function selectTarget(part = 1) {
  window.history.replaceState(null, "", `/?embed=video-scope&bilibili_url=${encodeURIComponent(`https://www.bilibili.com/video/BV1example?p=${part}`)}`);
}

function makeController({ linked = true, part = 1 } = {}) {
  const video = { id: "video-1", title: "Current video", sourceId: "BV1example", itemIndex: part, isLinked: linked, status: linked ? "linked" : "ready", processed: !linked };
  const series = { id: "inbox-1", title: "B站导入", kind: "bilibili_inbox", videos: [video] };
  const state = { ...createInitialWorkspaceState(), library: { workspace: { id: "workspace-1", title: "Workspace" }, series: [series] } };
  const controller = {
    state, activeSeries: series, selectedVideo: video, selectedContextType: "video",
    ui: { showTakeaways: true },
    tools: { overview: { generated: true } },
    summary: {
      title: video.title, key_takeaways: [], chapters: [{
        id: "ch-1", title: "Chapter", start_seconds: 290, end_seconds: 370, key_points: [],
        transcript_segments: [
          { start_seconds: 293, end_seconds: 297, text: "First segment" },
          { start_seconds: 357, end_seconds: 365, text: "Second segment" },
        ],
      }],
    },
    onSelectVideo: vi.fn(), onResolveBilibiliInboxVideo: vi.fn(), onProcessLinkedVideo: vi.fn(), onCancelGeneration: vi.fn(),
  };
  useWorkspaceController.mockReturnValue(controller);
  return controller;
}

function makeMessageController() {
  const first = { id: "video-1", title: "First", sourceId: "BV1example", itemIndex: 1, isLinked: false, status: "ready", processed: true };
  const second = { id: "video-2", title: "Second", sourceId: "BV1second", itemIndex: 1, isLinked: false, status: "ready", processed: true };
  const series = { id: "inbox-1", title: "B站导入", kind: "bilibili_inbox", videos: [first, second] };
  const state = { ...createInitialWorkspaceState(), library: { workspace: { id: "workspace-1", title: "Workspace" }, series: [series] } };
  const controller = {
    state, activeSeries: series, selectedVideo: first, selectedContextType: "video",
    ui: { showTakeaways: true }, tools: { overview: { generated: true } },
    summary: { title: first.title, key_takeaways: [], chapters: [] },
    onSelectVideo: vi.fn(), onResolveBilibiliInboxVideo: vi.fn(), onProcessLinkedVideo: vi.fn(), onCancelGeneration: vi.fn(),
  };
  useWorkspaceController.mockReturnValue(controller);
  return controller;
}

beforeEach(() => {
  vi.clearAllMocks();
  selectTarget();
});

afterEach(() => window.history.replaceState(null, "", "/"));

describe("WorkspaceVideoScopeEmbed", () => {
  it.each([1, 2])("opens a linked video at part %i with a processing action", (part) => {
    selectTarget(part);
    const controller = makeController({ part });
    render(<WorkspaceVideoScopeEmbed />);

    fireEvent.click(screen.getByRole("button", { name: "下载并生成" }));

    expect(controller.onSelectVideo).toHaveBeenCalledWith("inbox-1", "video-1");
    expect(controller.onResolveBilibiliInboxVideo).not.toHaveBeenCalled();
    expect(controller.onProcessLinkedVideo).toHaveBeenCalledOnce();
    expect(screen.queryByRole("button", { name: /逐字稿/ })).not.toBeInTheDocument();
  });

  it("disables another processing request while the durable job is active", () => {
    const controller = makeController();
    controller.currentGenerationTask = { snapshot: { status: "running", stage: "download", progress: 10 } };
    render(<WorkspaceVideoScopeEmbed />);

    expect(screen.getByRole("button", { name: "正在处理视频" })).toBeDisabled();
    expect(controller.onProcessLinkedVideo).not.toHaveBeenCalled();
  });

  it("shows processing failures instead of leaving an inactive loading state", () => {
    const controller = makeController();
    controller.state.error = "Injected download failure";
    render(<WorkspaceVideoScopeEmbed />);

    expect(screen.getByRole("alert")).toHaveTextContent("Injected download failure");
    expect(screen.getByRole("button", { name: "下载并生成" })).toBeEnabled();
  });

  it("opens the tool workspace after the linked video becomes local", () => {
    const controller = makeController();
    const { rerender } = render(<WorkspaceVideoScopeEmbed />);
    const downloaded = { ...controller.selectedVideo, isLinked: false, status: "ready", processed: true };
    useWorkspaceController.mockReturnValue({ ...controller, selectedVideo: downloaded, activeSeries: { ...controller.activeSeries, videos: [downloaded] } });
    rerender(<WorkspaceVideoScopeEmbed />);

    expect(screen.getByRole("button", { name: /逐字稿/ })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "下载并生成" })).not.toBeInTheDocument();
  });

  it("accepts the first chrome-extension origin and rejects a second different one", () => {
    const controller = makeMessageController();
    render(<WorkspaceVideoScopeEmbed />);
    expect(controller.onSelectVideo).toHaveBeenCalledWith("inbox-1", "video-1");

    fireEvent(window, new MessageEvent("message", {
      source: window.parent,
      origin: "chrome-extension://first-extension",
      data: { type: "vsummary:set-video-context", context: { url: "https://www.bilibili.com/video/BV1second?p=1", tabId: 1 } },
    }));
    expect(controller.onSelectVideo).toHaveBeenLastCalledWith("inbox-1", "video-2");
    const callsAfterAccepted = controller.onSelectVideo.mock.calls.length;

    fireEvent(window, new MessageEvent("message", {
      source: window.parent,
      origin: "chrome-extension://second-extension",
      data: { type: "vsummary:set-video-context", context: { url: "https://www.bilibili.com/video/BV1example?p=1", tabId: 1 } },
    }));
    expect(controller.onSelectVideo).toHaveBeenCalledTimes(callsAfterAccepted);
  });
});

describe("isVideoScopeMessage", () => {
  it("accepts context updates and seek results from the embedding extension", () => {
    const parentWindow = window.parent;

    expect(isVideoScopeMessage({
      source: parentWindow,
      origin: "chrome-extension://extension-id",
      data: { type: "vsummary:set-video-context" },
    })).toBe(true);
    expect(isVideoScopeMessage({
      source: parentWindow,
      origin: "chrome-extension://extension-id",
      data: { type: "vsummary:seek-result", ok: false },
    })).toBe(true);
  });

  it("rejects messages that do not originate from the embedding extension", () => {
    expect(isVideoScopeMessage({
      source: window,
      origin: "http://127.0.0.1:4173",
      data: { type: "vsummary:seek-result" },
    })).toBe(false);
  });

  it("requires subsequent messages to match the remembered extension origin", () => {
    const parentWindow = window.parent;

    expect(isVideoScopeMessage({
      source: parentWindow,
      origin: "chrome-extension://extension-id",
      data: { type: "vsummary:seek-result", ok: false },
    }, "chrome-extension://extension-id")).toBe(true);
    expect(isVideoScopeMessage({
      source: parentWindow,
      origin: "chrome-extension://other-extension",
      data: { type: "vsummary:seek-result", ok: false },
    }, "chrome-extension://extension-id")).toBe(false);
    expect(isVideoScopeMessage({
      source: parentWindow,
      origin: "https://example.com",
      data: { type: "vsummary:seek-result", ok: false },
    }, "chrome-extension://extension-id")).toBe(false);
  });
});
