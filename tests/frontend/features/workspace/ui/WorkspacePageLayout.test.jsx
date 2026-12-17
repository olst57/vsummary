import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { WorkspacePage } from "@workspace/workspace/ui/WorkspacePage";
import { buildWorkspacePageModel } from "@workspace/workspace/ui/workspacePageModel";

vi.mock("@workspace/runtime/WorkspaceProvider", () => ({
  useWorkspaceRuntime: () => ({ api: { resourceUrl: (url) => url }, host: {} }),
}));
vi.mock("@workspace/workspace/ui/WorkspaceLibraryHomePane", () => ({
  WorkspaceLibraryHomePane: () => null,
}));
vi.mock("@workspace/workspace/ui/WorkspaceLibraryPanel", () => ({
  WorkspaceLibraryPanel: () => <div data-testid="fake-library-panel" />,
}));
vi.mock("@workspace/workspace/ui/WorkspaceStudioPanels", () => ({
  WorkspaceStudioPanels: () => <div data-testid="fake-studio-panels" />,
}));
vi.mock("@workspace/workspace/ui/ChatDrawer", () => ({
  ChatDrawer: () => null,
}));
vi.mock("@workspace/workspace/ui/WorkspaceFinishedToast", () => ({
  WorkspaceFinishedToast: () => null,
}));

const preferenceStorage = {
  getItem: () => null,
  setItem: () => {},
  removeItem: () => {},
};

const activeSeries = {
  id: "series-1",
  title: "B站导入",
  kind: "bilibili_inbox",
  videos: [
    { id: "video-1", title: "测试视频", status: "ready", processed: true },
  ],
};

function makeState(overrides = {}) {
  return {
    loading: false,
    backendReady: true,
    error: "",
    settingsPanelOpen: false,
    usagePageOpen: false,
    settingsPanelInitialTab: "general",
    library: { workspace: { id: "workspace", title: "Library" }, series: [activeSeries] },
    tools: null,
    summary: null,
    mindmap: null,
    seriesMindmap: null,
    seriesMindmapAvailable: false,
    seriesOverviewSummariesByVideoId: {},
    knowledgeCards: null,
    knowledgeCardsGenerating: false,
    knowledgeCardsFeedback: null,
    notes: null,
    knowledgeMemorySnapshot: null,
    selectedSeriesId: activeSeries.id,
    selectedVideoId: activeSeries.videos[0].id,
    selectedContextType: "video",
    selectedNodeId: null,
    previewUrl: null,
    playerSeekRequest: null,
    citationFocus: null,
    chatDrawerOpen: false,
    videoDownloadError: null,
    videoDownloadErrorKey: null,
    videoDownloadProgress: null,
    downloadingVideoKey: null,
    ui: {
      theme: "light",
      asrModelQuality: "medium",
      llmProvider: "openai",
    },
    preferenceStorage,
    ...overrides,
  };
}

function renderWorkspacePage() {
  const state = makeState();
  const page = buildWorkspacePageModel({
    state,
    ui: state.ui,
    selectedContextType: "video",
    activeSeries,
    selectedVideo: activeSeries.videos[0],
    fasterWhisperModels: [],
  });
  const view = render(<WorkspacePage page={page} />);
  const rootContainer = view.container.firstChild;
  vi.spyOn(rootContainer, "getBoundingClientRect").mockReturnValue({
    x: 0,
    y: 0,
    top: 0,
    left: 0,
    right: 1440,
    bottom: 900,
    width: 1440,
    height: 900,
    toJSON: () => ({}),
  });
  return view;
}

const originalInnerWidth = window.innerWidth;

beforeEach(() => {
  Object.defineProperty(window, "innerWidth", {
    configurable: true,
    writable: true,
    value: 1440,
  });
});

afterEach(() => {
  Object.defineProperty(window, "innerWidth", {
    configurable: true,
    writable: true,
    value: originalInnerWidth,
  });
  document.body.style.cursor = "";
  document.body.style.userSelect = "";
  vi.restoreAllMocks();
});

describe("WorkspacePage split card layout and sidebar resizing", () => {
  it("renders shared single-card wrapper and separator ARIA attributes", () => {
    const view = renderWorkspacePage();
    const rootContainer = view.container.firstChild;
    const cardWrapper = rootContainer.firstElementChild;
    const aside = view.container.querySelector("aside");
    const main = view.container.querySelector("main");
    const separator = screen.getByRole("separator", { name: "调整来源列表宽度" });

    expect(cardWrapper.className).toContain("workspace-panel");
    expect(cardWrapper).toContainElement(aside);
    expect(cardWrapper).toContainElement(main);
    expect(aside.className).not.toContain("workspace-panel");
    expect(main.className).not.toContain("workspace-panel");

    expect(separator).toHaveAttribute("aria-valuenow", "320");
    expect(separator).toHaveAttribute("aria-valuemin", "260");
    const initialMax = Number(separator.getAttribute("aria-valuemax"));
    expect(Number.isFinite(initialMax)).toBe(true);
    expect(initialMax).toBeGreaterThanOrEqual(320);
    expect(aside.style.width).toBe("320px");
  });

  it("stops resize arrow keys from reaching window keydown listeners", () => {
    renderWorkspacePage();
    const separator = screen.getByRole("separator", { name: "调整来源列表宽度" });
    const windowKeyDown = vi.fn();
    window.addEventListener("keydown", windowKeyDown);
    fireEvent.keyDown(separator, { key: "ArrowRight" });
    expect(windowKeyDown).not.toHaveBeenCalled();
    window.removeEventListener("keydown", windowKeyDown);
  });

  it("resizes sidebar via keyboard arrows with Shift step and min-width clamp", () => {
    const view = renderWorkspacePage();
    const aside = view.container.querySelector("aside");
    const separator = screen.getByRole("separator", { name: "调整来源列表宽度" });

    fireEvent.keyDown(separator, { key: "ArrowLeft" });
    expect(aside.style.width).toBe("304px");
    expect(separator).toHaveAttribute("aria-valuenow", "304");

    fireEvent.keyDown(separator, { key: "ArrowRight", shiftKey: true });
    expect(aside.style.width).toBe("368px");
    expect(separator).toHaveAttribute("aria-valuenow", "368");

    for (let i = 0; i < 4; i += 1) {
      fireEvent.keyDown(separator, { key: "ArrowLeft", shiftKey: true });
    }
    expect(aside.style.width).toBe("260px");
    expect(separator).toHaveAttribute("aria-valuenow", "260");
  });

  it("clears body cursor and userSelect on pointercancel and window blur", () => {
    renderWorkspacePage();
    const separator = screen.getByRole("separator", { name: "调整来源列表宽度" });

    fireEvent.pointerDown(separator, { clientX: 332 });
    expect(document.body.style.cursor).toBe("col-resize");
    expect(document.body.style.userSelect).toBe("none");

    fireEvent(window, new Event("pointercancel"));
    expect(document.body.style.cursor).toBe("");
    expect(document.body.style.userSelect).toBe("");

    fireEvent.pointerDown(separator, { clientX: 332 });
    expect(document.body.style.cursor).toBe("col-resize");
    expect(document.body.style.userSelect).toBe("none");

    fireEvent(window, new Event("blur"));
    expect(document.body.style.cursor).toBe("");
    expect(document.body.style.userSelect).toBe("");
  });

  it("unmounts separator and removes aside right border when collapsed", async () => {
    const view = renderWorkspacePage();
    const aside = view.container.querySelector("aside");
    expect(aside.className).toContain("md:border-r");

    fireEvent.click(screen.getByRole("button", { name: "收起视频列表" }));

    expect(screen.queryByRole("separator", { name: "调整来源列表宽度" })).toBeNull();
    await waitFor(() => {
      expect(aside.className).toContain("md:border-r-0");
    });
  });
});
