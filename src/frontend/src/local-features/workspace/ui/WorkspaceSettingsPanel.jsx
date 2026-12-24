import { useCallback, useEffect, useRef, useState } from "react";
import { motion, AnimatePresence } from "framer-motion";
import {
  popScaleVariant,
  blurVariant,
  readGpuMotionPreference,
  writeGpuMotionPreference,
  useFocusTrap,
} from "@alpha03123/vsummary-workspace-ui";
import {
  HardDriveDownload,
  HeartPulse,
  KeyRound,
  MessageSquare,
  RefreshCw,
  Settings2,
  Sparkles,
  X,
} from "lucide-react";
import { evaluateLocalSetupHealth } from "../model/localSetupHealth";
import { useApplicationUpdate } from "../model/applicationUpdate";
import { desktopBridge } from "../../desktop/desktopBridge";
import {
  FLAT_SETTINGS_TABS,
  resolveSettingsTabTarget,
  SETTINGS_GROUPS,
  TAB_PAGE_META,
} from "./settings/settingsConfig";
import { PageHeading } from "./settings/settingsUi";
import { SetupTab } from "./settings/SetupTab";
import { GeneralTab } from "./settings/GeneralTab";
import { SummaryTab } from "./settings/SummaryTab";
import { ChatTab } from "./settings/ChatTab";
import { ProvidersTab } from "./settings/ProvidersTab";
import { RuntimeTab } from "./settings/RuntimeTab";
import { SystemTab } from "./settings/SystemTab";

const CLOSE_BEHAVIOR_STORAGE_KEY = "video-include.desktop-close-behavior";

const COMMITTED_TEXT_KEYS = [
  "openaiBaseUrl",
  "openaiModel",
  "hfEndpoint",
  "asrBaseUrl",
  "ragEmbeddingEndpoint",
  "ragEmbeddingModel",
  "ragEmbeddingDimensions",
  "ragRerankEndpoint",
  "ragRerankModel",
];

const TAB_ICONS = {
  HeartPulse,
  Settings2,
  Sparkles,
  MessageSquare,
  KeyRound,
  HardDriveDownload,
  RefreshCw,
};

function readFallbackCloseBehavior() {
  try {
    const raw = window.localStorage?.getItem?.(CLOSE_BEHAVIOR_STORAGE_KEY);
    return raw === "quit" ? "quit" : "tray";
  } catch {
    return "tray";
  }
}

function writeFallbackCloseBehavior(value) {
  try {
    window.localStorage?.setItem?.(CLOSE_BEHAVIOR_STORAGE_KEY, value);
  } catch {
    // Ignore restricted storage.
  }
}

function snapshotCommittedFields(ui) {
  const snapshot = {};
  for (const key of COMMITTED_TEXT_KEYS) {
    snapshot[key] = ui?.[key] ?? "";
  }
  return snapshot;
}

export function WorkspaceSettingsPanel({
  ui,
  initialTab = "general",
  fasterWhisperModels = [],
  fasterWhisperModelsLoading = false,
  ragModels = [],
  ragModelsLoading = false,
  downloadingRagModelKey = null,
  downloadingModelId = null,
  modelDownloadsById = {},
  modelDownloadStatus = null,
  modelDownloadProgress = null,
  modelDownloadErrorModelId = null,
  modelDownloadError = null,
  onChangeSetting,
  onChangeSettings,
  onOpenUsagePage,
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
  onCheckApplicationUpdate,
  onScheduleApplicationUpdate,
  onSelectLegacyMigrationSource,
  onInspectLegacyMigration,
  onCreateLegacyMigrationRun,
  onStartLegacyMigrationRun,
  onLoadLegacyMigrationRun,
  onLoadLatestLegacyMigrationRun,
  onCancelLegacyMigrationRun,
  onResetSettings,
  onClose,
}) {
  const setupHealth = evaluateLocalSetupHealth({
    ui,
    fasterWhisperModels,
    modelDownloadsById,
    ragModels,
    fasterWhisperModelsLoading,
    ragModelsLoading,
  });

  const initialTarget = resolveSettingsTabTarget(initialTab);
  const [activeTab, setActiveTab] = useState(
    initialTarget.tab === "general" && setupHealth.missingRequiredCount > 0
      ? "setup"
      : initialTarget.tab,
  );
  const [providerSection, setProviderSection] = useState(initialTarget.section || "llm");
  const [committed, setCommitted] = useState(() => snapshotCommittedFields(ui));

  const [gpuMotionEnabled, setGpuMotionEnabled] = useState(() => readGpuMotionPreference());
  const isDesktopRuntime = desktopBridge.isDesktop();
  const [closeBehavior, setCloseBehavior] = useState(() => readFallbackCloseBehavior());
  const [closeBehaviorSaving, setCloseBehaviorSaving] = useState(false);

  const [showResetConfirm, setShowResetConfirm] = useState(false);
  const [confirmDownloadModelId, setConfirmDownloadModelId] = useState(null);
  const { snapshot: sharedApplicationUpdate, store: applicationUpdateStore } = useApplicationUpdate();
  const [localApplicationUpdate, setLocalApplicationUpdate] = useState({
    status: "checking",
    detail: "正在检查应用版本...",
    data: null,
  });
  const applicationUpdate = applicationUpdateStore ? sharedApplicationUpdate : localApplicationUpdate;
  const [showUpdateConfirm, setShowUpdateConfirm] = useState(false);
  const [runtimeAddonsState, setRuntimeAddonsState] = useState({
    loading: false,
    data: null,
    error: null,
    mutatingId: null,
    restarting: false,
    restartError: null,
    actionNotice: null,
  });
  const addonUnsubscribersRef = useRef(new Map());

  const contentScrollerRef = useRef(null);
  const resetConfirmRef = useRef(null);
  const updateConfirmRef = useRef(null);
  useFocusTrap(resetConfirmRef, showResetConfirm, { focusFirstField: false });
  useFocusTrap(updateConfirmRef, showUpdateConfirm, { focusFirstField: false });

  useEffect(() => {
    let cancelled = false;
    if (!isDesktopRuntime) {
      return undefined;
    }
    desktopBridge.getCloseBehavior().then((behavior) => {
      if (!cancelled && (behavior === "tray" || behavior === "quit")) {
        setCloseBehavior(behavior);
        writeFallbackCloseBehavior(behavior);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [isDesktopRuntime]);

  const handleChangeCloseBehavior = async (nextValue) => {
    const normalized = nextValue === "quit" ? "quit" : "tray";
    setCloseBehavior(normalized);
    writeFallbackCloseBehavior(normalized);
    if (!isDesktopRuntime) {
      return;
    }
    setCloseBehaviorSaving(true);
    try {
      const saved = await desktopBridge.setCloseBehavior(normalized);
      if (saved === "tray" || saved === "quit") {
        setCloseBehavior(saved);
        writeFallbackCloseBehavior(saved);
      }
    } finally {
      setCloseBehaviorSaving(false);
    }
  };

  const handleToggleGpuMotion = (enabled) => {
    setGpuMotionEnabled(enabled);
    writeGpuMotionPreference(enabled);
  };

  const onCheckApplicationUpdateRef = useRef(onCheckApplicationUpdate);
  onCheckApplicationUpdateRef.current = onCheckApplicationUpdate;
  const onLoadRuntimeAddonsRef = useRef(onLoadRuntimeAddons);
  onLoadRuntimeAddonsRef.current = onLoadRuntimeAddons;
  const onSubscribeRuntimeAddonProgressRef = useRef(onSubscribeRuntimeAddonProgress);
  onSubscribeRuntimeAddonProgressRef.current = onSubscribeRuntimeAddonProgress;
  const panelMountedRef = useRef(true);

  useEffect(() => {
    panelMountedRef.current = true;
    return () => {
      panelMountedRef.current = false;
      for (const unsubscribe of addonUnsubscribersRef.current.values()) {
        try {
          unsubscribe?.();
        } catch {
          // Best-effort SSE cleanup on panel unmount.
        }
      }
      addonUnsubscribersRef.current.clear();
    };
  }, []);

  const loadRuntimeAddonsList = useCallback(async ({ refresh = false } = {}) => {
    const loader = onLoadRuntimeAddonsRef.current;
    if (typeof loader !== "function") {
      return null;
    }
    setRuntimeAddonsState((current) => ({
      ...current,
      loading: true,
      error: null,
    }));
    try {
      const data = await loader({ refresh });
      if (!panelMountedRef.current) {
        return null;
      }
      setRuntimeAddonsState((current) => ({
        ...current,
        loading: false,
        data,
        error: null,
      }));
      return data;
    } catch (error) {
      if (!panelMountedRef.current) {
        return null;
      }
      setRuntimeAddonsState((current) => ({
        ...current,
        loading: false,
        error: error instanceof Error ? error.message : "加载运行时扩展列表失败",
      }));
      return null;
    }
  }, []);

  const attachRuntimeAddonStream = useCallback(
    (addonId) => {
      const subscribe = onSubscribeRuntimeAddonProgressRef.current;
      if (typeof subscribe !== "function" || addonUnsubscribersRef.current.has(addonId)) {
        return;
      }
      const unsubscribe = subscribe(addonId, (snapshot) => {
        if (!panelMountedRef.current) {
          return;
        }
        setRuntimeAddonsState((current) => {
          if (!current.data?.addons) {
            return current;
          }
          return {
            ...current,
            data: {
              ...current.data,
              addons: current.data.addons.map((addon) =>
                addon.id === addonId
                  ? {
                      ...addon,
                      taskStatus: snapshot.status,
                      taskStage: snapshot.stage ?? addon.taskStage,
                      progress:
                        typeof snapshot.progress === "number" ? snapshot.progress : addon.progress,
                      detail: snapshot.detail ?? addon.detail,
                      error: snapshot.error ?? null,
                    }
                  : addon,
              ),
            },
          };
        });
        if (["completed", "failed", "cancelled"].includes(snapshot.status)) {
          const closer = addonUnsubscribersRef.current.get(addonId);
          addonUnsubscribersRef.current.delete(addonId);
          try {
            closer?.();
          } catch {
            // Ignore stream cleanup errors.
          }
          void loadRuntimeAddonsList({ refresh: false });
        }
      });
      addonUnsubscribersRef.current.set(addonId, unsubscribe);
    },
    [loadRuntimeAddonsList],
  );

  useEffect(() => {
    void loadRuntimeAddonsList({ refresh: false });
  }, [loadRuntimeAddonsList]);

  useEffect(() => {
    const addons = runtimeAddonsState.data?.addons;
    if (!Array.isArray(addons)) {
      return;
    }
    for (const addon of addons) {
      if (addon.taskStatus === "running" || addon.taskStatus === "cancelling") {
        attachRuntimeAddonStream(addon.id);
      }
    }
  }, [runtimeAddonsState.data?.addons, attachRuntimeAddonStream]);

  const handleInstallRuntimeAddon = useCallback(
    async (addonId) => {
      if (typeof onInstallRuntimeAddon !== "function") {
        return;
      }
      setRuntimeAddonsState((current) => ({
        ...current,
        mutatingId: addonId,
        actionNotice: null,
        error: null,
      }));
      try {
        await onInstallRuntimeAddon(addonId);
        if (!panelMountedRef.current) {
          return;
        }
        setRuntimeAddonsState((current) => ({
          ...current,
          mutatingId: null,
          data: current.data
            ? {
                ...current.data,
                addons: current.data.addons.map((addon) =>
                  addon.id === addonId
                    ? {
                        ...addon,
                        taskStatus: "running",
                        taskStage: "prepare",
                        progress: 0,
                        detail: "正在启动下载...",
                        error: null,
                      }
                    : addon,
                ),
              }
            : current.data,
        }));
        attachRuntimeAddonStream(addonId);
      } catch (error) {
        if (!panelMountedRef.current) {
          return;
        }
        setRuntimeAddonsState((current) => ({
          ...current,
          mutatingId: null,
          actionNotice: {
            tone: "danger",
            message: error instanceof Error ? error.message : "启动扩展安装失败",
          },
        }));
      }
    },
    [onInstallRuntimeAddon, attachRuntimeAddonStream],
  );

  const handleCancelRuntimeAddonInstall = useCallback(
    async (addonId) => {
      if (typeof onCancelRuntimeAddonInstall !== "function") {
        return;
      }
      setRuntimeAddonsState((current) => ({
        ...current,
        mutatingId: addonId,
      }));
      try {
        await onCancelRuntimeAddonInstall(addonId);
        if (!panelMountedRef.current) {
          return;
        }
        setRuntimeAddonsState((current) => ({
          ...current,
          mutatingId: null,
          data: current.data
            ? {
                ...current.data,
                addons: current.data.addons.map((addon) =>
                  addon.id === addonId
                    ? { ...addon, taskStatus: "cancelling", detail: "正在取消下载..." }
                    : addon,
                ),
              }
            : current.data,
        }));
      } catch (error) {
        if (!panelMountedRef.current) {
          return;
        }
        setRuntimeAddonsState((current) => ({
          ...current,
          mutatingId: null,
          actionNotice: {
            tone: "danger",
            message: error instanceof Error ? error.message : "取消扩展下载失败",
          },
        }));
      }
    },
    [onCancelRuntimeAddonInstall],
  );

  const handleUninstallRuntimeAddon = useCallback(
    async (addonId) => {
      if (typeof onUninstallRuntimeAddon !== "function") {
        return;
      }
      setRuntimeAddonsState((current) => ({
        ...current,
        mutatingId: addonId,
        actionNotice: null,
      }));
      try {
        const result = await onUninstallRuntimeAddon(addonId);
        if (!panelMountedRef.current) {
          return;
        }
        setRuntimeAddonsState((current) => ({
          ...current,
          mutatingId: null,
          actionNotice: result?.message ? { tone: "info", message: result.message } : null,
        }));
        await loadRuntimeAddonsList({ refresh: false });
      } catch (error) {
        if (!panelMountedRef.current) {
          return;
        }
        setRuntimeAddonsState((current) => ({
          ...current,
          mutatingId: null,
          actionNotice: {
            tone: "danger",
            message: error instanceof Error ? error.message : "卸载扩展失败",
          },
        }));
      }
    },
    [onUninstallRuntimeAddon, loadRuntimeAddonsList],
  );

  const handleRestartRuntimeBackend = useCallback(async () => {
    if (typeof onRestartRuntimeBackend !== "function") {
      return;
    }
    setRuntimeAddonsState((current) => ({
      ...current,
      restarting: true,
      restartError: null,
      actionNotice: null,
    }));
    try {
      const result = await onRestartRuntimeBackend();
      if (!panelMountedRef.current) {
        return;
      }
      if (!result?.ok) {
        setRuntimeAddonsState((current) => ({
          ...current,
          restarting: false,
          restartError: result?.message || "后台服务重启失败，请手动重启应用。",
        }));
        return;
      }
      setRuntimeAddonsState((current) => ({
        ...current,
        restarting: false,
        restartError: null,
        actionNotice: { tone: "success", message: "后台服务已重启，新的本地运行环境已生效。" },
      }));
      await loadRuntimeAddonsList({ refresh: false });
    } catch (error) {
      if (!panelMountedRef.current) {
        return;
      }
      setRuntimeAddonsState((current) => ({
        ...current,
        restarting: false,
        restartError: error instanceof Error ? error.message : "后台服务重启失败，请手动重启应用。",
      }));
    }
  }, [onRestartRuntimeBackend, loadRuntimeAddonsList]);

  const checkApplicationUpdate = useCallback(async () => {
    const checkFn = onCheckApplicationUpdateRef.current;
    if (typeof checkFn !== "function") {
      return;
    }
    if (applicationUpdateStore) {
      await applicationUpdateStore.check(checkFn);
      return;
    }
    setLocalApplicationUpdate((current) => ({
      ...current,
      status: "checking",
      detail: "正在检查应用版本...",
    }));
    try {
      const data = await checkFn();
      if (!panelMountedRef.current) {
        return;
      }
      setLocalApplicationUpdate({
        status: data.checkFailed
          ? "failed"
          : data.installationKind === "source"
            ? "source"
            : data.updateAvailable
              ? "available"
              : "current",
        detail: data.message,
        data,
      });
    } catch (error) {
      if (!panelMountedRef.current) {
        return;
      }
      setLocalApplicationUpdate({
        status: "failed",
        detail: error instanceof Error ? error.message : "检查更新失败",
        data: null,
      });
    }
  }, [applicationUpdateStore]);

  useEffect(() => {
    if (!applicationUpdateStore) {
      void checkApplicationUpdate();
    }
  }, [applicationUpdateStore, checkApplicationUpdate]);

  const confirmApplicationUpdate = async () => {
    if (typeof onScheduleApplicationUpdate !== "function") {
      return;
    }
    setShowUpdateConfirm(false);
    if (applicationUpdateStore) {
      await applicationUpdateStore.apply(onScheduleApplicationUpdate);
      return;
    }
    setLocalApplicationUpdate((current) => ({
      ...current,
      status: "applying",
      detail: "正在准备更新文件...",
    }));
    try {
      const result = await onScheduleApplicationUpdate();
      setLocalApplicationUpdate((current) => ({
        ...current,
        status: "completed",
        detail: `更新文件已准备，${result.restartAfterSeconds}s 后重启应用。`,
        restartAt: Date.now() + result.restartAfterSeconds * 1000,
        data: { ...current.data, latestVersion: result.targetVersion },
      }));
    } catch (error) {
      setLocalApplicationUpdate((current) => ({
        ...current,
        status: "failed",
        detail: error instanceof Error ? error.message : "更新安排失败",
      }));
    }
  };

  // Escape 分层关闭：确认层 -> 模型下载二次确认 -> 整个控制中心
  useEffect(() => {
    if (showResetConfirm || showUpdateConfirm) {
      return undefined;
    }
    const handleKeyDown = (event) => {
      if (event.key !== "Escape" || event.defaultPrevented) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      if (confirmDownloadModelId) {
        setConfirmDownloadModelId(null);
        return;
      }
      if (typeof onClose === "function") {
        onClose();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [showResetConfirm, showUpdateConfirm, confirmDownloadModelId, onClose]);

  const handlePanelKeyDownCapture = (event) => {
    if (event.key !== "Escape") {
      return;
    }
    if (showResetConfirm) {
      event.preventDefault();
      event.stopPropagation();
      setShowResetConfirm(false);
      return;
    }
    if (showUpdateConfirm) {
      event.preventDefault();
      event.stopPropagation();
      setShowUpdateConfirm(false);
      return;
    }
    if (confirmDownloadModelId) {
      event.preventDefault();
      event.stopPropagation();
      setConfirmDownloadModelId(null);
    }
  };

  // 所有 Tab 共用一个滚动容器；切换 Tab 或子分段时回到顶部并确保键盘焦点不落回 body
  useEffect(() => {
    const scroller = contentScrollerRef.current;
    if (!scroller) {
      return;
    }
    scroller.scrollTo?.({ top: 0, behavior: "instant" });
    if (document.activeElement === document.body) {
      scroller.focus({ preventScroll: true });
    }
  }, [activeTab, providerSection]);

  const navigateTo = useCallback((rawTab, explicitSection) => {
    const resolved = resolveSettingsTabTarget(rawTab);
    setActiveTab(resolved.tab);
    if (resolved.tab === "providers") {
      setProviderSection(explicitSection || resolved.section || "llm");
    }
    setConfirmDownloadModelId(null);
  }, []);

  const isDirty = useCallback(
    (key) => String(ui?.[key] ?? "") !== String(committed?.[key] ?? ""),
    [ui, committed],
  );

  const commitFields = useCallback(
    (keys, overrides = null) => {
      setCommitted((prev) => {
        const next = { ...prev };
        for (const key of keys) {
          if (overrides && Object.prototype.hasOwnProperty.call(overrides, key)) {
            next[key] = overrides[key] ?? "";
          } else {
            next[key] = ui?.[key] ?? "";
          }
        }
        return next;
      });
    },
    [ui],
  );

  const handleTabListKeyDown = (event) => {
    const currentIndex = FLAT_SETTINGS_TABS.findIndex((tab) => tab.id === activeTab);
    if (currentIndex < 0) {
      return;
    }
    let nextIndex = null;
    if (event.key === "ArrowDown") {
      nextIndex = (currentIndex + 1) % FLAT_SETTINGS_TABS.length;
    } else if (event.key === "ArrowUp") {
      nextIndex = (currentIndex - 1 + FLAT_SETTINGS_TABS.length) % FLAT_SETTINGS_TABS.length;
    } else if (event.key === "Home") {
      nextIndex = 0;
    } else if (event.key === "End") {
      nextIndex = FLAT_SETTINGS_TABS.length - 1;
    }
    if (nextIndex == null) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    const nextTab = FLAT_SETTINGS_TABS[nextIndex];
    navigateTo(nextTab.id);
    const nextButton = event.currentTarget.querySelector(`[data-settings-tab="${nextTab.id}"]`);
    nextButton?.focus?.();
  };

  // 运行时能力与活跃下载状态
  const runtimeCapabilities = ui.runtimeCapabilities;
  const fasterWhisperAvailable = runtimeCapabilities?.fasterWhisperAvailable !== false;
  const gpuEmbeddingAvailable = runtimeCapabilities?.gpuEmbeddingAvailable !== false;
  const fastembedAvailable = runtimeCapabilities?.fastembedAvailable !== false;
  const onnxruntimeAvailable = runtimeCapabilities?.onnxruntimeAvailable !== false;
  const isCloudLiteRuntime = !fasterWhisperAvailable && !fastembedAvailable;
  const unavailableReason =
    runtimeCapabilities?.unavailableReason || "当前运行环境不支持本地推理加速。";

  const activeModelDownloadEntries = Object.entries(modelDownloadsById || {}).filter(
    ([, download]) => download?.status === "running" || download?.status === "cancelling",
  );
  const activeAsrDownloadId =
    downloadingModelId && activeModelDownloadEntries.some(([id]) => id === downloadingModelId)
      ? downloadingModelId
      : activeModelDownloadEntries[0]?.[0] ?? null;
  const activeAsrDownload = activeAsrDownloadId ? modelDownloadsById[activeAsrDownloadId] : null;
  const activeAsrModel =
    fasterWhisperModels.find((model) => model.id === activeAsrDownloadId) ?? null;
  const activeAsrModelProgress =
    typeof activeAsrDownload?.progress === "number"
      ? activeAsrDownload.progress
      : typeof activeAsrModel?.progress === "number"
        ? activeAsrModel.progress
        : activeAsrDownloadId &&
            downloadingModelId === activeAsrDownloadId &&
            typeof modelDownloadProgress === "number"
          ? modelDownloadProgress
          : null;

  const hasActiveAddonInstall = Boolean(
    runtimeAddonsState.data?.addons?.some(
      (addon) => addon.taskStatus === "running" || addon.taskStatus === "cancelling",
    ),
  );
  const hasAddonRestartPending = Boolean(runtimeAddonsState.data?.restartRequired);

  const hasActiveRuntimeDownload =
    activeModelDownloadEntries.length > 0 ||
    Boolean(downloadingRagModelKey) ||
    hasActiveAddonInstall ||
    fasterWhisperModels.some(
      (model) => model.status === "running" || model.status === "cancelling",
    ) ||
    ragModels.some((model) => model.status === "running" || model.status === "cancelling");

  const renderBadge = (tabId) => {
    if (tabId === "setup") {
      if (setupHealth.missingRequiredCount > 0) {
        return (
          <span className="inline-flex min-w-5 items-center justify-center rounded-full border border-warning-border/70 bg-warning-subtle px-1.5 py-0.5 text-[10px] font-bold leading-none text-warning">
            {setupHealth.missingRequiredCount}
          </span>
        );
      }
      if (setupHealth.downloadingCount > 0) {
        return (
          <span
            className="h-2 w-2 animate-pulse rounded-full bg-accent"
            aria-label="必需模型下载中"
          />
        );
      }
      if (setupHealth.warningCount > 0) {
        return <span className="h-2 w-2 rounded-full bg-warning" aria-label="存在性能建议" />;
      }
      if (setupHealth.overallStatus === "ready") {
        return <span className="h-2 w-2 rounded-full bg-success" aria-label="全部必配项已就绪" />;
      }
      return null;
    }
    if (tabId === "runtime") {
      if (hasActiveRuntimeDownload) {
        return (
          <span className="h-2 w-2 animate-pulse rounded-full bg-accent" aria-label="模型或扩展下载中" />
        );
      }
      if (hasAddonRestartPending) {
        return <span className="h-2 w-2 rounded-full bg-warning" aria-label="运行环境待重启生效" />;
      }
      return null;
    }
    if (tabId === "system") {
      return ["available", "applying", "completed"].includes(applicationUpdate.status) ? (
        <span className="h-2 w-2 rounded-full bg-accent" aria-label="有新版本可用" />
      ) : null;
    }
    return null;
  };

  const meta = TAB_PAGE_META[activeTab] ?? TAB_PAGE_META.general;

  return (
    <motion.section
      variants={popScaleVariant}
      initial="initial"
      animate="animate"
      exit="exit"
      role="dialog"
      aria-modal="true"
      aria-labelledby="workspace-settings-panel-title"
      onKeyDownCapture={handlePanelKeyDownCapture}
      className="pointer-events-auto relative flex h-[80vh] w-full max-w-5xl overflow-hidden rounded-[2rem] border border-line bg-surface shadow-2xl"
    >
      {/* Sidebar */}
      <div className="relative z-20 flex w-[250px] shrink-0 flex-col border-r border-line/80 bg-muted/50 p-6">
        <div className="mb-6 mt-2 px-2">
          <p className="mb-1 text-[10px] font-bold uppercase tracking-widest text-accent">
            Preferences
          </p>
          <h2
            id="workspace-settings-panel-title"
            className="text-2xl font-bold tracking-tight text-strong"
          >
            控制中心
          </h2>
        </div>

        <div
          role="tablist"
          aria-label="控制中心分区"
          aria-orientation="vertical"
          onKeyDown={handleTabListKeyDown}
          className="flex flex-1 flex-col gap-0.5 overflow-y-auto"
        >
          {SETTINGS_GROUPS.map((group) => (
            <div key={group.id} role="presentation" className={group.title ? "mt-3 first:mt-0" : ""}>
              {group.title ? (
                <p
                  aria-hidden="true"
                  className="px-3 pb-1 pt-2 text-[10px] font-bold uppercase tracking-widest text-faint"
                >
                  {group.title}
                </p>
              ) : null}
              <div className="flex flex-col gap-1.5">
                {group.tabs.map((tab) => {
                  const Icon = TAB_ICONS[tab.icon] ?? Settings2;
                  const isActive = activeTab === tab.id;
                  return (
                    <button
                      key={tab.id}
                      id={`settings-tab-${tab.id}`}
                      data-settings-tab={tab.id}
                      type="button"
                      role="tab"
                      aria-selected={isActive}
                      aria-controls={`settings-tabpanel-${tab.id}`}
                      tabIndex={isActive ? 0 : -1}
                      onClick={() => navigateTo(tab.id)}
                      className={`flex items-center gap-3 rounded-xl border px-3 py-3 text-sm font-medium transition-all duration-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40 ${
                        isActive
                          ? "border-line/60 bg-surface text-accent shadow-sm"
                          : "border-transparent text-subtle hover:bg-soft hover:text-strong"
                      }`}
                    >
                      <Icon size={16} strokeWidth={isActive ? 2.5 : 2} aria-hidden="true" />
                      <span className="flex-1 text-left">{tab.label}</span>
                      {renderBadge(tab.id)}
                    </button>
                  );
                })}
              </div>
            </div>
          ))}
        </div>

        {/* Reset Settings */}
        <div className="mt-auto border-t border-line/80 pt-6">
          <button
            type="button"
            className="w-full rounded-lg px-3 py-2 text-left text-[13px] font-semibold text-subtle transition-colors hover:bg-danger-subtle hover:text-danger"
            onClick={() => setShowResetConfirm(true)}
          >
            恢复默认设置
          </button>
        </div>
      </div>

      {/* Main Content Area */}
      <div
        ref={contentScrollerRef}
        tabIndex={-1}
        className="relative flex flex-1 flex-col overflow-y-auto bg-surface scroll-smooth [scroll-padding-top:6.5rem] focus:outline-none"
      >
        {/* 统一紧凑吸顶头部：标题与关闭按钮同行，避免滚动遮挡子导航并释放首屏空间 */}
        <div className="sticky top-0 z-30 border-b border-line/60 bg-surface px-10 pb-4 pt-6">
          <div className="flex max-w-3xl items-start justify-between gap-4">
            <div className="min-w-0 flex-1">
              <PageHeading title={meta.title} subtitle={meta.subtitle} />
            </div>
            <button
              type="button"
              className="mt-0.5 inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-soft text-subtle shadow-sm transition-colors hover:bg-softer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40"
              onClick={onClose}
              aria-label="关闭面板"
              title="关闭（Esc）"
            >
              <X size={18} aria-hidden="true" />
            </button>
          </div>
        </div>

        <div
          role="tabpanel"
          id={`settings-tabpanel-${activeTab}`}
          aria-labelledby={`settings-tab-${activeTab}`}
          className="max-w-3xl px-10 pb-16 pt-6"
        >
          <motion.div
            key={activeTab}
            variants={blurVariant}
            initial="initial"
            animate="animate"
            className="flex flex-col gap-6"
          >
            {activeTab === "setup" ? (
              <SetupTab
                ui={ui}
                setupHealth={setupHealth}
                runtimeCapabilities={runtimeCapabilities}
                fasterWhisperAvailable={fasterWhisperAvailable}
                fastembedAvailable={fastembedAvailable}
                isCloudLiteRuntime={isCloudLiteRuntime}
                activeAsrModelProgress={activeAsrModelProgress}
                ragModels={ragModels}
                downloadingRagModelKey={downloadingRagModelKey}
                onChangeSetting={onChangeSetting}
                onChangeSettings={onChangeSettings}
                onTestProviderConnection={onTestProviderConnection}
                onTestAsrConnection={onTestAsrConnection}
                onTestRagEmbeddingConnection={onTestRagEmbeddingConnection}
                onSaveRagSettings={onSaveRagSettings}
                onDownloadFasterWhisperModel={onDownloadFasterWhisperModel}
                onDownloadRagModel={onDownloadRagModel}
                onCancelRagModelDownload={onCancelRagModelDownload}
                isDesktopRuntime={isDesktopRuntime}
                runtimeAddonsState={runtimeAddonsState}
                canManageRuntimeAddons={typeof onLoadRuntimeAddons === "function"}
                onRefreshRuntimeAddons={() => void loadRuntimeAddonsList({ refresh: true })}
                onInstallRuntimeAddon={handleInstallRuntimeAddon}
                onCancelRuntimeAddonInstall={handleCancelRuntimeAddonInstall}
                onUninstallRuntimeAddon={handleUninstallRuntimeAddon}
                onRestartRuntimeBackend={handleRestartRuntimeBackend}
                onNavigate={navigateTo}
                onCommitFields={commitFields}
              />
            ) : null}

            {activeTab === "general" ? (
              <GeneralTab
                ui={ui}
                onChangeSetting={onChangeSetting}
                gpuMotionEnabled={gpuMotionEnabled}
                onToggleGpuMotion={handleToggleGpuMotion}
                isDesktopRuntime={isDesktopRuntime}
                closeBehavior={closeBehavior}
                closeBehaviorSaving={closeBehaviorSaving}
                onChangeCloseBehavior={handleChangeCloseBehavior}
              />
            ) : null}

            {activeTab === "summary" ? (
              <SummaryTab ui={ui} onChangeSetting={onChangeSetting} />
            ) : null}

            {activeTab === "chat" ? (
              <ChatTab
                ui={ui}
                ragModels={ragModels}
                fastembedAvailable={fastembedAvailable}
                gpuEmbeddingAvailable={gpuEmbeddingAvailable}
                unavailableReason={unavailableReason}
                onChangeSetting={onChangeSetting}
                onNavigate={navigateTo}
              />
            ) : null}

            {activeTab === "providers" ? (
              <ProvidersTab
                section={providerSection}
                onSelectSection={setProviderSection}
                setupHealth={setupHealth}
                llmProps={{
                  ui,
                  isDirty,
                  onChangeSetting,
                  onSaveProviderSettings,
                  onSelectProviderModel,
                  onDiscoverProviderModels,
                  onSaveApiKey,
                  onRevealOpenaiApiKey,
                  onTestProviderConnection,
                  onOpenUsagePage,
                  onCommitFields: commitFields,
                }}
                asrProps={{
                  ui,
                  isDirty,
                  fasterWhisperAvailable,
                  unavailableReason,
                  fasterWhisperModels,
                  fasterWhisperModelsLoading,
                  modelDownloadsById,
                  downloadingModelId,
                  modelDownloadStatus,
                  modelDownloadProgress,
                  onChangeSetting,
                  onSaveAsrSettings,
                  onRevealAsrApiKey,
                  onTestAsrConnection,
                  onDownloadFasterWhisperModel,
                  onCancelFasterWhisperModelDownload,
                  onNavigate: navigateTo,
                  onCommitFields: commitFields,
                }}
                ragProps={{
                  ui,
                  isDirty,
                  fastembedAvailable,
                  ragModels,
                  downloadingRagModelKey,
                  onChangeSetting,
                  onChangeSettings,
                  onSaveRagSettings,
                  onRevealRagEmbeddingApiKey,
                  onRevealRagRerankApiKey,
                  onTestRagEmbeddingConnection,
                  onTestRagRerankConnection,
                  onDownloadRagModel,
                  onCancelRagModelDownload,
                  onNavigate: navigateTo,
                  onCommitFields: commitFields,
                }}
                ragAdvancedProps={{
                  ui,
                  ragModels,
                  runtimeCapabilities,
                  fastembedAvailable,
                  gpuEmbeddingAvailable,
                  unavailableReason,
                  onChangeSetting,
                  onNavigate: navigateTo,
                }}
              />
            ) : null}

            {activeTab === "runtime" ? (
              <RuntimeTab
                ui={ui}
                isDirty={isDirty}
                runtimeCapabilities={runtimeCapabilities}
                fasterWhisperAvailable={fasterWhisperAvailable}
                fastembedAvailable={fastembedAvailable}
                gpuEmbeddingAvailable={gpuEmbeddingAvailable}
                onnxruntimeAvailable={onnxruntimeAvailable}
                isCloudLiteRuntime={isCloudLiteRuntime}
                unavailableReason={unavailableReason}
                fasterWhisperModels={fasterWhisperModels}
                fasterWhisperModelsLoading={fasterWhisperModelsLoading}
                ragModels={ragModels}
                ragModelsLoading={ragModelsLoading}
                downloadingRagModelKey={downloadingRagModelKey}
                confirmDownloadModelId={confirmDownloadModelId}
                onRequestConfirmDownload={(id) =>
                  setConfirmDownloadModelId((current) => (current === id ? null : id))
                }
                onClearConfirmDownload={() => setConfirmDownloadModelId(null)}
                modelDownloadsById={modelDownloadsById}
                downloadingModelId={downloadingModelId}
                modelDownloadStatus={modelDownloadStatus}
                modelDownloadProgress={modelDownloadProgress}
                modelDownloadErrorModelId={modelDownloadErrorModelId}
                modelDownloadError={modelDownloadError}
                onChangeSetting={onChangeSetting}
                onChangeSettings={onChangeSettings}
                onSaveProviderSettings={onSaveProviderSettings}
                onDownloadFasterWhisperModel={onDownloadFasterWhisperModel}
                onCancelFasterWhisperModelDownload={onCancelFasterWhisperModelDownload}
                onDownloadRagModel={onDownloadRagModel}
                onCancelRagModelDownload={onCancelRagModelDownload}
                isDesktopRuntime={isDesktopRuntime}
                runtimeAddonsState={runtimeAddonsState}
                canManageRuntimeAddons={typeof onLoadRuntimeAddons === "function"}
                onRefreshRuntimeAddons={() => void loadRuntimeAddonsList({ refresh: true })}
                onInstallRuntimeAddon={handleInstallRuntimeAddon}
                onCancelRuntimeAddonInstall={handleCancelRuntimeAddonInstall}
                onUninstallRuntimeAddon={handleUninstallRuntimeAddon}
                onRestartRuntimeBackend={handleRestartRuntimeBackend}
                onNavigate={navigateTo}
                onCommitFields={commitFields}
              />
            ) : null}

            {activeTab === "system" ? (
              <SystemTab
                applicationUpdate={applicationUpdate}
                onCheckUpdate={checkApplicationUpdate}
                onRequestUpdateConfirm={() => setShowUpdateConfirm(true)}
                onSelectLegacyMigrationSource={onSelectLegacyMigrationSource}
                onInspectLegacyMigration={onInspectLegacyMigration}
                onCreateLegacyMigrationRun={onCreateLegacyMigrationRun}
                onStartLegacyMigrationRun={onStartLegacyMigrationRun}
                onLoadLegacyMigrationRun={onLoadLegacyMigrationRun}
                onLoadLatestLegacyMigrationRun={onLoadLatestLegacyMigrationRun}
                onCancelLegacyMigrationRun={onCancelLegacyMigrationRun}
              />
            ) : null}
          </motion.div>
        </div>
      </div>

      {/* Reset Confirmation Overlay */}
      <AnimatePresence>
        {showResetConfirm ? (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="absolute inset-0 z-[100] flex items-center justify-center bg-surface/90 p-6"
          >
            <motion.div
              ref={resetConfirmRef}
              role="dialog"
              aria-modal="true"
              aria-labelledby="settings-reset-confirm-title"
              tabIndex={-1}
              initial={{ scale: 0.95, y: 10 }}
              animate={{ scale: 1, y: 0 }}
              exit={{ scale: 0.95, y: 10 }}
              className="w-full max-w-[340px] rounded-[1.5rem] border border-line bg-surface p-7 text-center shadow-[0_20px_40px_rgba(0,0,0,0.15)]"
            >
              <h3 id="settings-reset-confirm-title" className="mb-2 text-xl font-bold text-strong">
                恢复默认设置？
              </h3>
              <p className="mb-6 text-[13px] leading-relaxed text-subtle">
                此操作将恢复工作区默认设置，并立即覆盖真实的{" "}
                <code className="rounded bg-soft px-1 py-0.5 text-body">settings.toml</code>。
                `.env` 中的模型供应商配置不会被改动。确定继续？
              </p>
              <div className="flex w-full justify-center gap-3">
                <button
                  type="button"
                  onClick={() => setShowResetConfirm(false)}
                  className="flex-1 rounded-xl bg-soft py-2.5 text-[13px] font-bold text-subtle transition-colors hover:bg-softer"
                >
                  取消
                </button>
                <button
                  type="button"
                  onClick={() => {
                    onResetSettings?.();
                    setShowResetConfirm(false);
                  }}
                  className="btn-danger flex-1 rounded-xl py-2.5 text-[13px] font-bold shadow-sm transition-colors disabled:cursor-not-allowed disabled:opacity-50"
                >
                  确认恢复
                </button>
              </div>
            </motion.div>
          </motion.div>
        ) : null}
      </AnimatePresence>

      {/* Update Confirmation Overlay */}
      <AnimatePresence>
        {showUpdateConfirm ? (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="absolute inset-0 z-[100] flex items-center justify-center bg-surface/90 p-6"
          >
            <motion.div
              ref={updateConfirmRef}
              role="dialog"
              aria-modal="true"
              aria-labelledby="settings-update-confirm-title"
              tabIndex={-1}
              initial={{ scale: 0.95, y: 10 }}
              animate={{ scale: 1, y: 0 }}
              exit={{ scale: 0.95, y: 10 }}
              className="w-full max-w-[360px] rounded-[1.5rem] border border-line bg-surface p-7 text-center shadow-[0_20px_40px_rgba(0,0,0,0.15)]"
            >
              <h3 id="settings-update-confirm-title" className="mb-2 text-xl font-bold text-strong">
                确认更新？
              </h3>
              <p className="mb-6 text-[13px] leading-relaxed text-subtle">
                请确保没有正在处理的任务再更新。系统会先准备更新文件，完成后开始短倒计时并自动重启。
              </p>
              <div className="flex w-full justify-center gap-3">
                <button
                  type="button"
                  onClick={() => setShowUpdateConfirm(false)}
                  className="flex-1 rounded-xl bg-soft py-2.5 text-[13px] font-bold text-subtle transition-colors hover:bg-softer"
                >
                  取消
                </button>
                <button
                  type="button"
                  onClick={() => void confirmApplicationUpdate()}
                  className="flex-1 rounded-xl bg-accent py-2.5 text-[13px] font-bold text-on-accent shadow-sm transition-colors hover:bg-accent/90"
                >
                  确认更新
                </button>
              </div>
            </motion.div>
          </motion.div>
        ) : null}
      </AnimatePresence>
    </motion.section>
  );
}
