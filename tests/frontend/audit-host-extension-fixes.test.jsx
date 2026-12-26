import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createLocalWorkspaceApi } from "@src/local-features/api/localWorkspaceApi";
import { createLocalHost } from "@src/local-features/workspace/localHost";
import { createWorkspaceSettingsActions } from "@src/local-features/workspace/model/workspaceSettingsActions";
import { createLocalWorkspaceEffects } from "@src/local-features/workspace/model/LocalWorkspaceEffects";
import { createLocalImportActions } from "@src/local-features/workspace/model/localImportActions";
import { WorkspaceImportModal } from "@src/local-features/workspace/ui/WorkspaceImportModal";
import { createDesktopShellBridgeEffects } from "@src/local-features/workspace/ui/DesktopShellBridgeEffects";
import { WorkspaceVideoScopeEmbed } from "@src/local-features/workspace/ui/WorkspaceVideoScopeEmbed";
import { SetupTab } from "@src/local-features/workspace/ui/settings/SetupTab";
import { RuntimeTab } from "@src/local-features/workspace/ui/settings/RuntimeTab";
import { EmbeddingSection, RerankSection } from "@src/local-features/workspace/ui/settings/RagSections";
import { normalizeUiSettings } from "@src/local-features/workspace/model/localUiNormalizer";
import { evaluateLocalSetupHealth } from "@src/local-features/workspace/model/localSetupHealth";
import { render as renderWorkspace } from "@src/testing/renderWorkspace";
import { createInitialWorkspaceState } from "@workspace/workspace/model/workspaceState";
import { useWorkspaceController } from "@alpha03123/vsummary-workspace-ui";
import { parseVideoContext } from "../../extensions/bilibili-sidepanel/video-context";
import { createSidePanelController } from "../../extensions/bilibili-sidepanel/sidepanel";
import { ACTIVE_VIDEO_CONTEXTS_KEY } from "../../extensions/bilibili-sidepanel/background-controller";

vi.mock("@alpha03123/vsummary-workspace-ui", async (importOriginal) => ({
  ...(await importOriginal()),
  useWorkspaceController: vi.fn(),
  ChatDrawer: () => null,
}));

function createSettingsApiMocks(overrides = {}) {
  return {
    cancelFasterWhisperModelDownload: vi.fn(),
    cancelRagModelDownload: vi.fn(),
    discoverProviderModels: vi.fn(),
    downloadFasterWhisperModel: vi.fn(),
    downloadRagModel: vi.fn(),
    loadApplicationUpdateStatus: vi.fn(),
    loadAsrApiKey: vi.fn(),
    loadRagEmbeddingApiKey: vi.fn(),
    loadRagRerankApiKey: vi.fn(),
    loadFasterWhisperModels: vi.fn().mockResolvedValue([
      { id: "large-v3-turbo", recommended: true, downloaded: true },
      { id: "medium", recommended: false, downloaded: true },
    ]),
    loadOpenaiApiKey: vi.fn(),
    loadRagModels: vi.fn().mockResolvedValue([]),
    loadWorkspaceSettings: vi.fn(),
    scheduleApplicationUpdate: vi.fn(),
    selectLegacyMigrationSource: vi.fn(),
    inspectLegacyMigration: vi.fn(),
    createLegacyMigrationRun: vi.fn(),
    startLegacyMigrationRun: vi.fn(),
    loadLegacyMigrationRun: vi.fn(),
    loadLatestLegacyMigrationRun: vi.fn(),
    cancelLegacyMigrationRun: vi.fn(),
    testAsrSettings: vi.fn(),
    testRagEmbeddingSettings: vi.fn(),
    testRagRerankSettings: vi.fn(),
    testProviderSettings: vi.fn(),
    updateProviderSettings: vi.fn().mockResolvedValue({}),
    updateWorkspaceSettings: vi.fn().mockImplementation(async (payload) => payload),
    ...overrides,
  };
}

function createEventTarget() {
  const listeners = new Map();
  return {
    addEventListener(type, listener) {
      listeners.set(type, listener);
    },
    dispatch(type, event) {
      listeners.get(type)?.(event);
    },
  };
}

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => {
  vi.useRealTimers();
  window.history.replaceState(null, "", "/");
});

describe("P0-3 & P2-7: BV normalization, non-looping resolve, error reset & retry", () => {
  it("normalizes lowercase/mixed BV prefixes in video-context.js", () => {
    expect(parseVideoContext({ id: 4, url: "https://www.bilibili.com/video/bv1AbCdEf123?p=3" })).toMatchObject({
      tabId: 4,
      key: "BV1AbCdEf123:3",
    });
    expect(parseVideoContext({ id: 5, url: "https://www.bilibili.com/video/bV1xx411c7mD" })).toMatchObject({
      tabId: 5,
      key: "BV1xx411c7mD:1",
    });
  });

  it("matches lowercase bv URL against uppercase BV video in inbox without re-resolving", () => {
    window.history.replaceState(
      null,
      "",
      `/?embed=video-scope&bilibili_url=${encodeURIComponent("https://www.bilibili.com/video/bv1AbCdEf?p=1")}`,
    );
    const video = {
      id: "vid-1",
      title: "Normalized BV Video",
      sourceId: "BV1AbCdEf",
      itemIndex: 1,
      isLinked: true,
      status: "linked",
      processed: false,
    };
    const series = { id: "inbox-1", title: "B站导入", kind: "bilibili_inbox", videos: [video] };
    const controller = {
      state: {
        ...createInitialWorkspaceState(),
        library: { workspace: { id: "w1", title: "W" }, series: [series] },
      },
      activeSeries: series,
      selectedVideo: video,
      selectedContextType: "video",
      ui: { showTakeaways: true },
      tools: {},
      onSelectVideo: vi.fn(),
      onResolveBilibiliInboxVideo: vi.fn(),
      onProcessLinkedVideo: vi.fn(),
      onCancelGeneration: vi.fn(),
    };
    useWorkspaceController.mockReturnValue(controller);

    renderWorkspace(<WorkspaceVideoScopeEmbed />);

    expect(controller.onSelectVideo).toHaveBeenCalledWith("inbox-1", "vid-1");
    expect(controller.onResolveBilibiliInboxVideo).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "下载并生成" })).toBeInTheDocument();
  });

  it("does not loop on failed resolve, allows retry, and resets error on target change", async () => {
    window.history.replaceState(
      null,
      "",
      `/?embed=video-scope&bilibili_url=${encodeURIComponent("https://www.bilibili.com/video/BV1missing?p=1")}`,
    );
    const series = { id: "inbox-1", title: "B站导入", kind: "bilibili_inbox", videos: [] };
    const onResolveBilibiliInboxVideo = vi
      .fn()
      .mockRejectedValueOnce(new Error("网络异常"))
      .mockResolvedValueOnce({ id: "vid-recovered" });
    const controller = {
      state: {
        ...createInitialWorkspaceState(),
        library: { workspace: { id: "w1", title: "W" }, series: [series] },
      },
      activeSeries: null,
      selectedVideo: null,
      selectedContextType: "video",
      ui: { showTakeaways: true },
      tools: {},
      onSelectVideo: vi.fn(),
      onResolveBilibiliInboxVideo,
      onProcessLinkedVideo: vi.fn(),
      onCancelGeneration: vi.fn(),
    };
    useWorkspaceController.mockReturnValue(controller);

    renderWorkspace(<WorkspaceVideoScopeEmbed />);

    expect(await screen.findByText("网络异常")).toBeInTheDocument();
    expect(onResolveBilibiliInboxVideo).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: "重试" }));
    await waitFor(() => {
      expect(onResolveBilibiliInboxVideo).toHaveBeenCalledTimes(2);
    });
  });
});

describe("P1-5: draft RAG/ASR fields never break unrelated PUT /api/settings saves", () => {
  it("localWorkspaceApi omits undefined RAG/ASR endpoint fields instead of injecting defaults", async () => {
    const calls = [];
    const api = createLocalWorkspaceApi(
      {
        async fetchJson(path, options = {}) {
          calls.push({ path, body: options.body ? JSON.parse(options.body) : null });
          return {};
        },
        toProgressSnapshot: (s) => s,
        loadProviderUsage: async () => ({ usage: [] }),
      },
      { desktopBridge: { isDesktop: () => false } },
    );

    await api.updateWorkspaceSettings({
      theme: "dark",
      showTakeaways: true,
      asrProvider: "aliyun_bailian",
      ragRerankEnabled: false,
    });

    expect(calls).toHaveLength(1);
    expect(calls[0].body).not.toHaveProperty("rag_embedding_provider");
    expect(calls[0].body).not.toHaveProperty("rag_embedding_endpoint");
    expect(calls[0].body).not.toHaveProperty("rag_embedding_model");
    expect(calls[0].body).not.toHaveProperty("rag_embedding_dimensions");
    expect(calls[0].body).not.toHaveProperty("rag_rerank_provider");
    expect(calls[0].body).not.toHaveProperty("rag_rerank_endpoint");
    expect(calls[0].body).not.toHaveProperty("rag_rerank_model");
    expect(calls[0].body).not.toHaveProperty("asr_base_url");
  });

  it("omits unsaved/invalid RAG & ASR drafts on unrelated setting saves and preserves local drafts", async () => {
    const api = createSettingsApiMocks({
      updateWorkspaceSettings: vi.fn().mockResolvedValue({
        theme: "dark",
        asrBaseUrl: "https://dashscope.aliyuncs.com",
        ragEmbeddingProvider: "fastembed",
        ragEmbeddingEndpoint: "",
        ragRerankProvider: "fastembed",
        ragRerankEnabled: false,
      }),
    });
    const actions = [];
    const controller = createWorkspaceSettingsActions({
      api,
      coreApi: { subscribeDurableJobProgress: vi.fn() },
      state: {
        ui: normalizeUiSettings({
          theme: "light",
          asrBaseUrl: "bad-draft-url",
          ragEmbeddingProvider: "openai_compatible",
          ragEmbeddingEndpoint: "not-a-url",
          ragEmbeddingModel: "",
          hasRagEmbeddingApiKey: false,
          ragRerankProvider: "api",
          ragRerankEndpoint: "",
          ragRerankModel: "",
          ragRerankEnabled: true,
          hasRagRerankApiKey: false,
        }),
      },
      dispatch: (action) => actions.push(action),
    });

    await controller.onChangeSetting("theme", "dark");

    expect(api.updateWorkspaceSettings).toHaveBeenCalledTimes(1);
    const [payload] = api.updateWorkspaceSettings.mock.calls[0];
    expect(payload.theme).toBe("dark");
    expect(payload).not.toHaveProperty("ragEmbeddingProvider");
    expect(payload).not.toHaveProperty("ragEmbeddingEndpoint");
    expect(payload).not.toHaveProperty("ragEmbeddingModel");
    expect(payload).not.toHaveProperty("ragRerankProvider");
    expect(payload).not.toHaveProperty("ragRerankEndpoint");
    expect(payload).not.toHaveProperty("ragRerankModel");
    expect(payload).not.toHaveProperty("asrBaseUrl");
    expect(payload.ragRerankEnabled).toBe(false);

    const lastLoad = actions.filter((a) => a.type === "workspace_settings_loaded").at(-1);
    expect(lastLoad.settings.theme).toBe("dark");
    expect(lastLoad.settings.asrBaseUrl).toBe("bad-draft-url");
    expect(lastLoad.settings.ragEmbeddingProvider).toBe("openai_compatible");
    expect(lastLoad.settings.ragRerankProvider).toBe("api");
    expect(lastLoad.settings.ragRerankEnabled).toBe(true);
  });
});

describe("P1-6: atomic onChangeSettings batch updates across SetupTab, RuntimeTab, and RagSections", () => {
  it("merges SetupTab hybrid preset atomically into one PUT /api/settings call", async () => {
    const api = createSettingsApiMocks();
    const uiRef = {
      current: normalizeUiSettings({
        asrProvider: "faster_whisper",
        ragEmbeddingProvider: "openai_compatible",
        ragEmbeddingDevice: "gpu",
        runtimeCapabilities: {
          fasterWhisperAvailable: true,
          fastembedAvailable: true,
          gpuEmbeddingAvailable: true,
        },
      }),
    };
    const controller = createWorkspaceSettingsActions({
      api,
      coreApi: { subscribeDurableJobProgress: vi.fn() },
      state: { ui: uiRef.current },
      uiRef,
      dispatch: vi.fn(),
    });

    const setupHealth = evaluateLocalSetupHealth({
      ui: uiRef.current,
      fasterWhisperModels: [{ id: "large-v3-turbo", downloaded: true }],
      ragModels: [{ key: "embedding", downloaded: true }],
    });
    render(
      <SetupTab
        ui={uiRef.current}
        setupHealth={setupHealth}
        runtimeCapabilities={uiRef.current.runtimeCapabilities}
        fasterWhisperAvailable
        fastembedAvailable
        isCloudLiteRuntime={false}
        onChangeSetting={controller.onChangeSetting}
        onChangeSettings={controller.onChangeSettings}
        onNavigate={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: /混合模式/ }));

    await waitFor(() => {
      expect(api.updateWorkspaceSettings).toHaveBeenCalledTimes(1);
    });
    const [payload] = api.updateWorkspaceSettings.mock.calls[0];
    expect(payload.asrProvider).toBe("aliyun_bailian");
    expect(payload.ragEmbeddingProvider).toBe("fastembed");
    expect(payload.ragEmbeddingDevice).toBe("cpu");
  });

  it("RuntimeTab onUseModel switches from aliyun_bailian and preserves chosen modelId atomically", async () => {
    const api = createSettingsApiMocks();
    const uiRef = {
      current: normalizeUiSettings({
        asrProvider: "aliyun_bailian",
        asrModelQuality: "large-v3-turbo",
        runtimeCapabilities: {
          fasterWhisperAvailable: true,
          fastembedAvailable: true,
          gpuEmbeddingAvailable: false,
          onnxruntimeAvailable: true,
        },
      }),
    };
    const controller = createWorkspaceSettingsActions({
      api,
      coreApi: { subscribeDurableJobProgress: vi.fn() },
      state: { ui: uiRef.current },
      uiRef,
      dispatch: vi.fn(),
    });

    render(
      <RuntimeTab
        ui={uiRef.current}
        runtimeCapabilities={uiRef.current.runtimeCapabilities}
        fasterWhisperAvailable
        fastembedAvailable
        gpuEmbeddingAvailable={false}
        onnxruntimeAvailable
        isCloudLiteRuntime={false}
        unavailableReason=""
        fasterWhisperModels={[
          { id: "large-v3-turbo", label: "Large V3 Turbo", recommended: true, downloaded: true },
          { id: "medium", label: "Medium", recommended: false, downloaded: true },
        ]}
        ragModels={[]}
        onChangeSetting={controller.onChangeSetting}
        onChangeSettings={controller.onChangeSettings}
      />,
    );

    const useButtons = screen.getAllByRole("button", { name: "使用" });
    fireEvent.click(useButtons[1]);

    await waitFor(() => {
      expect(api.updateWorkspaceSettings).toHaveBeenCalledTimes(1);
    });
    const [payload] = api.updateWorkspaceSettings.mock.calls[0];
    expect(payload.asrProvider).toBe("faster_whisper");
    expect(payload.asrModelQuality).toBe("medium");
  });

  it("RagSections applyPreset dispatches a single atomic draft update without premature API saves", () => {
    const api = createSettingsApiMocks();
    const actions = [];
    const ui = normalizeUiSettings({
      ragEmbeddingProvider: "openai_compatible",
      ragRerankProvider: "api",
      hasRagEmbeddingApiKey: true,
      hasRagRerankApiKey: true,
    });
    const controller = createWorkspaceSettingsActions({
      api,
      coreApi: { subscribeDurableJobProgress: vi.fn() },
      state: { ui },
      dispatch: (action) => actions.push(action),
    });

    render(
      <>
        <EmbeddingSection
          ui={ui}
          fastembedAvailable
          onChangeSetting={controller.onChangeSetting}
          onChangeSettings={controller.onChangeSettings}
        />
        <RerankSection
          ui={ui}
          fastembedAvailable
          onChangeSetting={controller.onChangeSetting}
          onChangeSettings={controller.onChangeSettings}
        />
      </>,
    );

    fireEvent.click(screen.getByRole("button", { name: "硅基流动 (bge-m3)" }));
    fireEvent.click(screen.getByRole("button", { name: "硅基流动 (bge-reranker-v2-m3)" }));

    expect(api.updateWorkspaceSettings).not.toHaveBeenCalled();
    expect(actions).toHaveLength(2);
    expect(actions[0].type).toBe("workspace_settings_loaded");
    expect(actions[0].settings.ragEmbeddingEndpoint).toBe("https://api.siliconflow.cn/v1/embeddings");
    expect(actions[0].settings.ragEmbeddingModel).toBe("BAAI/bge-m3");
    expect(actions[1].type).toBe("workspace_settings_loaded");
    expect(actions[1].settings.ragRerankEndpoint).toBe("https://api.siliconflow.cn/v1/rerank");
    expect(actions[1].settings.ragRerankModel).toBe("BAAI/bge-reranker-v2-m3");
  });
});

describe("P1-7 & P2-6: capability-safe onResetSettings, failure safety, and debounce cancellation", () => {
  it("preserves runtimeCapabilities, hfEndpoint, and key flags, derives safe defaults, and does not corrupt state on failure", async () => {
    const api = createSettingsApiMocks({
      updateWorkspaceSettings: vi.fn().mockRejectedValueOnce(new Error("server unavailable")),
    });
    const actions = [];
    const initialUi = normalizeUiSettings({
      theme: "dark",
      hfEndpoint: "https://custom-mirror.example",
      hasOpenaiApiKey: true,
      openaiApiKeyMasked: "sk-****1111",
      hasAsrApiKey: true,
      asrApiKeyMasked: "asr-****2222",
      hasRagEmbeddingApiKey: true,
      ragEmbeddingApiKeyMasked: "emb-****3333",
      hasRagRerankApiKey: true,
      ragRerankApiKeyMasked: "rer-****4444",
      runtimeCapabilities: {
        platform: "windows",
        accelerator: "cpu",
        fasterWhisperAvailable: false,
        gpuEmbeddingAvailable: false,
        fastembedAvailable: true,
        onnxruntimeAvailable: true,
        unavailableReason: "no local whisper",
      },
    });
    const controller = createWorkspaceSettingsActions({
      api,
      coreApi: { subscribeDurableJobProgress: vi.fn() },
      state: {
        ui: initialUi,
        ragModels: [{ key: "reranker", downloaded: false }],
      },
      dispatch: (action) => actions.push(action),
    });

    await controller.onResetSettings();

    expect(actions.some((a) => a.type === "workspace_settings_loaded")).toBe(false);
    expect(actions).toContainEqual({ type: "load_failed", message: "server unavailable" });

    api.updateWorkspaceSettings.mockResolvedValueOnce({ theme: "light" });
    await controller.onResetSettings();

    const [resetPayload] = api.updateWorkspaceSettings.mock.calls[1];
    expect(resetPayload.asrProvider).toBe("aliyun_bailian");
    expect(resetPayload.ragRerankEnabled).toBe(false);
    expect(resetPayload.hfEndpoint).toBe("https://custom-mirror.example");
    expect(resetPayload.runtimeCapabilities.fasterWhisperAvailable).toBe(false);
    expect(resetPayload.hasAsrApiKey).toBe(true);
    expect(resetPayload.hasRagEmbeddingApiKey).toBe(true);
    expect(resetPayload.hasRagRerankApiKey).toBe(true);

    const loaded = actions.filter((a) => a.type === "workspace_settings_loaded").at(-1);
    expect(loaded.settings.hfEndpoint).toBe("https://custom-mirror.example");
    expect(loaded.settings.runtimeCapabilities.fasterWhisperAvailable).toBe(false);
    expect(loaded.settings.hasAsrApiKey).toBe(true);
    expect(loaded.settings.asrApiKeyMasked).toBe("asr-****2222");
    expect(loaded.settings.hasRagEmbeddingApiKey).toBe(true);
    expect(loaded.settings.hasRagRerankApiKey).toBe(true);
  });

  it("keeps empty ragEmbeddingModel in openai_compatible mode and preserves cloud provider on Cloud-Lite reset", async () => {
    const normalizedCloud = normalizeUiSettings({
      ragEmbeddingProvider: "openai_compatible",
      ragEmbeddingEndpoint: "",
      ragEmbeddingModel: "",
    });
    expect(normalizedCloud.ragEmbeddingModel).toBe("");

    const normalizedLocal = normalizeUiSettings({
      ragEmbeddingProvider: "fastembed",
      ragEmbeddingModel: "",
    });
    expect(normalizedLocal.ragEmbeddingModel).toBe("BAAI/bge-small-zh-v1.5");

    const api = createSettingsApiMocks({
      updateWorkspaceSettings: vi.fn().mockResolvedValue({
        theme: "light",
        ragEmbeddingProvider: "openai_compatible",
        ragEmbeddingEndpoint: "",
        ragEmbeddingModel: "",
      }),
    });
    const actions = [];
    const controller = createWorkspaceSettingsActions({
      api,
      coreApi: { subscribeDurableJobProgress: vi.fn() },
      state: {
        ui: normalizeUiSettings({
          theme: "dark",
          asrProvider: "aliyun_bailian",
          ragEmbeddingProvider: "openai_compatible",
          ragEmbeddingEndpoint: "",
          ragEmbeddingModel: "",
          hasRagEmbeddingApiKey: false,
          runtimeCapabilities: {
            platform: "windows",
            accelerator: "unknown",
            fasterWhisperAvailable: false,
            gpuEmbeddingAvailable: false,
            fastembedAvailable: false,
            onnxruntimeAvailable: false,
            unavailableReason: "cloud-lite",
          },
        }),
      },
      dispatch: (action) => actions.push(action),
    });

    await controller.onResetSettings();

    expect(api.updateWorkspaceSettings).toHaveBeenCalledTimes(1);
    const [resetPayload] = api.updateWorkspaceSettings.mock.calls[0];
    expect(resetPayload.asrProvider).toBe("aliyun_bailian");
    expect(resetPayload).not.toHaveProperty("ragEmbeddingProvider");
    expect(resetPayload).not.toHaveProperty("ragEmbeddingEndpoint");
    expect(resetPayload).not.toHaveProperty("ragEmbeddingModel");

    const loaded = actions.filter((a) => a.type === "workspace_settings_loaded").at(-1);
    expect(loaded.settings.ragEmbeddingProvider).toBe("openai_compatible");
    expect(loaded.settings.ragEmbeddingModel).toBe("");
  });

  it("cancels pending debounced save when onSaveAsrSettings, onSaveRagSettings, or onResetSettings runs", async () => {
    vi.useFakeTimers();
    const api = createSettingsApiMocks();
    const controller = createWorkspaceSettingsActions({
      api,
      coreApi: { subscribeDurableJobProgress: vi.fn() },
      state: {
        ui: normalizeUiSettings({
          asrProvider: "aliyun_bailian",
          asrBaseUrl: "https://dashscope.aliyuncs.com",
          ragMaxHits: 5,
        }),
      },
      dispatch: vi.fn(),
    });

    await controller.onChangeSetting("ragMaxHits", 8);
    await controller.onSaveAsrSettings({ includeAsrApiKey: false });
    vi.advanceTimersByTime(1000);
    expect(api.updateWorkspaceSettings).toHaveBeenCalledTimes(1);

    await controller.onChangeSetting("ragMaxHits", 10);
    await controller.onSaveRagSettings({ includeRagEmbeddingApiKey: false, includeRagRerankApiKey: false });
    vi.advanceTimersByTime(1000);
    expect(api.updateWorkspaceSettings).toHaveBeenCalledTimes(2);

    await controller.onChangeSetting("ragMaxHits", 12);
    await controller.onResetSettings();
    vi.advanceTimersByTime(1000);
    expect(api.updateWorkspaceSettings).toHaveBeenCalledTimes(3);
  });

  it("debounced save merges from latest ui ref instead of stale closure", async () => {
    vi.useFakeTimers();
    const api = createSettingsApiMocks();
    const uiRef = { current: normalizeUiSettings({ ragMaxHits: 5, windowTokens: 100000 }) };
    const controller = createWorkspaceSettingsActions({
      api,
      coreApi: { subscribeDurableJobProgress: vi.fn() },
      state: { ui: uiRef.current },
      uiRef,
      dispatch: vi.fn(),
    });

    await controller.onChangeSetting("ragMaxHits", 9);
    // Simulate a later render updating another setting in uiRef before debounce fires
    uiRef.current = { ...uiRef.current, talkCustomPrompt: "fresh prompt" };
    vi.advanceTimersByTime(500);
    await Promise.resolve();

    expect(api.updateWorkspaceSettings).toHaveBeenCalledTimes(1);
    expect(api.updateWorkspaceSettings.mock.calls[0][0].ragMaxHits).toBe(9);
    expect(api.updateWorkspaceSettings.mock.calls[0][0].talkCustomPrompt).toBe("fresh prompt");
  });
});

describe("P1-8 & P1-9: Embedded video scope effects and SSE libraryVersion coalescing", () => {
  it("WorkspaceVideoScopeEmbed mounts passed EmbedEffects continuously across state transitions", () => {
    window.history.replaceState(
      null,
      "",
      `/?embed=video-scope&bilibili_url=${encodeURIComponent("https://www.bilibili.com/video/BV1eff?p=1")}`,
    );
    const controller = {
      state: { ...createInitialWorkspaceState(), backendReady: true },
      activeSeries: null,
      selectedVideo: null,
      selectedContextType: "video",
      ui: { showTakeaways: true },
      tools: {},
      dispatch: vi.fn(),
      onSelectVideo: vi.fn(),
      onResolveBilibiliInboxVideo: vi.fn(),
      onProcessLinkedVideo: vi.fn(),
      onCancelGeneration: vi.fn(),
    };
    useWorkspaceController.mockReturnValue(controller);
    const EmbedEffects = vi.fn(() => null);

    renderWorkspace(<WorkspaceVideoScopeEmbed Effects={EmbedEffects} />);

    expect(EmbedEffects).toHaveBeenCalledWith(
      expect.objectContaining({
        state: controller.state,
        dispatch: controller.dispatch,
      }),
      undefined,
    );

    // createLocalHost exposes EmbedEffects separately from Effects (which includes DesktopShellBridgeEffects)
    const host = createLocalHost();
    expect(typeof host.EmbedEffects).toBe("function");
    expect(host.EmbedEffects).not.toBe(host.Effects);
    expect(host.EmbedEffects.name).toBe("LocalWorkspaceEffects");
  });

  it("LocalWorkspaceEffects coalesces an SSE libraryVersion change arriving while a fetch is in flight", async () => {
    let emitSse;
    let resolveFirstFetch;
    const loadWorkspaceLibrary = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveFirstFetch = resolve;
          }),
      )
      .mockResolvedValueOnce({
        workspace: { id: "w1", title: "W" },
        series: [{ id: "s1", title: "Updated Series", kind: "series", videos: [] }],
      });

    const LocalEffects = createLocalWorkspaceEffects(
      {
        loadFasterWhisperModels: vi.fn().mockResolvedValue([]),
        loadProviderSettings: vi.fn().mockResolvedValue({}),
        loadProviderUsage: vi.fn().mockResolvedValue({}),
        loadRagModels: vi.fn().mockResolvedValue([]),
        loadWorkspaceSettings: vi.fn().mockResolvedValue({ asrProvider: "aliyun_bailian" }),
      },
      {
        loadWorkspaceLibrary,
        subscribeWorkspaceEvents: vi.fn((onEvent) => {
          emitSse = onEvent;
          return () => {};
        }),
      },
    );

    const dispatch = vi.fn();
    render(
      <LocalEffects
        state={{
          ...createInitialWorkspaceState(),
          backendReady: true,
          library: { workspace: { id: "w1", title: "W" }, series: [] },
        }}
        dispatch={dispatch}
      />,
    );

    act(() => {
      emitSse({ activeJobs: [], libraryVersion: "v1" });
    });
    expect(loadWorkspaceLibrary).toHaveBeenCalledTimes(1);

    // Arrive while v1 fetch is still in flight
    act(() => {
      emitSse({ activeJobs: [], libraryVersion: "v2" });
      emitSse({ activeJobs: [], libraryVersion: "v3" });
    });
    expect(loadWorkspaceLibrary).toHaveBeenCalledTimes(1);

    await act(async () => {
      resolveFirstFetch({ workspace: { id: "w1", title: "W" }, series: [] });
    });

    await waitFor(() => {
      expect(loadWorkspaceLibrary).toHaveBeenCalledTimes(2);
    });
    expect(dispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "workspace_loaded",
        library: expect.objectContaining({
          series: [expect.objectContaining({ title: "Updated Series" })],
        }),
      }),
    );
  });
});

describe("P1-10: WorkspaceImportModal resets status to idle on Chaoxing init abort", () => {
  it("does not stay stuck in loading when switching away from Chaoxing during login init", async () => {
    const onInitChaoxing = vi.fn(
      ({ signal }) =>
        new Promise((_resolve, reject) => {
          signal.addEventListener("abort", () => {
            reject(new DOMException("Aborted", "AbortError"));
          });
        }),
    );

    renderWorkspace(
      <WorkspaceImportModal
        mode="series"
        onClose={vi.fn()}
        onLoadChaoxingStatus={vi.fn().mockResolvedValue({ initialized: false })}
        onInitChaoxing={onInitChaoxing}
        onCancelChaoxingInit={vi.fn()}
        onLoadChaoxingCourses={vi.fn().mockResolvedValue([])}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: /外部来源/ }));
    fireEvent.click(screen.getByRole("button", { name: "ChaoXing" }));

    const loginButton = await screen.findByRole("button", { name: "开始登陆" });
    fireEvent.click(loginButton);
    expect(onInitChaoxing).toHaveBeenCalledTimes(1);

    // Switch away to Bilibili while Chaoxing init is in flight
    fireEvent.click(screen.getByRole("button", { name: "Bilibili" }));

    const urlInput = await screen.findByPlaceholderText(/bilibili\.com\/video/);
    await waitFor(() => {
      expect(urlInput).not.toBeDisabled();
    });
  });
});

describe("P1-11: DesktopShellBridgeEffects clears drag overlay when native file drop arrives", () => {
  it("hides desktop-drop-overlay when onFileDrop fires without a DOM drop event", async () => {
    let fireNativeDrop;
    const bridge = {
      isDesktop: () => true,
      onFileDrop: vi.fn((cb) => {
        fireNativeDrop = cb;
        return () => {};
      }),
      consumePendingFileDrop: vi.fn().mockResolvedValue(null),
      onDownloadSaved: vi.fn(() => () => {}),
    };
    const api = {
      inspectLocalMediaPaths: vi.fn().mockResolvedValue({
        sourcePaths: ["D:\\videos\\demo.mp4"],
        hardlinkAvailable: true,
      }),
    };
    const DesktopEffects = createDesktopShellBridgeEffects({
      api,
      actionsRef: { current: {} },
      desktopBridge: bridge,
    });

    renderWorkspace(<DesktopEffects state={createInitialWorkspaceState()} dispatch={vi.fn()} />);

    act(() => {
      const dragEvent = new Event("dragenter");
      Object.defineProperty(dragEvent, "dataTransfer", { value: { types: ["Files"] } });
      window.dispatchEvent(dragEvent);
    });
    expect(screen.getByTestId("desktop-drop-overlay")).toBeInTheDocument();

    await act(async () => {
      fireNativeDrop({ paths: ["D:\\videos\\demo.mp4"] });
    });

    expect(screen.queryByTestId("desktop-drop-overlay")).not.toBeInTheDocument();
  });
});

describe("P1-12: localImportActions onImportChaoxingCourse error, double-settle, and cancel handling", () => {
  it("rejects cleanly when reloadWorkspaceLibrary throws in completed branch and unsubscribes on sync completion", async () => {
    const unsubscribe = vi.fn();
    const dispatch = vi.fn();
    const reloadWorkspaceLibrary = vi.fn().mockRejectedValue(new Error("reload failed"));
    const actions = createLocalImportActions({
      state: {},
      dispatch,
      api: {
        importChaoxingCourse: vi.fn().mockResolvedValue({ jobId: "job-1", seriesId: "s-1" }),
      },
      coreApi: {
        subscribeDurableJobProgress: vi.fn((_jobId, listener) => {
          void listener({ status: "completed" });
          void listener({ status: "completed" });
          return unsubscribe;
        }),
      },
      contentActions: { reloadWorkspaceLibrary },
    });

    await expect(actions.onImportChaoxingCourse("course-1")).rejects.toThrow("reload failed");
    expect(reloadWorkspaceLibrary).toHaveBeenCalledTimes(1);
    expect(unsubscribe).toHaveBeenCalledTimes(1);
    expect(dispatch).toHaveBeenCalledWith({ type: "load_failed", message: "reload failed" });
  });

  it("unsubscribes and skips global load_failed on user cancellation", async () => {
    const unsubscribe = vi.fn();
    const dispatch = vi.fn();
    const actions = createLocalImportActions({
      state: {},
      dispatch,
      api: {
        importChaoxingCourse: vi.fn().mockResolvedValue({ jobId: "job-2", seriesId: "s-2" }),
      },
      coreApi: {
        subscribeDurableJobProgress: vi.fn((_jobId, listener) => {
          queueMicrotask(() => listener({ status: "cancelled", detail: "用户已取消" }));
          return unsubscribe;
        }),
      },
      contentActions: { reloadWorkspaceLibrary: vi.fn() },
    });

    await expect(actions.onImportChaoxingCourse("course-2")).rejects.toThrow("用户已取消");
    expect(unsubscribe).toHaveBeenCalledTimes(1);
    expect(dispatch).not.toHaveBeenCalled();
  });
});

describe("P2-8: sidepanel workspaceReady tracking and reload recovery", () => {
  it("does not interrupt active initial load, reloads after failed load or hide/re-show while !workspaceReady, and stops reloading once ready", async () => {
    document.body.innerHTML = `
      <main id="unsupported"><p id="unsupported-description"></p></main>
      <iframe id="workspace" hidden></iframe>
    `;
    const workspace = document.querySelector("#workspace");
    const iframeWindow = { postMessage: vi.fn() };
    Object.defineProperty(workspace, "contentWindow", { value: iframeWindow });
    const assignedSrcs = [];
    let currentSrc = "";
    Object.defineProperty(workspace, "src", {
      get: () => currentSrc,
      set: (value) => {
        currentSrc = value;
        assignedSrcs.push(value);
      },
    });
    const windowRef = createEventTarget();
    const chrome = {
      runtime: { lastError: undefined },
      scripting: { executeScript: vi.fn(async () => []) },
      storage: {
        session: { get: vi.fn(async () => ({ [ACTIVE_VIDEO_CONTEXTS_KEY]: {} })) },
        onChanged: { addListener: vi.fn() },
      },
      tabs: {
        connect: vi.fn(() => ({
          onMessage: { addListener: vi.fn() },
          onDisconnect: { addListener: vi.fn() },
          disconnect: vi.fn(),
        })),
        onUpdated: { addListener: vi.fn() },
        sendMessage: vi.fn(async () => ({ ok: true, seconds: 0 })),
      },
    };
    const controller = createSidePanelController({
      chromeApi: chrome,
      documentRef: document,
      windowRef,
      windowId: 1,
    });
    await controller.start();

    // 1. Initial assignment
    controller.applyContexts({ 1: { tabId: 10, key: "BV1:1", url: "https://www.bilibili.com/video/BV1" } });
    expect(assignedSrcs).toHaveLength(1);

    // 2. Context changes while initial load is still in progress: do NOT interrupt it
    controller.applyContexts({ 1: { tabId: 11, key: "BV2:1", url: "https://www.bilibili.com/video/BV2" } });
    expect(assignedSrcs).toHaveLength(1);

    // 3. Initial load finishes (e.g. connection refused error page) without video-scope-ready
    workspace.dispatchEvent(new Event("load"));
    controller.applyContexts({ 1: { tabId: 12, key: "BV3:1", url: "https://www.bilibili.com/video/BV3" } });
    expect(assignedSrcs).toHaveLength(2);

    // 4. Hidden via non-Bilibili tab and re-shown while !workspaceReady -> reloads
    controller.applyContexts({});
    controller.applyContexts({ 1: { tabId: 12, key: "BV3:1", url: "https://www.bilibili.com/video/BV3" } });
    expect(assignedSrcs).toHaveLength(3);

    // 5. Once video-scope-ready arrives, never reloads again
    windowRef.dispatch("message", {
      source: iframeWindow,
      origin: "http://127.0.0.1:4173",
      data: { type: "vsummary:video-scope-ready" },
    });
    controller.applyContexts({ 1: { tabId: 13, key: "BV4:1", url: "https://www.bilibili.com/video/BV4" } });
    expect(assignedSrcs).toHaveLength(3);
  });
});

describe("P2-9 & P2-10: ASR download provider guard and RAG key draft preservation", () => {
  it("skips persisting asrModelQuality and skips faster_whisper_models_loaded when ASR provider changed during download", async () => {
    let finishJob;
    const uiRef = {
      current: normalizeUiSettings({
        asrProvider: "faster_whisper",
        asrModelQuality: "medium",
        runtimeCapabilities: { fasterWhisperAvailable: true },
      }),
    };
    const api = createSettingsApiMocks({
      downloadFasterWhisperModel: vi.fn().mockResolvedValue({ jobId: "job-fw" }),
      loadWorkspaceSettings: vi.fn().mockResolvedValue({
        asrProvider: "whisper_cpp",
        asrModelQuality: "small",
      }),
    });
    const dispatch = vi.fn();
    const controller = createWorkspaceSettingsActions({
      api,
      coreApi: {
        subscribeDurableJobProgress: vi.fn((_jobId, cb) => {
          finishJob = () => cb({ status: "completed", progress: 100 });
          return () => {};
        }),
      },
      state: { ui: uiRef.current },
      uiRef,
      dispatch,
    });

    const downloadPromise = controller.onDownloadFasterWhisperModel("medium");
    await waitFor(() => expect(finishJob).toBeTypeOf("function"));

    // User switches provider while download is running
    uiRef.current = { ...uiRef.current, asrProvider: "whisper_cpp" };
    finishJob();
    await downloadPromise;

    expect(api.updateWorkspaceSettings).not.toHaveBeenCalled();
    expect(dispatch).not.toHaveBeenCalledWith(expect.objectContaining({ type: "faster_whisper_models_loaded" }));
  });

  it("preserves ragEmbeddingApiKey and ragRerankApiKey drafts in onSaveAsrSettings and onSaveApiKey", async () => {
    const api = createSettingsApiMocks({
      updateWorkspaceSettings: vi.fn().mockResolvedValue({ hasAsrApiKey: true, asrApiKeyMasked: "asr-****" }),
      updateProviderSettings: vi.fn().mockResolvedValue({ hasOpenaiApiKey: true, openaiApiKeyMasked: "sk-****" }),
    });
    const actions = [];
    const controller = createWorkspaceSettingsActions({
      api,
      coreApi: { subscribeDurableJobProgress: vi.fn() },
      state: {
        ui: normalizeUiSettings({
          asrProvider: "aliyun_bailian",
          asrBaseUrl: "https://dashscope.aliyuncs.com",
          asrApiKey: "sk-asr",
          openaiApiKey: "sk-openai",
          ragEmbeddingApiKey: "sk-emb-draft",
          ragRerankApiKey: "sk-rerank-draft",
        }),
      },
      dispatch: (action) => actions.push(action),
    });

    await controller.onSaveAsrSettings({ includeAsrApiKey: true });
    await controller.onSaveApiKey();

    const loads = actions.filter((a) => a.type === "workspace_settings_loaded");
    expect(loads).toHaveLength(2);
    expect(loads[0].preserveDrafts).toEqual({
      openaiApiKey: true,
      ragEmbeddingApiKey: true,
      ragRerankApiKey: true,
    });
    expect(loads[1].preserveDrafts).toEqual({
      asrApiKey: true,
      ragEmbeddingApiKey: true,
      ragRerankApiKey: true,
    });
  });
});
