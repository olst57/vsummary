import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const runtimeState = vi.hoisted(() => ({
  host: {
    takePendingImport: null,
  },
}));

vi.mock("@alpha03123/vsummary-workspace-ui", async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    useWorkspaceRuntime: () => ({
      api: { resourceUrl: (url) => url },
      host: runtimeState.host,
    }),
    WorkspaceUsagePage: () => {
      throw new Error("usage exploded");
    },
  };
});

vi.mock("@workspace/runtime/WorkspaceProvider", () => ({
  useWorkspaceRuntime: () => ({
    api: { resourceUrl: (url) => url },
    host: runtimeState.host,
  }),
}));

vi.mock("@workspace/workspace/ui/WorkspaceLibraryHomePane", () => ({
  WorkspaceLibraryHomePane: () => <div data-testid="fake-home" />,
}));
vi.mock("@workspace/workspace/ui/WorkspaceLibraryPanel", () => ({
  WorkspaceLibraryPanel: () => <div data-testid="fake-library" />,
}));
vi.mock("@workspace/workspace/ui/WorkspaceStudioPanels", () => ({
  WorkspaceStudioPanels: () => <div data-testid="fake-studio" />,
}));
vi.mock("@workspace/workspace/ui/ChatDrawer", () => ({
  ChatDrawer: () => null,
}));
vi.mock("@workspace/workspace/ui/WorkspaceFinishedToast", () => ({
  WorkspaceFinishedToast: () => null,
}));

vi.mock("@src/local-features/workspace/ui/WorkspaceSettingsPanel", () => ({
  WorkspaceSettingsPanel: () => {
    throw new Error("settings exploded");
  },
}));

vi.mock("@src/local-features/workspace/ui/WorkspaceImportModal", () => ({
  WorkspaceImportModal: () => {
    throw new Error("import exploded");
  },
}));

import { WorkspacePage } from "@workspace/workspace/ui/WorkspacePage";
import { buildWorkspacePageModel } from "@workspace/workspace/ui/workspacePageModel";
import { createDesktopShellBridgeEffects } from "@src/local-features/workspace/ui/DesktopShellBridgeEffects";
import { LocalImportPanel, LocalSettingsPanel, LocalUsagePanel } from "@src/local-features/workspace/ui/LocalPanels";

const preferenceStorage = {
  getItem: () => null,
  setItem: () => {},
  removeItem: () => {},
};

const activeSeries = {
  id: "series-1",
  title: "示例系列",
  videos: [{ id: "video-1", title: "示例视频", status: "ready", processed: true }],
};

function makePage({ settingsPanelOpen = false, usagePageOpen = false, onCloseSettingsPanel = vi.fn(), onCloseUsagePage = vi.fn() } = {}) {
  const state = {
    loading: false,
    backendReady: true,
    error: "",
    settingsPanelOpen,
    usagePageOpen,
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
    ui: { theme: "light", asrModelQuality: "medium", llmProvider: "openai" },
    preferenceStorage,
  };
  return buildWorkspacePageModel({
    state,
    ui: state.ui,
    selectedContextType: "video",
    activeSeries,
    selectedVideo: activeSeries.videos[0],
    fasterWhisperModels: [],
    onCloseSettingsPanel,
    onCloseUsagePage,
  });
}

const localPanels = {
  Settings: LocalSettingsPanel,
  Usage: LocalUsagePanel,
  Import: LocalImportPanel,
};

beforeEach(() => {
  runtimeState.host = { takePendingImport: null };
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("LocalPanels modal error boundaries inside WorkspacePage", () => {
  it("renders a portaled, dismissible error dialog outside the inert workspace when LocalImportPanel fails", async () => {
    runtimeState.host = {
      takePendingImport: () => ({ mode: "series" }),
    };
    const { container } = render(<WorkspacePage page={makePage()} panels={localPanels} />);

    const dialog = await screen.findByRole("dialog", { name: "导入面板加载失败" });
    expect(dialog).toBeInTheDocument();
    expect(screen.getByText("import exploded")).toBeInTheDocument();

    // The workspace shell is marked inert while any modal is open; the error fallback
    // must portal outside it so the close/retry buttons remain interactive.
    const workspaceShell = container.firstChild;
    expect(workspaceShell).toHaveAttribute("inert");
    expect(dialog.closest("[inert]")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "关闭" }));
    await waitFor(() => {
      expect(screen.queryByRole("dialog", { name: "导入面板加载失败" })).not.toBeInTheDocument();
    });
    expect(workspaceShell).not.toHaveAttribute("inert");
  });

  it("renders WorkspacePage's dismissible error dialog when LocalSettingsPanel fails", async () => {
    const onCloseSettingsPanel = vi.fn();
    render(
      <WorkspacePage
        page={makePage({ settingsPanelOpen: true, onCloseSettingsPanel })}
        panels={localPanels}
      />,
    );

    const dialog = await screen.findByRole("dialog", { name: "设置面板加载失败" });
    expect(dialog).toBeInTheDocument();
    expect(screen.getByText("settings exploded")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "关闭" }));
    expect(onCloseSettingsPanel).toHaveBeenCalledTimes(1);
  });

  it("renders WorkspacePage's dismissible error dialog when LocalUsagePanel fails", async () => {
    const onCloseUsagePage = vi.fn();
    render(
      <WorkspacePage
        page={makePage({ usagePageOpen: true, onCloseUsagePage })}
        panels={localPanels}
      />,
    );

    const dialog = await screen.findByRole("dialog", { name: "用量统计加载失败" });
    expect(dialog).toBeInTheDocument();
    expect(screen.getByText("usage exploded")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "关闭" }));
    expect(onCloseUsagePage).toHaveBeenCalledTimes(1);
  });
});

describe("DesktopShellBridgeEffects import modal error boundary", () => {
  it("catches a crashing desktop-triggered import modal and lets the user close it", async () => {
    let emitDrop = null;
    const desktopBridge = {
      isDesktop: () => true,
      onFileDrop: (cb) => {
        emitDrop = cb;
        return () => {};
      },
      onDownloadSaved: () => () => {},
      consumePendingFileDrop: async () => null,
      revealInFolder: vi.fn(),
    };
    const DesktopEffects = createDesktopShellBridgeEffects({
      api: {
        inspectLocalMediaPaths: vi.fn().mockResolvedValue({ hardlinkAvailable: true }),
      },
      actionsRef: { current: {} },
      desktopBridge,
    });

    render(
      <DesktopEffects
        state={{ selectedSeriesId: "series-1", library: { series: [activeSeries] } }}
        dispatch={vi.fn()}
      />,
    );

    emitDrop?.({ paths: ["D:\\videos\\clip.mp4"], hardlinkAvailable: true });

    const dialog = await screen.findByRole("dialog", { name: "导入面板加载失败" });
    expect(dialog).toBeInTheDocument();

    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => {
      expect(screen.queryByRole("dialog", { name: "导入面板加载失败" })).not.toBeInTheDocument();
    });
  });
});
