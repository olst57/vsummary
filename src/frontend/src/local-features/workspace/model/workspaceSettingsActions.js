

import {defaultLocalUiSettings} from "./localUiSettings";
import { MODEL_DOWNLOAD_FAILED_MESSAGE } from "./modelDownloadMessages";
import {normalizeUiSettings} from "./localUiNormalizer";
import {syncDesktopTheme} from "../../desktop/desktopBridge";

const PROVIDER_TEXT_SETTING_KEYS = new Set(["openaiBaseUrl", "openaiModel", "hfEndpoint"]);
const PROVIDER_PERSIST_KEYS = new Set(["llmProvider", "openaiBaseUrl", "openaiModel", "hfEndpoint"]);
// `asrCloudModel` is a select: it has no blur event, so it must persist through
// the generic save path. `asrBaseUrl` is a text field whose blur/Enter owns the
// save, so typing there stays local until then.
const ASR_TEXT_SETTING_KEYS = new Set(["asrBaseUrl"]);
// Cloud RAG fields are edited as drafts and persisted atomically via explicit
// 保存 (onSaveRagSettings) so half-filled endpoints/keys never fail mid-typing.
const RAG_EMBEDDING_DRAFT_KEYS = new Set([
  "ragEmbeddingEndpoint",
  "ragEmbeddingModel",
  "ragEmbeddingDimensions",
  "ragEmbeddingApiKey",
]);
const RAG_RERANK_DRAFT_KEYS = new Set([
  "ragRerankEndpoint",
  "ragRerankModel",
  "ragRerankApiKey",
]);
const RAG_DRAFT_SETTING_KEYS = new Set([
  ...RAG_EMBEDDING_DRAFT_KEYS,
  ...RAG_RERANK_DRAFT_KEYS,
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
let pendingDebouncedPatch = null;
let workspaceSettingsSaveSeq = 0;
let providerSettingsSaveSeq = 0;

function cancelPendingSettingsSaveTimer() {
  if (pendingSettingsSaveTimer != null) {
    window.clearTimeout(pendingSettingsSaveTimer);
    pendingSettingsSaveTimer = null;
  }
  pendingDebouncedPatch = null;
}

function hasPersistedCloudEmbeddingConfig(ui) {
  return Boolean(
    isSaveableOpenaiBaseUrl(ui?.ragEmbeddingEndpoint)
    && typeof ui?.ragEmbeddingModel === "string"
    && ui.ragEmbeddingModel.trim()
    && ui?.hasRagEmbeddingApiKey === true,
  );
}

function hasPersistedCloudRerankConfig(ui) {
  return Boolean(
    isSaveableOpenaiBaseUrl(ui?.ragRerankEndpoint)
    && typeof ui?.ragRerankModel === "string"
    && ui.ragRerankModel.trim()
    && ui?.hasRagRerankApiKey === true,
  );
}

function buildWorkspaceSettingsPayload(
  ui,
  {
    includeRagEmbedding = false,
    includeRagEmbeddingDetails = false,
    includeRagRerank = false,
    includeRagRerankDetails = false,
    includeRagRerankEnabled = true,
    includeAsrBaseUrl = false,
  } = {},
) {
  const payload = { ...ui };
  if (!includeRagEmbedding) {
    delete payload.ragEmbeddingProvider;
    delete payload.ragEmbeddingEndpoint;
    delete payload.ragEmbeddingModel;
    delete payload.ragEmbeddingDimensions;
  } else if (!includeRagEmbeddingDetails) {
    delete payload.ragEmbeddingEndpoint;
    delete payload.ragEmbeddingModel;
    delete payload.ragEmbeddingDimensions;
  }
  if (!includeRagRerank) {
    delete payload.ragRerankProvider;
    delete payload.ragRerankEndpoint;
    delete payload.ragRerankModel;
  } else if (!includeRagRerankDetails) {
    delete payload.ragRerankEndpoint;
    delete payload.ragRerankModel;
  }
  if (!includeRagRerankEnabled) {
    payload.ragRerankEnabled = false;
  }
  if (!includeAsrBaseUrl) {
    if (!payload.asrBaseUrl || !isSaveableOpenaiBaseUrl(payload.asrBaseUrl)) {
      delete payload.asrBaseUrl;
    }
  }
  return payload;
}

function mergePersistedSettingsPreservingOmitted(
  latestUi,
  targetUi,
  savedSettings,
  {
    omittedRagEmbedding = false,
    omittedRagEmbeddingDetails = false,
    omittedRagRerank = false,
    omittedRagRerankDetails = false,
    omittedRagRerankEnabled = false,
    omittedAsrBaseUrl = false,
  } = {},
) {
  const merged = {
    ...targetUi,
    ...(savedSettings && typeof savedSettings === "object" ? savedSettings : {}),
  };
  const restoreIfDefined = (key) => {
    if (latestUi && latestUi[key] !== undefined) {
      merged[key] = latestUi[key];
    }
  };
  if (omittedRagEmbedding) {
    restoreIfDefined("ragEmbeddingProvider");
  }
  if (omittedRagEmbedding || omittedRagEmbeddingDetails) {
    restoreIfDefined("ragEmbeddingEndpoint");
    restoreIfDefined("ragEmbeddingModel");
    restoreIfDefined("ragEmbeddingDimensions");
  }
  if (omittedRagRerank) {
    restoreIfDefined("ragRerankProvider");
  }
  if (omittedRagRerank || omittedRagRerankDetails) {
    restoreIfDefined("ragRerankEndpoint");
    restoreIfDefined("ragRerankModel");
  }
  if (omittedRagRerankEnabled) {
    restoreIfDefined("ragRerankEnabled");
  }
  if (omittedAsrBaseUrl) {
    restoreIfDefined("asrBaseUrl");
  }
  return merged;
}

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

export function createWorkspaceSettingsActions({ state, dispatch, api, coreApi, uiRef = null, stateRef = null }) {
const {cancelRagModelDownload,cancelFasterWhisperModelDownload,discoverProviderModels,downloadFasterWhisperModel,downloadRagModel,loadApplicationUpdateStatus,loadAsrApiKey,loadRagEmbeddingApiKey,loadRagRerankApiKey,loadFasterWhisperModels,loadOpenaiApiKey,loadRagModels,loadWorkspaceSettings,loadRuntimeAddons,installRuntimeAddon,cancelRuntimeAddonInstall,uninstallRuntimeAddon,subscribeRuntimeAddonProgress,restartDesktopBackend,testAsrSettings,testRagEmbeddingSettings,testRagRerankSettings,testProviderSettings,updateProviderSettings,updateWorkspaceSettings,scheduleApplicationUpdate,selectLegacyMigrationSource,inspectLegacyMigration,createLegacyMigrationRun,startLegacyMigrationRun,loadLegacyMigrationRun,loadLatestLegacyMigrationRun,cancelLegacyMigrationRun}=api;
const {subscribeDurableJobProgress}=coreApi;
const resetUiSettings=()=>({...defaultLocalUiSettings});
  const latestUiRef = uiRef ?? { current: state.ui };
  latestUiRef.current = state.ui;
  const latestStateRef = stateRef ?? { current: state };
  latestStateRef.current = state;
  const getLatestUi = () => latestUiRef.current ?? state.ui;
  const getLatestState = () => latestStateRef.current ?? state;
  const currentAsrProvider = () => getLatestUi().asrProvider || "faster_whisper";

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
        void syncDesktopTheme(refreshed?.theme);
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

  function isDraftOnlyEntry(key, value, candidateUi, patchKeys) {
    if (
      PROVIDER_TEXT_SETTING_KEYS.has(key)
      || ASR_TEXT_SETTING_KEYS.has(key)
      || RAG_DRAFT_SETTING_KEYS.has(key)
      || key === "openaiApiKey"
      || key === "asrApiKey"
    ) {
      return true;
    }
    if (key === "ragEmbeddingProvider" && value === "openai_compatible") {
      const patchHasEmbeddingDraft = [...patchKeys].some((patchKey) => RAG_EMBEDDING_DRAFT_KEYS.has(patchKey));
      return patchHasEmbeddingDraft || !hasPersistedCloudEmbeddingConfig(candidateUi);
    }
    if (key === "ragRerankProvider" && value === "api") {
      const patchHasRerankDraft = [...patchKeys].some((patchKey) => RAG_RERANK_DRAFT_KEYS.has(patchKey));
      return patchHasRerankDraft || !hasPersistedCloudRerankConfig(candidateUi);
    }
    if (key === "ragRerankEnabled" && value === true && candidateUi.ragRerankProvider === "api") {
      const patchHasRerankDraft = [...patchKeys].some((patchKey) => RAG_RERANK_DRAFT_KEYS.has(patchKey));
      return patchHasRerankDraft || !hasPersistedCloudRerankConfig(candidateUi);
    }
    return false;
  }

  async function persistWorkspaceSettings(targetUi, reloadAsrModels, changedKeys = new Set()) {
    const includeRagEmbedding =
      changedKeys.has("ragEmbeddingProvider")
      && (
        targetUi.ragEmbeddingProvider === "fastembed"
        || hasPersistedCloudEmbeddingConfig(targetUi)
      );
    const includeRagRerank =
      changedKeys.has("ragRerankProvider")
      && (
        targetUi.ragRerankProvider === "fastembed"
        || hasPersistedCloudRerankConfig(targetUi)
      );
    const hasIncompleteCloudRerank =
      targetUi.ragRerankProvider === "api" && !hasPersistedCloudRerankConfig(targetUi);
    const includeRagRerankEnabled = !hasIncompleteCloudRerank;
    const payload = buildWorkspaceSettingsPayload(targetUi, {
      includeRagEmbedding,
      includeRagEmbeddingDetails: false,
      includeRagRerank,
      includeRagRerankDetails: false,
      includeRagRerankEnabled,
      includeAsrBaseUrl: false,
    });
    const omittedAsrBaseUrl = !Object.prototype.hasOwnProperty.call(payload, "asrBaseUrl");
    const saveSeq = ++workspaceSettingsSaveSeq;
    try {
      const savedSettings = await updateWorkspaceSettings(payload);
      if (saveSeq !== workspaceSettingsSaveSeq) {
        return;
      }
      const mergedUi = mergePersistedSettingsPreservingOmitted(getLatestUi(), targetUi, savedSettings, {
        omittedRagEmbedding: !includeRagEmbedding,
        omittedRagEmbeddingDetails: true,
        omittedRagRerank: !includeRagRerank,
        omittedRagRerankDetails: true,
        omittedRagRerankEnabled: !includeRagRerankEnabled,
        omittedAsrBaseUrl,
      });
      latestUiRef.current = mergedUi;
      dispatch({
        type: "workspace_settings_loaded",
        // Workspace saves never carry either API key; keep both drafts.
        preserveDrafts: true,
        settings: mergedUi,
      });
      void syncDesktopTheme(mergedUi?.theme);
      if (reloadAsrModels && canLoadLocalAsrModels(savedSettings.asrProvider, savedSettings.runtimeCapabilities)) {
        const models = await loadFasterWhisperModels(savedSettings.asrProvider);
        if (saveSeq === workspaceSettingsSaveSeq) {
          dispatch({ type: "faster_whisper_models_loaded", models });
        }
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

  async function onChangeSettings(patch) {
    if (!patch || typeof patch !== "object") {
      return;
    }
    const entries = Object.entries(patch);
    if (!entries.length) {
      return;
    }
    const patchKeys = new Set(entries.map(([key]) => key));
    const currentUi = getLatestUi();
    const rawMergedUi = {
      ...currentUi,
      ...patch,
    };

    if (patch.asrProvider === "faster_whisper" && currentUi.runtimeCapabilities?.fasterWhisperAvailable === false) {
      dispatch({ type: "load_failed", message: currentUi.runtimeCapabilities.unavailableReason });
      return;
    }
    if (patch.ragEmbeddingDevice === "gpu" && currentUi.runtimeCapabilities?.gpuEmbeddingAvailable === false) {
      dispatch({ type: "load_failed", message: currentUi.runtimeCapabilities.unavailableReason });
      return;
    }

    const persistableKeys = entries
      .filter(([key, value]) => !isDraftOnlyEntry(key, value, rawMergedUi, patchKeys))
      .map(([key]) => key);

    if (!persistableKeys.length) {
      latestUiRef.current = rawMergedUi;
      if (entries.length === 1) {
        const [[onlyKey, onlyValue]] = entries;
        dispatch({ type: "workspace_setting_edited", key: onlyKey, value: onlyValue });
      } else {
        dispatch({
          type: "workspace_settings_loaded",
          preserveDrafts: true,
          settings: rawMergedUi,
        });
      }
      return;
    }

    let nextUi = normalizeUiSettings(rawMergedUi);
    if (patchKeys.has("asrProvider") && patch.asrProvider !== "aliyun_bailian") {
      try {
        const models = await loadFasterWhisperModels(patch.asrProvider);
        const recommendedModel = models.find((model) => model.recommended) ?? models[0];
        if (!recommendedModel) {
          throw new Error("当前 ASR provider 未提供可用模型");
        }
        nextUi = normalizeUiSettings({
          ...getLatestUi(),
          ...patch,
        });
        if (!patchKeys.has("asrModelQuality")) {
          nextUi = { ...nextUi, asrModelQuality: recommendedModel.id };
        }
        dispatch({ type: "faster_whisper_models_loaded", models });
      } catch (error) {
        dispatch({
          type: "load_failed",
          message: error instanceof Error ? error.message : "语音模型列表加载失败",
        });
        return;
      }
    }

    latestUiRef.current = nextUi;
    dispatch({
      type: "workspace_settings_loaded",
      preserveDrafts: true,
      settings: nextUi,
    });
    if (patchKeys.has("theme")) {
      void syncDesktopTheme(nextUi.theme);
    }

    const providerPersistKeys = persistableKeys.filter((key) => PROVIDER_PERSIST_KEYS.has(key));
    const workspacePersistKeys = persistableKeys.filter((key) => !PROVIDER_PERSIST_KEYS.has(key));

    try {
      if (providerPersistKeys.length) {
        const saveSeq = ++providerSettingsSaveSeq;
        const savedProviderSettings = await updateProviderSettings(nextUi);
        if (saveSeq === providerSettingsSaveSeq) {
          const mergedProviderUi = {
            ...getLatestUi(),
            ...nextUi,
            ...savedProviderSettings,
            openaiApiKey: "",
          };
          latestUiRef.current = mergedProviderUi;
          dispatch({
            type: "workspace_settings_loaded",
            // Implicit provider saves never carry the key, so the draft survives.
            preserveDrafts: true,
            settings: mergedProviderUi,
          });
        }
      }

      if (workspacePersistKeys.length) {
        const allDebounced = workspacePersistKeys.every((key) => DEBOUNCED_WORKSPACE_SETTING_KEYS.has(key));
        if (allDebounced) {
          const debouncedUpdates = {};
          for (const key of workspacePersistKeys) {
            debouncedUpdates[key] = nextUi[key];
          }
          pendingDebouncedPatch = {
            ...(pendingDebouncedPatch ?? {}),
            ...debouncedUpdates,
          };
          if (pendingSettingsSaveTimer != null) {
            window.clearTimeout(pendingSettingsSaveTimer);
          }
          pendingSettingsSaveTimer = window.setTimeout(() => {
            pendingSettingsSaveTimer = null;
            const queuedPatch = pendingDebouncedPatch ?? {};
            pendingDebouncedPatch = null;
            const latestTargetUi = normalizeUiSettings({
              ...getLatestUi(),
              ...queuedPatch,
            });
            void persistWorkspaceSettings(latestTargetUi, false, new Set(Object.keys(queuedPatch)));
          }, SETTINGS_SAVE_DEBOUNCE_MS);
        } else {
          const changedKeys = new Set([
            ...workspacePersistKeys,
            ...Object.keys(pendingDebouncedPatch ?? {}),
          ]);
          cancelPendingSettingsSaveTimer();
          const shouldReloadAsrModels = [...changedKeys].some((key) => ASR_MODEL_RELOAD_KEYS.has(key));
          await persistWorkspaceSettings(nextUi, shouldReloadAsrModels, changedKeys);
        }
      }
    } catch (error) {
      dispatch({
        type: "load_failed",
        message: error instanceof Error ? error.message : "设置保存失败",
      });
    }
  }

  async function onChangeSetting(key, value) {
    return onChangeSettings({ [key]: value });
  }

  async function onSaveApiKey() {
    const nextUi = normalizeUiSettings(getLatestUi());
    if (!nextUi.openaiApiKey.trim()) {
      return { ok: false, message: "请先输入 API Key。" };
    }
    try {
      const saveSeq = ++providerSettingsSaveSeq;
      const savedProviderSettings = await updateProviderSettings(nextUi, { includeApiKey: true });
      if (saveSeq !== providerSettingsSaveSeq) {
        return { ok: true, stale: true };
      }
      const mergedUi = {
        ...getLatestUi(),
        ...nextUi,
        ...savedProviderSettings,
        openaiApiKey: "",
      };
      latestUiRef.current = mergedUi;
      dispatch({
        type: "workspace_settings_loaded",
        // This request persisted the OpenAI key; cross-key drafts stay intact.
        preserveDrafts: {
          asrApiKey: true,
          ragEmbeddingApiKey: true,
          ragRerankApiKey: true,
        },
        settings: mergedUi,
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
    cancelPendingSettingsSaveTimer();
    const nextUi = normalizeUiSettings(getLatestUi());
    if (nextUi.asrBaseUrl && !isSaveableOpenaiBaseUrl(nextUi.asrBaseUrl)) {
      const message = "ASR API 地址必须包含 http:// 或 https://。";
      dispatch({ type: "load_failed", message });
      return { ok: false, message };
    }
    const hasIncompleteCloudRerank =
      nextUi.ragRerankProvider === "api" && !hasPersistedCloudRerankConfig(nextUi);
    const payload = buildWorkspaceSettingsPayload(nextUi, {
      includeRagEmbedding: false,
      includeRagEmbeddingDetails: false,
      includeRagRerank: false,
      includeRagRerankDetails: false,
      includeRagRerankEnabled: !hasIncompleteCloudRerank,
      includeAsrBaseUrl: true,
    });
    const saveSeq = ++workspaceSettingsSaveSeq;
    try {
      const savedSettings = await updateWorkspaceSettings(payload, { includeAsrApiKey });
      if (saveSeq !== workspaceSettingsSaveSeq) {
        return { ok: true, stale: true };
      }
      const mergedUi = {
        ...mergePersistedSettingsPreservingOmitted(getLatestUi(), nextUi, savedSettings, {
          omittedRagEmbedding: true,
          omittedRagEmbeddingDetails: true,
          omittedRagRerank: true,
          omittedRagRerankDetails: true,
          omittedRagRerankEnabled: hasIncompleteCloudRerank,
          omittedAsrBaseUrl: false,
        }),
        ...(includeAsrApiKey ? { asrApiKey: "" } : {}),
      };
      latestUiRef.current = mergedUi;
      dispatch({
        type: "workspace_settings_loaded",
        // An explicit save persisted the ASR key, so other key drafts stay intact.
        // An implicit save carried neither key: keep all drafts.
        preserveDrafts: includeAsrApiKey
          ? {
              openaiApiKey: true,
              ragEmbeddingApiKey: true,
              ragRerankApiKey: true,
            }
          : true,
        settings: mergedUi,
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
      const mergedUi = {
        ...getLatestUi(),
        asrApiKey,
      };
      latestUiRef.current = mergedUi;
      dispatch({
        type: "workspace_settings_loaded",
        settings: mergedUi,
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
    cancelPendingSettingsSaveTimer();
    const overrideObj = overrides && typeof overrides === "object" ? overrides : null;
    const overrideKeys = overrideObj ? Object.keys(overrideObj) : [];
    const nextUi = normalizeUiSettings({
      ...getLatestUi(),
      ...(overrideObj ?? {}),
    });
    const savingEmbedding =
      includeRagEmbeddingApiKey
      || overrideKeys.some((key) => key.startsWith("ragEmbedding"));
    const savingRerank =
      includeRagRerankApiKey
      || overrideKeys.some((key) => key.startsWith("ragRerank"));
    const includeRagEmbedding = savingEmbedding || (!savingEmbedding && !savingRerank);
    const includeRagRerank = savingRerank || (!savingEmbedding && !savingRerank);
    const hasIncompleteCloudRerank =
      !includeRagRerank && nextUi.ragRerankProvider === "api" && !hasPersistedCloudRerankConfig(nextUi);
    const payload = buildWorkspaceSettingsPayload(nextUi, {
      includeRagEmbedding,
      includeRagEmbeddingDetails: includeRagEmbedding,
      includeRagRerank,
      includeRagRerankDetails: includeRagRerank,
      includeRagRerankEnabled: !hasIncompleteCloudRerank,
      includeAsrBaseUrl: false,
    });
    const omittedAsrBaseUrl = !Object.prototype.hasOwnProperty.call(payload, "asrBaseUrl");
    const saveSeq = ++workspaceSettingsSaveSeq;
    try {
      const savedSettings = await updateWorkspaceSettings(payload, {
        includeAsrApiKey: false,
        includeRagEmbeddingApiKey,
        includeRagRerankApiKey,
      });
      if (saveSeq !== workspaceSettingsSaveSeq) {
        return { ok: true };
      }
      const mergedUi = {
        ...mergePersistedSettingsPreservingOmitted(getLatestUi(), nextUi, savedSettings, {
          omittedRagEmbedding: !includeRagEmbedding,
          omittedRagEmbeddingDetails: !includeRagEmbedding,
          omittedRagRerank: !includeRagRerank,
          omittedRagRerankDetails: !includeRagRerank,
          omittedRagRerankEnabled: hasIncompleteCloudRerank,
          omittedAsrBaseUrl,
        }),
        ...(includeRagEmbeddingApiKey ? { ragEmbeddingApiKey: "" } : {}),
        ...(includeRagRerankApiKey ? { ragRerankApiKey: "" } : {}),
      };
      latestUiRef.current = mergedUi;
      dispatch({
        type: "workspace_settings_loaded",
        preserveDrafts: {
          openaiApiKey: true,
          asrApiKey: true,
          ragEmbeddingApiKey: !includeRagEmbeddingApiKey,
          ragRerankApiKey: !includeRagRerankApiKey,
        },
        settings: mergedUi,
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
      const mergedUi = {
        ...getLatestUi(),
        ragEmbeddingApiKey,
      };
      latestUiRef.current = mergedUi;
      dispatch({
        type: "workspace_settings_loaded",
        settings: mergedUi,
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
      const mergedUi = {
        ...getLatestUi(),
        ragRerankApiKey,
      };
      latestUiRef.current = mergedUi;
      dispatch({
        type: "workspace_settings_loaded",
        settings: mergedUi,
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
    const nextUi = normalizeUiSettings(getLatestUi());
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
    const nextUi = normalizeUiSettings(getLatestUi());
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
    const normalizedUi = normalizeUiSettings(getLatestUi());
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
      const mergedUi = {
        ...getLatestUi(),
        ...nextUi,
        ...savedProviderSettings,
        openaiApiKey: "",
      };
      latestUiRef.current = mergedUi;
      dispatch({
        type: "workspace_settings_loaded",
        // A blurred base-URL/model field saves provider settings without a key;
        // keep any key the user typed (the request never carried it).
        preserveDrafts: true,
        settings: mergedUi,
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
      ...getLatestUi(),
      openaiModel,
    });
    latestUiRef.current = nextUi;
    dispatch({ type: "workspace_setting_edited", key: "openaiModel", value: nextUi.openaiModel });
    try {
      const saveSeq = ++providerSettingsSaveSeq;
      const savedProviderSettings = await updateProviderSettings(nextUi);
      if (saveSeq !== providerSettingsSaveSeq) {
        return { ok: true, stale: true };
      }
      const mergedUi = {
        ...getLatestUi(),
        ...nextUi,
        ...savedProviderSettings,
        openaiApiKey: "",
      };
      latestUiRef.current = mergedUi;
      dispatch({
        type: "workspace_settings_loaded",
        // Model selection is an implicit save; it must not carry the key draft.
        preserveDrafts: true,
        settings: mergedUi,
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
    const nextUi = normalizeUiSettings(getLatestUi());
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
      const mergedUi = {
        ...getLatestUi(),
        openaiApiKey,
      };
      latestUiRef.current = mergedUi;
      dispatch({
        type: "workspace_settings_loaded",
        settings: mergedUi,
      });
      return openaiApiKey;
    } catch (error) {
      const message = error instanceof Error ? error.message : "API Key 读取失败";
      dispatch({ type: "load_failed", message });
      return "";
    }
  }

  async function onTestAsrConnection() {
    const nextUi = normalizeUiSettings(getLatestUi());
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
    const nextUi = normalizeUiSettings(getLatestUi());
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
    cancelPendingSettingsSaveTimer();
    const saveSeq = ++workspaceSettingsSaveSeq;
    const latestUi = getLatestUi();
    const latestState = getLatestState();
    const runtimeCapabilities = latestUi.runtimeCapabilities ?? null;
    const fasterWhisperAvailable = runtimeCapabilities?.fasterWhisperAvailable !== false;
    const fastembedAvailable = runtimeCapabilities?.fastembedAvailable !== false;
    const ragModels = Array.isArray(latestState?.ragModels) ? latestState.ragModels : [];
    const rerankerModel = ragModels.find((model) => model?.key === "reranker") ?? null;
    const rerankerDownloaded = fastembedAvailable && rerankerModel?.downloaded === true;

    const defaults = resetUiSettings();
    const resetRagEmbeddingProvider = fastembedAvailable ? defaults.ragEmbeddingProvider : "openai_compatible";
    const preserveCloudEmbedding = resetRagEmbeddingProvider === "openai_compatible";
    const nextUi = normalizeUiSettings({
      ...latestUi,
      ...defaults,
      asrProvider: fasterWhisperAvailable ? defaults.asrProvider : "aliyun_bailian",
      ragEmbeddingProvider: resetRagEmbeddingProvider,
      ragEmbeddingEndpoint: preserveCloudEmbedding ? latestUi.ragEmbeddingEndpoint : defaults.ragEmbeddingEndpoint,
      ragEmbeddingModel: preserveCloudEmbedding ? latestUi.ragEmbeddingModel : defaults.ragEmbeddingModel,
      ragEmbeddingDimensions: preserveCloudEmbedding ? latestUi.ragEmbeddingDimensions : defaults.ragEmbeddingDimensions,
      ragRerankEnabled: rerankerDownloaded ? defaults.ragRerankEnabled : false,
      runtimeCapabilities,
      llmProvider: latestUi.llmProvider,
      openaiBaseUrl: latestUi.openaiBaseUrl,
      openaiModel: latestUi.openaiModel,
      hfEndpoint: latestUi.hfEndpoint,
      hasOpenaiApiKey: latestUi.hasOpenaiApiKey,
      openaiApiKeyMasked: latestUi.openaiApiKeyMasked,
      hasAsrApiKey: latestUi.hasAsrApiKey,
      asrApiKeyMasked: latestUi.asrApiKeyMasked,
      hasRagEmbeddingApiKey: latestUi.hasRagEmbeddingApiKey,
      ragEmbeddingApiKeyMasked: latestUi.ragEmbeddingApiKeyMasked,
      hasRagRerankApiKey: latestUi.hasRagRerankApiKey,
      ragRerankApiKeyMasked: latestUi.ragRerankApiKeyMasked,
      openaiApiKey: "",
      asrApiKey: "",
      ragEmbeddingApiKey: "",
      ragRerankApiKey: "",
    });
    const includeRagEmbeddingOnReset =
      !preserveCloudEmbedding || hasPersistedCloudEmbeddingConfig(nextUi);
    const resetPayload = buildWorkspaceSettingsPayload(nextUi, {
      includeRagEmbedding: includeRagEmbeddingOnReset,
      includeRagEmbeddingDetails: includeRagEmbeddingOnReset && preserveCloudEmbedding,
      includeRagRerank: false,
      includeRagRerankEnabled: rerankerDownloaded,
    });

    try {
      const savedSettings = await updateWorkspaceSettings(resetPayload);
      if (saveSeq !== workspaceSettingsSaveSeq) {
        return;
      }
      const mergedUi = normalizeUiSettings({
        ...mergePersistedSettingsPreservingOmitted(nextUi, nextUi, savedSettings, {
          omittedRagEmbedding: !includeRagEmbeddingOnReset,
          omittedRagEmbeddingDetails: !includeRagEmbeddingOnReset || !preserveCloudEmbedding,
          omittedRagRerank: true,
        }),
        runtimeCapabilities: savedSettings?.runtimeCapabilities ?? nextUi.runtimeCapabilities,
        hfEndpoint: nextUi.hfEndpoint,
        llmProvider: nextUi.llmProvider,
        openaiBaseUrl: nextUi.openaiBaseUrl,
        openaiModel: nextUi.openaiModel,
        hasOpenaiApiKey: nextUi.hasOpenaiApiKey,
        openaiApiKeyMasked: nextUi.openaiApiKeyMasked,
        hasAsrApiKey: savedSettings?.hasAsrApiKey ?? nextUi.hasAsrApiKey,
        asrApiKeyMasked: savedSettings?.asrApiKeyMasked ?? nextUi.asrApiKeyMasked,
        hasRagEmbeddingApiKey: savedSettings?.hasRagEmbeddingApiKey ?? nextUi.hasRagEmbeddingApiKey,
        ragEmbeddingApiKeyMasked: savedSettings?.ragEmbeddingApiKeyMasked ?? nextUi.ragEmbeddingApiKeyMasked,
        hasRagRerankApiKey: savedSettings?.hasRagRerankApiKey ?? nextUi.hasRagRerankApiKey,
        ragRerankApiKeyMasked: savedSettings?.ragRerankApiKeyMasked ?? nextUi.ragRerankApiKeyMasked,
      });
      latestUiRef.current = mergedUi;
      dispatch({
        type: "workspace_settings_loaded",
        settings: mergedUi,
      });
      void syncDesktopTheme(mergedUi?.theme);
      if (canLoadLocalAsrModels(mergedUi.asrProvider, mergedUi.runtimeCapabilities)) {
        const models = await loadFasterWhisperModels(mergedUi.asrProvider);
        if (saveSeq === workspaceSettingsSaveSeq) {
          dispatch({ type: "faster_whisper_models_loaded", models });
        }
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

  async function onDownloadFasterWhisperModel(modelId) {
    const startedProvider = currentAsrProvider();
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
      const started = await downloadFasterWhisperModel(startedProvider, modelId);
      await waitForJob(started.jobId);
      const latestUi = getLatestUi();
      const latestProvider = latestUi.asrProvider || "faster_whisper";
      if (!cancelled && latestProvider === startedProvider && latestUi.asrModelQuality === modelId) {
        // Re-read the latest persisted settings before saving so edits made
        // during a long download are never overwritten by this stale closure.
        let baseSettings = latestUi;
        let freshProvider = latestProvider;
        if (typeof loadWorkspaceSettings === "function") {
          try {
            const freshSettings = await loadWorkspaceSettings();
            if (freshSettings && typeof freshSettings === "object") {
              baseSettings = { ...latestUi, ...freshSettings };
              freshProvider = freshSettings.asrProvider ?? latestProvider;
            }
          } catch {
            // Fall back to the latest snapshot if fresh settings cannot be loaded.
          }
        }
        if (freshProvider === startedProvider && (getLatestUi().asrProvider || "faster_whisper") === startedProvider) {
          const nextUi = {
            ...baseSettings,
            asrModelQuality: modelId,
          };
          const hasIncompleteCloudRerank =
            nextUi.ragRerankProvider === "api" && !hasPersistedCloudRerankConfig(nextUi);
          const payload = buildWorkspaceSettingsPayload(nextUi, {
            includeRagEmbedding: false,
            includeRagEmbeddingDetails: false,
            includeRagRerank: false,
            includeRagRerankDetails: false,
            includeRagRerankEnabled: !hasIncompleteCloudRerank,
            includeAsrBaseUrl: false,
          });
          const omittedAsrBaseUrl = !Object.prototype.hasOwnProperty.call(payload, "asrBaseUrl");
          const savedSettings = await updateWorkspaceSettings(payload);
          const mergedUi = mergePersistedSettingsPreservingOmitted(getLatestUi(), nextUi, savedSettings, {
            omittedRagEmbedding: true,
            omittedRagEmbeddingDetails: true,
            omittedRagRerank: true,
            omittedRagRerankDetails: true,
            omittedRagRerankEnabled: hasIncompleteCloudRerank,
            omittedAsrBaseUrl,
          });
          latestUiRef.current = mergedUi;
          dispatch({
            type: "workspace_settings_loaded",
            // The download-completion save does not carry either key.
            preserveDrafts: true,
            settings: mergedUi,
          });
        }
      }
      const postDownloadUi = getLatestUi();
      if (
        (postDownloadUi.asrProvider || "faster_whisper") === startedProvider
        && canLoadLocalAsrModels(startedProvider, postDownloadUi.runtimeCapabilities)
      ) {
        const models = await loadFasterWhisperModels(startedProvider);
        if ((getLatestUi().asrProvider || "faster_whisper") === startedProvider) {
          dispatch({ type: "faster_whisper_models_loaded", models });
        }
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
    onChangeSettings,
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
