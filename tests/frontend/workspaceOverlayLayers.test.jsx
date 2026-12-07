import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { WorkspacePage } from "@workspace/workspace/ui/WorkspacePage";
import { buildWorkspacePageModel } from "@workspace/workspace/ui/workspacePageModel";

vi.mock("@workspace/runtime/WorkspaceProvider", () => ({
  useWorkspaceRuntime: () => ({ api: {}, host: {} }),
}));
vi.mock("@workspace/workspace/ui/WorkspaceLibraryHomePane", () => ({
  WorkspaceLibraryHomePane: () => null,
}));

const preferenceStorage = {
  getItem: () => null,
  setItem: () => {},
  removeItem: () => {},
};

function makeState(overrides = {}) {
  return {
    loading: false,
    backendReady: true,
    error: "",
    settingsPanelOpen: false,
    usagePageOpen: false,
    settingsPanelInitialTab: "general",
    library: { workspace: { id: "workspace", title: "Library" }, series: [] },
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
    selectedSeriesId: null,
    selectedVideoId: null,
    selectedContextType: "library",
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

function FakeSettingsPanel() {
  return (
    <div role="dialog" aria-label="fake settings">
      <button type="button">设置按钮</button>
    </div>
  );
}

function FakeUsagePanel() {
  return (
    <div role="dialog" aria-label="fake usage">
      <button type="button">用量按钮</button>
    </div>
  );
}

function renderPage({ stateOverrides = {}, actions = {}, panels = {} } = {}) {
  const state = makeState(stateOverrides);
  const page = buildWorkspacePageModel({
    state,
    ui: state.ui,
    selectedContextType: "library",
    activeSeries: null,
    fasterWhisperModels: [],
    ...actions,
  });
  return render(<WorkspacePage page={page} panels={panels} />);
}

describe("WorkspacePage top-level overlays", () => {
  it("portals Settings to the body and makes the workspace shell inert", () => {
    const clearError = vi.fn();
    const view = renderPage({
      stateOverrides: { settingsPanelOpen: true, error: "保存失败：接口地址无效" },
      actions: { onClearError: clearError },
      panels: { Settings: FakeSettingsPanel },
    });

    const shell = view.container.firstChild;
    expect(shell.hasAttribute("inert") || shell.inert === true).toBe(true);
    expect(shell).toHaveAttribute("aria-hidden", "true");

    const dialog = screen.getByRole("dialog", { name: "fake settings" });
    expect(view.container).not.toContainElement(dialog);
    expect(document.body).toContainElement(dialog);
    expect(dialog).toHaveFocus();

    const alert = screen.getByRole("alert");
    expect(view.container).not.toContainElement(alert);
    expect(document.body).toContainElement(alert);
    expect(alert.className).toContain("fixed");
    expect(alert.className).toContain("z-[90]");

    fireEvent.click(screen.getByRole("button", { name: "关闭错误提示" }));
    expect(clearError).toHaveBeenCalledTimes(1);
  });

  it("portals the Usage overlay and keeps the shell inert", () => {
    const view = renderPage({
      stateOverrides: { usagePageOpen: true },
      panels: { Usage: FakeUsagePanel },
    });

    expect(view.container.firstChild.hasAttribute("inert")).toBe(true);
    const dialog = screen.getByRole("dialog", { name: "fake usage" });
    expect(view.container).not.toContainElement(dialog);
    expect(document.body).toContainElement(dialog);
  });

  it("keeps a non-modal error banner in the in-flow shell", () => {
    const view = renderPage({ stateOverrides: { error: "网络错误" } });

    const shell = view.container.firstChild;
    expect(shell.hasAttribute("inert")).toBe(false);
    expect(shell).not.toHaveAttribute("aria-hidden");

    const alert = screen.getByRole("alert");
    expect(view.container).toContainElement(alert);
    expect(alert.className).not.toContain("fixed");
  });

  it("closes the Settings overlay on Escape and consumes the key", () => {
    const closeSettingsPanel = vi.fn();
    renderPage({
      stateOverrides: { settingsPanelOpen: true },
      actions: { onCloseSettingsPanel: closeSettingsPanel },
      panels: { Settings: FakeSettingsPanel },
    });

    const dialog = screen.getByRole("dialog", { name: "fake settings" });
    const notCanceled = fireEvent.keyDown(dialog, { key: "Escape" });

    expect(closeSettingsPanel).toHaveBeenCalledTimes(1);
    expect(notCanceled).toBe(false);
  });
});
