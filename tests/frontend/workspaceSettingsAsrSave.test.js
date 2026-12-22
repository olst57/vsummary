import { beforeEach, describe, expect, it, vi } from "vitest";
import { createWorkspaceSettingsActions } from "@src/local-features/workspace/model/workspaceSettingsActions";

const api = {
  cancelFasterWhisperModelDownload: vi.fn(),
  cancelRagModelDownload: vi.fn(),
  discoverProviderModels: vi.fn(),
  downloadFasterWhisperModel: vi.fn(),
  downloadRagModel: vi.fn(),
  loadApplicationUpdateStatus: vi.fn(),
  loadAsrApiKey: vi.fn(),
  loadFasterWhisperModels: vi.fn(),
  loadOpenaiApiKey: vi.fn(),
  loadRagModels: vi.fn(),
  scheduleApplicationUpdate: vi.fn(),
  selectLegacyMigrationSource: vi.fn(),
  inspectLegacyMigration: vi.fn(),
  createLegacyMigrationRun: vi.fn(),
  startLegacyMigrationRun: vi.fn(),
  loadLegacyMigrationRun: vi.fn(),
  loadLatestLegacyMigrationRun: vi.fn(),
  cancelLegacyMigrationRun: vi.fn(),
  testAsrSettings: vi.fn(),
  testProviderSettings: vi.fn(),
  updateProviderSettings: vi.fn(),
  updateWorkspaceSettings: vi.fn(),
};
const coreApi = { subscribeDurableJobProgress: vi.fn() };
const { updateWorkspaceSettings } = api;

beforeEach(() => {
  vi.clearAllMocks();
});

function createController(uiOverrides = {}) {
  const actions = [];
  const controller = createWorkspaceSettingsActions({
    api,
    coreApi,
    state: {
      ui: {
        asrProvider: "aliyun_bailian",
        asrBaseUrl: "https://dashscope.aliyuncs.com",
        asrCloudModel: "paraformer-v2",
        asrApiKey: "",
        openaiApiKey: "",
        ...uiOverrides,
      },
    },
    dispatch: (action) => actions.push(action),
  });
  return { controller, actions };
}

function workspaceLoads(actions) {
  return actions.filter((action) => action.type === "workspace_settings_loaded");
}

describe("onSaveAsrSettings", () => {
  it("implicit base-URL saves never include the key and keep both drafts", async () => {
    updateWorkspaceSettings.mockResolvedValue({
      hasAsrApiKey: true,
      asrApiKeyMasked: "masked",
    });
    const { controller, actions } = createController({
      asrApiKey: "draft-asr-key",
      openaiApiKey: "draft-openai-key",
    });

    await controller.onSaveAsrSettings({ includeAsrApiKey: false });

    expect(updateWorkspaceSettings).toHaveBeenCalledTimes(1);
    expect(updateWorkspaceSettings.mock.calls[0][1]).toEqual({ includeAsrApiKey: false });
    const [load] = workspaceLoads(actions);
    expect(load.preserveDrafts).toBe(true);
    expect(load.settings.asrApiKey).toBe("draft-asr-key");
    expect(load.settings.hasAsrApiKey).toBe(true);
    expect(load.settings.asrApiKey).not.toBe("");
  });

  it("explicit key saves include the key and clear only the ASR draft", async () => {
    updateWorkspaceSettings.mockResolvedValue({
      hasAsrApiKey: true,
      asrApiKeyMasked: "masked",
    });
    const { controller, actions } = createController({
      asrApiKey: "draft-asr-key",
      openaiApiKey: "draft-openai-key",
    });

    await controller.onSaveAsrSettings();

    expect(updateWorkspaceSettings).toHaveBeenCalledTimes(1);
    expect(updateWorkspaceSettings.mock.calls[0][1]).toEqual({ includeAsrApiKey: true });
    const [load] = workspaceLoads(actions);
    expect(load.preserveDrafts).toEqual({
      openaiApiKey: true,
      ragEmbeddingApiKey: true,
      ragRerankApiKey: true,
    });
    expect(load.settings.asrApiKey).toBe("");
    expect(load.settings.hasAsrApiKey).toBe(true);
  });

  it("ignores an out-of-order response that lands after a newer save", async () => {
    let resolveImplicit;
    let resolveExplicit;
    updateWorkspaceSettings
      .mockImplementationOnce(() => new Promise((resolve) => { resolveImplicit = resolve; }))
      .mockImplementationOnce(() => new Promise((resolve) => { resolveExplicit = resolve; }));
    const { controller, actions } = createController({ asrApiKey: "draft-asr-key" });

    const implicit = controller.onSaveAsrSettings({ includeAsrApiKey: false });
    const explicit = controller.onSaveAsrSettings();
    resolveExplicit({ hasAsrApiKey: true, asrApiKeyMasked: "new-mask" });
    await explicit;
    resolveImplicit({ hasAsrApiKey: false, asrApiKeyMasked: "" });
    await implicit;

    const loads = workspaceLoads(actions);
    expect(loads).toHaveLength(1);
    expect(loads[0].settings.hasAsrApiKey).toBe(true);
    expect(loads[0].settings.asrApiKeyMasked).toBe("new-mask");
    expect(loads[0].preserveDrafts).toEqual({
      openaiApiKey: true,
      ragEmbeddingApiKey: true,
      ragRerankApiKey: true,
    });
  });

  it("does not surface a stale save failure superseded by a newer save", async () => {
    let rejectImplicit;
    updateWorkspaceSettings
      .mockImplementationOnce(() => new Promise((_resolve, reject) => { rejectImplicit = reject; }))
      .mockResolvedValueOnce({ hasAsrApiKey: true, asrApiKeyMasked: "new-mask" });
    const { controller, actions } = createController({ asrApiKey: "draft-asr-key" });

    const implicit = controller.onSaveAsrSettings({ includeAsrApiKey: false });
    await controller.onSaveAsrSettings();
    rejectImplicit(new Error("old request failed"));
    await implicit;

    expect(actions.some((action) => action.type === "load_failed")).toBe(false);
  });
});

describe("asrCloudModel persistence", () => {
  it("persists a select change without writing the ASR key", async () => {
    updateWorkspaceSettings.mockResolvedValue({ asrCloudModel: "paraformer-v2" });
    const { controller } = createController({ asrApiKey: "draft-asr-key" });

    await controller.onChangeSetting("asrCloudModel", "paraformer-v2");

    expect(updateWorkspaceSettings).toHaveBeenCalledTimes(1);
    expect(updateWorkspaceSettings.mock.calls[0][0].asrCloudModel).toBe("paraformer-v2");
    // No options object: the API defaults to includeAsrApiKey: false.
    expect(updateWorkspaceSettings.mock.calls[0][1]).toBeUndefined();
  });

  it("still keeps base-URL typing local until the field blurs", async () => {
    const { controller, actions } = createController();

    await controller.onChangeSetting("asrBaseUrl", "https://example.test");

    expect(updateWorkspaceSettings).not.toHaveBeenCalled();
    expect(actions).toContainEqual({
      type: "workspace_setting_edited",
      key: "asrBaseUrl",
      value: "https://example.test",
    });
  });
});
