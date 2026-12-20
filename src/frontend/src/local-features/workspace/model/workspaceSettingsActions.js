

import {defaultLocalUiSettings} from "./localUiSettings";
import { MODEL_DOWNLOAD_FAILED_MESSAGE } from "./modelDownloadMessages";
import {normalizeUiSettings} from "./localUiNormalizer";

const PROVIDER_TEXT_SETTING_KEYS = new Set(["openaiBaseUrl", "openaiModel", "hfEndpoint"]);
// `asrCloudModel` is a select: it has no blur event, so it must persist through
// the generic save path. `asrBaseUrl` is a text field whose blur/Enter owns the
// save, so typing there stays local until then.
const ASR_TEXT_SETTING_KEYS = new Set(["asrBaseUrl"]);
// Cloud RAG fields are edited as drafts and persisted atomically via explicit
// 保存 (onSaveRagSettings) so half-filled endpoints/keys never fail mid-typing.
const RAG_DRAFT_SETTING_KEYS = new Set([
  "ragEmbeddingEndpoint",
  "ragEmbeddingModel",
  "ragEmbeddingDimensions",
  "ragEmbeddingApiKey",
  "ragRerankEndpoint",
  "ragRerankModel",
  "ragRerankApiKey",
]);
const DEBOUNCED_WORKSPACE_SETTING_KEYS = new Set([
  "talkCustomPrompt",
  "maxVisualInputImages",
  "noteMaxImages",
  "videoGenerationConcurrency",
  "windowTokens",
  "ragMaxHits",
]);
const ASR_MODEL_RELOAD_KEYS = new Set(["asrProvider", "asrModelQuality", "transcriptionMode"]);
const SETTINGS_SAVE_DEBOUNCE_MS = 450;
const DOWNLOAD_FAILURE_VISIBLE_MS = 4000;
const HUGGINGFACE_OFFICIAL_ENDPOINT = "https://huggingface.co";

let pendingSettingsSaveTimer = null;
let workspaceSettingsSaveSeq = 0;
let providerSettingsSaveSeq = 0;

function isCompletedDownloadStatus(payload) {
  return payload?.status === "completed" || payload?.downloaded === true;
}

function isFailedDownloadStatus(payload) {
  return payload?.status === "failed";
}

function isCancelledDownloadStatus(payload) {
  return payload?.status === "cancelled";
}

function canLoadLocalAsrModels(provider, runtimeCapabilities) {
  const fasterWhisperDisabled =
    runtimeCapabilities?.fasterWhisperAvailable === false
    || runtimeCapabilities?.faster_whisper_available === false;
  return provider !== "aliyun_bailian" && (
    provider !== "faster_whisper" || !fasterWhisperDisabled
  );
}

function scheduleFailureClear(dispatch, action) {
  window.setTimeout(() => dispatch(action), DOWNLOAD_FAILURE_VISIBLE_MS);
}

export function createWorkspaceSettingsActions({ state, dispatch, api, coreApi }) {
const {cancelRagModelDownload,cancelFasterWhisperModelDownload,discoverProviderModels,downloadFasterWhisperModel,downloadRagModel,loadApplicationUpdateStatus,loadAsrApiKey,loadRagEmbeddingApiKey,loadRagRerankApiKey,loadFasterWhisperModels,loadOpenaiApiKey,loadRagModels,loadWorkspaceSettings,loadRuntimeAddons,installRuntimeAddon,cancelRuntimeAddonInstall,uninstallRuntimeAddon,subscribeRuntimeAddonProgress,restartDesktopBackend,testAsrSettings,testRagEmbeddingSettings,testRagRerankSettings,testProviderSettings,updateProviderSettings,updateWorkspaceSettings,scheduleApplicationUpdate,selectLegacyMigrationSource,inspectLegacyMigration,createLegacyMigrationRun,startLegacyMigrationRun,loadLegacyMigrationRun,loadLatestLegacyMigrationRun,cancelLegacyMigrationRun}=api;
const {subscribeDurableJobProgress}=coreApi;
const resetUiSettings=()=>({...defaultLocalUiSettings});
  const currentAsrProvider = () => state.ui.asrProvider || "faster_whisper";

  function onToggleSettingsPanel() {
    dispatch({ type: "settings_panel_toggled" });
  }

  function onOpenSettingsPanel(initialTab = "general") {
    dispatch({ type: "settings_panel_opened", initialTab });
  }

  function onCloseSettingsPanel() {
    dispatch({ type: "settings_panel_closed" });
  }

  function onOpenUsagePage() {
    dispatch({ type: "usage_page_opened" });
  }

  function onCloseUsagePage() {
    dispatch({ type: "usage_page_closed" });
  }

  async function onCheckApplicationUpdate() {
    return loadApplicationUpdateStatus();
  }

  async function onScheduleApplicationUpdate() {
    return scheduleApplicationUpdate();
  }

  async function onLoadRuntimeAddons(options) {
    if (typeof loadRuntimeAddons !== "function") {
      return null;
    }
    return loadRuntimeAddons(options);
  }

  async function onInstallRuntimeAddon(addonId) {
    if (typeof installRuntimeAddon !== "function") {
      throw new Error("运行时扩展安装接口不可用");
    }
    return installRuntimeAddon(addonId);
  }

  async function onCancelRuntimeAddonInstall(addonId) {
    if (typeof cancelRuntimeAddonInstall !== "function") {
      throw new Error("运行时扩展取消接口不可用");
    }
    return cancelRuntimeAddonInstall(addonId);
  }

  async function onUninstallRuntimeAddon(addonId) {
    if (typeof uninstallRuntimeAddon !== "function") {
      throw new Error("运行时扩展卸载接口不可用");
    }
    return uninstallRuntimeAddon(addonId);
  }

  function onSubscribeRuntimeAddonProgress(addonId, listener) {
    if (typeof subscribeRuntimeAddonProgress !== "function") {
      return () => {};
    }
    return subscribeRuntimeAddonProgress(addonId, listener);
  }

  async function onRestartRuntimeBackend() {
    if (typeof restartDesktopBackend !== "function") {
      return { ok: false, supported: false, message: "仅桌面端支持一键重启后台服务，请手动重启本地服务以生效。" };
    }
    const result = await restartDesktopBackend();
    if (!result?.ok) {
      return result;
    }
    try {
      if (typeof loadWorkspaceSettings === "function") {
        const refreshed = await loadWorkspaceSettings();
        dispatch({
          type: "workspace_settings_loaded",
          preserveDrafts: true,
          settings: refreshed,
        });
        if (canLoadLocalAsrModels(refreshed.asrProvider, refreshed.runtimeCapabilities)) {
          const asrModels = await loadFasterWhisperModels(refreshed.asrProvider);
          dispatch({ type: "faster_whisper_models_loaded", models: asrModels });
        }
      }
      if (typeof loadRagModels === "function") {
        const rag = await loadRagModels();
        dispatch({ type: "rag_models_loaded", models: rag });
      }
    } catch {
      // Restart succeeded; individual refresh errors will recover on next fetch.
    }
    return result;
  }

  function onChangeProviderUsageRange(range) {
    dispatch({ type: "provider_usage_range_changed", range });
  }

  async function onChangeSetting(key, value) {
    if (
      PROVIDER_TEXT_SETTING_KEYS.has(key)
      || ASR_TEXT_SETTING_KEYS.has(key)
      || RAG_DRAFT_SETTING_KEYS.has(key)
    ) {
      dispatch({ type: "workspace_setting_edited", key, value });
      return;
    }

    // Switching RAG provider to cloud API before filling endpoint/model/key stays
    // as a local draft until the user clicks 保存, avoiding premature 400 errors.
    if (key === "ragEmbeddingProvider" && value === "openai_compatible") {
      const hasSavedCloudEmbedding = Boolean(
        state.ui.ragEmbeddingEndpoint?.trim()
        && state.ui.ragEmbeddingModel?.trim()
        && (state.ui.hasRagEmbeddingApiKey || state.ui.ragEmbeddingApiKey?.trim()),
      );
      if (!hasSavedCloudEmbedding) {
        dispatch({ type: "workspace_setting_edited", key, value });
        return;
      }
    }
    if (key === "ragRerankProvider" && value === "api") {
      const hasSavedCloudRerank = Boolean(
        state.ui.ragRerankEndpoint?.trim()
        && state.ui.ragRerankModel?.trim()
        && (state.ui.hasRagRerankApiKey || state.ui.ragRerankApiKey?.trim()),
      );
      if (!hasSavedCloudRerank) {
        dispatch({ type: "workspace_setting_edited", key, value });
        return;
      }
    }
    if (key === "ragRerankEnabled" && value === true && state.ui.ragRerankProvider === "api") {
      const hasSavedCloudRerank = Boolean(
        state.ui.ragRerankEndpoint?.trim()
        && state.ui.ragRerankModel?.trim()
        && (state.ui.hasRagRerankApiKey || state.ui.ragRerankApiKey?.trim()),
      );
      if (!hasSavedCloudRerank) {
        dispatch({ type: "workspace_setting_edited", key, value });
        return;
      }
    }

    if (key === "asrProvider" && value === "faster_whisper" && state.ui.runtimeCapabilities?.fasterWhisperAvailable === false) {
      dispatch({ type: "load_failed", message: state.ui.runtimeCapabilities.unavailableReason });
      return;
    }
    if (key === "ragEmbeddingDevice" && value === "gpu" && state.ui.runtimeCapabilities?.gpuEmbeddingAvailable === false) {
      dispatch({ type: "load_failed", message: state.ui.runtimeCapabilities.unavailableReason });
      return;
    }

    let nextUi = normalizeUiSettings({
      ...state.ui,
      [key]: value,
    });
    if (key === "asrProvider" && value !== "aliyun_bailian") {
      try {
        const models = await loadFasterWhisperModels(value);
        const recommendedModel = models.find((model) => model.recommended) ?? models[0];
        if (!recommendedModel) {
          throw new Error("当前 ASR provider 未提供可用模型");
        }
        nextUi = { ...nextUi, asrModelQuality: recommendedModel.id };
        dispatch({ type: "faster_whisper_models_loaded", models });
      } catch (error) {
        dispatch({
          type: "load_failed",
          message: error instanceof Error ? error.message : "语音模型列表加载失败",
        });
        return;
      }
    }
    dispatch({ type: "workspace_settings_loaded", settings: nextUi });

    if (key === "openaiApiKey" || key === "asrApiKey") {
      return;
    }

    async function persistWorkspaceSettings(targetUi, reloadAsrModels) {
      const saveSeq = ++workspaceSettingsSaveSeq;
      try {
        const savedSettings = await updateWorkspaceSettings(targetUi);
        if (saveSeq !== workspaceSettingsSaveSeq) {
          return;
        }
        dispatch({
          type: "workspace_settings_loaded",
          // Workspace saves never carry either API key; keep both drafts.
          preserveDrafts: true,
          settings: {
            ...targetUi,
            ...savedSettings,
          },
        });
        if (reloadAsrModels && canLoadLocalAsrModels(savedSettings.asrProvider, savedSettings.runtimeCapabilities)) {
          const models = await loadFasterWhisperModels(savedSettings.asrProvider);
          dispatch({ type: "faster_whisper_models_loaded", models });
        }
      } catch (error) {
        if (saveSeq !== workspaceSettingsSaveSeq) {
          return;
        }
        dispatch({
          type: "load_failed",
          message: error instanceof Error ? error.message : "设置保存失败",
        });
      }
    }

    try {
      if (key === "llmProvider" || key === "openaiBaseUrl" || key === "openaiModel" || key === "hfEndpoint") {
        const saveSeq = ++providerSettingsSaveSeq;
        const savedProviderSettings = await updateProviderSettings(nextUi);
        if (saveSeq !== providerSettingsSaveSeq) {
          return;
        }
        dispatch({
          type: "workspace_settings_loaded",
          // Implicit provider saves never carry the key, so the draft survives.
          preserveDrafts: true,
          settings: {
            ...nextUi,
            ...savedProviderSettings,
            openaiApiKey: "",
          },
        });
      } else if (DEBOUNCED_WORKSPACE_SETTING_KEYS.has(key)) {
        if (pendingSettingsSaveTimer != null) {
          window.clearTimeout(pendingSettingsSaveTimer);
        }
        pendingSettingsSaveTimer = window.setTimeout(() => {
          pendingSettingsSaveTimer = null;
          void persistWorkspaceSettings(nextUi, false);
        }, SETTINGS_SAVE_DEBOUNCE_MS);
      } else {
        if (pendingSettingsSaveTimer != null) {
          window.clearTimeout(pendingSettingsSaveTimer);
          pendingSettingsSaveTimer = null;
        }
        await persistWorkspaceSettings(nextUi, ASR_MODEL_RELOAD_KEYS.has(key));
      }
    } catch (error) {
      dispatch({
        type: "load_failed",
        message: error instanceof Error ? error.message : "设置保存失败",
      });
    }
  }

  async function onSaveApiKey() {
    const nextUi = normalizeUiSettings(state.ui);
    if (!nextUi.openaiApiKey.trim()) {
      return { ok: false, message: "请先输入 API Key。" };
    }
    try {
      const saveSeq = ++providerSettingsSaveSeq;
      const savedProviderSettings = await updateProviderSettings(nextUi, { includeApiKey: true });
      if (saveSeq !== providerSettingsSaveSeq) {
        return { ok: true, stale: true };
      }
      dispatch({
        type: "workspace_settings_loaded",
        // This request persisted the OpenAI key; cross-key drafts stay intact.
        preserveDrafts: { asrApiKey: true },
        settings: {
          ...nextUi,
          ...savedProviderSettings,
          openaiApiKey: "",
        },
      });
      return { ok: true };
    } catch (error) {
      const message = error instanceof Error ? error.message : "API Key 保存失败";
      dispatch({
        type: "load_failed",
        message,
      });
      return { ok: false, message };
    }
  }

  /**
   * Save the Aliyun ASR settings.
   *
   * `includeAsrApiKey` defaults to true because the API Key field's explicit
   * Enter/保存 is the only caller a user consciously triggers. Implicit saves
   * (the base-URL field's blur or Enter) pass `{ includeAsrApiKey: false }`:
   * they persist the URL/model but must never write — or clear — the stored
   * key from a half-typed draft. Implicit saves also preserve both key drafts;
   * an explicit key save clears only the ASR draft.
   */
  async function onSaveAsrSettings({ includeAsrApiKey = true } = {}) {
    const nextUi = normalizeUiSettings(state.ui);
    if (nextUi.asrBaseUrl && !isSaveableOpenaiBaseUrl(nextUi.asrBaseUrl)) {
      const message = "ASR API 地址必须包含 http:// 或 https://。";
      dispatch({ type: "load_failed", message });
      return { ok: false, message };
    }
    const saveSeq = ++workspaceSettingsSaveSeq;
    try {
      const savedSettings = await updateWorkspaceSettings(nextUi, { includeAsrApiKey });
      if (saveSeq !== workspaceSettingsSaveSeq) {
        return { ok: true, stale: true };
      }
      dispatch({
        type: "workspace_settings_loaded",
        // An explicit save persisted the ASR key, so only an OpenAI draft needs
        // protecting. An implicit save carried neither key: keep both drafts.
        preserveDrafts: includeAsrApiKey ? { openaiApiKey: true } : true,
        settings: {
          ...nextUi,
          ...savedSettings,
          ...(includeAsrApiKey ? { asrApiKey: "" } : {}),
        },
      });
      return { ok: true };
    } catch (error) {
      if (saveSeq !== workspaceSettingsSaveSeq) {
        return { ok: false, message: "" };
      }
      const message = error instanceof Error ? error.message : "ASR 设置保存失败";
      dispatch({
        type: "load_failed",
        message,
      });
      return { ok: false, message };
    }
  }

  async function onRevealAsrApiKey() {
    try {
      const asrApiKey = await loadAsrApiKey();
      dispatch({
        type: "workspace_settings_loaded",
        settings: {
          ...state.ui,
          asrApiKey,
        },
      });
      return asrApiKey;
    } catch (error) {
      const message = error instanceof Error ? error.message : "ASR API Key 读取失败";
      dispatch({ type: "load_failed", message });
      return "";
    }
  }

  async function onSaveRagSettings({
    includeRagEmbeddingApiKey = true,
    includeRagRerankApiKey = true,
    overrides = null,
  } = {}) {
    const nextUi = normalizeUiSettings({
      ...state.ui,
      ...(overrides && typeof overrides === "object" ? overrides : {}),
    });
    const saveSeq = ++workspaceSettingsSaveSeq;
    try {
      const savedSettings = await updateWorkspaceSettings(nextUi, {
        includeAsrApiKey: false,
        includeRagEmbeddingApiKey,
        includeRagRerankApiKey,
      });
      if (saveSeq !== workspaceSettingsSaveSeq) {
        return { ok: true };
      }
      dispatch({
        type: "workspace_settings_loaded",
        preserveDrafts: {
          openaiApiKey: true,
          asrApiKey: true,
          ragEmbeddingApiKey: !includeRagEmbeddingApiKey,
          ragRerankApiKey: !includeRagRerankApiKey,
        },
        settings: {
          ...nextUi,
          ...savedSettings,
          ...(includeRagEmbeddingApiKey ? { ragEmbeddingApiKey: "" } : {}),
          ...(includeRagRerankApiKey ? { ragRerankApiKey: "" } : {}),
        },
      });
      return { ok: true, message: "检索配置已保存" };
    } catch (error) {
      if (saveSeq !== workspaceSettingsSaveSeq) {
        return { ok: false, message: "" };
      }
      const message = error instanceof Error ? error.message : "检索配置保存失败";
      dispatch({ type: "load_failed", message });
      return { ok: false, message };
    }
  }

  async function onRevealRagEmbeddingApiKey() {
    if (typeof loadRagEmbeddingApiKey !== "function") {
      return "";
    }
    try {
      const ragEmbeddingApiKey = await loadRagEmbeddingApiKey();
      dispatch({
        type: "workspace_settings_loaded",
        settings: {
          ...state.ui,
          ragEmbeddingApiKey,
        },
      });
      return ragEmbeddingApiKey;
    } catch (error) {
      const message = error instanceof Error ? error.message : "Embedding API Key 读取失败";
      dispatch({ type: "load_failed", message });
      return "";
    }
  }

  async function onRevealRagRerankApiKey() {
    if (typeof loadRagRerankApiKey !== "function") {
      return "";
    }
    try {
      const ragRerankApiKey = await loadRagRerankApiKey();
      dispatch({
        type: "workspace_settings_loaded",
        settings: {
          ...state.ui,
          ragRerankApiKey,
        },
      });
      return ragRerankApiKey;
    } catch (error) {
      const message = error instanceof Error ? error.message : "Rerank API Key 读取失败";
      dispatch({ type: "load_failed", message });
      return "";
    }
  }

  async function onTestRagEmbeddingConnection() {
    if (typeof testRagEmbeddingSettings !== "function") {
      return { ok: false, message: "当前环境不支持云端 Embedding 测试" };
    }
    const nextUi = normalizeUiSettings(state.ui);
    try {
      const result = await testRagEmbeddingSettings(nextUi);
      const detectedDimensions =
        typeof result?.detected_dimensions === "number" && Number.isInteger(result.detected_dimensions) && result.detected_dimensions > 0
          ? result.detected_dimensions
          : null;
      return {
        ok: result?.ok === true,
        message: typeof result?.message === "string" ? result.message : "云端 Embedding 连接正常",
        detectedDimensions,
      };
    } catch (error) {
      const message = toAsrTestErrorMessage(error).replace(/^ASR /, "Embedding ");
      dispatch({ type: "load_failed", message });
      return { ok: false, message, detectedDimensions: null };
    }
  }

  async function onTestRagRerankConnection() {
    if (typeof testRagRerankSettings !== "function") {
      return { ok: false, message: "当前环境不支持云端 Rerank 测试" };
    }
    const nextUi = normalizeUiSettings(state.ui);
    try {
      const result = await testRagRerankSettings(nextUi);
      return {
        ok: result?.ok === true,
        message: typeof result?.message === "string" ? result.message : "云端 Rerank 连接正常",
      };
    } catch (error) {
      const message = toAsrTestErrorMessage(error).replace(/^ASR /, "Rerank ");
      dispatch({ type: "load_failed", message });
      return { ok: false, message };
    }
  }

  async function onSaveProviderSettings() {
    const normalizedUi = normalizeUiSettings(state.ui);
    const nextUi = {
      ...normalizedUi,
      hfEndpoint: normalizedUi.hfEndpoint || HUGGINGFACE_OFFICIAL_ENDPOINT,
    };
    if (nextUi.openaiBaseUrl && !isSaveableOpenaiBaseUrl(nextUi.openaiBaseUrl)) {
      const message = "模型接口地址必须包含 http:// 或 https://。";
      dispatch({ type: "load_failed", message });
      return { ok: false, message };
    }
    try {
      const saveSeq = ++providerSettingsSaveSeq;
      const savedProviderSettings = await updateProviderSettings(nextUi);
      if (saveSeq !== providerSettingsSaveSeq) {
        return { ok: true, stale: true };
      }
      dispatch({
        type: "workspace_settings_loaded",
        // A blurred base-URL/model field saves provider settings without a key;
        // keep any key the user typed (the request never carried it).
        preserveDrafts: true,
        settings: {
          ...nextUi,
          ...savedProviderSettings,
          openaiApiKey: "",
        },
      });
      return { ok: true };
    } catch (error) {
      const message = error instanceof Error ? error.message : "设置保存失败";
      dispatch({
        type: "load_failed",
        message,
      });
      return { ok: false, message };
    }
  }

  async function onSelectProviderModel(openaiModel) {
    const nextUi = normalizeUiSettings({
      ...state.ui,
      openaiModel,
    });
    dispatch({ type: "workspace_setting_edited", key: "openaiModel", value: nextUi.openaiModel });
    try {
      const saveSeq = ++providerSettingsSaveSeq;
      const savedProviderSettings = await updateProviderSettings(nextUi);
      if (saveSeq !== providerSettingsSaveSeq) {
        return { ok: true, stale: true };
      }
      dispatch({
        type: "workspace_settings_loaded",
        // Model selection is an implicit save; it must not carry the key draft.
        preserveDrafts: true,
        settings: {
          ...nextUi,
          ...savedProviderSettings,
          openaiApiKey: "",
        },
      });
      return { ok: true };
    } catch (error) {
      const message = error instanceof Error ? error.message : "模型设置保存失败";
      dispatch({
        type: "load_failed",
        message,
      });
      return { ok: false, message };
    }
  }

  async function onDiscoverProviderModels() {
    const nextUi = normalizeUiSettings(state.ui);
    try {
      const models = await discoverProviderModels(nextUi);
      if (!models.length) {
        throw new Error("未探测到可用模型");
      }
      return models;
    } catch (error) {
      const message = error instanceof DOMException && error.name === "AbortError"
        ? "模型探测超时"
        : error instanceof Error ? error.message : "模型探测失败";
      dispatch({ type: "load_failed", message });
      throw new Error(message);
    }
  }

  async function onRevealOpenaiApiKey() {
    try {
      const openaiApiKey = await loadOpenaiApiKey();
      dispatch({
        type: "workspace_settings_loaded",
        settings: {
          ...state.ui,
          openaiApiKey,
        },
      });
      return openaiApiKey;
    } catch (error) {
      const message = error instanceof Error ? error.message : "API Key 读取失败";
      dispatch({ type: "load_failed", message });
      return "";
    }
  }

  async function onTestAsrConnection() {
    const nextUi = normalizeUiSettings(state.ui);
    try {
      // Test the draft without persisting it; only the explicit 保存 action writes.
      const result = await testAsrSettings(nextUi);
      return {
        ok: result.ok === true,
        message: typeof result.message === "string" ? result.message : "ASR 连接正常",
      };
    } catch (error) {
      const message = toAsrTestErrorMessage(error);
      dispatch({ type: "load_failed", message });
      return {
        ok: false,
        message,
      };
    }
  }

  async function onTestProviderConnection() {
    const nextUi = normalizeUiSettings(state.ui);
    try {
      const result = await testProviderSettings(nextUi);
      return {
        ok: result.ok === true,
        message: typeof result.message === "string" ? result.message : "模型连接成功",
      };
    } catch (error) {
      const message = toProviderTestErrorMessage(error);
      dispatch({ type: "load_failed", message });
      return {
        ok: false,
        message,
      };
    }
  }

  async function onResetSettings() {
    const nextUi = normalizeUiSettings({
      ...state.ui,
      ...resetUiSettings(),
      llmProvider: state.ui.llmProvider,
      openaiBaseUrl: state.ui.openaiBaseUrl,
      openaiModel: state.ui.openaiModel,
      hasOpenaiApiKey: state.ui.hasOpenaiApiKey,
      openaiApiKeyMasked: state.ui.openaiApiKeyMasked,
      openaiApiKey: "",
      asrApiKey: "",
    });
    dispatch({ type: "workspace_settings_loaded", settings: nextUi });

    try {
      const savedSettings = await updateWorkspaceSettings(nextUi);
      dispatch({
        type: "workspace_settings_loaded",
        settings: {
          ...nextUi,
          ...savedSettings,
        },
      });
      if (canLoadLocalAsrModels(nextUi.asrProvider, nextUi.runtimeCapabilities)) {
        const models = await loadFasterWhisperModels(nextUi.asrProvider);
        dispatch({ type: "faster_whisper_models_loaded", models });
      }
    } catch (error) {
      dispatch({
        type: "load_failed",
        message: error instanceof Error ? error.message : "设置保存失败",
      });
    }
  }

  async function onDownloadFasterWhisperModel(modelId) {
    dispatch({ type: "faster_whisper_model_download_started", modelId });
    let unsubscribe = () => {};
    let failedDispatched = false;
    let cancelled = false;
    const dispatchFailure = (message) => {
      failedDispatched = true;
      dispatch({
        type: "faster_whisper_model_download_failed",
        modelId,
        message,
      });
      scheduleFailureClear(dispatch, {
        type: "faster_whisper_model_download_failure_cleared",
        modelId,
      });
    };
    const waitForJob = (jobId) => new Promise((resolve, reject) => {
      unsubscribe = subscribeDurableJobProgress(jobId, (snapshot) => {
        if (
          snapshot.status === "running" ||
          snapshot.status === "cancelling" ||
          snapshot.status === "completed" ||
          snapshot.status === "cancelled"
        ) {
          dispatch({
            type: "faster_whisper_model_download_progress_updated",
            modelId,
            status: snapshot.status,
            progress: snapshot.progress,
          });
        }

        if (snapshot.status === "failed") {
          const message = snapshot.error || MODEL_DOWNLOAD_FAILED_MESSAGE;
          dispatchFailure(message);
          reject(new Error(message));
        }
        if (snapshot.status === "completed") {
          resolve();
        }
        if (snapshot.status === "cancelled") {
          cancelled = true;
          resolve();
        }
      });
    });
    try {
      const started = await downloadFasterWhisperModel(currentAsrProvider(), modelId);
      await waitForJob(started.jobId);
      if (!cancelled && state.ui.asrModelQuality === modelId) {
        // Re-read the latest persisted settings before saving so edits made
        // during a long download are never overwritten by this stale closure.
        let baseSettings = state.ui;
        if (typeof loadWorkspaceSettings === "function") {
          try {
            const freshSettings = await loadWorkspaceSettings();
            if (freshSettings && typeof freshSettings === "object") {
              baseSettings = { ...state.ui, ...freshSettings };
            }
          } catch {
            // Fall back to the closure snapshot if fresh settings cannot be loaded.
          }
        }
        const savedSettings = await updateWorkspaceSettings({
          ...baseSettings,
          asrModelQuality: modelId,
        });
        dispatch({
          type: "workspace_settings_loaded",
          // The download-completion save does not carry either key.
          preserveDrafts: true,
          settings: {
            ...baseSettings,
            ...savedSettings,
          },
        });
      }
      if (canLoadLocalAsrModels(currentAsrProvider(), state.ui.runtimeCapabilities)) {
        const models = await loadFasterWhisperModels(currentAsrProvider());
        dispatch({ type: "faster_whisper_models_loaded", models });
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : "语音模型下载失败";
      if (!failedDispatched) {
        dispatchFailure(message);
      }
      dispatch({
        type: "load_failed",
        message,
      });
    } finally {
      unsubscribe();
    }
  }

  async function onCancelFasterWhisperModelDownload(modelId) {
    dispatch({ type: "faster_whisper_model_download_cancel_requested", modelId });
    try {
      await cancelFasterWhisperModelDownload(currentAsrProvider(), modelId);
    } catch (error) {
      const message = error instanceof Error ? error.message : "语音模型取消失败";
      dispatch({
        type: "load_failed",
        message,
      });
    }
  }

  async function onDownloadRagModel(modelKey) {
    dispatch({ type: "rag_model_download_started", modelKey });
    let unsubscribe = () => {};
    let failedDispatched = false;
    const dispatchFailure = (message) => {
      failedDispatched = true;
      dispatch({
        type: "rag_model_download_failed",
        modelKey,
        message,
      });
      scheduleFailureClear(dispatch, {
        type: "rag_model_download_failure_cleared",
        modelKey,
      });
    };
    const waitForJob = (jobId) => new Promise((resolve, reject) => {
      unsubscribe = subscribeDurableJobProgress(jobId, (snapshot) => {
        if (
          snapshot.status === "running" ||
          snapshot.status === "cancelling" ||
          snapshot.status === "completed" ||
          snapshot.status === "cancelled"
        ) {
          dispatch({
            type: "rag_model_download_progress_updated",
            modelKey,
            status: snapshot.status,
            progress: snapshot.progress,
            detail: snapshot.detail,
            error: snapshot.error,
          });
        }

        if (snapshot.status === "failed") {
          const message = snapshot.error || MODEL_DOWNLOAD_FAILED_MESSAGE;
          dispatchFailure(message);
          reject(new Error(message));
        }
        if (snapshot.status === "completed") {
          resolve();
        }
        if (snapshot.status === "cancelled") {
          resolve();
        }
      });
    });
    try {
      const started = await downloadRagModel(modelKey);
      await waitForJob(started.jobId);
      const models = await loadRagModels();
      dispatch({ type: "rag_models_loaded", models });
    } catch (error) {
      const message = error instanceof Error ? error.message : "RAG 模型下载失败";
      if (!failedDispatched) {
        dispatchFailure(message);
      }
      dispatch({
        type: "load_failed",
        message,
      });
    } finally {
      unsubscribe();
    }
  }

  async function onCancelRagModelDownload(modelKey) {
    dispatch({ type: "rag_model_download_cancel_requested", modelKey });
    try {
      await cancelRagModelDownload(modelKey);
    } catch (error) {
      const message = error instanceof Error ? error.message : "RAG 模型取消失败";
      dispatch({ type: "load_failed", message });
    }
  }

  return {
    onToggleSettingsPanel,
    onOpenSettingsPanel,
    onCloseSettingsPanel,
    onOpenUsagePage,
    onCloseUsagePage,
    onCheckApplicationUpdate,
    onScheduleApplicationUpdate,
    onSelectLegacyMigrationSource: selectLegacyMigrationSource,
    onInspectLegacyMigration: inspectLegacyMigration,
    onCreateLegacyMigrationRun: createLegacyMigrationRun,
    onStartLegacyMigrationRun: startLegacyMigrationRun,
    onLoadLegacyMigrationRun: loadLegacyMigrationRun,
    onLoadLatestLegacyMigrationRun: loadLatestLegacyMigrationRun,
    onCancelLegacyMigrationRun: cancelLegacyMigrationRun,
    onChangeSetting,
    onChangeProviderUsageRange,
    onSaveProviderSettings,
    onSelectProviderModel,
    onDiscoverProviderModels,
    onSaveApiKey,
    onSaveAsrSettings,
    onRevealAsrApiKey,
    onTestAsrConnection,
    onSaveRagSettings,
    onRevealRagEmbeddingApiKey,
    onRevealRagRerankApiKey,
    onTestRagEmbeddingConnection,
    onTestRagRerankConnection,
    onRevealOpenaiApiKey,
    onTestProviderConnection,
    onResetSettings,
    onDownloadFasterWhisperModel,
    onCancelFasterWhisperModelDownload,
    onDownloadRagModel,
    onCancelRagModelDownload,
    onLoadRuntimeAddons,
    onInstallRuntimeAddon,
    onCancelRuntimeAddonInstall,
    onUninstallRuntimeAddon,
    onSubscribeRuntimeAddonProgress,
    onRestartRuntimeBackend,
  };
}

export function toProviderTestErrorMessage(error) {
  if (error instanceof DOMException && error.name === "AbortError") {
    return "模型超时";
  }
  const message = error instanceof Error ? error.message : "模型连接测试失败";
  if (/^\d{3}\s+模型超时$/.test(message)) {
    return "模型超时";
  }
  return message;
}

export function toAsrTestErrorMessage(error) {
  if (error instanceof DOMException && error.name === "AbortError") {
    return "ASR 连接测试超时";
  }
  const message = error instanceof Error ? error.message : "ASR 连接测试失败";
  if (/^\d{3}\s+/.test(message)) {
    return message.replace(/^\d{3}\s+/, "");
  }
  return message;
}

export function isSaveableOpenaiBaseUrl(value) {
  const normalized = typeof value === "string" ? value.trim() : "";
  if (!normalized.startsWith("http://") && !normalized.startsWith("https://")) {
    return false;
  }
  try {
    const parsed = new URL(normalized);
    return Boolean(parsed.hostname);
  } catch {
    return false;
  }
}
