import { useRef, useState } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { WorkspacePage } from "@workspace/workspace/ui/WorkspacePage";
import { buildWorkspacePageModel } from "@workspace/workspace/ui/workspacePageModel";
import { WORKSPACE_LAYOUT_STORAGE_KEY } from "@workspace/workspace/ui/workspaceLayout";

const runtime = vi.hoisted(() => ({
  api: { resourceUrl: (url) => url },
  host: { features: { mediaPreview: "on-demand" } },
}));

vi.mock("@workspace/runtime/WorkspaceProvider", () => ({
  useWorkspaceRuntime: () => runtime,
}));
vi.mock("@workspace/workspace/ui/WorkspaceLibraryHomePane", () => ({
  WorkspaceLibraryHomePane: () => null,
}));
vi.mock("@workspace/workspace/ui/WorkspaceLibraryPanel", () => ({
  WorkspaceLibraryPanel: () => <div data-testid="fake-library-panel" />,
}));
vi.mock("@workspace/workspace/ui/WorkspaceStudioPanels", () => ({
  WorkspaceStudioPanels: ({ layout, panelTools = {}, renderPanel }) => {
    const ids = [];
    const walk = (node) => {
      if (typeof node === "string") {
        ids.push(node);
        return;
      }
      if (!node || typeof node !== "object") return;
      if (node.type === "tabs" && Array.isArray(node.tabs)) node.tabs.forEach(walk);
      if (node.type === "split" && Array.isArray(node.children)) node.children.forEach(walk);
    };
    walk(layout);
    return (
      <div data-testid="fake-mosaic" data-panel-ids={ids.join(",")}>
        {ids.map((id) => (
          <div key={id} data-testid={`fake-mosaic-panel-${id}`}>
            {renderPanel ? renderPanel(id, panelTools[id] ?? id.split("::")[0]) : null}
          </div>
        ))}
      </div>
    );
  },
}));
vi.mock("@workspace/workspace/ui/WorkspaceVideoScopePane", () => ({
  WorkspaceVideoScopePane: ({ panelToolId, onPanelSelectTool }) => (
    <div data-testid={`fake-scope-pane-${panelToolId}`} data-tool-id={panelToolId}>
      <span>{`tool:${panelToolId}`}</span>
      {onPanelSelectTool ? (
        <button
          type="button"
          data-testid={`fake-select-preview-${panelToolId}`}
          onClick={() => onPanelSelectTool("preview")}
        >
          {`全部工具切换预览-${panelToolId}`}
        </button>
      ) : null}
    </div>
  ),
}));
vi.mock("@workspace/workspace/ui/WorkspacePlayerColumn", () => ({
  WorkspacePlayerColumn: ({
    playerVisible,
    shortcutsEnabled,
    playerSeekRequest,
    playbackRate,
    onPlaybackRateChange,
  }) => (
    <div
      data-testid="fake-player-column"
      data-visible={String(Boolean(playerVisible))}
      data-shortcuts={String(Boolean(shortcutsEnabled))}
      data-seek-id={playerSeekRequest?.requestId ?? ""}
      data-seek-seconds={String(playerSeekRequest?.seconds ?? "")}
      data-rate={String(playbackRate ?? "")}
    >
      <button type="button" data-testid="fake-rate-175" onClick={() => onPlaybackRateChange?.(1.75)}>
        rate-1.75
      </button>
      <button type="button" data-testid="fake-rate-025" onClick={() => onPlaybackRateChange?.(0.25)}>
        rate-0.25
      </button>
    </div>
  ),
}));
vi.mock("@workspace/workspace/ui/ChatDrawer", () => ({
  ChatDrawer: () => null,
}));
vi.mock("@workspace/workspace/ui/WorkspaceFinishedToast", () => ({
  WorkspaceFinishedToast: () => null,
}));

const originalInnerWidth = window.innerWidth;
const originalMatchMedia = window.matchMedia;

const activeSeries = {
  id: "series-1",
  title: "B站导入",
  kind: "bilibili_inbox",
  videos: [
    { id: "video-1", title: "测试视频", status: "ready", processed: true, durationSeconds: 788 },
  ],
};

const defaultSummary = {
  chapters: [
    { id: "chapter-1", title: "三区模型", start_seconds: 42, end_seconds: 60, segments: [] },
  ],
};

const emptyStorage = () => ({
  getItem: () => null,
  setItem: () => {},
  removeItem: () => {},
});

function createStorage(initial = {}) {
  const store = new Map(Object.entries(initial));
  return {
    getItem: vi.fn((key) => (store.has(key) ? store.get(key) : null)),
    setItem: vi.fn((key, value) => {
      store.set(String(key), String(value));
    }),
    removeItem: vi.fn((key) => {
      store.delete(String(key));
    }),
  };
}

function layoutStorageKey(scope = "video") {
  return `${WORKSPACE_LAYOUT_STORAGE_KEY}:${scope}`;
}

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
    preferenceStorage: emptyStorage(),
    ...overrides,
  };
}

function makePage({
  storage = createStorage(),
  stateOverrides = {},
  controllerOverrides = {},
  activeSeriesOverride = activeSeries,
  selectedContextType: forcedScope = null,
} = {}) {
  const selectedContextType = forcedScope
    ?? stateOverrides.selectedContextType
    ?? (activeSeriesOverride ? "video" : "library");
  const state = makeState({
    preferenceStorage: storage,
    ...stateOverrides,
    selectedContextType,
  });
  const selectedVideo = selectedContextType === "video"
    ? (activeSeriesOverride?.videos?.find((video) => video.id === state.selectedVideoId)
      ?? activeSeriesOverride?.videos?.[0]
      ?? null)
    : null;
  const page = buildWorkspacePageModel({
    state,
    ui: state.ui,
    selectedContextType,
    activeSeries: activeSeriesOverride,
    selectedVideo,
    playerSeekRequest: state.playerSeekRequest,
    citationFocus: state.citationFocus,
    fasterWhisperModels: [],
    summary: defaultSummary,
    ...controllerOverrides,
  });
  return { page, state, selectedVideo };
}

function renderPage(options = {}) {
  const storage = options.storage ?? createStorage();
  const { page } = makePage({ ...options, storage });
  const view = render(<WorkspacePage page={page} panels={options.panels} />);
  return { ...view, page, storage };
}

function ControllerPageHarness({
  storage,
  stateOverrides = {},
  controllerOverrides = {},
  initialSeekRequest = null,
  initialCitationFocus = null,
  onSeekToTime = null,
  onFocusOverviewAtTime = null,
  seekRequestIdFactory = null,
  panels,
  activeSeriesOverride = activeSeries,
}) {
  const [playerSeekRequest, setPlayerSeekRequest] = useState(initialSeekRequest);
  const [citationFocus, setCitationFocus] = useState(initialCitationFocus);
  const seekCountRef = useRef(0);
  const focusCountRef = useRef(0);
  const selectedContextType = stateOverrides.selectedContextType
    ?? (activeSeriesOverride ? "video" : "library");
  const state = makeState({
    preferenceStorage: storage,
    ...stateOverrides,
    selectedContextType,
    playerSeekRequest,
    citationFocus,
  });
  const selectedVideo = selectedContextType === "video"
    ? (activeSeriesOverride?.videos?.[0] ?? null)
    : null;
  const page = buildWorkspacePageModel({
    state,
    ui: state.ui,
    selectedContextType,
    activeSeries: activeSeriesOverride,
    selectedVideo,
    playerSeekRequest,
    citationFocus,
    fasterWhisperModels: [],
    summary: defaultSummary,
    ...controllerOverrides,
    onSeekToTime: (request) => {
      onSeekToTime?.(request);
      seekCountRef.current += 1;
      const requestId = typeof seekRequestIdFactory === "function"
        ? seekRequestIdFactory(seekCountRef.current, request)
        : request.requestId ?? `harness-seek-${seekCountRef.current}`;
      setPlayerSeekRequest({
        seconds: request.seconds,
        endSeconds: request.endSeconds ?? null,
        chapterTitle: request.chapterTitle ?? "",
        requestId,
        ...(request.reveal === true ? { reveal: true } : {}),
      });
    },
    onFocusOverviewAtTime: (seconds) => {
      onFocusOverviewAtTime?.(seconds);
      focusCountRef.current += 1;
      setCitationFocus({ seconds, requestId: `harness-focus-${focusCountRef.current}` });
    },
  });
  return <WorkspacePage page={page} panels={panels} />;
}

function seedVideoLayout(storage, layout) {
  storage.setItem(layoutStorageKey("video"), JSON.stringify(layout));
  storage.setItem.mockClear();
  storage.getItem.mockClear();
}

function splitNode(container) {
  return container.querySelector('[data-b1-split="true"]');
}

function playerPane(container) {
  return container.querySelector('[data-b1-pane="player"]');
}

function contentPane(container) {
  return container.querySelector('[data-b1-pane="content"]');
}

function openLayoutMenu() {
  fireEvent.click(screen.getByRole("button", { name: "面板布局" }));
}

async function choosePaletteOption(label) {
  fireEvent.keyDown(window, { key: "k", ctrlKey: true });
  const dialog = await screen.findByRole("dialog", { name: "命令面板" });
  const input = within(dialog).getByRole("combobox");
  fireEvent.change(input, { target: { value: label } });
  const option = await within(dialog).findByRole("option", { name: new RegExp(label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")) });
  fireEvent.click(option);
  return dialog;
}

beforeEach(() => {
  runtime.api.resourceUrl = (url) => url;
  runtime.host = { features: { mediaPreview: "on-demand" } };
  Object.defineProperty(window, "innerWidth", {
    configurable: true,
    writable: true,
    value: 1440,
  });
  window.matchMedia = undefined;
});

afterEach(() => {
  cleanup();
  Object.defineProperty(window, "innerWidth", {
    configurable: true,
    writable: true,
    value: originalInnerWidth,
  });
  window.matchMedia = originalMatchMedia;
  document.body.style.cursor = "";
  document.body.style.userSelect = "";
  runtime.api.resourceUrl = (url) => url;
  runtime.host = { features: { mediaPreview: "on-demand" } };
  vi.restoreAllMocks();
});

describe("WorkspacePage on-demand media preview representation (#3)", () => {
  it("starts anchored and hidden, toggles via P (ignoring IME), and remembers an explicit show across reloads", () => {
    const storage = createStorage();
    const onSeekToTime = vi.fn();
    const view = render(
      <ControllerPageHarness
        storage={storage}
        onSeekToTime={onSeekToTime}
      />,
    );

    expect(splitNode(view.container)).toHaveAttribute("data-b1-mode", "dual-pane");
    expect(splitNode(view.container)).toHaveAttribute("data-player-visible", "false");
    expect(playerPane(view.container).classList.contains("hidden")).toBe(true);
    expect(playerPane(view.container)).toHaveAttribute("aria-hidden", "true");
    expect(playerPane(view.container)).toHaveAttribute("inert", "");
    expect(screen.getByTestId("fake-player-column")).toHaveAttribute("data-visible", "false");
    expect(screen.getByTestId("fake-scope-pane-ai-summary")).toHaveTextContent("tool:ai-summary");

    // IME composition must not trigger the bare P shortcut.
    fireEvent.keyDown(window, { key: "p", isComposing: true });
    fireEvent.keyDown(window, { key: "p", keyCode: 229 });
    expect(splitNode(view.container)).toHaveAttribute("data-player-visible", "false");

    fireEvent.keyDown(window, { key: "p" });
    expect(splitNode(view.container)).toHaveAttribute("data-player-visible", "true");
    expect(playerPane(view.container).classList.contains("hidden")).toBe(false);
    expect(screen.getByTestId("fake-player-column")).toHaveAttribute("data-visible", "true");

    fireEvent.keyDown(window, { key: "p" });
    expect(splitNode(view.container)).toHaveAttribute("data-player-visible", "false");
    expect(playerPane(view.container).classList.contains("hidden")).toBe(true);

    // Show again and persist via unmount flush; reloading must honor the explicit choice.
    fireEvent.keyDown(window, { key: "p" });
    expect(splitNode(view.container)).toHaveAttribute("data-player-visible", "true");
    const persistedBeforeUnmount = storage.getItem(layoutStorageKey("video"));
    expect(persistedBeforeUnmount).toBeNull();
    view.unmount();

    const persisted = JSON.parse(storage.getItem(layoutStorageKey("video")));
    expect(persisted.playerVisible).toBe(true);
    expect(persisted.studioLayout.children[0]).toBe("preview::default");

    const reloaded = renderPage({ storage });
    expect(splitNode(reloaded.container)).toHaveAttribute("data-player-visible", "true");
    expect(playerPane(reloaded.container).classList.contains("hidden")).toBe(false);
  });

  it("migrates an auto-persisted legacy default layout to hidden until the user explicitly shows the player", () => {
    const storage = createStorage();
    seedVideoLayout(storage, {
      version: 3,
      sidebarWidth: 320,
      playerWidth: 424,
      playerWidthCustomized: false,
      playerVisible: true,
      rememberedContentDualPane: null,
      studioLayout: {
        type: "split",
        direction: "row",
        children: ["preview::default", "ai-summary::default"],
      },
      panelTools: {},
      chatDrawerWidth: 480,
    });

    const first = renderPage({ storage });
    expect(splitNode(first.container)).toHaveAttribute("data-b1-mode", "dual-pane");
    expect(splitNode(first.container)).toHaveAttribute("data-player-visible", "false");
    first.unmount();

    // Flushing the normalized layout on unmount must not silently turn it into an explicit show.
    const reloadedWhileHidden = renderPage({ storage });
    expect(splitNode(reloadedWhileHidden.container)).toHaveAttribute("data-player-visible", "false");
    fireEvent.click(screen.getByRole("button", { name: "显示播放器" }));
    expect(splitNode(reloadedWhileHidden.container)).toHaveAttribute("data-player-visible", "true");
    reloadedWhileHidden.unmount();

    const persisted = JSON.parse(storage.getItem(layoutStorageKey("video")));
    expect(persisted.playerVisible).toBe(true);
    expect(persisted.playerVisibleExplicit).toBe(true);
    const reloadedAfterShow = renderPage({ storage });
    expect(splitNode(reloadedAfterShow.container)).toHaveAttribute("data-player-visible", "true");
  });

  it("toggles the on-demand player from the top bar and keeps default hosts visible", () => {
    const onDemand = renderPage();
    const showButton = screen.getByRole("button", { name: "显示播放器" });
    expect(showButton).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(showButton);
    expect(splitNode(onDemand.container)).toHaveAttribute("data-player-visible", "true");
    expect(screen.getByRole("button", { name: "显示播放器" })).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(screen.getByRole("button", { name: "显示播放器" }));
    expect(splitNode(onDemand.container)).toHaveAttribute("data-player-visible", "false");
    expect(screen.getByRole("button", { name: "显示播放器" })).toBeInTheDocument();
    onDemand.unmount();

    runtime.host = { features: { mediaPreview: "on" } };
    const defaultHost = renderPage();
    expect(splitNode(defaultHost.container)).toHaveAttribute("data-player-visible", "true");
    expect(playerPane(defaultHost.container).classList.contains("hidden")).toBe(false);
    expect(screen.getByRole("button", { name: "显示播放器" })).toBeInTheDocument();
  });

  it("reveals the hidden player for a Ctrl+K chapter jump without surfacing the citation toast", async () => {
    const storage = createStorage();
    const onSeekToTime = vi.fn();
    const onFocusOverviewAtTime = vi.fn();
    const view = render(
      <ControllerPageHarness
        storage={storage}
        onSeekToTime={onSeekToTime}
        onFocusOverviewAtTime={onFocusOverviewAtTime}
      />,
    );
    expect(splitNode(view.container)).toHaveAttribute("data-player-visible", "false");

    await choosePaletteOption("三区模型");

    await waitFor(() => {
      expect(onSeekToTime).toHaveBeenCalledWith(expect.objectContaining({
        seconds: 42,
        endSeconds: 60,
        chapterTitle: "三区模型",
        reveal: true,
      }));
      expect(splitNode(view.container)).toHaveAttribute("data-player-visible", "true");
    });
    expect(screen.queryByTestId("citation-locate-toast")).toBeNull();
    expect(playerPane(view.container).classList.contains("hidden")).toBe(false);
    await waitFor(() => {
      expect(screen.getByTestId("fake-player-column").getAttribute("data-seek-id")).toMatch(/^harness-seek-1::\d+$/);
    });
  });

  it("reveals the player from the citation toast and keeps non-reveal hidden seeks non-disruptive", async () => {
    const storage = createStorage();
    seedVideoLayout(storage, {
      version: 3,
      sidebarWidth: 320,
      playerWidth: 424,
      playerWidthCustomized: false,
      playerVisible: false,
      rememberedContentDualPane: null,
      studioLayout: {
        type: "split",
        direction: "row",
        children: ["preview::default", "ai-summary::default"],
      },
      panelTools: { "ai-summary::default": "overview" },
      chatDrawerWidth: 480,
    });
    const onSeekToTime = vi.fn();
    const onFocusOverviewAtTime = vi.fn();
    const view = render(
      <ControllerPageHarness
        storage={storage}
        initialSeekRequest={{
          seconds: 120,
          endSeconds: 135,
          chapterTitle: "",
          requestId: "cite-hidden-1",
        }}
        onSeekToTime={onSeekToTime}
        onFocusOverviewAtTime={onFocusOverviewAtTime}
      />,
    );

    await waitFor(() => expect(onFocusOverviewAtTime).toHaveBeenCalledWith(120));
    expect(splitNode(view.container)).toHaveAttribute("data-player-visible", "false");
    const toast = screen.getByTestId("citation-locate-toast");
    expect(toast).toHaveTextContent("已定位至逐字稿 02:00");
    expect(within(toast).getByRole("button", { name: "展开看画面" })).toBeInTheDocument();

    fireEvent.click(within(toast).getByRole("button", { name: "展开看画面" }));

    await waitFor(() => {
      expect(splitNode(view.container)).toHaveAttribute("data-player-visible", "true");
      expect(onSeekToTime).toHaveBeenCalledWith(expect.objectContaining({
        seconds: 120,
        reveal: true,
      }));
      expect(screen.getByTestId("fake-player-column").getAttribute("data-seek-id")).toMatch(/^harness-seek-1::\d+$/);
    });
    await waitFor(() => expect(screen.queryByTestId("citation-locate-toast")).toBeNull());
  });

  it("keeps player visibility orthogonal when switching between 单栏 and 双栏 via menu or quick toggle", async () => {
    const view = renderPage();
    expect(splitNode(view.container)).toHaveAttribute("data-player-visible", "false");

    // Quick-toggle button switches 单栏 -> 双栏 without changing player visibility
    const quickToggle = screen.getByRole("button", { name: "快速切换布局" });
    expect(quickToggle).toHaveAttribute("data-layout-preset", "focus-single");
    fireEvent.click(quickToggle);

    expect(splitNode(view.container)).toHaveAttribute("data-b1-mode", "anchored-mosaic");
    expect(splitNode(view.container)).toHaveAttribute("data-player-visible", "false");
    expect(quickToggle).toHaveAttribute("data-layout-preset", "content-dual");
    expect(await screen.findByTestId("fake-mosaic")).toHaveAttribute("data-panel-ids", "ai-summary::dual-left,overview::dual-right");

    // Open player via independent toggle, then switch 双栏 -> 单栏 -> 双栏: player stays open throughout
    fireEvent.click(screen.getByRole("button", { name: "显示播放器" }));
    expect(splitNode(view.container)).toHaveAttribute("data-player-visible", "true");
    expect(playerPane(view.container).classList.contains("hidden")).toBe(false);

    fireEvent.click(quickToggle);
    expect(splitNode(view.container)).toHaveAttribute("data-b1-mode", "dual-pane");
    expect(splitNode(view.container)).toHaveAttribute("data-player-visible", "true");
    expect(playerPane(view.container).classList.contains("hidden")).toBe(false);
    expect(quickToggle).toHaveAttribute("data-layout-preset", "focus-single");

    openLayoutMenu();
    expect(screen.queryByRole("menuitem", { name: /影音双栏/ })).toBeNull();
    fireEvent.click(screen.getByRole("menuitem", { name: /^双栏/ }));
    expect(splitNode(view.container)).toHaveAttribute("data-b1-mode", "anchored-mosaic");
    expect(splitNode(view.container)).toHaveAttribute("data-player-visible", "true");
    expect(playerPane(view.container).classList.contains("hidden")).toBe(false);
  });

  it("renders 双栏 with exactly the two content panes while keeping hidden player mounted", async () => {
    const view = renderPage();

    openLayoutMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: /^双栏/ }));

    expect(splitNode(view.container)).toHaveAttribute("data-b1-mode", "anchored-mosaic");
    expect(splitNode(view.container)).toHaveAttribute("data-player-visible", "false");
    expect(playerPane(view.container).classList.contains("hidden")).toBe(true);
    const mosaic = await screen.findByTestId("fake-mosaic");
    expect(mosaic).toHaveAttribute("data-panel-ids", "ai-summary::dual-left,overview::dual-right");
    expect(within(mosaic).queryByTestId("fake-player-column")).toBeNull();
    expect(screen.getAllByTestId("fake-player-column")).toHaveLength(1);
    expect(screen.getByTestId("fake-scope-pane-ai-summary")).toHaveTextContent("tool:ai-summary");
    expect(screen.getByTestId("fake-scope-pane-overview")).toHaveTextContent("tool:overview");
  });

  it("keeps the pure-content pair free of an extra overview pane", async () => {
    const view = renderPage();

    openLayoutMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: /概括 \+ 笔记/ }));

    expect(splitNode(view.container)).toHaveAttribute("data-b1-mode", "anchored-mosaic");
    expect(splitNode(view.container)).toHaveAttribute("data-player-visible", "false");
    const mosaic = await screen.findByTestId("fake-mosaic");
    expect(mosaic).toHaveAttribute("data-panel-ids", "ai-summary::dual-left,notes::dual-right");
    expect(screen.queryByTestId("fake-scope-pane-overview")).toBeNull();
    expect(screen.getByTestId("fake-scope-pane-ai-summary")).toHaveTextContent("tool:ai-summary");
    expect(screen.getByTestId("fake-scope-pane-notes")).toHaveTextContent("tool:notes");
  });

  it("renders 单栏 as one content pane without a mosaic or extra overview", () => {
    const view = renderPage();

    openLayoutMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: /^单栏/ }));

    expect(splitNode(view.container)).toHaveAttribute("data-b1-mode", "dual-pane");
    expect(splitNode(view.container)).toHaveAttribute("data-player-visible", "false");
    expect(playerPane(view.container).classList.contains("hidden")).toBe(true);
    expect(screen.queryByTestId("fake-mosaic")).toBeNull();
    expect(screen.getByTestId("fake-scope-pane-ai-summary")).toHaveTextContent("tool:ai-summary");
    expect(screen.queryByTestId("fake-scope-pane-overview")).toBeNull();
    expect(screen.getAllByTestId("fake-player-column")).toHaveLength(1);
  });

  it("activates the player pane when revealing player on a single-pane desktop, but leaves active pane alone on wide screens", async () => {
    Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: 700 });
    const narrow = renderPage();
    expect(splitNode(narrow.container)).toHaveAttribute("data-b1-single-pane", "true");
    fireEvent.click(screen.getByRole("button", { name: "显示播放器" }));
    expect(splitNode(narrow.container)).toHaveAttribute("data-player-visible", "true");
    expect(playerPane(narrow.container).classList.contains("hidden")).toBe(false);
    expect(contentPane(narrow.container).classList.contains("hidden")).toBe(true);
    narrow.unmount();

    Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: 1440 });
    const wide = renderPage();
    fireEvent.click(screen.getByRole("button", { name: "显示播放器" }));
    expect(splitNode(wide.container)).toHaveAttribute("data-player-visible", "true");
    expect(playerPane(wide.container).classList.contains("hidden")).toBe(false);

    // Shrinking to single-pane afterwards shows content (activePane was not forced to player on wide).
    Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: 700 });
    fireEvent(window, new Event("resize"));
    await waitFor(() => {
      expect(splitNode(wide.container)).toHaveAttribute("data-b1-single-pane", "true");
    });
    expect(playerPane(wide.container).classList.contains("hidden")).toBe(true);
    expect(contentPane(wide.container).classList.contains("hidden")).toBe(false);
  });
});

describe("WorkspacePage preview commands keep a single anchored player (#4)", () => {
  it("reveals the hidden on-demand player from Ctrl+K 视频预览 with a single mounted player", async () => {
    const storage = createStorage();
    const view = render(
      <ControllerPageHarness storage={storage} />,
    );
    expect(splitNode(view.container)).toHaveAttribute("data-player-visible", "false");

    await choosePaletteOption("视频预览");

    await waitFor(() => {
      expect(splitNode(view.container)).toHaveAttribute("data-player-visible", "true");
    });
    expect(playerPane(view.container).classList.contains("hidden")).toBe(false);
    expect(screen.getAllByTestId("fake-player-column")).toHaveLength(1);
    expect(screen.getByTestId("fake-scope-pane-ai-summary")).toHaveTextContent("tool:ai-summary");
    expect(screen.queryByTestId("fake-scope-pane-preview")).toBeNull();
    expect(splitNode(view.container)).toHaveAttribute("data-b1-mode", "dual-pane");
  });

  it("reveals an anchored player from a non-anchored layout without duplicating panels", async () => {
    const storage = createStorage();
    seedVideoLayout(storage, {
      version: 3,
      sidebarWidth: 320,
      playerWidth: 424,
      playerWidthCustomized: false,
      playerVisible: false,
      rememberedContentDualPane: null,
      studioLayout: {
        type: "split",
        direction: "row",
        children: ["ai-summary::default", "notes::default"],
      },
      panelTools: {},
      chatDrawerWidth: 480,
    });
    runtime.host = { features: { mediaPreview: "on" } };
    const view = render(<ControllerPageHarness storage={storage} />);

    expect(await screen.findByTestId("fake-mosaic")).toHaveAttribute("data-panel-ids", "ai-summary::default,notes::default");
    await choosePaletteOption("视频预览");

    await waitFor(() => {
      expect(splitNode(view.container)).toBeTruthy();
      expect(splitNode(view.container)).toHaveAttribute("data-b1-mode", "anchored-mosaic");
      expect(splitNode(view.container)).toHaveAttribute("data-player-visible", "true");
    });
    expect(screen.getAllByTestId("fake-player-column")).toHaveLength(1);
    expect(await screen.findByTestId("fake-mosaic")).toHaveAttribute("data-panel-ids", "ai-summary::default,notes::default");
    expect(screen.queryByTestId("fake-scope-pane-preview")).toBeNull();
    expect(playerPane(view.container).classList.contains("hidden")).toBe(false);
  });

  it("keeps an existing non-anchored preview panel active and does not add a second preview", async () => {
    const storage = createStorage();
    seedVideoLayout(storage, {
      version: 3,
      sidebarWidth: 320,
      playerWidth: 424,
      playerWidthCustomized: false,
      playerVisible: false,
      rememberedContentDualPane: null,
      studioLayout: {
        type: "split",
        direction: "column",
        children: ["preview::default", "ai-summary::default"],
      },
      panelTools: {},
      chatDrawerWidth: 480,
    });
    runtime.host = { features: { mediaPreview: "on" } };
    const view = render(<ControllerPageHarness storage={storage} />);

    expect(await screen.findByTestId("fake-mosaic")).toHaveAttribute("data-panel-ids", "preview::default,ai-summary::default");
    expect(screen.getAllByTestId("fake-player-column")).toHaveLength(1);
    const previewPlayer = screen.getByTestId("fake-player-column");
    expect(previewPlayer).toHaveAttribute("data-visible", "true");
    expect(previewPlayer).toHaveAttribute("data-shortcuts", "true");

    await choosePaletteOption("视频预览");

    await waitFor(() => {
      expect(screen.getAllByTestId("fake-player-column")).toHaveLength(1);
    });
    expect(await screen.findByTestId("fake-mosaic")).toHaveAttribute("data-panel-ids", "preview::default,ai-summary::default");
    expect(screen.getByTestId("fake-player-column")).toHaveAttribute("data-visible", "true");
    expect(screen.queryByTestId("fake-scope-pane-preview")).toBeNull();
  });

  it("keeps pure-content panel tools intact when a content panel requests preview", async () => {
    const view = renderPage();

    openLayoutMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: /^双栏/ }));
    expect(splitNode(view.container)).toHaveAttribute("data-player-visible", "false");

    const scopePane = await screen.findByTestId("fake-scope-pane-ai-summary");
    fireEvent.click(within(scopePane).getByTestId("fake-select-preview-ai-summary"));

    expect(splitNode(view.container)).toHaveAttribute("data-b1-mode", "anchored-mosaic");
    expect(splitNode(view.container)).toHaveAttribute("data-player-visible", "true");
    expect(playerPane(view.container).classList.contains("hidden")).toBe(false);
    expect(screen.getAllByTestId("fake-player-column")).toHaveLength(1);
    expect(await screen.findByTestId("fake-mosaic")).toHaveAttribute("data-panel-ids", "ai-summary::dual-left,overview::dual-right");
    expect(screen.getByTestId("fake-scope-pane-ai-summary")).toHaveTextContent("tool:ai-summary");
    expect(screen.getByTestId("fake-scope-pane-overview")).toHaveTextContent("tool:overview");
    expect(screen.queryByTestId("fake-scope-pane-preview")).toBeNull();
  });

  it("reveals the anchored player in single-pane mode when a content panel requests preview", () => {
    Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: 700 });
    const view = renderPage();
    expect(splitNode(view.container)).toHaveAttribute("data-b1-single-pane", "true");
    expect(playerPane(view.container).classList.contains("hidden")).toBe(true);

    fireEvent.click(screen.getByTestId("fake-select-preview-ai-summary"));

    expect(splitNode(view.container)).toHaveAttribute("data-player-visible", "true");
    expect(playerPane(view.container).classList.contains("hidden")).toBe(false);
    expect(contentPane(view.container).classList.contains("hidden")).toBe(true);
    expect(screen.getAllByTestId("fake-player-column")).toHaveLength(1);
  });

  it("selects the player pane when resetting to the B1 layout on single-pane viewports", () => {
    Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: 700 });
    const view = renderPage();
    expect(splitNode(view.container)).toHaveAttribute("data-b1-single-pane", "true");
    expect(splitNode(view.container)).toHaveAttribute("data-player-visible", "false");
    expect(playerPane(view.container).classList.contains("hidden")).toBe(true);

    openLayoutMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: /重置双栏布局/ }));

    expect(splitNode(view.container)).toHaveAttribute("data-player-visible", "true");
    expect(playerPane(view.container).classList.contains("hidden")).toBe(false);
    expect(contentPane(view.container).classList.contains("hidden")).toBe(true);
  });
});

const libraryOnlyState = {
  library: { workspace: { id: "workspace", title: "Library" }, series: [] },
  selectedSeriesId: null,
  selectedVideoId: null,
  selectedContextType: "library",
};

function hiddenOverviewLayout() {
  return {
    version: 3,
    sidebarWidth: 320,
    playerWidth: 424,
    playerWidthCustomized: false,
    playerVisible: false,
    rememberedContentDualPane: null,
    studioLayout: {
      type: "split",
      direction: "row",
      children: ["preview::default", "ai-summary::default"],
    },
    panelTools: { "ai-summary::default": "overview" },
    chatDrawerWidth: 480,
  };
}

function renderSeekPage({ storage, request, citationFocus = null, onFocusOverviewAtTime = vi.fn() }) {
  const { page } = makePage({
    storage,
    stateOverrides: { playerSeekRequest: request, citationFocus },
    controllerOverrides: { onFocusOverviewAtTime },
  });
  return { page, onFocusOverviewAtTime };
}

describe("WorkspacePage layout and player edge cases (#14)", () => {
  it("focuses overview for chat timestamp jumps when media preview is disabled, with or without reveal", () => {
    runtime.host = { features: { mediaPreview: false } };
    const onFocus = vi.fn();
    const view = renderPage({
      stateOverrides: {
        playerSeekRequest: { seconds: 45, endSeconds: 60, requestId: "chat-ts-1" },
      },
      controllerOverrides: { onFocusOverviewAtTime: onFocus },
    });

    expect(onFocus).toHaveBeenCalledTimes(1);
    expect(onFocus).toHaveBeenCalledWith(45);
    expect(view.container.querySelector('[data-b1-split="true"]')).toBeNull();
    expect(screen.queryByTestId("fake-player-column")).toBeNull();
    expect(screen.getByTestId("fake-scope-pane-overview")).toHaveTextContent("tool:overview");
    expect(screen.getByTestId("fake-scope-pane-ai-summary")).toHaveTextContent("tool:ai-summary");
    expect(screen.queryByTestId("citation-locate-toast")).toBeNull();
    view.unmount();

    const revealFocus = vi.fn();
    const revealView = renderPage({
      stateOverrides: {
        playerSeekRequest: { seconds: 75, endSeconds: 90, requestId: "chat-ts-2", reveal: true },
      },
      controllerOverrides: { onFocusOverviewAtTime: revealFocus },
    });
    expect(revealFocus).toHaveBeenCalledTimes(1);
    expect(revealFocus).toHaveBeenCalledWith(75);
    expect(revealView.container.querySelector('[data-b1-split="true"]')).toBeNull();
    expect(screen.queryByTestId("fake-player-column")).toBeNull();
  });

  it("refocuses overview for repeated same-second seeks with the same raw requestId and changes the player key", () => {
    const storage = createStorage();
    seedVideoLayout(storage, hiddenOverviewLayout());
    const onFocus = vi.fn();

    const renderProps = (request) => {
      const { page } = renderSeekPage({ storage, request, onFocusOverviewAtTime: onFocus });
      return <WorkspacePage page={page} />;
    };
    const first = render(renderProps({ seconds: 120, endSeconds: 130, requestId: "same-ms-120", chapterTitle: "" }));

    expect(onFocus).toHaveBeenCalledTimes(1);
    expect(onFocus).toHaveBeenLastCalledWith(120);
    const firstSeekId = screen.getByTestId("fake-player-column").getAttribute("data-seek-id");
    expect(firstSeekId).toMatch(/^same-ms-120::\d+$/);
    expect(screen.getByTestId("citation-locate-toast")).toHaveTextContent("已定位至逐字稿 02:00");
    expect(screen.getByTestId("citation-locate-toast-layer").style.paddingRight).toBe("");
    expect(splitNode(first.container)).toHaveAttribute("data-player-visible", "false");

    first.rerender(renderProps({ seconds: 120, endSeconds: 130, requestId: "same-ms-120", chapterTitle: "" }));

    expect(onFocus).toHaveBeenCalledTimes(2);
    expect(onFocus).toHaveBeenLastCalledWith(120);
    const secondSeekId = screen.getByTestId("fake-player-column").getAttribute("data-seek-id");
    expect(secondSeekId).not.toBe(firstSeekId);
    expect(secondSeekId).toMatch(/^same-ms-120::\d+$/);
  });

  it("uses requestId rather than seconds to avoid double-focusing citations, while still handling repeated raw ids", () => {
    const storage = createStorage();
    seedVideoLayout(storage, hiddenOverviewLayout());
    const onFocus = vi.fn();
    const citationFocus = { seconds: 120, requestId: "cite-ms-120" };

    const renderProps = (request, focus = citationFocus) => {
      const { page } = renderSeekPage({
        storage,
        request,
        citationFocus: focus,
        onFocusOverviewAtTime: onFocus,
      });
      return <WorkspacePage page={page} />;
    };
    const view = render(renderProps({ seconds: 120, requestId: "cite-ms-120" }));

    // The matching citationFocus owns this request, so the page does not double-focus.
    expect(onFocus).not.toHaveBeenCalled();
    expect(screen.getByTestId("citation-locate-toast")).toHaveTextContent("已定位至逐字稿 02:00");

    // A repeated raw id arrives as a new request object: focus must fire this time.
    view.rerender(renderProps({ seconds: 120, requestId: "cite-ms-120" }));
    expect(onFocus).toHaveBeenCalledTimes(1);
    expect(onFocus).toHaveBeenLastCalledWith(120);

    // A new requestId at the same second also focuses even though citationFocus.seconds is unchanged.
    view.rerender(renderProps({ seconds: 120, requestId: "cite-ms-121" }));
    expect(onFocus).toHaveBeenCalledTimes(2);
    expect(onFocus).toHaveBeenLastCalledWith(120);
  });

  it("shifts citation-locate-toast clear of the open non-modal desktop chat drawer", () => {
    Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: 1440 });
    const storage = createStorage();
    seedVideoLayout(storage, hiddenOverviewLayout());

    const renderWithDrawer = (chatDrawerOpen) => {
      const { page } = makePage({
        storage,
        stateOverrides: {
          chatDrawerOpen,
          playerSeekRequest: { seconds: 113, requestId: "cite-drawer-113" },
        },
        controllerOverrides: { chatDrawerOpen },
      });
      return <WorkspacePage page={page} />;
    };

    const view = render(renderWithDrawer(true));
    expect(screen.getByTestId("citation-locate-toast")).toHaveTextContent("已定位至逐字稿 01:53");
    // Drawer width (480) + 12px horizontal breathing margin -> 492px right inset.
    expect(screen.getByTestId("citation-locate-toast-layer").style.paddingRight).toBe("492px");

    view.rerender(renderWithDrawer(false));
    expect(screen.getByTestId("citation-locate-toast-layer").style.paddingRight).toBe("");
  });

  it("switches the hidden citation toast to overview and focuses the requested time", async () => {
    const onFocus = vi.fn();
    const view = renderPage({
      stateOverrides: {
        playerSeekRequest: { seconds: 120, endSeconds: 135, requestId: "cite-no-overview" },
      },
      controllerOverrides: { onFocusOverviewAtTime: onFocus },
    });

    expect(onFocus).not.toHaveBeenCalled();
    expect(splitNode(view.container)).toHaveAttribute("data-player-visible", "false");
    const toast = screen.getByTestId("citation-locate-toast");
    expect(toast).toHaveTextContent("引用 02:00 待定位");

    fireEvent.click(within(toast).getByRole("button", { name: "切至逐字稿定位" }));

    expect(onFocus).toHaveBeenCalledWith(120);
    expect(screen.getByTestId("fake-scope-pane-overview")).toHaveTextContent("tool:overview");
    expect(screen.queryByTestId("fake-scope-pane-ai-summary")).toBeNull();
    expect(splitNode(view.container)).toHaveAttribute("data-player-visible", "false");
    await waitFor(() => {
      const updatedToast = screen.getByTestId("citation-locate-toast");
      expect(updatedToast).toHaveTextContent("已定位至逐字稿 02:00");
      expect(within(updatedToast).queryByRole("button", { name: "切至逐字稿定位" })).toBeNull();
    });
  });

  it("snaps runtime non-standard playback rates onto the seven discrete stops", () => {
    const storage = createStorage();
    renderPage({ storage });

    expect(screen.getByTestId("fake-player-column")).toHaveAttribute("data-rate", "1");
    fireEvent.click(screen.getByTestId("fake-rate-175"));
    expect(screen.getByTestId("fake-player-column")).toHaveAttribute("data-rate", "1.5");
    expect(storage.getItem("video-include.player-playback-rate")).toBe("1.5");

    fireEvent.click(screen.getByTestId("fake-rate-025"));
    expect(screen.getByTestId("fake-player-column")).toHaveAttribute("data-rate", "0.5");
    expect(storage.getItem("video-include.player-playback-rate")).toBe("0.5");
  });
});

describe("WorkspacePage layout persistence and shortcut performance (#11)", () => {
  it("debounces layout persistence and flushes on pagehide, beforeunload, and unmount", () => {
    const storage = createStorage();
    const setTimeoutSpy = vi.spyOn(window, "setTimeout");
    const view = renderPage({ storage });
    const layoutWrites = () => storage.setItem.mock.calls.filter(([key]) => (
      key === layoutStorageKey("video") || key === layoutStorageKey("series")
    ));

    expect(setTimeoutSpy.mock.calls.some(([, delay]) => delay === 250)).toBe(true);
    expect(layoutWrites()).toHaveLength(0);

    fireEvent.click(screen.getByRole("button", { name: "显示播放器" }));
    expect(layoutWrites()).toHaveLength(0);

    fireEvent(window, new Event("pagehide"));
    expect(layoutWrites()).toHaveLength(2);
    expect(JSON.parse(storage.getItem(layoutStorageKey("video"))).playerVisible).toBe(true);

    fireEvent.click(screen.getByRole("button", { name: "显示播放器" }));
    expect(layoutWrites()).toHaveLength(2);
    fireEvent(window, new Event("beforeunload"));
    expect(layoutWrites()).toHaveLength(3);
    expect(JSON.parse(storage.getItem(layoutStorageKey("video"))).playerVisible).toBe(false);

    view.unmount();
    expect(layoutWrites()).toHaveLength(3);
  });

  it("binds the bare P keydown listener once and ignores modified or composing presses", () => {
    const addSpy = vi.spyOn(window, "addEventListener");
    const view = renderPage();
    const keydownAddCount = () => addSpy.mock.calls.filter(([type]) => type === "keydown").length;
    const initialKeydownAdds = keydownAddCount();
    expect(initialKeydownAdds).toBeGreaterThanOrEqual(2);

    expect(splitNode(view.container)).toHaveAttribute("data-player-visible", "false");
    fireEvent.keyDown(window, { key: "p" });
    expect(splitNode(view.container)).toHaveAttribute("data-player-visible", "true");
    fireEvent.keyDown(window, { key: "p" });
    expect(splitNode(view.container)).toHaveAttribute("data-player-visible", "false");
    fireEvent.click(screen.getByRole("button", { name: "显示播放器" }));
    expect(splitNode(view.container)).toHaveAttribute("data-player-visible", "true");
    expect(keydownAddCount()).toBe(initialKeydownAdds);

    fireEvent.keyDown(window, { key: "p", ctrlKey: true });
    fireEvent.keyDown(window, { key: "p", shiftKey: true });
    fireEvent.keyDown(window, { key: "p", isComposing: true });
    expect(splitNode(view.container)).toHaveAttribute("data-player-visible", "true");
    expect(keydownAddCount()).toBe(initialKeydownAdds);
  });
});

describe("WorkspacePage drag-resize cleanup (#15)", () => {
  it("cleans up sidebar drag listeners when a drag is restarted or the page unmounts", () => {
    const view = renderPage();
    const addSpy = vi.spyOn(window, "addEventListener");
    const removeSpy = vi.spyOn(window, "removeEventListener");
    const count = (spy, type) => spy.mock.calls.filter(([eventType]) => eventType === type).length;
    const separator = screen.getByRole("separator", { name: "调整来源列表宽度" });

    fireEvent.pointerDown(separator, { clientX: 332 });
    expect(document.body.style.cursor).toBe("col-resize");
    expect(document.body.style.userSelect).toBe("none");
    expect(count(addSpy, "pointermove")).toBe(1);
    expect(count(addSpy, "pointerup")).toBe(1);
    expect(count(addSpy, "pointercancel")).toBe(1);
    expect(count(addSpy, "blur")).toBe(1);

    // Starting a second drag must clean up the first drag before installing new listeners.
    fireEvent.pointerDown(separator, { clientX: 340 });
    expect(count(removeSpy, "pointermove")).toBe(1);
    expect(count(removeSpy, "pointerup")).toBe(1);
    expect(count(removeSpy, "pointercancel")).toBe(1);
    expect(count(removeSpy, "blur")).toBe(1);
    expect(count(addSpy, "pointermove")).toBe(2);
    expect(document.body.style.cursor).toBe("col-resize");
    expect(document.body.style.userSelect).toBe("none");

    view.unmount();

    expect(count(removeSpy, "pointermove")).toBe(2);
    expect(count(removeSpy, "pointerup")).toBe(2);
    expect(count(removeSpy, "pointercancel")).toBe(2);
    expect(count(removeSpy, "blur")).toBe(2);
    expect(document.body.style.cursor).toBe("");
    expect(document.body.style.userSelect).toBe("");

    fireEvent.pointerMove(window, { clientX: 400 });
    expect(count(addSpy, "pointermove")).toBe(2);
  });
});

describe("WorkspacePage panel error boundaries (#2)", () => {
  function suppressConsoleErrors() {
    return vi.spyOn(console, "error").mockImplementation(() => {});
  }

  function renderLibraryPage({ stateOverrides = {}, controllerOverrides = {}, panels = {} } = {}) {
    return renderPage({
      activeSeriesOverride: null,
      stateOverrides: { ...libraryOnlyState, ...stateOverrides },
      controllerOverrides,
      panels,
    });
  }

  it("catches Settings errors, keeps the modal dismissible, and offers retry recovery", () => {
    suppressConsoleErrors();
    let shouldThrow = true;
    function FlakySettings({ page }) {
      if (shouldThrow) throw new Error("设置模块首次加载失败");
      return <div data-testid="settings-recovered">{`设置已恢复:${page?.shell?.state?.settingsPanelInitialTab ?? ""}`}</div>;
    }
    const closeSettingsPanel = vi.fn();
    renderLibraryPage({
      stateOverrides: { settingsPanelOpen: true },
      controllerOverrides: { onCloseSettingsPanel: closeSettingsPanel },
      panels: { Settings: FlakySettings },
    });

    const dialog = screen.getByRole("dialog", { name: "设置面板加载失败" });
    expect(dialog).toHaveTextContent("设置面板加载失败");
    expect(dialog).toHaveTextContent("设置模块首次加载失败");
    expect(screen.getByRole("alert")).toHaveTextContent("设置面板加载失败");
    expect(screen.getByRole("button", { name: "关闭" })).toBeInTheDocument();

    shouldThrow = false;
    fireEvent.click(within(dialog).getByRole("button", { name: "重试" }));

    expect(screen.getByTestId("settings-recovered")).toHaveTextContent("设置已恢复:general");
    expect(screen.queryByRole("dialog", { name: "设置面板加载失败" })).toBeNull();
  });

  it("resets Settings fallback when the open state/tab resetKeys change", async () => {
    suppressConsoleErrors();
    let shouldThrow = true;
    function ConditionalSettings({ page }) {
      if (shouldThrow) throw new Error("设置标签页加载失败");
      return <div data-testid="settings-tab-recovered">{`标签:${page?.shell?.state?.settingsPanelInitialTab ?? ""}`}</div>;
    }
    const panels = { Settings: ConditionalSettings };
    const storage = createStorage();
    const renderElement = (initialTab) => {
      const { page } = makePage({
        storage,
        activeSeriesOverride: null,
        stateOverrides: {
          ...libraryOnlyState,
          settingsPanelOpen: true,
          settingsPanelInitialTab: initialTab,
        },
      });
      return <WorkspacePage page={page} panels={panels} />;
    };

    const view = render(renderElement("general"));
    expect(screen.getByRole("dialog", { name: "设置面板加载失败" })).toBeInTheDocument();

    shouldThrow = false;
    view.rerender(renderElement("runtime"));

    await waitFor(() => {
      expect(screen.getByTestId("settings-tab-recovered")).toHaveTextContent("标签:runtime");
    });
    expect(screen.queryByRole("dialog", { name: "设置面板加载失败" })).toBeNull();
  });

  it("renders a dismissible Usage fallback when the Usage panel throws", () => {
    suppressConsoleErrors();
    function BoomUsage() {
      throw new Error("用量模块崩溃");
    }
    const closeUsagePage = vi.fn();
    const view = renderLibraryPage({
      stateOverrides: { usagePageOpen: true },
      controllerOverrides: { onCloseUsagePage: closeUsagePage },
      panels: { Usage: BoomUsage },
    });

    expect(view.container.firstChild.hasAttribute("inert") || view.container.firstChild.inert === true).toBe(true);
    const dialog = screen.getByRole("dialog", { name: "用量统计加载失败" });
    expect(dialog).toHaveTextContent("用量统计加载失败");
    expect(dialog).toHaveTextContent("用量模块崩溃");
    expect(view.container).not.toContainElement(dialog);
    expect(document.body).toContainElement(dialog);

    fireEvent.click(dialog);
    expect(closeUsagePage).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId("workspace-panel-error-overlay"));
    expect(closeUsagePage).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(window, { key: "Escape" });
    expect(closeUsagePage).toHaveBeenCalledTimes(2);
    fireEvent.click(within(dialog).getByRole("button", { name: "关闭" }));
    expect(closeUsagePage).toHaveBeenCalledTimes(3);
  });

  it("lets Settings fallbacks dismiss via the overlay Escape handler, backdrop, close button, and window Escape", () => {
    suppressConsoleErrors();
    function BoomSettings() {
      throw new Error("设置面板崩溃");
    }
    const closeSettingsPanel = vi.fn();
    renderLibraryPage({
      stateOverrides: { settingsPanelOpen: true },
      controllerOverrides: { onCloseSettingsPanel: closeSettingsPanel },
      panels: { Settings: BoomSettings },
    });

    const dialog = screen.getByRole("dialog", { name: "设置面板加载失败" });
    expect(dialog).toHaveTextContent("设置面板崩溃");
    fireEvent.click(dialog);
    expect(closeSettingsPanel).not.toHaveBeenCalled();

    fireEvent.keyDown(dialog, { key: "Escape" });
    expect(closeSettingsPanel).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByTestId("workspace-panel-error-overlay"));
    expect(closeSettingsPanel).toHaveBeenCalledTimes(2);
    fireEvent.click(within(dialog).getByRole("button", { name: "关闭" }));
    expect(closeSettingsPanel).toHaveBeenCalledTimes(3);
    fireEvent.keyDown(window, { key: "Escape" });
    expect(closeSettingsPanel).toHaveBeenCalledTimes(4);
  });

  it.each([
    ["close button", (dialog) => fireEvent.click(within(dialog).getByRole("button", { name: "关闭" }))],
    ["Escape", () => fireEvent.keyDown(window, { key: "Escape" })],
    ["backdrop", () => fireEvent.click(screen.getByTestId("workspace-panel-error-overlay"))],
  ])("renders a portaled Import fallback that closes via %s and releases the inert shell", async (_label, dismiss) => {
    suppressConsoleErrors();
    runtime.host = {
      features: { mediaPreview: "on" },
      takePendingImport: () => ({ mode: "link", url: "https://example.test/watch?v=1" }),
    };
    function BoomImport() {
      throw new Error("导入模块崩溃");
    }
    const view = renderLibraryPage({ panels: { Import: BoomImport } });

    const dialog = await screen.findByRole("dialog", { name: "导入面板加载失败" });
    expect(dialog).toHaveTextContent("导入面板加载失败");
    expect(dialog).toHaveTextContent("导入模块崩溃");
    expect(view.container).not.toContainElement(dialog);
    expect(document.body).toContainElement(dialog);
    expect(view.container.firstChild.hasAttribute("inert") || view.container.firstChild.inert === true).toBe(true);

    fireEvent.click(dialog);
    expect(screen.getByTestId("workspace-panel-error-overlay")).toBeInTheDocument();
    dismiss(dialog);

    await waitFor(() => {
      expect(screen.queryByTestId("workspace-panel-error-overlay")).not.toBeInTheDocument();
    });
    await waitFor(() => {
      expect(view.container.firstChild.hasAttribute("inert")).toBe(false);
    });
  });

  it("recovers an Import fallback through retry", async () => {
    suppressConsoleErrors();
    runtime.host = {
      features: { mediaPreview: "on" },
      takePendingImport: () => ({ mode: "link", url: "https://example.test/watch?v=1" }),
    };
    let shouldThrow = true;
    function FlakyImport({ request }) {
      if (shouldThrow) throw new Error("导入首次失败");
      return <div data-testid="import-recovered">{`导入已恢复:${request?.url ?? ""}`}</div>;
    }
    renderLibraryPage({ panels: { Import: FlakyImport } });

    const dialog = await screen.findByRole("dialog", { name: "导入面板加载失败" });
    expect(dialog).toHaveTextContent("导入首次失败");
    shouldThrow = false;
    fireEvent.click(within(dialog).getByRole("button", { name: "重试" }));

    await waitFor(() => {
      expect(screen.getByTestId("import-recovered")).toHaveTextContent("导入已恢复:https://example.test/watch?v=1");
    });
    expect(screen.queryByRole("dialog", { name: "导入面板加载失败" })).toBeNull();
  });
});
