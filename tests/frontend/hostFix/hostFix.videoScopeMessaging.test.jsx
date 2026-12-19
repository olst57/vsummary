import { render } from "@src/testing/renderWorkspace";
import { act, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createInitialWorkspaceState } from "@workspace/workspace/model/workspaceState";

const controllerRef = vi.hoisted(() => ({ current: null }));

vi.mock("@alpha03123/vsummary-workspace-ui", async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    useWorkspaceController: () => controllerRef.current,
    WorkspaceVideoScopePane: ({ playbackTime, onExternalSeek }) => (
      <div>
        <span data-testid="playback">{playbackTime ?? "none"}</span>
        <button type="button" onClick={() => onExternalSeek?.({ seconds: 33 })}>
          模拟播放器定位
        </button>
      </div>
    ),
    ChatDrawer: () => null,
  };
});

import { WorkspaceVideoScopeEmbed } from "@src/local-features/workspace/ui/WorkspaceVideoScopeEmbed";

function makeController() {
  const video = {
    id: "video-1",
    title: "Current video",
    sourceId: "BV1example",
    itemIndex: 1,
    isLinked: false,
    status: "ready",
    processed: true,
  };
  const series = { id: "inbox-1", title: "B站导入", kind: "bilibili_inbox", videos: [video] };
  const state = {
    ...createInitialWorkspaceState(),
    library: { workspace: { id: "workspace-1", title: "Workspace" }, series: [series] },
  };
  const controller = {
    state,
    activeSeries: series,
    selectedVideo: video,
    selectedContextType: "video",
    ui: { showTakeaways: true },
    tools: { overview: { generated: true } },
    summary: { title: video.title, key_takeaways: [], chapters: [] },
    onSelectVideo: vi.fn(),
    onResolveBilibiliInboxVideo: vi.fn(),
    onProcessLinkedVideo: vi.fn(),
    onCancelGeneration: vi.fn(),
    onOpenSeekReference: vi.fn(),
    onOpenCitationReference: vi.fn(),
  };
  controllerRef.current = controller;
  return controller;
}

function dispatchMessage({ source, origin, data }) {
  const event = new Event("message");
  Object.defineProperties(event, {
    source: { value: source },
    origin: { value: origin },
    data: { value: data },
  });
  act(() => {
    window.dispatchEvent(event);
  });
}

let originalParentDescriptor;
let originalReferrerDescriptor;
let fakeParent;

function setReferrer(value) {
  Object.defineProperty(document, "referrer", {
    configurable: true,
    get: () => value,
  });
}

beforeEach(() => {
  window.history.replaceState(
    null,
    "",
    `/?embed=video-scope&bilibili_url=${encodeURIComponent("https://www.bilibili.com/video/BV1example?p=1")}`,
  );
  originalParentDescriptor = Object.getOwnPropertyDescriptor(window, "parent");
  originalReferrerDescriptor = Object.getOwnPropertyDescriptor(document, "referrer");
  fakeParent = { postMessage: vi.fn() };
  Object.defineProperty(window, "parent", {
    configurable: true,
    get: () => fakeParent,
  });
  makeController();
});

afterEach(() => {
  window.history.replaceState(null, "", "/");
  if (originalParentDescriptor) {
    Object.defineProperty(window, "parent", originalParentDescriptor);
  } else {
    delete window.parent;
  }
  if (originalReferrerDescriptor) {
    Object.defineProperty(document, "referrer", originalReferrerDescriptor);
  } else {
    delete document.referrer;
  }
});

describe("WorkspaceVideoScopeEmbed parent origin handling", () => {
  it("uses the chrome-extension referrer origin for ready/seek replies and rejects other origins", () => {
    setReferrer("chrome-extension://trusted/index.html");
    makeController();
    render(<WorkspaceVideoScopeEmbed />);

    expect(fakeParent.postMessage).toHaveBeenCalledWith(
      { type: "vsummary:video-scope-ready" },
      "chrome-extension://trusted",
    );

    fireEvent.click(screen.getByRole("button", { name: "模拟播放器定位" }));
    expect(fakeParent.postMessage).toHaveBeenLastCalledWith(
      { type: "vsummary:seek", seconds: 33, autoplay: true },
      "chrome-extension://trusted",
    );

    dispatchMessage({
      source: fakeParent,
      origin: "chrome-extension://evil",
      data: { type: "vsummary:playback-time", key: "BV1example:1", tabId: null, seconds: 25 },
    });
    expect(screen.getByTestId("playback")).toHaveTextContent("none");

    dispatchMessage({
      source: fakeParent,
      origin: "chrome-extension://trusted",
      data: { type: "vsummary:playback-time", key: "BV1example:1", tabId: null, seconds: 25 },
    });
    expect(screen.getByTestId("playback")).toHaveTextContent("25");
  });

  it("falls back to '*' for ready when no referrer origin is known, then learns the first accepted origin", () => {
    setReferrer("");
    makeController();
    render(<WorkspaceVideoScopeEmbed />);

    expect(fakeParent.postMessage).toHaveBeenCalledWith({ type: "vsummary:video-scope-ready" }, "*");

    dispatchMessage({
      source: fakeParent,
      origin: "chrome-extension://learned",
      data: { type: "vsummary:set-video-context", context: { url: "https://www.bilibili.com/video/BV1example?p=1", tabId: null } },
    });

    fireEvent.click(screen.getByRole("button", { name: "模拟播放器定位" }));
    expect(fakeParent.postMessage).toHaveBeenLastCalledWith(
      { type: "vsummary:seek", seconds: 33, autoplay: true },
      "chrome-extension://learned",
    );

    dispatchMessage({
      source: fakeParent,
      origin: "chrome-extension://other",
      data: { type: "vsummary:playback-time", key: "BV1example:1", tabId: null, seconds: 41 },
    });
    expect(screen.getByTestId("playback")).toHaveTextContent("none");

    dispatchMessage({
      source: fakeParent,
      origin: "chrome-extension://learned",
      data: { type: "vsummary:playback-time", key: "BV1example:1", tabId: null, seconds: 41 },
    });
    expect(screen.getByTestId("playback")).toHaveTextContent("41");
  });
});
