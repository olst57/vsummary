import { useEffect, useRef, useState } from "react";
import { motion, AnimatePresence } from "framer-motion";
import { popScaleVariant, blurVariant } from "@alpha03123/vsummary-workspace-ui";
import { Settings2, SlidersHorizontal, Cpu, Key, FileText, X, LoaderCircle, Download, Check, RefreshCw, HeartPulse, AlertTriangle, CheckCircle2, ArrowRight } from "lucide-react";
import {
  WorkspaceProviderSelect,
  WorkspaceAdvancedSettings,
  WorkspaceSegmentedControl,
  WorkspaceMultiSelect,
  WorkspaceSelect,
  WorkspaceSettingRow,
  WorkspaceTextInput,
  WorkspaceToggleSwitch,
  readGpuMotionPreference,
  writeGpuMotionPreference,
  useFocusTrap,
} from "@alpha03123/vsummary-workspace-ui";
import { MODEL_DOWNLOAD_FAILED_MESSAGE } from "../model/modelDownloadMessages";
import { evaluateLocalSetupHealth, allowsEmptyLlmApiKey } from "../model/localSetupHealth";
import { desktopBridge } from "../../desktop/desktopBridge";
import { WorkspaceLegacyMigrationPanel } from "./WorkspaceLegacyMigrationPanel";

const CLOSE_BEHAVIOR_STORAGE_KEY = "video-include.desktop-close-behavior";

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

const OUTPUT_LANGUAGE_OPTIONS = [
  { id: "auto", label: "跟随视频" },
  { id: "zh", label: "简体中文" },
  { id: "en", label: "English" },
];

const CLOUD_EMBEDDING_PRESETS = [
  {
    id: "siliconflow",
    label: "硅基流动 (bge-m3)",
    endpoint: "https://api.siliconflow.cn/v1/embeddings",
    model: "BAAI/bge-m3",
    dimensions: null,
  },
  {
    id: "dashscope",
    label: "阿里云百炼 (v3)",
    endpoint: "https://dashscope.aliyuncs.com/compatible-mode/v1/embeddings",
    model: "text-embedding-v3",
    dimensions: null,
  },
  {
    id: "openai",
    label: "OpenAI (3-small)",
    endpoint: "https://api.openai.com/v1/embeddings",
    model: "text-embedding-3-small",
    dimensions: null,
  },
];

const CLOUD_RERANK_PRESETS = [
  {
    id: "siliconflow",
    label: "硅基流动 (bge-reranker-v2-m3)",
    endpoint: "https://api.siliconflow.cn/v1/rerank",
    model: "BAAI/bge-reranker-v2-m3",
  },
  {
    id: "jina",
    label: "Jina AI (v2-multilingual)",
    endpoint: "https://api.jina.ai/v1/rerank",
    model: "jina-reranker-v2-base-multilingual",
  },
];

export function WorkspaceSettingsPanel({
  ui,
  initialTab = "general",
  fasterWhisperModels,
  fasterWhisperModelsLoading,
  ragModels = [],
  ragModelsLoading = false,
  downloadingRagModelKey = null,
  downloadingModelId,
  modelDownloadsById = {},
  modelDownloadStatus = null,
  modelDownloadProgress,
  modelDownloadErrorModelId = null,
  modelDownloadError = null,
  onChangeSetting,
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
  const [gpuMotionEnabled, setGpuMotionEnabled] = useState(() => readGpuMotionPreference());
  const isDesktopRuntime = desktopBridge.isDesktop();
  const [closeBehavior, setCloseBehavior] = useState(() => readFallbackCloseBehavior());
  const [closeBehaviorSaving, setCloseBehaviorSaving] = useState(false);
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
  const [activeTab, setActiveTab] = useState(
    initialTab === "general" && setupHealth.missingRequiredCount > 0 ? "setup" : initialTab,
  );
  const [showResetConfirm, setShowResetConfirm] = useState(false);
  const [confirmDownloadModelId, setConfirmDownloadModelId] = useState(null);
  const [showApiKeyValue, setShowApiKeyValue] = useState(false);
  const [showAsrApiKeyValue, setShowAsrApiKeyValue] = useState(false);
  const [showRagEmbeddingKeyValue, setShowRagEmbeddingKeyValue] = useState(false);
  const [showRagRerankKeyValue, setShowRagRerankKeyValue] = useState(false);
  const [apiKeyRevealLoading, setApiKeyRevealLoading] = useState(false);
  const [asrApiKeyRevealLoading, setAsrApiKeyRevealLoading] = useState(false);
  const [ragEmbeddingKeyRevealLoading, setRagEmbeddingKeyRevealLoading] = useState(false);
  const [ragRerankKeyRevealLoading, setRagRerankKeyRevealLoading] = useState(false);
  const [providerTest, setProviderTest] = useState({ status: "idle", message: "" });
  const [asrTest, setAsrTest] = useState({ status: "idle", message: "" });
  const [ragEmbeddingTest, setRagEmbeddingTest] = useState({ status: "idle", message: "" });
  const [ragRerankTest, setRagRerankTest] = useState({ status: "idle", message: "" });
  const [ragEmbeddingSave, setRagEmbeddingSave] = useState({ status: "idle", message: "" });
  const [ragRerankSave, setRagRerankSave] = useState({ status: "idle", message: "" });
  const [detectedProviderModels, setDetectedProviderModels] = useState([]);
  const [providerModelDiscovery, setProviderModelDiscovery] = useState("idle");
  const [providerModelDiscoveryError, setProviderModelDiscoveryError] = useState("");
  const [applicationUpdate, setApplicationUpdate] = useState({ status: "checking", detail: "正在检查应用版本...", data: null });
  const [showUpdateConfirm, setShowUpdateConfirm] = useState(false);
  const [restartCountdown, setRestartCountdown] = useState(null);
  const contentScrollerRef = useRef(null);
  // Confirmation layers get their own focus trap and dialog semantics. Without
  // it, Tab walks out of the confirmation into the still-focusable background
  // (the panel's close X, tabs and quick-setup inputs) behind the dim layer.
  const resetConfirmRef = useRef(null);
  const updateConfirmRef = useRef(null);
  useFocusTrap(resetConfirmRef, showResetConfirm, { focusFirstField: false });
  useFocusTrap(updateConfirmRef, showUpdateConfirm, { focusFirstField: false });
  const isOllamaProvider = ui.llmProvider === "ollama";
  // Local runtimes and loopback OpenAI-compatible endpoints accept requests
  // without a key. Keep the field available for authenticated local proxies,
  // but do not block saving a complete local configuration without one.
  const keyOptional = allowsEmptyLlmApiKey(ui.llmProvider, ui.openaiBaseUrl);
  const canQuickSaveProvider = keyOptional
    ? Boolean(ui.openaiApiKey.trim() || ui.openaiModel.trim() || ui.openaiBaseUrl.trim())
    : Boolean(ui.openaiApiKey.trim() || ui.openaiModel.trim());
  const hasApiKey = ui.hasOpenaiApiKey;
  const draftApiKey = ui.openaiApiKey.trim();
  const apiKeyDisplayValue = draftApiKey
    ? (showApiKeyValue ? draftApiKey : ui.openaiApiKeyMasked || "待保存的新密钥")
    : ui.openaiApiKeyMasked;
  const apiKeyStatus = draftApiKey || ui.openaiApiKeyMasked;
  const currentAsrProvider = ["faster_whisper", "whisper_cpp", "aliyun_bailian"].includes(ui.asrProvider)
    ? ui.asrProvider
    : "faster_whisper";
  const asrCloudModel = ui.asrCloudModel || "paraformer-v2";
  const asrBaseUrl = ui.asrBaseUrl || "https://dashscope.aliyuncs.com";
  const draftAsrApiKey = (ui.asrApiKey || "").trim();
  const asrApiKeyMasked = ui.asrApiKeyMasked || "";
  const asrApiKeyStatus = draftAsrApiKey || asrApiKeyMasked;
  // The setup card must follow the model that is actually downloading. The
  // scalar `modelDownloadProgress` belongs to whichever download started last,
  // which may not be the ASR model this card reports on.
  const activeModelDownloadEntries = Object.entries(modelDownloadsById || {})
    .filter(([, download]) => download?.status === "running" || download?.status === "cancelling");
  const activeAsrDownloadId = (
    downloadingModelId && activeModelDownloadEntries.some(([id]) => id === downloadingModelId)
      ? downloadingModelId
      : activeModelDownloadEntries[0]?.[0] ?? null
  );
  const activeAsrDownload = activeAsrDownloadId ? modelDownloadsById[activeAsrDownloadId] : null;
  const activeAsrModel = fasterWhisperModels.find((model) => model.id === activeAsrDownloadId) ?? null;
  const activeAsrModelProgress = (
    typeof activeAsrDownload?.progress === "number"
      ? activeAsrDownload.progress
      : typeof activeAsrModel?.progress === "number"
        ? activeAsrModel.progress
        : activeAsrDownloadId && downloadingModelId === activeAsrDownloadId && typeof modelDownloadProgress === "number"
          ? modelDownloadProgress
          : null
  );
  const runtimeCapabilities = ui.runtimeCapabilities;
  const fasterWhisperAvailable = runtimeCapabilities?.fasterWhisperAvailable !== false;
  const gpuEmbeddingAvailable = runtimeCapabilities?.gpuEmbeddingAvailable !== false;
  const fastembedAvailable = runtimeCapabilities?.fastembedAvailable !== false;
  const onnxruntimeAvailable = runtimeCapabilities?.onnxruntimeAvailable !== false;
  const isCloudLiteRuntime = !fasterWhisperAvailable && !fastembedAvailable;
  const unavailableReason = runtimeCapabilities?.unavailableReason || "当前运行环境不支持 NVIDIA CUDA 加速。";
  const ragEmbeddingProvider = ui.ragEmbeddingProvider === "openai_compatible" ? "openai_compatible" : "fastembed";
  const ragRerankProvider = ui.ragRerankProvider === "api" ? "api" : "fastembed";
  const draftRagEmbeddingApiKey = (ui.ragEmbeddingApiKey || "").trim();
  const ragEmbeddingApiKeyMasked = ui.ragEmbeddingApiKeyMasked || "";
  const ragEmbeddingApiKeyStatus = draftRagEmbeddingApiKey || ragEmbeddingApiKeyMasked;
  const draftRagRerankApiKey = (ui.ragRerankApiKey || "").trim();
  const ragRerankApiKeyMasked = ui.ragRerankApiKeyMasked || "";
  const ragRerankApiKeyStatus = draftRagRerankApiKey || ragRerankApiKeyMasked;
  const rerankerModel = ragModels.find((model) => model.key === "reranker") ?? null;
  const isLocalRerank = ragRerankProvider === "fastembed";
  const rerankerNeedsDownload = isLocalRerank && (!fastembedAvailable || (rerankerModel != null && !rerankerModel.downloaded));
  const isRerankerDownloading = (
    rerankerModel?.status === "running" ||
    rerankerModel?.status === "cancelling" ||
    downloadingRagModelKey === "reranker"
  );
  const effectiveRerankEnabled = (isLocalRerank ? !rerankerNeedsDownload : true) && ui.ragRerankEnabled;

  const applyCloudEmbeddingPreset = (preset) => {
    onChangeSetting("ragEmbeddingProvider", "openai_compatible");
    onChangeSetting("ragEmbeddingEndpoint", preset.endpoint);
    onChangeSetting("ragEmbeddingModel", preset.model);
    onChangeSetting("ragEmbeddingDimensions", preset.dimensions);
    setRagEmbeddingTest({ status: "idle", message: "" });
    setRagEmbeddingSave({ status: "idle", message: "" });
  };

  const applyCloudRerankPreset = (preset) => {
    onChangeSetting("ragRerankProvider", "api");
    onChangeSetting("ragRerankEndpoint", preset.endpoint);
    onChangeSetting("ragRerankModel", preset.model);
    setRagRerankTest({ status: "idle", message: "" });
    setRagRerankSave({ status: "idle", message: "" });
  };

  const handleTestRagEmbedding = async () => {
    if (typeof onTestRagEmbeddingConnection !== "function") {
      return;
    }
    setRagEmbeddingTest({ status: "testing", message: "正在测试云端 Embedding 连接..." });
    const result = await onTestRagEmbeddingConnection();
    setRagEmbeddingTest({
      status: result?.ok ? "success" : "failed",
      message: result?.message ?? "云端 Embedding 测试失败",
    });
  };

  const handleSaveRagEmbedding = async () => {
    if (typeof onSaveRagSettings !== "function") {
      return;
    }
    setRagEmbeddingSave({ status: "saving", message: "正在保存向量配置..." });
    const result = await onSaveRagSettings({
      includeRagEmbeddingApiKey: true,
      includeRagRerankApiKey: false,
    });
    setRagEmbeddingSave({
      status: result?.ok ? "success" : "failed",
      message: result?.ok ? "云端向量配置已保存（索引将在下次检索时自动重建）" : (result?.message || "保存失败"),
    });
  };

  const handleTestRagRerank = async () => {
    if (typeof onTestRagRerankConnection !== "function") {
      return;
    }
    setRagRerankTest({ status: "testing", message: "正在测试云端 Rerank 连接..." });
    const result = await onTestRagRerankConnection();
    setRagRerankTest({
      status: result?.ok ? "success" : "failed",
      message: result?.message ?? "云端 Rerank 测试失败",
    });
  };

  const handleSaveRagRerank = async () => {
    if (typeof onSaveRagSettings !== "function") {
      return;
    }
    setRagRerankSave({ status: "saving", message: "正在保存重排序配置..." });
    const result = await onSaveRagSettings({
      includeRagEmbeddingApiKey: false,
      includeRagRerankApiKey: true,
    });
    setRagRerankSave({
      status: result?.ok ? "success" : "failed",
      message: result?.ok ? "云端重排序配置已保存" : (result?.message || "保存失败"),
    });
  };
  const visualInputOptions = [
    { id: "none", label: "关闭" },
    {
      id: "evidence",
      label: "标准",
      disabled: !ui.aiSummaryMultimodalEnabled,
      disabledReason: "需先开启 AI 概括多模态以生成画面证据。",
    },
    {
      id: "frames",
      label: "精细",
    },
  ];
  const providerModelOptions = [...new Set([...detectedProviderModels, ui.openaiModel].filter(Boolean))]
    .map((model) => ({ id: model, label: model }));
  const isProviderModelSelectActive = providerModelDiscovery === "ready";
  const saveProviderSettingsOnEnter = (event) => {
    if (event.key !== "Enter" || typeof onSaveProviderSettings !== "function") {
      return;
    }
    event.preventDefault();
    onSaveProviderSettings();
  };
  const handleProviderModelDiscovery = async () => {
    if (isProviderModelSelectActive) {
      setProviderModelDiscovery("idle");
      setDetectedProviderModels([]);
      setProviderModelDiscoveryError("");
      return;
    }
    if (typeof onDiscoverProviderModels !== "function") {
      return;
    }
    setProviderModelDiscovery("loading");
    setProviderModelDiscoveryError("");
    try {
      const models = await onDiscoverProviderModels();
      setDetectedProviderModels(models);
      setProviderModelDiscovery("ready");
    } catch (error) {
      setProviderModelDiscovery("idle");
      setProviderModelDiscoveryError(error instanceof Error ? error.message : "模型探测失败");
    }
  };
  const providerOptions = [
    { id: "openai", label: "openai", group: "官方", description: "OpenAI 官方 API；大多数中转站也兼容" },
    { id: "anthropic", label: "anthropic", group: "官方", description: "Anthropic Claude 官方 API" },
    { id: "gemini", label: "gemini", group: "官方", description: "Google Gemini 官方 API" },
    { id: "deepseek", label: "deepseek", group: "官方", description: "DeepSeek 官方 API" },
    { id: "xai", label: "xai", group: "官方", description: "xAI Grok 官方 API" },
    { id: "mistral", label: "mistral", group: "官方", description: "Mistral AI 官方 API" },
    { id: "volcengine", label: "volcengine (字节)", group: "官方", description: "火山引擎豆包官方通道" },
    { id: "azure", label: "azure", group: "平台", description: "Azure OpenAI，微软云托管通道" },
    { id: "vertex_ai", label: "vertex_ai", group: "平台", description: "Google Cloud Vertex AI，谷歌云托管通道" },
    { id: "bedrock", label: "bedrock", group: "平台", description: "AWS Bedrock，亚马逊云托管模型平台" },
    { id: "groq", label: "groq", group: "平台", description: "Groq 高速推理平台" },
    { id: "perplexity", label: "perplexity", group: "平台", description: "Perplexity AI 搜索增强平台，支持联网搜索" },
    { id: "openrouter", label: "openrouter", group: "平台", description: "OpenRouter 模型路由平台，支持数百个模型" },
    { id: "ollama", label: "ollama", group: "本地", description: "本地运行，Ollama 默认接口" },
    { id: "lm_studio", label: "lm_studio", group: "本地", description: "本地运行，LM Studio 内置服务器" },
  ];

  const checkApplicationUpdate = async () => {
    if (typeof onCheckApplicationUpdate !== "function") {
      return;
    }
    setApplicationUpdate((current) => ({ ...current, status: "checking", detail: "正在检查应用版本..." }));
    try {
      const data = await onCheckApplicationUpdate();
      setApplicationUpdate({ status: data.installationKind === "source" ? "source" : data.updateAvailable ? "available" : "current", detail: data.message, data });
    } catch (error) {
      setApplicationUpdate({ status: "failed", detail: error instanceof Error ? error.message : "检查更新失败", data: null });
    }
  };

  useEffect(() => {
    void checkApplicationUpdate();
  }, []);

  useEffect(() => {
    if (!Number.isInteger(restartCountdown) || restartCountdown <= 0) {
      return undefined;
    }
    const timer = window.setTimeout(() => setRestartCountdown((seconds) => seconds - 1), 1000);
    return () => window.clearTimeout(timer);
  }, [restartCountdown]);

  // Escape closes the control center — except while "恢复默认设置" / "确认更新"
  // are asking for an explicit choice, and except while the inline per-model
  // download confirmation is open (Escape dismisses that layer first).
  useEffect(() => {
    if (showResetConfirm || showUpdateConfirm) {
      return undefined;
    }
    const handleKeyDown = (event) => {
      if (event.key !== "Escape" || event.defaultPrevented) {
        return;
      }
      // Consume the layer. The WorkspacePage overlay also listens for Escape;
      // whichever runs first marks the event handled, so the panel closes once.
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

  // Every tab shares one scroll container. Reset it when the tab changes, or
  // the next tab opens at the previous tab's offset (in the setup tab that can
  // put "快速配置与健康检查" above the viewport, under the sticky close bar).
  // In-content shortcuts (详细设置, 前往填写...) unmount the control that had
  // focus, dropping it to <body>; move it back into the dialog.
  useEffect(() => {
    const scroller = contentScrollerRef.current;
    if (!scroller) {
      return;
    }
    scroller.scrollTo({ top: 0, behavior: "instant" });
    if (document.activeElement === document.body) {
      scroller.focus({ preventScroll: true });
    }
  }, [activeTab]);

  const confirmApplicationUpdate = async () => {
    if (typeof onScheduleApplicationUpdate !== "function") {
      return;
    }
    setShowUpdateConfirm(false);
    setApplicationUpdate((current) => ({ ...current, status: "applying", detail: "正在准备更新文件..." }));
    try {
      const result = await onScheduleApplicationUpdate();
      setRestartCountdown(result.restartAfterSeconds);
      setApplicationUpdate((current) => ({
        ...current,
        status: "completed",
        detail: `更新文件已准备，${result.restartAfterSeconds}s 后重启应用。`,
        data: { ...current.data, latestVersion: result.targetVersion },
      }));
    } catch (error) {
      setApplicationUpdate((current) => ({ ...current, status: "failed", detail: error instanceof Error ? error.message : "更新安排失败" }));
    }
  };

  const runProviderConnectionTest = async () => {
    if (typeof onTestProviderConnection !== "function") {
      return;
    }
    setProviderTest({ status: "testing", message: "正在测试模型连接..." });
    const result = await onTestProviderConnection();
    setProviderTest({
      status: result?.ok ? "success" : "failed",
      message: result?.message ?? "模型连接测试失败",
    });
  };

  // Confirm layers must swallow Escape before the outer overlay sees it: the
  // overlay's React onKeyDown (WorkspacePage) bubbles before this panel's
  // window listener, so without a capture-phase guard Escape closes the whole
  // Control Center instead of just dismissing the confirmation.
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

  const tabs = [
    {
      id: "setup",
      label: "快速配置",
      icon: HeartPulse,
      badgeCount: setupHealth.missingRequiredCount,
      warningDot: setupHealth.missingRequiredCount === 0 && setupHealth.warningCount > 0,
      readyDot: setupHealth.overallStatus === "ready",
    },
    { id: "general", label: "常规与显示", icon: Settings2 },
    { id: "ai", label: "AI 总结能力", icon: Cpu },
    { id: "rag", label: "对话管理", icon: FileText },
    { id: "keys", label: "模型供应商", icon: Key },
    { id: "network", label: "下载管理", icon: Download },
    { id: "update", label: "应用更新", icon: RefreshCw },
    { id: "misc", label: "杂项", icon: SlidersHorizontal },
  ];
  // APG vertical tabs: one tab in the Tab order, arrows move + activate,
  // Home/End jump to the ends. Everything else keeps the native button click.
  const handleTabListKeyDown = (event) => {
    const currentIndex = tabs.findIndex((tab) => tab.id === activeTab);
    if (currentIndex < 0) {
      return;
    }
    let nextIndex = null;
    if (event.key === "ArrowDown") {
      nextIndex = (currentIndex + 1) % tabs.length;
    } else if (event.key === "ArrowUp") {
      nextIndex = (currentIndex - 1 + tabs.length) % tabs.length;
    } else if (event.key === "Home") {
      nextIndex = 0;
    } else if (event.key === "End") {
      nextIndex = tabs.length - 1;
    }
    if (nextIndex == null) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    const nextTab = tabs[nextIndex];
    setActiveTab(nextTab.id);
    const nextButton = event.currentTarget.querySelector(`[data-settings-tab="${nextTab.id}"]`);
    nextButton?.focus?.();
  };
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
      className="bg-surface rounded-[2rem] shadow-2xl border border-line w-full max-w-5xl h-[80vh] flex overflow-hidden pointer-events-auto"
    >
      {/* Sidebar */}
      <div className="w-[250px] shrink-0 bg-muted/50 border-r border-line/80 p-6 flex flex-col relative z-20">
        <div className="mb-8 mt-2 px-2">
          <p className="text-[10px] font-bold text-accent tracking-widest uppercase mb-1">Preferences</p>
          <h2 id="workspace-settings-panel-title" className="text-2xl font-bold text-strong tracking-tight">控制中心</h2>
        </div>
        <div
          role="tablist"
          aria-label="控制中心分区"
          aria-orientation="vertical"
          onKeyDown={handleTabListKeyDown}
          className="flex flex-col gap-1.5 flex-1"
        >
          {tabs.map(tab => {
            const Icon = tab.icon;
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
                onClick={() => setActiveTab(tab.id)}
                className={`flex items-center gap-3 px-3 py-3 rounded-xl text-sm font-medium transition-all duration-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40 ${isActive
                  ? "bg-surface text-accent shadow-sm border border-line/60"
                  : "text-subtle hover:bg-soft hover:text-strong border border-transparent"
                  }`}
              >
                <Icon size={16} strokeWidth={isActive ? 2.5 : 2} aria-hidden="true" />
                <span className="flex-1 text-left">{tab.label}</span>
                {tab.badgeCount > 0 ? (
                  <span className="inline-flex min-w-5 items-center justify-center rounded-full border border-warning-border/70 bg-warning-subtle px-1.5 py-0.5 text-[10px] font-bold leading-none text-warning">
                    {tab.badgeCount}
                  </span>
                ) : tab.warningDot ? (
                  <span className="h-2 w-2 rounded-full bg-warning" aria-label="存在性能建议" />
                ) : tab.readyDot ? (
                  <span className="h-2 w-2 rounded-full bg-success" aria-label="全部必配项已就绪" />
                ) : null}
              </button>
            )
          })}
        </div>

        {/* Reset Settings */}
        <div className="mt-auto pt-6 border-t border-line/80">
          <button
            type="button"
            className="w-full text-left px-3 py-2 rounded-lg text-[13px] font-semibold text-subtle hover:text-danger hover:bg-danger-subtle transition-colors"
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
        className="flex-1 flex flex-col overflow-y-auto relative bg-surface scroll-smooth [scroll-padding-top:6rem] focus:outline-none"
      >
        <div className="sticky top-0 bg-surface/80 backdrop-blur-md z-30 p-6 flex justify-end">
          <button
            type="button"
            className="inline-flex items-center justify-center w-9 h-9 rounded-full bg-soft text-subtle hover:bg-softer transition-colors shadow-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40"
            onClick={onClose}
            aria-label="关闭面板"
            title="关闭（Esc）"
          >
            <X size={18} aria-hidden="true" />
          </button>
        </div>

        <div
          role="tabpanel"
          id={`settings-tabpanel-${activeTab}`}
          aria-labelledby={`settings-tab-${activeTab}`}
          className="px-10 pb-16 max-w-3xl"
        >
          <motion.div
            key={activeTab}
            variants={blurVariant}
            initial="initial"
            animate="animate"
            className="flex flex-col gap-8"
          >
            {activeTab === "setup" && (
              <>
                <div className="mb-1">
                  <h3 className="text-2xl font-bold text-strong">快速配置与健康检查</h3>
                  <p className="text-[13px] text-subtle mt-2">
                    自动汇总使用 VSummary 所需的全部必填项与速度建议，一站完成初始化。
                  </p>
                </div>

                {/* Overall Health Summary Card */}
                <div
                  className={`rounded-2xl border p-5 ${
                    setupHealth.missingRequiredCount > 0
                      ? "border-warning-border bg-warning-subtle/60"
                      : setupHealth.downloadingCount > 0
                        ? "border-accent/30 bg-accent/5"
                        : setupHealth.warningCount > 0
                          ? "border-warning-border/70 bg-warning-subtle/40"
                          : "border-success-border bg-success-subtle/60"
                  }`}
                >
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="flex items-center gap-3">
                      {setupHealth.missingRequiredCount > 0 ? (
                        <AlertTriangle size={20} className="shrink-0 text-warning" aria-hidden="true" />
                      ) : setupHealth.downloadingCount > 0 ? (
                        <LoaderCircle size={20} className="shrink-0 animate-spin motion-reduce:animate-none text-accent" aria-hidden="true" />
                      ) : (
                        <CheckCircle2 size={20} className="shrink-0 text-success" aria-hidden="true" />
                      )}
                      <div>
                        <p className="text-sm font-bold text-strong">
                          {setupHealth.missingRequiredCount > 0
                            ? `尚有 ${setupHealth.missingRequiredCount} 项必配项待完成`
                            : setupHealth.downloadingCount > 0
                              ? "必需模型正在下载中"
                              : setupHealth.warningCount > 0
                                ? "全部必配项已就绪（有 1 条性能建议）"
                                : "全部必配项已就绪，环境健康"}
                        </p>
                        <p className="mt-0.5 text-xs text-subtle">
                          必配项就绪进度：{setupHealth.readyRequiredCount} / {setupHealth.totalRequiredCount}
                        </p>
                      </div>
                    </div>
                    <span className="rounded-full border border-line/70 bg-surface px-3 py-1 text-xs font-bold text-strong">
                      {Math.round((setupHealth.readyRequiredCount / Math.max(1, setupHealth.totalRequiredCount)) * 100)}%
                    </span>
                  </div>
                  <div className="mt-3.5 h-2 w-full overflow-hidden rounded-full bg-surface/80">
                    <div
                      className={`h-full rounded-full transition-all duration-300 ${
                        setupHealth.missingRequiredCount > 0 ? "bg-warning" : "bg-success"
                      }`}
                      style={{
                        width: `${Math.round((setupHealth.readyRequiredCount / Math.max(1, setupHealth.totalRequiredCount)) * 100)}%`,
                      }}
                    />
                  </div>
                </div>

                {/* Runtime Mode Quick Presets */}
                <div className="flex flex-col gap-3">
                  <div className="flex items-center justify-between gap-2">
                    <h4 className="text-xs font-bold uppercase tracking-wider text-subtle">运行模式预设</h4>
                    <span className="text-[11px] text-subtle">
                      {isCloudLiteRuntime ? "当前包：云端轻量运行时" : "当前包：完整本地运行时"}
                    </span>
                  </div>
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                    <button
                      type="button"
                      onClick={() => {
                        onChangeSetting("asrProvider", "aliyun_bailian");
                        onChangeSetting("ragEmbeddingProvider", "openai_compatible");
                      }}
                      className={`rounded-2xl border p-3.5 text-left transition-colors ${
                        currentAsrProvider === "aliyun_bailian" && ragEmbeddingProvider === "openai_compatible"
                          ? "border-accent bg-accent/5"
                          : "border-line bg-surface hover:border-accent/50"
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-bold text-strong">云端极速模式</span>
                        <span className="rounded-full bg-accent/10 px-2 py-0.5 text-[10px] font-bold text-accent">
                          推荐
                        </span>
                      </div>
                      <p className="mt-1.5 text-[11px] leading-relaxed text-subtle">
                        阿里云百炼转写 + 云端 Embedding，免装本地推理组件，填 Key 即用。
                      </p>
                    </button>

                    <button
                      type="button"
                      disabled={!fastembedAvailable}
                      onClick={() => {
                        onChangeSetting("asrProvider", "aliyun_bailian");
                        onChangeSetting("ragEmbeddingProvider", "fastembed");
                        onChangeSetting("ragEmbeddingDevice", "cpu");
                      }}
                      className={`rounded-2xl border p-3.5 text-left transition-colors disabled:cursor-not-allowed disabled:opacity-60 ${
                        currentAsrProvider === "aliyun_bailian" && ragEmbeddingProvider === "fastembed"
                          ? "border-accent bg-accent/5"
                          : "border-line bg-surface hover:border-accent/50"
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-bold text-strong">混合模式（CPU 检索）</span>
                        {!fastembedAvailable ? (
                          <span className="rounded-full bg-soft px-2 py-0.5 text-[10px] font-semibold text-subtle">
                            未装本地引擎
                          </span>
                        ) : null}
                      </div>
                      <p className="mt-1.5 text-[11px] leading-relaxed text-subtle">
                        云端语音转写 + 本地 CPU 向量检索，检索免 API 费且无 GPU 冲突。
                      </p>
                    </button>

                    <button
                      type="button"
                      disabled={!fasterWhisperAvailable || !fastembedAvailable}
                      onClick={() => {
                        onChangeSetting("asrProvider", "faster_whisper");
                        onChangeSetting("ragEmbeddingProvider", "fastembed");
                      }}
                      className={`rounded-2xl border p-3.5 text-left transition-colors disabled:cursor-not-allowed disabled:opacity-60 ${
                        currentAsrProvider === "faster_whisper" && ragEmbeddingProvider === "fastembed"
                          ? "border-accent bg-accent/5"
                          : "border-line bg-surface hover:border-accent/50"
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-bold text-strong">全本地加速</span>
                        {!fasterWhisperAvailable || !fastembedAvailable ? (
                          <span className="rounded-full bg-soft px-2 py-0.5 text-[10px] font-semibold text-subtle">
                            需本地运行时
                          </span>
                        ) : null}
                      </div>
                      <p className="mt-1.5 text-[11px] leading-relaxed text-subtle">
                        本地 Faster-Whisper + 本地 FastEmbed，适合高配或 NVIDIA 显卡离线使用。
                      </p>
                    </button>
                  </div>
                </div>

                {/* Required Items */}
                <div className="flex flex-col gap-4">
                  <h4 className="text-xs font-bold uppercase tracking-wider text-subtle">必填配置项</h4>
                  {setupHealth.requiredItems.map((item) => {
                    const isReady = item.status === "ready";
                    const isDownloading = item.status === "downloading";
                    const isChecking = item.status === "checking";
                    const asrModelProgress =
                      item.id === "asr" && isDownloading && activeAsrModelProgress != null
                        ? Math.round(activeAsrModelProgress)
                        : null;
                    const ragEmbeddingModel =
                      item.id === "rag" ? (ragModels.find((m) => m.key === "embedding") ?? null) : null;
                    const ragEmbeddingProgress =
                      ragEmbeddingModel && typeof ragEmbeddingModel.progress === "number"
                        ? Math.round(ragEmbeddingModel.progress)
                        : null;

                    return (
                      <div
                        key={item.id}
                        className={`rounded-2xl border p-5 transition-colors ${
                          isReady
                            ? "border-line bg-surface"
                            : isDownloading
                              ? "border-accent/40 bg-accent/5"
                              : "border-warning-border/80 bg-surface"
                        }`}
                      >
                        <div className="flex flex-wrap items-start justify-between gap-3">
                          <div className="flex min-w-0 flex-1 items-start gap-3">
                            <div className="mt-0.5 shrink-0">
                              {isReady ? (
                                <CheckCircle2 size={18} className="text-success" aria-hidden="true" />
                              ) : isDownloading || isChecking ? (
                                <LoaderCircle size={18} className="animate-spin motion-reduce:animate-none text-accent" aria-hidden="true" />
                              ) : (
                                <AlertTriangle size={18} className="text-warning" aria-hidden="true" />
                              )}
                            </div>
                            <div className="min-w-0 flex-1">
                              <div className="flex flex-wrap items-center gap-2">
                                <span className="text-sm font-bold text-strong">{item.title}</span>
                                <span
                                  className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${
                                    isReady
                                      ? "bg-success-subtle text-success"
                                      : isDownloading
                                        ? "bg-accent/15 text-accent"
                                        : "bg-warning-subtle text-warning"
                                  }`}
                                >
                                  {isReady ? "已就绪" : isDownloading ? "下载中" : isChecking ? "检查中" : "必填未完成"}
                                </span>
                              </div>
                              <p className="mt-1 text-xs font-medium text-body">{item.summary}</p>
                              <p className="mt-1 text-xs text-subtle">{item.description}</p>
                            </div>
                          </div>

                          <button
                            type="button"
                            onClick={() => setActiveTab(item.tab)}
                            className="inline-flex shrink-0 items-center gap-1 rounded-xl border border-line bg-muted/60 px-3 py-1.5 text-xs font-semibold text-body transition-colors hover:border-accent/50 hover:text-accent"
                          >
                            <span>详细设置</span>
                            <ArrowRight size={13} aria-hidden="true" />
                          </button>
                        </div>

                        {/* Inline Quick Actions per Required Item */}
                        {item.id === "llm" && (
                          <div className="mt-4 border-t border-line/70 pt-4">
                            {!isReady ? (
                              <div className="flex flex-col gap-3">
                                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                                  <div>
                                    <label className="mb-1 block text-[11px] font-semibold text-subtle">API 根地址（中转/兼容接口）</label>
                                    <WorkspaceTextInput
                                      value={ui.openaiBaseUrl}
                                      onChange={(nextValue) => onChangeSetting("openaiBaseUrl", nextValue)}
                                      onBlur={onSaveProviderSettings}
                                      onKeyDown={saveProviderSettingsOnEnter}
                                      placeholder="https://api.openai.com/v1"
                                      className="w-full"
                                    />
                                  </div>
                                  <div>
                                    <label className="mb-1 block text-[11px] font-semibold text-subtle">模型名称</label>
                                    <WorkspaceTextInput
                                      value={ui.openaiModel}
                                      onChange={(nextValue) => onChangeSetting("openaiModel", nextValue)}
                                      onBlur={onSaveProviderSettings}
                                      onKeyDown={saveProviderSettingsOnEnter}
                                      placeholder="如 gpt-4o-mini / deepseek-chat"
                                      className="w-full"
                                    />
                                  </div>
                                </div>
                                {!isOllamaProvider && (
                                  <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
                                    <WorkspaceTextInput
                                      type="password"
                                      value={ui.openaiApiKey}
                                      onChange={(nextValue) => onChangeSetting("openaiApiKey", nextValue)}
                                      placeholder={
                                        hasApiKey
                                          ? "已保存 Key，输入新 Key 可覆盖"
                                          : keyOptional
                                            ? "可选（本地服务通常无需 API Key）"
                                            : "输入 API Key (sk-...)"
                                      }
                                      className="w-full min-w-0 flex-1"
                                    />
                                    <button
                                      type="button"
                                      onClick={async () => {
                                        // One request only: onSaveApiKey persists the whole
                                        // provider payload including the key. Firing both
                                        // saves raced two PUTs whose responses could land out
                                        // of order and revert hasOpenaiApiKey to false.
                                        if (ui.openaiApiKey.trim() && typeof onSaveApiKey === "function") {
                                          await onSaveApiKey();
                                          return;
                                        }
                                        if (typeof onSaveProviderSettings === "function") {
                                          await onSaveProviderSettings();
                                        }
                                      }}
                                      disabled={!canQuickSaveProvider}
                                      className="shrink-0 rounded-xl bg-inverse px-4 py-2 text-xs font-bold text-on-inverse transition-colors hover:bg-inverse/90 disabled:cursor-not-allowed disabled:opacity-50"
                                    >
                                      保存接口与 Key
                                    </button>
                                  </div>
                                )}
                              </div>
                            ) : null}

                            <div className="mt-3 flex flex-wrap items-center gap-2">
                              <button
                                type="button"
                                onClick={runProviderConnectionTest}
                                disabled={providerTest.status === "testing" || !isReady}
                                className="inline-flex items-center gap-1.5 rounded-xl bg-accent px-3.5 py-2 text-xs font-bold text-on-accent transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50"
                              >
                                {providerTest.status === "testing" ? (
                                  <LoaderCircle size={13} className="animate-spin motion-reduce:animate-none" aria-hidden="true" />
                                ) : null}
                                <span>{providerTest.status === "testing" ? "测试中..." : "测试模型连接"}</span>
                              </button>
                              {providerTest.message ? (
                                <span
                                  className={`text-xs font-semibold ${
                                    providerTest.status === "success"
                                      ? "text-success"
                                      : providerTest.status === "failed"
                                        ? "text-danger"
                                        : "text-subtle"
                                  }`}
                                >
                                  {providerTest.message}
                                </span>
                              ) : null}
                            </div>
                          </div>
                        )}

                        {item.id === "asr" && !isReady && (
                          <div className="mt-4 border-t border-line/70 pt-4">
                            {item.provider === "aliyun_bailian" ? (
                              <div className="flex flex-wrap items-center gap-2">
                                <button
                                  type="button"
                                  onClick={() => setActiveTab("ai")}
                                  className="inline-flex items-center gap-1.5 rounded-xl bg-accent px-3.5 py-2 text-xs font-bold text-on-accent transition-opacity hover:opacity-90"
                                >
                                  <span>前往填写阿里云百炼 API Key</span>
                                  <ArrowRight size={13} aria-hidden="true" />
                                </button>
                                {fasterWhisperAvailable ? (
                                  <button
                                    type="button"
                                    onClick={() => onChangeSetting("asrProvider", "faster_whisper")}
                                    className="rounded-xl border border-line px-3 py-2 text-xs font-semibold text-subtle hover:text-strong"
                                  >
                                    改用本地 Faster-Whisper
                                  </button>
                                ) : null}
                              </div>
                            ) : isDownloading ? (
                              <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-subtle">
                                <span>
                                  正在下载语音模型{asrModelProgress != null ? `（${asrModelProgress}%）` : "..."}
                                </span>
                                <button
                                  type="button"
                                  onClick={() => setActiveTab("ai")}
                                  className="font-semibold text-accent hover:underline"
                                >
                                  查看进度
                                </button>
                              </div>
                            ) : item.provider === "whisper_cpp" ? (
                              <div className="flex flex-wrap items-center gap-2">
                                {fasterWhisperAvailable ? (
                                  <button
                                    type="button"
                                    onClick={() => onChangeSetting("asrProvider", "faster_whisper")}
                                    className="inline-flex items-center gap-1.5 rounded-xl bg-accent px-3.5 py-2 text-xs font-bold text-on-accent transition-opacity hover:opacity-90"
                                  >
                                    <span>切换为 Faster-Whisper</span>
                                  </button>
                                ) : null}
                                <button
                                  type="button"
                                  onClick={() => {
                                    onChangeSetting("asrProvider", "aliyun_bailian");
                                    setActiveTab("ai");
                                  }}
                                  className="rounded-xl border border-line px-3 py-2 text-xs font-semibold text-body hover:border-accent/50 hover:text-accent"
                                >
                                  改用阿里云百炼
                                </button>
                              </div>
                            ) : item.recommendedModelId ? (
                              <div className="flex flex-wrap items-center gap-2">
                                <button
                                  type="button"
                                  onClick={() => onDownloadFasterWhisperModel?.(item.recommendedModelId)}
                                  className="inline-flex items-center gap-1.5 rounded-xl bg-accent px-3.5 py-2 text-xs font-bold text-on-accent transition-opacity hover:opacity-90"
                                >
                                  <Download size={13} aria-hidden="true" />
                                  <span>一键下载 Faster-Whisper（{item.recommendedModelLabel}）</span>
                                </button>
                                <button
                                  type="button"
                                  onClick={() => {
                                    onChangeSetting("asrProvider", "aliyun_bailian");
                                    setActiveTab("ai");
                                  }}
                                  className="rounded-xl border border-line px-3 py-2 text-xs font-semibold text-subtle hover:text-strong"
                                >
                                  改用阿里云百炼
                                </button>
                              </div>
                            ) : !fasterWhisperAvailable && item.provider === "faster_whisper" ? (
                              <div className="flex flex-wrap items-center gap-2">
                                <button
                                  type="button"
                                  onClick={() => onChangeSetting("asrProvider", "aliyun_bailian")}
                                  className="inline-flex items-center gap-1.5 rounded-xl bg-accent px-3.5 py-2 text-xs font-bold text-on-accent transition-opacity hover:opacity-90"
                                >
                                  <span>改用阿里云百炼（云端免下载）</span>
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setActiveTab("network")}
                                  className="rounded-xl border border-line px-3 py-2 text-xs font-semibold text-subtle hover:text-strong"
                                >
                                  查看本地运行环境
                                </button>
                              </div>
                            ) : null}
                          </div>
                        )}

                        {item.id === "rag" && !isReady && (
                          <div className="mt-4 border-t border-line/70 pt-4">
                            {ragEmbeddingProvider === "openai_compatible" ? (
                              <div className="flex flex-col gap-3">
                                <div className="flex flex-wrap items-center gap-1.5">
                                  <span className="text-[11px] font-semibold text-subtle">快捷填入：</span>
                                  {CLOUD_EMBEDDING_PRESETS.map((preset) => (
                                    <button
                                      key={preset.id}
                                      type="button"
                                      onClick={() => applyCloudEmbeddingPreset(preset)}
                                      className="rounded-lg border border-line bg-surface px-2.5 py-1 text-[11px] font-semibold text-body hover:border-accent/50 hover:text-accent"
                                    >
                                      {preset.label}
                                    </button>
                                  ))}
                                </div>
                                <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                                  <WorkspaceTextInput
                                    value={ui.ragEmbeddingEndpoint || ""}
                                    onChange={(nextValue) => onChangeSetting("ragEmbeddingEndpoint", nextValue)}
                                    placeholder="完整接口地址，如 https://api.siliconflow.cn/v1/embeddings"
                                    className="w-full sm:col-span-2"
                                  />
                                  <WorkspaceTextInput
                                    value={ui.ragEmbeddingModel || ""}
                                    onChange={(nextValue) => onChangeSetting("ragEmbeddingModel", nextValue)}
                                    placeholder="模型名称，如 BAAI/bge-m3"
                                    className="w-full"
                                  />
                                  <WorkspaceTextInput
                                    value={ui.ragEmbeddingDimensions ? String(ui.ragEmbeddingDimensions) : ""}
                                    onChange={(nextValue) =>
                                      onChangeSetting(
                                        "ragEmbeddingDimensions",
                                        nextValue.trim() ? (Number.parseInt(nextValue, 10) || "") : null,
                                      )
                                    }
                                    placeholder="向量维度（可选，留空用模型默认维度）"
                                    type="number"
                                    className="w-full"
                                  />
                                  <WorkspaceTextInput
                                    value={ui.ragEmbeddingApiKey || ""}
                                    onChange={(nextValue) => onChangeSetting("ragEmbeddingApiKey", nextValue)}
                                    placeholder={ragEmbeddingApiKeyMasked || "填写云端 Embedding API Key"}
                                    type="password"
                                    className="w-full sm:col-span-2"
                                  />
                                </div>
                                <div className="flex flex-wrap items-center gap-2">
                                  <button
                                    type="button"
                                    disabled={ragEmbeddingTest.status === "testing"}
                                    onClick={handleTestRagEmbedding}
                                    className="rounded-xl border border-line bg-surface px-3 py-2 text-xs font-semibold text-body hover:border-accent/50 hover:text-accent disabled:opacity-50"
                                  >
                                    {ragEmbeddingTest.status === "testing" ? "测试中..." : "测试 Embedding 连接"}
                                  </button>
                                  <button
                                    type="button"
                                    disabled={ragEmbeddingSave.status === "saving"}
                                    onClick={handleSaveRagEmbedding}
                                    className="rounded-xl bg-accent px-3.5 py-2 text-xs font-bold text-on-accent transition-opacity hover:opacity-90 disabled:opacity-50"
                                  >
                                    {ragEmbeddingSave.status === "saving" ? "保存中..." : "保存云端向量配置"}
                                  </button>
                                  {fastembedAvailable ? (
                                    <button
                                      type="button"
                                      onClick={() => onChangeSetting("ragEmbeddingProvider", "fastembed")}
                                      className="rounded-xl border border-line px-3 py-2 text-xs font-semibold text-subtle hover:text-strong"
                                    >
                                      改用本地 FastEmbed
                                    </button>
                                  ) : null}
                                </div>
                                {ragEmbeddingTest.message ? (
                                  <p className={`text-xs font-medium ${ragEmbeddingTest.status === "success" ? "text-success" : ragEmbeddingTest.status === "failed" ? "text-danger" : "text-subtle"}`}>
                                    {ragEmbeddingTest.message}
                                  </p>
                                ) : null}
                                {ragEmbeddingSave.message ? (
                                  <p className={`text-xs font-medium ${ragEmbeddingSave.status === "success" ? "text-success" : ragEmbeddingSave.status === "failed" ? "text-danger" : "text-subtle"}`}>
                                    {ragEmbeddingSave.message}
                                  </p>
                                ) : null}
                              </div>
                            ) : !fastembedAvailable ? (
                              <div className="flex flex-wrap items-center gap-2">
                                <button
                                  type="button"
                                  onClick={() => onChangeSetting("ragEmbeddingProvider", "openai_compatible")}
                                  className="inline-flex items-center gap-1.5 rounded-xl bg-accent px-3.5 py-2 text-xs font-bold text-on-accent transition-opacity hover:opacity-90"
                                >
                                  <span>切换为云端 Embedding API（推荐）</span>
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setActiveTab("network")}
                                  className="rounded-xl border border-line px-3 py-2 text-xs font-semibold text-subtle hover:text-strong"
                                >
                                  查看本地运行环境
                                </button>
                              </div>
                            ) : isDownloading ? (
                              <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-subtle">
                                <span>
                                  正在下载 bge-small-zh-v1.5{ragEmbeddingProgress != null ? `（${ragEmbeddingProgress}%）` : "..."}
                                </span>
                                {typeof onCancelRagModelDownload === "function" ? (
                                  <button
                                    type="button"
                                    onClick={() => onCancelRagModelDownload("embedding")}
                                    className="font-semibold text-danger hover:underline"
                                  >
                                    取消下载
                                  </button>
                                ) : null}
                              </div>
                            ) : (
                              <div className="flex flex-wrap items-center gap-2">
                                <button
                                  type="button"
                                  onClick={() => onDownloadRagModel?.("embedding")}
                                  disabled={typeof onDownloadRagModel !== "function"}
                                  className="inline-flex items-center gap-1.5 rounded-xl bg-accent px-3.5 py-2 text-xs font-bold text-on-accent transition-opacity hover:opacity-90 disabled:opacity-50"
                                >
                                  <Download size={13} aria-hidden="true" />
                                  <span>一键下载向量模型（bge-small-zh-v1.5）</span>
                                </button>
                                <button
                                  type="button"
                                  onClick={() => onChangeSetting("ragEmbeddingProvider", "openai_compatible")}
                                  className="rounded-xl border border-line px-3 py-2 text-xs font-semibold text-body hover:border-accent/50 hover:text-accent"
                                >
                                  改用云端 Embedding API
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setActiveTab("network")}
                                  className="rounded-xl border border-line px-3 py-2 text-xs font-semibold text-subtle hover:text-strong"
                                >
                                  下载慢？切 Hugging Face 镜像
                                </button>
                              </div>
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>

                {/* Health & Speed Advisories */}
                <div className="flex flex-col gap-3">
                  <h4 className="text-xs font-bold uppercase tracking-wider text-subtle">运行健康与速度建议</h4>
                  {setupHealth.advisories.map((advisory) => {
                    const isWarning = advisory.status === "warning";
                    return (
                      <div
                        key={advisory.id}
                        className={`rounded-2xl border p-4 ${
                          isWarning ? "border-warning-border/80 bg-warning-subtle/50" : "border-line bg-surface"
                        }`}
                      >
                        <div className="flex flex-wrap items-center justify-between gap-3">
                          <div className="flex items-start gap-3">
                            {isWarning ? (
                              <AlertTriangle size={17} className="mt-0.5 shrink-0 text-warning" aria-hidden="true" />
                            ) : (
                              <CheckCircle2 size={17} className="mt-0.5 shrink-0 text-success" aria-hidden="true" />
                            )}
                            <div>
                              <p className="text-sm font-bold text-strong">{advisory.title}</p>
                              <p className="mt-0.5 text-xs font-medium text-body">{advisory.summary}</p>
                              <p className="mt-1 text-xs text-subtle">{advisory.description}</p>
                            </div>
                          </div>
                          {isWarning && advisory.id === "reasoning_effort" ? (
                            <div className="flex shrink-0 items-center gap-2">
                              <button
                                type="button"
                                onClick={() => onChangeSetting("reasoningEffort", "low")}
                                className="rounded-xl bg-accent px-3 py-1.5 text-xs font-bold text-on-accent transition-opacity hover:opacity-90"
                              >
                                一键设为「低」
                              </button>
                              <button
                                type="button"
                                onClick={() => onChangeSetting("reasoningEffort", "none")}
                                className="rounded-xl border border-line bg-surface px-3 py-1.5 text-xs font-semibold text-body hover:border-accent/50"
                              >
                                设为「无」
                              </button>
                            </div>
                          ) : null}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </>
            )}

            {activeTab === "general" && (
              <>
                <div className="mb-2">
                  <h3 className="text-2xl font-bold text-strong">常规与显示</h3>
                  <p className="text-[13px] text-subtle mt-2">常规配置项</p>
                </div>

                {/* Theme Setting */}
                <WorkspaceSettingRow
                  title="深色模式"
                  description="选择浅色、深色，或跟随系统。"
                >
                  <WorkspaceSegmentedControl
                    value={ui.theme}
                    options={[
                      { id: "system", label: "跟随系统" },
                      { id: "light", label: "浅色" },
                      { id: "dark", label: "深色" },
                    ]}
                    onChange={(nextValue) => onChangeSetting("theme", nextValue)}
                  />
                </WorkspaceSettingRow>

                <WorkspaceSettingRow
                  title="显示关键收获"
                  description="在概况内容顶部优先展示 AI 归纳的核心要点。"
                >
                  <WorkspaceToggleSwitch
                    checked={ui.showTakeaways}
                    onChange={(value) => onChangeSetting("showTakeaways", value)}
                  />
                </WorkspaceSettingRow>

                <WorkspaceSettingRow
                  title="过渡动画 GPU 加速"
                  description="仅对侧栏收展等易掉帧过渡启用 GPU 合成；关闭后立即回退为无位移轻量模式。"
                >
                  <WorkspaceToggleSwitch
                    checked={gpuMotionEnabled}
                    onChange={(value) => {
                      const next = writeGpuMotionPreference(value);
                      setGpuMotionEnabled(next);
                    }}
                    ariaLabel="过渡动画 GPU 加速"
                  />
                </WorkspaceSettingRow>

              </>
            )}

            {activeTab === "ai" && (
              <>
                <div className="mb-2">
                  <h3 className="text-2xl font-bold text-strong">AI 总结能力</h3>
                  <p className="text-[13px] text-subtle mt-2">控制总结流程</p>
                </div>

                <WorkspaceSettingRow
                  title="输出语言"
                  description="AI 生成内容使用的语言。已生成的内容需重新生成后才会改变。"
                >
                  <WorkspaceSegmentedControl
                    value={ui.outputLanguage}
                    options={OUTPUT_LANGUAGE_OPTIONS}
                    onChange={(nextValue) => onChangeSetting("outputLanguage", nextValue)}
                  />
                </WorkspaceSettingRow>

                <WorkspaceSettingRow
                  title="自动生成"
                  description="AI 整理逐字稿完成后自动生成导图或知识卡片。"
                  contentClassName="2xl:w-[340px] 2xl:flex-none"
                >
                  <WorkspaceMultiSelect
                    values={ui.autoGenerateArtifacts}
                    options={[
                      { id: "mindmap", label: "思维导图" },
                      { id: "knowledge_cards", label: "知识卡片" },
                      { id: "courseware", label: "视频课件" },
                    ]}
                    onChange={(nextValues) => onChangeSetting("autoGenerateArtifacts", nextValues)}
                  />
                </WorkspaceSettingRow>

                <WorkspaceSettingRow
                  title="语音识别供应商"
                  description={
                    !fasterWhisperAvailable && currentAsrProvider === "faster_whisper"
                      ? `${unavailableReason} 推荐改用阿里云百炼云端转写。`
                      : currentAsrProvider === "aliyun_bailian"
                        ? "云端极速转写，无需依赖本地显卡或下载模型，开箱即用。"
                        : currentAsrProvider === "whisper_cpp"
                          ? "适用于 Mac (Metal)、AMD 显卡或纯 CPU 环境的本地引擎，跨平台兼容性好且资源占用低。"
                          : "基于 NVIDIA 显卡 (CUDA) 的高性能本地识别，数据完全保存在本机，速度与精度兼备（首次需下载模型）。"
                  }
                >
                  <WorkspaceSegmentedControl
                    value={currentAsrProvider}
                    options={[
                      {
                        id: "faster_whisper",
                        label: "本地 faster-whisper",
                        disabled: !fasterWhisperAvailable,
                        disabledReason: unavailableReason,
                      },
                      { id: "whisper_cpp", label: "本地 whisper.cpp" },
                      { id: "aliyun_bailian", label: "阿里云百炼" },
                    ]}
                    onChange={(nextValue) => onChangeSetting("asrProvider", nextValue)}
                  />
                </WorkspaceSettingRow>

                {currentAsrProvider !== "aliyun_bailian" && (
                  <>
                    {currentAsrProvider === "faster_whisper" && (
                      <WorkspaceSettingRow
                        title="转写模式"
                        description="平衡语音转写的解码速度与文本识别准确率。"
                      >
                        <WorkspaceSegmentedControl
                          value={ui.transcriptionMode}
                          options={[
                            { id: "fast", label: "极速" },
                            { id: "balanced", label: "平衡" },
                            { id: "accurate", label: "高精度(建议)" },
                          ]}
                          onChange={(nextValue) => onChangeSetting("transcriptionMode", nextValue)}
                        />
                      </WorkspaceSettingRow>
                    )}

                    <WorkspaceSettingRow
                      title="语音模型质量"
                      description="选择本地识别模型规格，模型越大识别精度越高。"
                    >
                      <div className="w-full flex flex-col gap-3">
                        {fasterWhisperModelsLoading && !fasterWhisperModels.length ? (
                          <div className="flex items-center gap-2 text-sm text-subtle">
                            <LoaderCircle size={16} className="animate-spin motion-reduce:animate-none" aria-hidden="true" />
                            正在读取模型状态...
                          </div>
                        ) : (
                          fasterWhisperModels.map((model) => {
                            const needsConfirm = confirmDownloadModelId === model.id;
                            const isCurrent = ui.asrModelQuality === model.id;
                            const modelDownload = modelDownloadsById?.[model.id] ?? null;
                            const isCancelling =
                              modelDownload?.status === "cancelling" ||
                              model.status === "cancelling" ||
                              (downloadingModelId === model.id && modelDownloadStatus === "cancelling");
                            const isDownloading =
                              modelDownload?.status === "running" ||
                              model.status === "running" ||
                              (downloadingModelId === model.id && modelDownloadStatus === "running");
                            const downloadFailed =
                              modelDownload?.status === "failed" ||
                              model.status === "failed" ||
                              (modelDownloadErrorModelId === model.id && Boolean(modelDownloadError));
                            // Only this model's own progress (or the scalar when it
                            // is the active download) — never another download's.
                            const downloadProgress =
                              typeof modelDownload?.progress === "number"
                                ? modelDownload.progress
                                : typeof model.progress === "number"
                                  ? model.progress
                                  : downloadingModelId === model.id && typeof modelDownloadProgress === "number"
                                    ? modelDownloadProgress
                                    : null;
                            const isReady = model.downloaded === true;
                            const statusText = model.downloaded
                              ? "已下载到本地"
                              : isCancelling
                                ? "正在取消下载..."
                                : downloadFailed
                                  ? "下载失败"
                                  : isCurrent
                                    ? "当前默认模型，需先下载"
                                    : "尚未下载";
                            return (
                              <div
                                key={model.id}
                                className={`rounded-2xl border p-4 transition-colors ${downloadFailed
                                  ? "border-danger-border bg-danger-subtle/70"
                                  : isCurrent
                                    ? "border-accent/30 bg-info-subtle dark:bg-info-subtle"
                                    : "border-line"
                                  }`}
                              >
                                <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
                                  <div className="min-w-0">
                                    <div className="flex items-center gap-2">
                                      <strong className="min-w-0 break-words text-sm font-bold text-strong">{model.label}</strong>
                                      {model.recommended ? (
                                        <span className="rounded-full bg-accent/10 px-2 py-0.5 text-[11px] font-bold text-accent">
                                          推荐
                                        </span>
                                      ) : null}
                                    </div>
                                    <p className="mt-1 text-xs text-subtle">
                                      {isDownloading
                                        ? `正在下载... ${typeof downloadProgress === "number" ? `${Math.round(downloadProgress)}%` : ""}`.trim()
                                        : isCancelling
                                          ? "正在取消下载..."
                                          : statusText}
                                    </p>
                                    {isDownloading || isCancelling ? (
                                      <div className="mt-3 w-full h-1.5 bg-softer/70 rounded-full overflow-hidden">
                                        <div
                                          className={`h-full transition-[width] duration-200 ease-out ${isCancelling ? "bg-warning" : "bg-accent"}`}
                                          style={{ width: `${typeof downloadProgress === "number" ? downloadProgress : 8}%` }}
                                        />
                                      </div>
                                    ) : null}
                                    {downloadFailed ? (
                                      <p className="mt-3 rounded-xl border border-danger-border bg-surface/70 px-3 py-2 text-xs font-semibold text-danger dark:bg-danger-subtle">
                                        {MODEL_DOWNLOAD_FAILED_MESSAGE}
                                      </p>
                                    ) : null}
                                  </div>
                                  {isCancelling ? (
                                    <button
                                      type="button"
                                      disabled
                                      className="rounded-xl border border-line bg-surface px-3 py-2 text-xs font-bold text-faint disabled:cursor-wait disabled:opacity-70"
                                    >
                                      取消中
                                    </button>
                                  ) : isDownloading ? (
                                    <button
                                      type="button"
                                      onClick={() => onCancelFasterWhisperModelDownload?.(model.id)}
                                      className="rounded-xl border border-danger-border bg-danger-subtle px-3 py-2 text-xs font-bold text-danger transition-colors hover:bg-danger/15"
                                    >
                                      取消下载
                                    </button>
                                  ) : isCurrent && isReady ? (
                                    <button
                                      type="button"
                                      disabled
                                      className="rounded-xl border border-line bg-surface px-3 py-2 text-xs font-bold text-subtle"
                                    >
                                      使用中
                                    </button>
                                  ) : isReady ? (
                                    <button
                                      type="button"
                                      onClick={() => {
                                        setConfirmDownloadModelId(null);
                                        onChangeSetting("asrModelQuality", model.id);
                                      }}
                                      className="rounded-xl bg-accent px-3 py-2 text-xs font-bold text-on-accent hover:bg-accent/90 transition-colors"
                                    >
                                      使用
                                    </button>
                                  ) : (
                                    <button
                                      type="button"
                                      onClick={() => {
                                        if (downloadFailed || needsConfirm) {
                                          setConfirmDownloadModelId(null);
                                          onDownloadFasterWhisperModel(model.id);
                                          return;
                                        }
                                        setConfirmDownloadModelId(model.id);
                                      }}
                                      className={`inline-flex items-center gap-2 rounded-xl px-3 py-2 text-xs font-bold transition-colors ${needsConfirm
                                        ? "border border-warning-border text-warning hover:bg-warning/15"
                                        : "bg-inverse text-on-inverse hover:bg-inverse/90"
                                        }`}
                                    >
                                      <Download size={14} aria-hidden="true" />
                                      {downloadFailed ? "重试下载" : needsConfirm ? "确认下载?" : (isCurrent ? "下载并使用" : "下载")}
                                    </button>
                                  )}
                                </div>
                              </div>
                            );
                          })
                        )}
                      </div>
                    </WorkspaceSettingRow>
                  </>
                )}

                {currentAsrProvider === "aliyun_bailian" && (
                  <WorkspaceSettingRow
                    title="阿里云百炼 ASR"
                    description="云端转写配置。API Key 只保存到本机 .env，不写入 settings.toml。"
                    contentClassName="2xl:flex-1"
                  >
                    <div className="w-full rounded-2xl border border-line bg-surface p-4">
                      <div className="grid gap-4">
                        <label className="grid gap-1.5">
                          <span className="text-xs font-bold text-subtle">模型</span>
                          <WorkspaceSelect
                            value={asrCloudModel}
                            options={[
                              { id: "paraformer-v2", label: "paraformer-v2" },
                            ]}
                            onChange={(nextValue) => onChangeSetting("asrCloudModel", nextValue)}
                            className="w-full"
                          />
                        </label>
                        <label className="grid gap-1.5">
                          <span className="text-xs font-bold text-subtle">API 地址</span>
                          <WorkspaceTextInput
                            value={asrBaseUrl}
                            onChange={(nextValue) => onChangeSetting("asrBaseUrl", nextValue)}
                            onBlur={() => onSaveAsrSettings?.({ includeAsrApiKey: false })}
                            onKeyDown={(event) => {
                              if (event.key === "Enter") {
                                event.preventDefault();
                                onSaveAsrSettings?.({ includeAsrApiKey: false });
                              }
                            }}
                            placeholder="https://dashscope.aliyuncs.com"
                            className="w-full"
                          />
                        </label>
                        <label className="grid gap-1.5">
                          <span className="text-xs font-bold text-subtle">API Key</span>
                          <div className="flex flex-col gap-2 sm:flex-row">
                            <WorkspaceTextInput
                              value={ui.asrApiKey}
                              onChange={(nextValue) => onChangeSetting("asrApiKey", nextValue)}
                              onKeyDown={(event) => {
                                if (event.key === "Enter") {
                                  event.preventDefault();
                                  // Explicit key save: this is the only action
                                  // allowed to write the ASR secret.
                                  onSaveAsrSettings?.({ includeAsrApiKey: true });
                                }
                              }}
                              placeholder={
                                ui.hasAsrApiKey
                                  ? `已保存：${ui.asrApiKeyMasked || "已配置"}，输入新 Key 可覆盖`
                                  : "填写 DASHSCOPE_API_KEY"
                              }
                              className="w-full"
                              type={showAsrApiKeyValue ? "text" : "password"}
                            />
                            <button
                              type="button"
                              disabled={asrApiKeyRevealLoading || !asrApiKeyStatus}
                              onClick={async () => {
                                if (!showAsrApiKeyValue && !draftAsrApiKey && ui.hasAsrApiKey) {
                                  setAsrApiKeyRevealLoading(true);
                                  const revealed = await onRevealAsrApiKey?.();
                                  setAsrApiKeyRevealLoading(false);
                                  if (!revealed) {
                                    return;
                                  }
                                }
                                setShowAsrApiKeyValue((value) => !value);
                              }}
                              className="rounded-xl border border-line px-3 py-2 text-xs font-bold text-body transition-colors hover:bg-muted disabled:cursor-not-allowed disabled:opacity-50"
                            >
                              {asrApiKeyRevealLoading ? "读取中" : showAsrApiKeyValue ? "隐藏" : "显示"}
                            </button>
                            <button
                              type="button"
                              onClick={() => onSaveAsrSettings?.({ includeAsrApiKey: true })}
                              className="rounded-xl bg-accent px-3 py-2 text-xs font-bold text-on-accent transition-colors hover:bg-accent/90"
                            >
                              保存
                            </button>
                          </div>
                        </label>
                        <div>
                          <button
                            type="button"
                            disabled={asrTest.status === "testing"}
                            onClick={async () => {
                              if (typeof onTestAsrConnection !== "function") {
                                return;
                              }
                              setAsrTest({ status: "testing", message: "正在测试 ASR 连接..." });
                              const result = await onTestAsrConnection();
                              setAsrTest({
                                status: result?.ok ? "success" : "failed",
                                message: result?.message ?? "ASR 连接测试失败",
                              });
                            }}
                            className="w-full rounded-xl bg-inverse px-4 py-2.5 text-xs font-bold text-on-inverse transition-colors hover:bg-inverse/90 disabled:cursor-not-allowed disabled:opacity-50"
                          >
                            {asrTest.status === "testing" ? "测试中..." : "测试 ASR 连接"}
                          </button>
                          {asrTest.message ? (
                            <div
                              className={`mt-3 flex items-start gap-2 rounded-xl border px-3 py-2 text-xs font-semibold ${asrTest.status === "success"
                                ? "border-success-border bg-success-subtle text-success"
                                : asrTest.status === "failed"
                                  ? "border-danger-border bg-danger-subtle text-danger"
                                  : "border-line bg-muted text-subtle"
                                }`}
                            >
                              <span className="min-w-0 flex-1">{asrTest.message}</span>
                              <button
                                type="button"
                                onClick={() => setAsrTest({ status: "idle", message: "" })}
                                className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full opacity-70 transition-colors hover:bg-surface/70 hover:opacity-100"
                                title="关闭测试结果"
                                aria-label="关闭测试结果"
                              >
                                <X size={12} aria-hidden="true" />
                              </button>
                            </div>
                          ) : null}
                        </div>
                      </div>
                    </div>
                  </WorkspaceSettingRow>
                )}

                <WorkspaceSettingRow
                  title="逐字稿配图"
                  description="在逐字稿里给每章配一张画面"
                >
                  <WorkspaceSegmentedControl
                    value={ui.chapterVisualMode}
                    options={[
                      { id: "off", label: "不生成" },
                      { id: "screenshots", label: "生成截图" },
                    ]}
                    onChange={(nextValue) => onChangeSetting("chapterVisualMode", nextValue)}
                  />
                </WorkspaceSettingRow>

                <WorkspaceSettingRow
                  title="AI 概括配图"
                  description="在 AI 概括正文中自动插入视频画面"
                >
                  <WorkspaceSegmentedControl
                    value={ui.noteVisualMode}
                    options={[
                      { id: "off", label: "关闭" },
                      { id: "screenshots", label: "自动配图" },
                    ]}
                    onChange={(nextValue) => onChangeSetting("noteVisualMode", nextValue)}
                  />
                </WorkspaceSettingRow>

                <WorkspaceSettingRow
                  title="AI 概括多模态"
                  description="开启后增强概括质量，需要多模态模型"
                >
                  <WorkspaceToggleSwitch
                    checked={ui.aiSummaryMultimodalEnabled}
                    onChange={(value) => onChangeSetting("aiSummaryMultimodalEnabled", value)}
                  />
                </WorkspaceSettingRow>

                <WorkspaceAdvancedSettings>
                  {ui.aiSummaryMultimodalEnabled && (
                    <WorkspaceSettingRow
                      title="AI 概括多模态质量"
                      description="默认10,调大这个数字会增大TOKEN消耗"
                    >
                      <WorkspaceTextInput
                        value={String(ui.maxVisualInputImages)}
                        onChange={(nextValue) => onChangeSetting("maxVisualInputImages", Number.parseInt(nextValue, 10) || 1)}
                        placeholder="6"
                        className="w-full sm:w-[180px]"
                        type="number"
                      />
                    </WorkspaceSettingRow>
                  )}
                  <WorkspaceSettingRow
                    title="AI 概括配图上限"
                    description="AI 概括最多自动插入多少张画面,默认10；你在笔记里手动插入的图片不受此限制。"
                  >
                    <WorkspaceTextInput
                      value={String(ui.noteMaxImages)}
                      onChange={(nextValue) => onChangeSetting("noteMaxImages", Number.parseInt(nextValue, 10) || 1)}
                      className="w-full sm:w-[180px]"
                      type="number"
                    />
                  </WorkspaceSettingRow>
                  <WorkspaceSettingRow
                    title="思维导图多模态输入"
                    description={"打开会略微提高多模态质量，'标准'依赖'ai概括多模态'但不消耗TOKEN，'精细'需要多模态模型且会消耗更多TOKEN" }
                  >
                    <WorkspaceSegmentedControl
                      value={ui.mindmapVisualInput}
                      options={visualInputOptions}
                      onChange={(nextValue) => onChangeSetting("mindmapVisualInput", nextValue)}
                    />
                  </WorkspaceSettingRow>
                  <WorkspaceSettingRow
                    title="知识卡片多模态输入"
                    description={ "打开会略微提高多模态质量，'标准'依赖'ai概括多模态'但不消耗TOKEN，'精细'需要多模态模型且会消耗更多TOKEN"}
                  >
                    <WorkspaceSegmentedControl
                      value={ui.cardsVisualInput}
                      options={visualInputOptions}
                      onChange={(nextValue) => onChangeSetting("cardsVisualInput", nextValue)}
                    />
                  </WorkspaceSettingRow>
                  <WorkspaceSettingRow
                    title="视频并行处理数"
                    description="控制全局最多同时处理多少个视频。"
                  >
                    <WorkspaceTextInput
                      value={String(ui.videoGenerationConcurrency)}
                      onChange={(nextValue) => onChangeSetting("videoGenerationConcurrency", Number.parseInt(nextValue, 10) || 1)}
                      placeholder="1"
                      className="w-full sm:w-[180px]"
                      type="number"
                    />
                  </WorkspaceSettingRow>
                </WorkspaceAdvancedSettings>

              </>
            )}

            {activeTab === "rag" && (
              <>
                <div className="mb-2">
                  <h3 className="text-2xl font-bold text-strong">对话管理</h3>
                  <p className="text-[13px] text-subtle mt-2">控制对话流程以及功能</p>
                </div>

                <WorkspaceSettingRow
                  title="回复长度"
                  description="控制回答详略"
                >
                  <WorkspaceSegmentedControl
                    value={ui.answerDetailLevel}
                    options={[
                      { id: "short", label: "短" },
                      { id: "medium", label: "中" },
                      { id: "long", label: "长" },
                    ]}
                    onChange={(nextValue) => onChangeSetting("answerDetailLevel", nextValue)}
                  />
                </WorkspaceSettingRow>

                <WorkspaceSettingRow
                  title="上下文大小"
                  description="控制模型单次可用的上下文预算。"
                >
                  <WorkspaceTextInput
                    value={String(ui.windowTokens)}
                    onChange={(nextValue) => onChangeSetting("windowTokens", Number.parseInt(nextValue, 10) || 1)}
                    placeholder="1000000"
                    className="w-full sm:w-[180px]"
                    type="number"
                  />
                </WorkspaceSettingRow>

                <WorkspaceSettingRow
                  title="对话偏好"
                  description="只影响 AI 对话的回答方式。"
                  contentClassName="2xl:flex-1"
                >
                  <textarea
                    value={ui.talkCustomPrompt}
                    onChange={(event) => onChangeSetting("talkCustomPrompt", event.target.value)}
                    placeholder="如：回答时先给结论，再用表格对比关键概念。"
                    rows={5}
                    className="block w-full min-w-0 resize-y rounded-xl border border-line bg-surface px-4 py-2.5 text-sm leading-6 text-strong outline-none focus:border-accent"
                  />
                </WorkspaceSettingRow>

                <div className="border-t border-line/70 pt-6">
                  <h4 className="text-base font-bold text-strong">知识检索（RAG）向量与重排序</h4>
                  <p className="mt-1 text-xs text-subtle">
                    支持本地 FastEmbed 与云端 OpenAI 兼容 API。云端轻量版推荐直接使用云端 Embedding / Rerank，免装本地推理组件。
                  </p>
                </div>

                <WorkspaceSettingRow
                  title="向量化引擎（Embedding）"
                  description="用于构建视频知识库索引与跨视频语义检索。"
                >
                  <WorkspaceSegmentedControl
                    value={ragEmbeddingProvider}
                    options={[
                      { id: "openai_compatible", label: "云端 API" },
                      {
                        id: "fastembed",
                        label: "本地 FastEmbed",
                        disabled: !fastembedAvailable && ragEmbeddingProvider !== "fastembed",
                        disabledReason: "当前为云端轻量版，未内置本地 FastEmbed 运行时。",
                      },
                    ]}
                    onChange={(nextValue) => {
                      onChangeSetting("ragEmbeddingProvider", nextValue);
                      setRagEmbeddingTest({ status: "idle", message: "" });
                      setRagEmbeddingSave({ status: "idle", message: "" });
                    }}
                  />
                </WorkspaceSettingRow>

                {ragEmbeddingProvider === "openai_compatible" ? (
                  <div className="rounded-2xl border border-line bg-soft/30 p-5 flex flex-col gap-4">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-xs font-semibold text-subtle">常用云端预设：</span>
                      {CLOUD_EMBEDDING_PRESETS.map((preset) => (
                        <button
                          key={preset.id}
                          type="button"
                          onClick={() => applyCloudEmbeddingPreset(preset)}
                          className="rounded-lg border border-line bg-surface px-2.5 py-1 text-xs font-semibold text-body hover:border-accent/50 hover:text-accent"
                        >
                          {preset.label}
                        </button>
                      ))}
                    </div>

                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                      <div className="sm:col-span-2">
                        <label className="mb-1 block text-xs font-semibold text-strong">Embedding 完整接口地址</label>
                        <WorkspaceTextInput
                          value={ui.ragEmbeddingEndpoint || ""}
                          onChange={(nextValue) => onChangeSetting("ragEmbeddingEndpoint", nextValue)}
                          placeholder="https://api.siliconflow.cn/v1/embeddings"
                          className="w-full"
                        />
                      </div>
                      <div>
                        <label className="mb-1 block text-xs font-semibold text-strong">模型名称</label>
                        <WorkspaceTextInput
                          value={ui.ragEmbeddingModel || ""}
                          onChange={(nextValue) => onChangeSetting("ragEmbeddingModel", nextValue)}
                          placeholder="BAAI/bge-m3"
                          className="w-full"
                        />
                      </div>
                      <div>
                        <label className="mb-1 block text-xs font-semibold text-strong">向量维度（可选）</label>
                        <WorkspaceTextInput
                          value={ui.ragEmbeddingDimensions ? String(ui.ragEmbeddingDimensions) : ""}
                          onChange={(nextValue) =>
                            onChangeSetting(
                              "ragEmbeddingDimensions",
                              nextValue.trim() ? (Number.parseInt(nextValue, 10) || "") : null,
                            )
                          }
                          placeholder="留空使用模型默认维度"
                          type="number"
                          className="w-full"
                        />
                      </div>
                      <div className="sm:col-span-2">
                        <label className="mb-1 block text-xs font-semibold text-strong">Embedding API Key（仅存 .env）</label>
                        <div className="flex flex-col gap-2 sm:flex-row">
                          <WorkspaceTextInput
                            value={ui.ragEmbeddingApiKey || ""}
                            onChange={(nextValue) => onChangeSetting("ragEmbeddingApiKey", nextValue)}
                            placeholder={ragEmbeddingApiKeyMasked ? `已保存：${ragEmbeddingApiKeyMasked}` : "填写 EMBEDDING_API_KEY"}
                            type={showRagEmbeddingKeyValue ? "text" : "password"}
                            className="w-full flex-1"
                          />
                          {ragEmbeddingApiKeyStatus ? (
                            <button
                              type="button"
                              disabled={ragEmbeddingKeyRevealLoading}
                              onClick={async () => {
                                if (showRagEmbeddingKeyValue) {
                                  setShowRagEmbeddingKeyValue(false);
                                  return;
                                }
                                if (!draftRagEmbeddingApiKey && typeof onRevealRagEmbeddingApiKey === "function") {
                                  setRagEmbeddingKeyRevealLoading(true);
                                  try {
                                    await onRevealRagEmbeddingApiKey();
                                  } finally {
                                    setRagEmbeddingKeyRevealLoading(false);
                                  }
                                }
                                setShowRagEmbeddingKeyValue(true);
                              }}
                              className="rounded-xl border border-line bg-surface px-3 py-2 text-xs font-semibold text-subtle hover:text-strong"
                            >
                              {ragEmbeddingKeyRevealLoading ? "读取中..." : showRagEmbeddingKeyValue ? "隐藏" : "显示"}
                            </button>
                          ) : null}
                        </div>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        disabled={ragEmbeddingTest.status === "testing"}
                        onClick={handleTestRagEmbedding}
                        className="rounded-xl border border-line bg-surface px-3.5 py-2 text-xs font-semibold text-body hover:border-accent/50 hover:text-accent disabled:opacity-50"
                      >
                        {ragEmbeddingTest.status === "testing" ? "测试中..." : "测试 Embedding 连接"}
                      </button>
                      <button
                        type="button"
                        disabled={ragEmbeddingSave.status === "saving"}
                        onClick={handleSaveRagEmbedding}
                        className="rounded-xl bg-accent px-4 py-2 text-xs font-bold text-on-accent transition-opacity hover:opacity-90 disabled:opacity-50"
                      >
                        {ragEmbeddingSave.status === "saving" ? "保存中..." : "保存向量配置"}
                      </button>
                      <span className="text-[11px] text-subtle">
                        切换模型或维度后，已有系列知识库索引会自动失效并重建。
                      </span>
                    </div>

                    {ragEmbeddingTest.message ? (
                      <div className={`rounded-xl border px-3 py-2 text-xs font-semibold ${
                        ragEmbeddingTest.status === "success"
                          ? "border-success-border bg-success-subtle text-success"
                          : ragEmbeddingTest.status === "failed"
                            ? "border-danger-border bg-danger-subtle text-danger"
                            : "border-line bg-muted text-subtle"
                      }`}>
                        {ragEmbeddingTest.message}
                      </div>
                    ) : null}
                    {ragEmbeddingSave.message ? (
                      <div className={`rounded-xl border px-3 py-2 text-xs font-semibold ${
                        ragEmbeddingSave.status === "success"
                          ? "border-success-border bg-success-subtle text-success"
                          : ragEmbeddingSave.status === "failed"
                            ? "border-danger-border bg-danger-subtle text-danger"
                            : "border-line bg-muted text-subtle"
                      }`}>
                        {ragEmbeddingSave.message}
                      </div>
                    ) : null}
                  </div>
                ) : !fastembedAvailable ? (
                  <div className="rounded-2xl border border-warning-border bg-warning-subtle/50 p-4 text-xs text-body flex flex-wrap items-center justify-between gap-3">
                    <span>当前为云端轻量版运行环境，未内置本地 FastEmbed 引擎。推荐切换到「云端 API」立即启用知识库检索。</span>
                    <button
                      type="button"
                      onClick={() => onChangeSetting("ragEmbeddingProvider", "openai_compatible")}
                      className="rounded-xl bg-accent px-3 py-1.5 text-xs font-bold text-on-accent"
                    >
                      切换为云端 API
                    </button>
                  </div>
                ) : null}

                <WorkspaceSettingRow
                  title="开启 RAG 重排序模型"
                  description={
                    ragRerankProvider === "api"
                      ? "开启后使用云端 Rerank API 对候选段落二次精排，显著提升跨视频问答精准度。"
                      : rerankerNeedsDownload
                        ? (!fastembedAvailable ? "当前未安装本地 FastEmbed 运行时，可切换为「云端 API」重排序。" : "重排序模型尚未下载，下载前不能开启 reranking。")
                        : "开启后将对检索到的资料进行二次精细筛选，提高回答准确度（响应时间略增）。"
                  }
                >
                  <div className="flex flex-col items-end gap-2">
                    <div className="flex items-center gap-3">
                      <WorkspaceSegmentedControl
                        value={ragRerankProvider}
                        options={[
                          { id: "api", label: "云端 API" },
                          {
                            id: "fastembed",
                            label: "本地 BGE",
                            disabled: !fastembedAvailable && ragRerankProvider !== "fastembed",
                            disabledReason: "当前为云端轻量版，未内置本地 FastEmbed 运行时。",
                          },
                        ]}
                        onChange={(nextValue) => {
                          onChangeSetting("ragRerankProvider", nextValue);
                          setRagRerankTest({ status: "idle", message: "" });
                          setRagRerankSave({ status: "idle", message: "" });
                        }}
                      />
                      <WorkspaceToggleSwitch
                        checked={effectiveRerankEnabled}
                        disabled={rerankerNeedsDownload}
                        onChange={(value) => onChangeSetting("ragRerankEnabled", value)}
                      />
                    </div>
                    {ragRerankProvider === "fastembed" && rerankerNeedsDownload && fastembedAvailable ? (
                      <button type="button" onClick={() => onDownloadRagModel("reranker")} disabled={isRerankerDownloading} className="inline-flex items-center gap-2 rounded-xl bg-inverse px-3 py-2 text-xs font-bold text-on-inverse transition-colors hover:bg-inverse/90 disabled:cursor-not-allowed disabled:opacity-50">
                        <Download size={14} aria-hidden="true" /> 下载重排序模型
                      </button>
                    ) : null}
                  </div>
                </WorkspaceSettingRow>

                {ragRerankProvider === "api" ? (
                  <div className="rounded-2xl border border-line bg-soft/30 p-5 flex flex-col gap-4">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-xs font-semibold text-subtle">常用 Rerank 预设：</span>
                      {CLOUD_RERANK_PRESETS.map((preset) => (
                        <button
                          key={preset.id}
                          type="button"
                          onClick={() => applyCloudRerankPreset(preset)}
                          className="rounded-lg border border-line bg-surface px-2.5 py-1 text-xs font-semibold text-body hover:border-accent/50 hover:text-accent"
                        >
                          {preset.label}
                        </button>
                      ))}
                    </div>

                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                      <div className="sm:col-span-2">
                        <label className="mb-1 block text-xs font-semibold text-strong">Rerank 完整接口地址</label>
                        <WorkspaceTextInput
                          value={ui.ragRerankEndpoint || ""}
                          onChange={(nextValue) => onChangeSetting("ragRerankEndpoint", nextValue)}
                          placeholder="https://api.siliconflow.cn/v1/rerank"
                          className="w-full"
                        />
                      </div>
                      <div className="sm:col-span-2">
                        <label className="mb-1 block text-xs font-semibold text-strong">重排序模型名称</label>
                        <WorkspaceTextInput
                          value={ui.ragRerankModel || ""}
                          onChange={(nextValue) => onChangeSetting("ragRerankModel", nextValue)}
                          placeholder="BAAI/bge-reranker-v2-m3"
                          className="w-full"
                        />
                      </div>
                      <div className="sm:col-span-2">
                        <label className="mb-1 block text-xs font-semibold text-strong">Rerank API Key（仅存 .env）</label>
                        <div className="flex flex-col gap-2 sm:flex-row">
                          <WorkspaceTextInput
                            value={ui.ragRerankApiKey || ""}
                            onChange={(nextValue) => onChangeSetting("ragRerankApiKey", nextValue)}
                            placeholder={ragRerankApiKeyMasked ? `已保存：${ragRerankApiKeyMasked}` : "填写 RERANK_API_KEY"}
                            type={showRagRerankKeyValue ? "text" : "password"}
                            className="w-full flex-1"
                          />
                          {ragRerankApiKeyStatus ? (
                            <button
                              type="button"
                              disabled={ragRerankKeyRevealLoading}
                              onClick={async () => {
                                if (showRagRerankKeyValue) {
                                  setShowRagRerankKeyValue(false);
                                  return;
                                }
                                if (!draftRagRerankApiKey && typeof onRevealRagRerankApiKey === "function") {
                                  setRagRerankKeyRevealLoading(true);
                                  try {
                                    await onRevealRagRerankApiKey();
                                  } finally {
                                    setRagRerankKeyRevealLoading(false);
                                  }
                                }
                                setShowRagRerankKeyValue(true);
                              }}
                              className="rounded-xl border border-line bg-surface px-3 py-2 text-xs font-semibold text-subtle hover:text-strong"
                            >
                              {ragRerankKeyRevealLoading ? "读取中..." : showRagRerankKeyValue ? "隐藏" : "显示"}
                            </button>
                          ) : null}
                        </div>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        disabled={ragRerankTest.status === "testing"}
                        onClick={handleTestRagRerank}
                        className="rounded-xl border border-line bg-surface px-3.5 py-2 text-xs font-semibold text-body hover:border-accent/50 hover:text-accent disabled:opacity-50"
                      >
                        {ragRerankTest.status === "testing" ? "测试中..." : "测试 Rerank 连接"}
                      </button>
                      <button
                        type="button"
                        disabled={ragRerankSave.status === "saving"}
                        onClick={handleSaveRagRerank}
                        className="rounded-xl bg-accent px-4 py-2 text-xs font-bold text-on-accent transition-opacity hover:opacity-90 disabled:opacity-50"
                      >
                        {ragRerankSave.status === "saving" ? "保存中..." : "保存重排序配置"}
                      </button>
                    </div>

                    {ragRerankTest.message ? (
                      <div className={`rounded-xl border px-3 py-2 text-xs font-semibold ${
                        ragRerankTest.status === "success"
                          ? "border-success-border bg-success-subtle text-success"
                          : ragRerankTest.status === "failed"
                            ? "border-danger-border bg-danger-subtle text-danger"
                            : "border-line bg-muted text-subtle"
                      }`}>
                        {ragRerankTest.message}
                      </div>
                    ) : null}
                    {ragRerankSave.message ? (
                      <div className={`rounded-xl border px-3 py-2 text-xs font-semibold ${
                        ragRerankSave.status === "success"
                          ? "border-success-border bg-success-subtle text-success"
                          : ragRerankSave.status === "failed"
                            ? "border-danger-border bg-danger-subtle text-danger"
                            : "border-line bg-muted text-subtle"
                      }`}>
                        {ragRerankSave.message}
                      </div>
                    ) : null}
                  </div>
                ) : null}

                <WorkspaceAdvancedSettings>
                  {ragEmbeddingProvider === "fastembed" ? (
                    <WorkspaceSettingRow
                      title="检索硬件引擎"
                      description="选择本地 FastEmbed 向量检索的硬件计算引擎（CPU / GPU / 自动）。"
                    >
                      <WorkspaceSegmentedControl
                        value={ui.ragEmbeddingDevice}
                        options={[
                          { id: "cpu", label: "CPU" },
                          { id: "gpu", label: "GPU", disabled: !gpuEmbeddingAvailable, disabledReason: unavailableReason },
                          { id: "auto", label: "自动" },
                        ]}
                        onChange={(nextValue) => onChangeSetting("ragEmbeddingDevice", nextValue)}
                      />
                    </WorkspaceSettingRow>
                  ) : null}

                  <WorkspaceSettingRow
                    title="RAG 证据数量"
                    description={effectiveRerankEnabled ? `参考资料的引用数量。将从初步检索到的 ${ui.ragMaxHits * 4} 条候选段落中，精选最相关的 ${ui.ragMaxHits} 条作为回答依据。` : `参考资料的引用数量。当前直接从检索结果中选取 ${ui.ragMaxHits} 条作为回答依据。`}
                  >
                    <WorkspaceTextInput value={String(ui.ragMaxHits)} onChange={(nextValue) => onChangeSetting("ragMaxHits", Number.parseInt(nextValue, 10) || 1)} placeholder="5" className="w-full sm:w-[180px]" type="number" />
                  </WorkspaceSettingRow>
                </WorkspaceAdvancedSettings>
              </>
            )}

            {activeTab === "keys" && (
              <>
                <div className="mb-2">
                  <h3 className="text-2xl font-bold text-strong">模型供应商</h3>
                </div>

                <WorkspaceSettingRow
                  title="模型协议"
                  description="选择模型服务商对接协议（第三方中转接口通常选择 openai）。"
                >
                  <WorkspaceProviderSelect
                    value={ui.llmProvider}
                    options={providerOptions}
                    onChange={(nextValue) => onChangeSetting("llmProvider", nextValue)}
                    className="w-full sm:w-[280px]"
                  />
                </WorkspaceSettingRow>

                <WorkspaceSettingRow
                  title="API 根地址"
                  description="自定义服务商的 API 基础 URL（留空则默认使用官方地址）。"
                >
                  <div className="w-full sm:w-[340px]">
                    <WorkspaceTextInput
                      value={ui.openaiBaseUrl}
                      onChange={(nextValue) => onChangeSetting("openaiBaseUrl", nextValue)}
                      onBlur={onSaveProviderSettings}
                      onKeyDown={saveProviderSettingsOnEnter}
                      placeholder="默认指向官方地址"
                      className="w-full"
                    />
                  </div>
                </WorkspaceSettingRow>

                <WorkspaceSettingRow
                  title="模型名称"
                  description="可探测当前可用模型并选择，或手动填写模型ID。"
                >
                  <div className="flex w-full flex-col gap-2 sm:w-[340px] sm:flex-row sm:items-center">
                    {isProviderModelSelectActive ? (
                      <WorkspaceProviderSelect
                        value={ui.openaiModel}
                        options={providerModelOptions}
                        onChange={(nextValue) => {
                          if (typeof onSelectProviderModel === "function") {
                            onSelectProviderModel(nextValue);
                            return;
                          }
                          onChangeSetting("openaiModel", nextValue);
                        }}
                        className="w-full min-w-0 flex-1"
                        hideGroupLabels
                        ariaLabel="模型名称"
                      />
                    ) : (
                      <WorkspaceTextInput
                        value={ui.openaiModel}
                        onChange={(nextValue) => onChangeSetting("openaiModel", nextValue)}
                        onBlur={onSaveProviderSettings}
                        onKeyDown={saveProviderSettingsOnEnter}
                        placeholder="gpt-5.4"
                        className="w-full min-w-0 flex-1"
                      />
                    )}
                    <button
                      type="button"
                      onClick={handleProviderModelDiscovery}
                      disabled={providerModelDiscovery === "loading" || typeof onDiscoverProviderModels !== "function"}
                      aria-label={isProviderModelSelectActive ? "改为手动填写模型" : "探测模型"}
                      title={isProviderModelSelectActive ? "改为手动填写模型" : "探测模型"}
                      className="inline-flex h-10 shrink-0 items-center justify-center gap-2 rounded-xl border border-line px-3 text-xs font-bold text-body transition-colors hover:bg-muted disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      {providerModelDiscovery === "loading" ? (
                        <LoaderCircle size={15} className="animate-spin motion-reduce:animate-none" aria-hidden="true" />
                      ) : isProviderModelSelectActive ? (
                        <Check size={16} aria-hidden="true" />
                      ) : (
                        "探测模型"
                      )}
                    </button>
                  </div>
                  {providerModelDiscoveryError ? (
                    <p className="mt-2 text-xs font-semibold text-danger">{providerModelDiscoveryError}</p>
                  ) : null}
                </WorkspaceSettingRow>

                <WorkspaceSettingRow
                  title="思考强度"
                  description="控制模型的思考深度（设为「高」会显著拉长 AI 概括与导图生成耗时，日常建议「无」或「低」）。"
                >
                  <WorkspaceSegmentedControl
                    value={ui.reasoningEffort}
                    options={[
                      { id: "none", label: "无" },
                      { id: "low", label: "低" },
                      { id: "medium", label: "中" },
                      { id: "high", label: "高" },
                    ]}
                    onChange={(nextValue) => onChangeSetting("reasoningEffort", nextValue)}
                  />
                </WorkspaceSettingRow>

                {!isOllamaProvider ? (
                  <WorkspaceSettingRow
                    title="API Key"
                    description={
                      keyOptional
                        ? "本地/兼容服务通常无需 API Key；若你的本地代理要求鉴权仍可填写。"
                        : "访问大语言模型服务所需的授权 API 密钥。"
                    }
                    contentClassName="2xl:w-full 2xl:flex-1 2xl:shrink"
                  >
                    <div className="w-full min-w-0 max-w-full rounded-2xl border border-line bg-surface px-4 py-3">
                      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                        <div className="min-w-0">
                          <p className={`text-sm font-semibold ${hasApiKey ? "text-success" : "text-subtle"}`}>
                            {hasApiKey ? "已配置" : keyOptional ? "可选" : "未配置"}
                          </p>
                          {apiKeyStatus ? (
                            <p className="mt-1 max-w-full break-all text-xs text-subtle [overflow-wrap:anywhere]">
                              当前状态：{apiKeyDisplayValue}
                            </p>
                          ) : null}
                        </div>
                        <button
                          type="button"
                          onClick={async () => {
                            if (showApiKeyValue) {
                              setShowApiKeyValue(false);
                              return;
                            }
                            if (!draftApiKey && typeof onRevealOpenaiApiKey === "function") {
                              setApiKeyRevealLoading(true);
                              const revealedKey = await onRevealOpenaiApiKey();
                              setApiKeyRevealLoading(false);
                              if (!revealedKey) {
                                return;
                              }
                            }
                            setShowApiKeyValue(true);
                          }}
                          disabled={!apiKeyStatus || apiKeyRevealLoading}
                          className="w-full rounded-xl border border-line px-3 py-2 text-xs font-bold text-subtle transition-colors hover:bg-muted disabled:cursor-not-allowed disabled:opacity-50 sm:w-auto"
                        >
                          {apiKeyRevealLoading ? "读取中..." : showApiKeyValue ? "隐藏" : "显示"}
                        </button>
                      </div>
                      {showApiKeyValue ? (
                        <textarea
                          value={ui.openaiApiKey}
                          onChange={(event) => onChangeSetting("openaiApiKey", event.target.value)}
                          placeholder={
                            hasApiKey
                              ? "输入新 Key 以覆盖现有配置"
                              : keyOptional
                                ? "可选（本地服务通常无需 API Key）"
                                : "sk-..."
                          }
                          rows={3}
                          className="mt-3 block w-full min-w-0 max-w-full resize-none overflow-y-auto break-all rounded-xl border border-line bg-surface px-4 py-2.5 font-mono text-sm leading-6 text-strong outline-none [overflow-wrap:anywhere] focus:border-accent"
                        />
                      ) : (
                        <WorkspaceTextInput
                          type="password"
                          value={ui.openaiApiKey}
                          onChange={(nextValue) => onChangeSetting("openaiApiKey", nextValue)}
                          placeholder={
                            hasApiKey
                              ? "输入新 Key 以覆盖现有配置"
                              : keyOptional
                                ? "可选（本地服务通常无需 API Key）"
                                : "sk-..."
                          }
                          className="mt-3 w-full min-w-0 dark:bg-sunken"
                        />
                      )}
                      <div className="mt-3 flex justify-end">
                        <button
                          type="button"
                          onClick={onSaveApiKey}
                          disabled={!ui.openaiApiKey.trim()}
                          className="w-full rounded-xl bg-inverse px-4 py-2 text-xs font-bold text-on-inverse transition-colors hover:bg-inverse/90 disabled:cursor-not-allowed disabled:opacity-50 sm:w-auto"
                        >
                          保存 Key
                        </button>
                      </div>
                    </div>
                  </WorkspaceSettingRow>
                ) : null}

                <WorkspaceSettingRow
                  title="连接测试"
                  description="发起一次模型请求"
                >
                  <div className="w-full sm:w-[340px]">
                    <button
                      type="button"
                      onClick={async () => {
                        if (typeof onTestProviderConnection !== "function") {
                          return;
                        }
                        setProviderTest({ status: "testing", message: "正在测试模型连接..." });
                        const result = await onTestProviderConnection();
                        setProviderTest({
                          status: result?.ok ? "success" : "failed",
                          message: result?.message ?? "模型连接测试失败",
                        });
                      }}
                      disabled={providerTest.status === "testing"}
                      className="w-full rounded-xl bg-accent px-4 py-2.5 text-xs font-bold text-on-accent transition-colors hover:bg-accent/90 disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      {providerTest.status === "testing" ? "测试中..." : "测试"}
                    </button>
                    {providerTest.message ? (
                      <div
                        className={`mt-3 flex items-start gap-2 rounded-xl border px-3 py-2 text-xs font-semibold ${providerTest.status === "success"
                          ? "border-success-border bg-success-subtle text-success"
                          : providerTest.status === "failed"
                            ? "border-danger-border bg-danger-subtle text-danger"
                            : "border-line bg-muted text-subtle"
                          }`}
                      >
                        <span className="min-w-0 flex-1">{providerTest.message}</span>
                        <button
                          type="button"
                          onClick={() => setProviderTest({ status: "idle", message: "" })}
                          className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full opacity-70 transition-colors hover:bg-surface/70 hover:opacity-100"
                          title="关闭测试结果"
                          aria-label="关闭测试结果"
                        >
                          <X size={12} aria-hidden="true" />
                        </button>
                      </div>
                    ) : null}
                  </div>
                </WorkspaceSettingRow>

                <WorkspaceSettingRow
                  title="联网搜索"
                  description="开启后，Agent 仅在本地内容缺失或你明确要求联网时才会使用联网搜索。需要当前模型或供应商支持联网搜索。"
                >
                  <WorkspaceToggleSwitch
                    checked={ui.webSearchEnabled}
                    onChange={(value) => onChangeSetting("webSearchEnabled", value)}
                  />
                </WorkspaceSettingRow>

                <WorkspaceSettingRow
                  title="API 用量统计"
                  description="查看真实 token 用量、供应商与模型分布。"
                >
                  <button
                    type="button"
                    onClick={onOpenUsagePage}
                    className="px-4 py-2.5 rounded-xl text-sm font-bold bg-accent text-on-accent shadow-sm hover:bg-accent-hover transition-colors"
                  >
                    打开用量统计
                  </button>
                </WorkspaceSettingRow>
              </>
            )}

            {activeTab === "network" && (
              <>
                <div className="mb-2">
                  <h3 className="text-2xl font-bold text-strong">下载管理</h3>
                  <p className="text-[13px] text-subtle mt-2">
                    管理本地运行环境状态、下载镜像与离线模型资产
                  </p>
                </div>

                {/* Local Runtime Capabilities Overview */}
                <div className="rounded-2xl border border-line bg-soft/30 p-5 flex flex-col gap-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <h4 className="text-sm font-bold text-strong">本地推理运行环境</h4>
                      <p className="mt-0.5 text-xs text-subtle">
                        {isCloudLiteRuntime
                          ? "当前为云端轻量运行环境，全部核心功能均可通过云端 API 运行；本地 CPU / GPU 运行时扩展安装器将在后续版本提供。"
                          : "当前已检测到本地推理运行环境，可按需下载离线模型。"}
                      </p>
                    </div>
                    <span className="rounded-full border border-line bg-surface px-2.5 py-1 text-[11px] font-semibold text-subtle">
                      {(runtimeCapabilities?.platform || "unknown").toUpperCase()} · {(runtimeCapabilities?.accelerator || "cpu").toUpperCase()}
                    </span>
                  </div>
                  <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
                    <div className="rounded-xl border border-line bg-surface p-3">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-bold text-strong">本地检索 (FastEmbed)</span>
                        <span className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${fastembedAvailable ? "bg-success-subtle text-success" : "bg-soft text-subtle"}`}>
                          {fastembedAvailable ? "已就绪" : "未安装"}
                        </span>
                      </div>
                      <p className="mt-1 text-[11px] text-subtle">
                        {fastembedAvailable ? "支持本地 CPU 向量化与重排" : "可改用「对话管理」云端 Embedding API"}
                      </p>
                    </div>

                    <div className="rounded-xl border border-line bg-surface p-3">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-bold text-strong">本地转写 (Whisper)</span>
                        <span className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${fasterWhisperAvailable ? "bg-success-subtle text-success" : "bg-soft text-subtle"}`}>
                          {fasterWhisperAvailable ? "已就绪" : "未安装"}
                        </span>
                      </div>
                      <p className="mt-1 text-[11px] text-subtle">
                        {fasterWhisperAvailable ? "支持本地 Faster-Whisper 语音转写" : "可改用阿里云百炼云端语音转写"}
                      </p>
                    </div>

                    <div className="rounded-xl border border-line bg-surface p-3">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-bold text-strong">ONNX 运行时</span>
                        <span className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${onnxruntimeAvailable ? "bg-success-subtle text-success" : "bg-soft text-subtle"}`}>
                          {onnxruntimeAvailable ? (gpuEmbeddingAvailable ? "CUDA 就绪" : "CPU 就绪") : "未安装"}
                        </span>
                      </div>
                      <p className="mt-1 text-[11px] text-subtle">
                        {gpuEmbeddingAvailable ? "支持 NVIDIA CUDA 加速" : "桌面端检索推荐使用云端 API 或 CPU"}
                      </p>
                    </div>
                  </div>
                </div>

                <WorkspaceSettingRow
                  title="HuggingFace 镜像地址"
                  description="模型下载镜像地址。留空后保存将使用 HuggingFace 官方源。"
                >
                  <WorkspaceTextInput
                    value={ui.hfEndpoint}
                    onChange={(nextValue) => onChangeSetting("hfEndpoint", nextValue)}
                    onBlur={onSaveProviderSettings}
                    onKeyDown={saveProviderSettingsOnEnter}
                    placeholder="https://huggingface.co"
                    className="w-full sm:w-[340px]"
                  />
                </WorkspaceSettingRow>

                <WorkspaceSettingRow
                  title="RAG 检索模型"
                  description="Series 对话需要embdding模型，reranking模型强化检索能力(可选)"
                >
                  <div className="w-full flex flex-col gap-3">
                    {ragModelsLoading && !ragModels.length ? (
                      <div className="flex items-center gap-2 text-sm text-subtle">
                        <LoaderCircle size={16} className="animate-spin motion-reduce:animate-none" aria-hidden="true" />
                        正在读取 RAG 模型状态...
                      </div>
                    ) : (
                      ragModels.map((model) => {
                        const isCancelling = model.status === "cancelling";
                        const isDownloading = !isCancelling && (
                          model.status === "running" || downloadingRagModelKey === model.key
                        );
                        const downloadFailed = model.status === "failed" && Boolean(model.error);
                        const statusText = model.downloaded
                          ? "已下载到本地"
                          : isCancelling
                            ? "正在取消下载..."
                            : isDownloading
                            ? `正在下载 RAG 模型... ${typeof model.progress === "number" ? `${Math.round(model.progress)}%` : ""}`.trim()
                            : downloadFailed
                              ? "下载失败"
                              : "尚未下载";
                        return (
                          <div
                            key={model.key}
                            className={`rounded-2xl border p-4 transition-colors ${downloadFailed
                              ? "border-danger-border bg-danger-subtle/70"
                              : model.downloaded
                                ? "border-accent/30 bg-info-subtle dark:bg-info-subtle"
                                : "border-line"
                              }`}
                          >
                            <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
                              <div className="min-w-0">
                                <strong className="break-words text-sm font-bold text-strong">{model.label}</strong>
                                <p className="mt-1 text-xs text-subtle">{statusText}</p>
                                {isDownloading || isCancelling ? (
                                  <div className="mt-3 w-full h-1.5 bg-softer/70 rounded-full overflow-hidden">
                                    <div
                                      className="h-full bg-accent transition-[width] duration-200 ease-out"
                                      style={{ width: `${typeof model.progress === "number" ? model.progress : 8}%` }}
                                    />
                                  </div>
                                ) : null}
                                {downloadFailed ? (
                                  <p className="mt-3 rounded-xl border border-danger-border bg-surface/70 px-3 py-2 text-xs font-semibold text-danger dark:bg-danger-subtle">
                                    {MODEL_DOWNLOAD_FAILED_MESSAGE}
                                  </p>
                                ) : null}
                              </div>
                              {isCancelling ? (
                                <button
                                  type="button"
                                  disabled
                                  className="rounded-xl border border-line bg-surface px-3 py-2 text-xs font-bold text-faint disabled:cursor-wait disabled:opacity-70"
                                >
                                  取消中
                                </button>
                              ) : isDownloading ? (
                                <button
                                  type="button"
                                  onClick={() => onCancelRagModelDownload?.(model.key)}
                                  className="rounded-xl border border-danger-border bg-danger-subtle px-3 py-2 text-xs font-bold text-danger transition-colors hover:bg-danger/15"
                                >
                                  取消下载
                                </button>
                              ) : model.downloaded ? (
                                <button
                                  type="button"
                                  disabled
                                  className="rounded-xl border border-line bg-surface px-3 py-2 text-xs font-bold text-subtle"
                                >
                                  使用中
                                </button>
                              ) : (
                                <button
                                  type="button"
                                  onClick={() => onDownloadRagModel(model.key)}
                                  disabled={isDownloading || !fastembedAvailable}
                                  title={!fastembedAvailable ? "当前未安装本地 FastEmbed 运行时，请改用云端 Embedding API" : undefined}
                                  className="inline-flex items-center gap-2 rounded-xl bg-inverse px-3 py-2 text-xs font-bold text-on-inverse transition-colors hover:bg-inverse/90 disabled:cursor-not-allowed disabled:opacity-50"
                                >
                                  <Download size={14} aria-hidden="true" />
                                  {!fastembedAvailable ? "需本地运行时" : downloadFailed ? "重试下载" : "下载"}
                                </button>
                              )}
                            </div>
                          </div>
                        );
                      })
                    )}
                  </div>
                </WorkspaceSettingRow>
              </>
            )}

            {activeTab === "update" && (
              <>
                <div className="mb-2">
                  <h3 className="text-2xl font-bold text-strong">应用更新</h3>
                  <p className="mt-2 text-[13px] text-subtle">安装版支持增量更新与事务回滚。</p>
                </div>
                <WorkspaceSettingRow title="当前版本" description={applicationUpdate.status === "available" ? "可通过增量更新" : applicationUpdate.detail}>
                  <span className={`inline-flex rounded-lg border px-3 py-2 text-sm font-bold ${applicationUpdate.status === "available" ? "border-accent/30 bg-accent/10 text-accent dark:border-accent/40 dark:bg-accent/15" : applicationUpdate.status === "completed" ? "border-success/30 bg-success/10 text-success" : "border-line bg-soft text-subtle"}`}>
                    {applicationUpdate.data?.currentVersion ?? "v.Source"}
                    {applicationUpdate.status !== "source" && applicationUpdate.data?.variant ? ` · ${applicationUpdate.data.variant.toUpperCase()}` : ""}
                  </span>
                </WorkspaceSettingRow>

                {applicationUpdate.status === "source" ? null : (
                  <WorkspaceSettingRow title="检查更新" description={applicationUpdate.data?.latestVersion ? `最新版本：${applicationUpdate.data.latestVersion}` : "检查最新发布版本。"}>
                    <button
                      type="button"
                      onClick={() => void checkApplicationUpdate()}
                      disabled={applicationUpdate.status === "checking" || applicationUpdate.status === "applying" || applicationUpdate.status === "completed"}
                      className="inline-flex items-center gap-2 rounded-lg border border-line-strong bg-surface px-4 py-2.5 text-sm font-bold text-body transition-colors hover:border-accent/50 hover:text-accent disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      {applicationUpdate.status === "checking" ? <LoaderCircle size={16} className="animate-spin motion-reduce:animate-none" aria-hidden="true" /> : <RefreshCw size={16} aria-hidden="true" />}
                      检查更新
                    </button>
                  </WorkspaceSettingRow>
                )}

                {applicationUpdate.status === "available" && applicationUpdate.data?.canApply ? (
                  <WorkspaceSettingRow title={`发现 ${applicationUpdate.data.latestVersion}`} description="可通过增量更新。">
                    <button type="button" onClick={() => setShowUpdateConfirm(true)} className="inline-flex items-center gap-2 rounded-lg bg-accent px-4 py-2.5 text-sm font-bold text-on-accent transition-colors hover:bg-accent/90">
                      <Download size={16} aria-hidden="true" /> 更新
                    </button>
                  </WorkspaceSettingRow>
                ) : null}

                {applicationUpdate.status === "available" && applicationUpdate.data?.requiresFullPackage ? (
                  <WorkspaceSettingRow title="需要完整安装包" description={applicationUpdate.detail}>
                    {applicationUpdate.data.fullPackageUrl ? (
                      <a href={applicationUpdate.data.fullPackageUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-2 rounded-lg bg-accent px-4 py-2.5 text-sm font-bold text-on-accent transition-colors hover:bg-accent/90"><Download size={16} aria-hidden="true" /> 下载完整包</a>
                    ) : null}
                  </WorkspaceSettingRow>
                ) : null}

                {applicationUpdate.status === "applying" ? (
                  <WorkspaceSettingRow title="正在准备更新" description="正在下载并校验更新文件，完成后会自动开始重启倒计时。">
                    <span className="inline-flex items-center gap-2 rounded-lg border border-accent/30 bg-accent/10 px-4 py-2.5 text-sm font-bold text-accent dark:border-accent/40 dark:bg-accent/15">
                      <LoaderCircle size={16} className="animate-spin motion-reduce:animate-none" aria-hidden="true" /> 正在准备
                    </span>
                  </WorkspaceSettingRow>
                ) : null}

                {applicationUpdate.status === "completed" ? (
                  <WorkspaceSettingRow title="更新准备完成" description={restartCountdown != null && restartCountdown > 0 ? `${restartCountdown}s 后自动重启应用。` : "正在重启应用..."}>
                    <span className="inline-flex items-center gap-2 rounded-lg border border-success/30 bg-success/10 px-4 py-2.5 text-sm font-bold text-success"><Check size={16} aria-hidden="true" /> 已安排重启</span>
                  </WorkspaceSettingRow>
                ) : null}
                <WorkspaceLegacyMigrationPanel
                  onSelectSource={onSelectLegacyMigrationSource}
                  onInspect={onInspectLegacyMigration}
                  onCreateRun={onCreateLegacyMigrationRun}
                  onStartRun={onStartLegacyMigrationRun}
                  onLoadRun={onLoadLegacyMigrationRun}
                  onLoadLatestRun={onLoadLatestLegacyMigrationRun}
                  onCancelRun={onCancelLegacyMigrationRun}
                />
              </>
            )}

            {activeTab === "misc" && (
              <>
                <div className="mb-2">
                  <h3 className="text-2xl font-bold text-strong">杂项</h3>
                  <p className="mt-2 text-[13px] text-subtle">窗口行为与其他杂项偏好设置。</p>
                </div>

                <WorkspaceSettingRow
                  title="关闭窗口"
                  description={
                    isDesktopRuntime
                      ? "选择点击主窗口右上角关闭按钮时的默认行为。"
                      : "桌面端生效：点击主窗口关闭按钮时选择最小化到托盘或完全退出。"
                  }
                >
                  <WorkspaceSegmentedControl
                    value={closeBehavior}
                    disabled={closeBehaviorSaving}
                    options={[
                      { id: "tray", label: "最小化到托盘" },
                      { id: "quit", label: "完全退出" },
                    ]}
                    onChange={(nextValue) => void handleChangeCloseBehavior(nextValue)}
                  />
                </WorkspaceSettingRow>
              </>
            )}

          </motion.div>
        </div>
      </div>

      {/* Reset Confirmation Overlay */}
      <AnimatePresence>
        {showResetConfirm && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="absolute inset-0 z-[100] bg-surface/60 backdrop-blur-sm flex items-center justify-center p-6"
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
              className="bg-surface border border-line p-7 rounded-[1.5rem] shadow-[0_20px_40px_rgba(0,0,0,0.15)] max-w-[340px] w-full text-center"
            >
              <h3 id="settings-reset-confirm-title" className="text-xl font-bold text-strong mb-2">恢复默认设置？</h3>
              <p className="text-[13px] leading-relaxed text-subtle mb-6">
                此操作将恢复工作区默认设置，并立即覆盖真实的 <code className="bg-soft px-1 py-0.5 rounded text-body">settings.toml</code>。`.env` 中的模型供应商配置不会被改动。确定继续？
              </p>
              <div className="flex gap-3 justify-center w-full">
                <button
                  type="button"
                  onClick={() => setShowResetConfirm(false)}
                  className="flex-1 py-2.5 rounded-xl text-[13px] font-bold text-subtle bg-soft hover:bg-softer transition-colors"
                >
                  取消
                </button>
                <button
                  type="button"
                  onClick={() => {
                    onResetSettings();
                    setShowResetConfirm(false);
                  }}
                  className="flex-1 py-2.5 rounded-xl text-[13px] font-bold btn-danger shadow-sm transition-colors disabled:cursor-not-allowed disabled:opacity-50"
                >
                  确认恢复
                </button>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      <AnimatePresence>
        {showUpdateConfirm && (
          <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} className="absolute inset-0 z-[100] flex items-center justify-center bg-surface/60 p-6 backdrop-blur-sm">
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
              <h3 id="settings-update-confirm-title" className="mb-2 text-xl font-bold text-strong">确认更新？</h3>
              <p className="mb-6 text-[13px] leading-relaxed text-subtle">请确保没有正在处理的任务再更新。系统会先准备更新文件，完成后开始短倒计时并自动重启。</p>
              <div className="flex w-full justify-center gap-3">
                <button type="button" onClick={() => setShowUpdateConfirm(false)} className="flex-1 rounded-xl bg-soft py-2.5 text-[13px] font-bold text-subtle transition-colors hover:bg-softer">取消</button>
                <button type="button" onClick={() => void confirmApplicationUpdate()} className="flex-1 rounded-xl bg-accent py-2.5 text-[13px] font-bold text-on-accent shadow-sm transition-colors hover:bg-accent/90">确认更新</button>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </motion.section>
  );
}
