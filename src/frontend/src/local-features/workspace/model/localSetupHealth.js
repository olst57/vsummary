/**
 * Evaluates local workspace required setup items and runtime health advisories.
 * Shared across the Home onboarding banner, top toolbar health pill, and Settings "setup" tab.
 */

// Local LLM servers that commonly accept requests without an API key. Keep in
// sync with backend.shared.llm.litellm_gateway.LOCAL_KEYLESS_LLM_PROVIDERS.
const LOCAL_KEYLESS_LLM_PROVIDERS = new Set([
  "ollama",
  "lm_studio",
  "hosted_vllm",
  "xinference",
  "oobabooga",
]);
const LOOPBACK_HOSTNAMES = new Set(["localhost", "127.0.0.1", "::1"]);

function isLoopbackBaseUrl(baseUrl) {
  const value = String(baseUrl ?? "").trim();
  if (!value) {
    return false;
  }
  let url;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    return false;
  }
  // WHATWG URL keeps the brackets on IPv6 hostnames ("[::1]").
  const hostname = url.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  return LOOPBACK_HOSTNAMES.has(hostname);
}

/**
 * Returns whether an LLM provider can be used without an API key. Mirrors the
 * backend policy exactly: named local runtimes, or an http(s) loopback base
 * URL. Remote cloud providers always require a key.
 */
export function allowsEmptyLlmApiKey(provider, baseUrl) {
  const normalizedProvider = String(provider ?? "").trim().toLowerCase();
  if (LOCAL_KEYLESS_LLM_PROVIDERS.has(normalizedProvider)) {
    return true;
  }
  return isLoopbackBaseUrl(baseUrl);
}

export function evaluateLocalSetupHealth({
  ui = {},
  fasterWhisperModels = [],
  modelDownloadsById = {},
  ragModels = [],
  fasterWhisperModelsLoading = false,
  ragModelsLoading = false,
} = {}) {
  const isOllama = ui.llmProvider === "ollama";
  const keyOptional = allowsEmptyLlmApiKey(ui.llmProvider, ui.openaiBaseUrl);
  const isLocalKeylessProvider = !isOllama && keyOptional;
  // Only a persisted key counts as configured. An unsaved draft in
  // `ui.openaiApiKey` must not flip the setup card to "ready": that unmounts
  // the very input the user is typing in (and disables "保存接口与 Key").
  const hasLlmKey = Boolean(ui.hasOpenaiApiKey || ui.openaiApiKeyMasked);
  const hasLlmModel = Boolean(ui.openaiModel?.trim());
  const hasLlmBaseUrl = Boolean(ui.openaiBaseUrl?.trim());

  const llmMissingParts = [];
  if (!keyOptional && !hasLlmKey) llmMissingParts.push("API Key");
  if (isOllama && !hasLlmBaseUrl) llmMissingParts.push("Ollama 地址");
  if (isLocalKeylessProvider && !hasLlmBaseUrl) llmMissingParts.push("接口地址");
  if (!hasLlmModel) llmMissingParts.push("模型名称");

  const llmReady = llmMissingParts.length === 0;
  const llmItem = {
    id: "llm",
    required: true,
    tab: "providers",
    section: "llm",
    title: "大模型接口",
    status: llmReady ? "ready" : "missing",
    summary: llmReady
      ? `已配置 ${ui.openaiModel.trim()}`
      : `缺少：${llmMissingParts.join("、")}`,
    description: isOllama
      ? "用于生成 AI 概括、思维导图、知识卡片与问答（本地 Ollama 无需 API Key）。"
      : keyOptional
        ? "用于生成 AI 概括、思维导图、知识卡片与问答（本地服务通常无需 API Key，填写接口地址与模型名称即可）。"
        : "填写 OpenAI 兼容接口地址、模型名称与 API Key 后即可生成 AI 总结与问答。",
    missingParts: llmMissingParts,
  };

  const asrProvider = ["faster_whisper", "whisper_cpp", "aliyun_bailian"].includes(ui.asrProvider)
    ? ui.asrProvider
    : "faster_whisper";

  let asrItem;
  if (asrProvider === "aliyun_bailian") {
    const hasAsrKey = Boolean(ui.hasAsrApiKey || ui.asrApiKeyMasked);
    const hasAsrModel = Boolean((ui.asrCloudModel || "paraformer-v2").trim());
    const asrReady = hasAsrKey && hasAsrModel;
    asrItem = {
      id: "asr",
      required: true,
      tab: "providers",
      section: "asr",
      title: "语音转写（阿里云百炼）",
      status: asrReady ? "ready" : "missing",
      summary: asrReady
        ? `已配置 ${ui.asrCloudModel || "paraformer-v2"}`
        : "尚未配置阿里云百炼 ASR API Key（或可改用本地 Faster-Whisper）",
      description: "推荐使用阿里云百炼（云端免下模型，开箱即用）或本地 Faster-Whisper 进行视频语音转写。",
      provider: asrProvider,
      recommendedModelId: null,
    };
  } else {
    const models = Array.isArray(fasterWhisperModels) ? fasterWhisperModels : [];
    const downloads = modelDownloadsById && typeof modelDownloadsById === "object" ? modelDownloadsById : {};
    const isDownloadActive = (status) => status === "running" || status === "cancelling";
    const selectedModel = models.find((m) => m.id === ui.asrModelQuality) ?? null;
    const downloadedModel = models.find((m) => m.downloaded) ?? null;
    // The model list can lag the live download event by one poll. A download
    // that just started is already active in `modelDownloadsById`, so use it
    // to report "downloading" immediately rather than "missing".
    const activeDownloadId = Object.keys(downloads).find((id) => isDownloadActive(downloads[id]?.status)) ?? null;
    const runningModel = models.find((m) => isDownloadActive(m.status) || isDownloadActive(downloads[m.id]?.status))
      ?? (activeDownloadId
        ? models.find((m) => m.id === activeDownloadId) ?? { id: activeDownloadId, label: activeDownloadId }
        : null);
    const recommendedModel = selectedModel ?? models.find((m) => m.recommended) ?? models[0] ?? null;

    let status = "missing";
    let summary = asrProvider === "whisper_cpp"
      ? "推荐改用 Faster-Whisper 或阿里云百炼"
      : ui.runtimeCapabilities?.fasterWhisperAvailable === false
        ? "当前轻量版未内置本地转写引擎（推荐改用阿里云百炼云端转写）"
        : "尚未下载 Faster-Whisper 模型（或可改用阿里云百炼）";
    if (runningModel) {
      status = "downloading";
      summary = `正在下载 ${runningModel.label || runningModel.id}...`;
    } else if (asrProvider === "faster_whisper" && ui.runtimeCapabilities?.fasterWhisperAvailable === false) {
      status = "missing";
    } else if (selectedModel?.downloaded) {
      status = "ready";
      summary = `已就绪：${selectedModel.label || selectedModel.id}`;
    } else if (downloadedModel) {
      status = "ready";
      summary = `已下载：${downloadedModel.label || downloadedModel.id}`;
    } else if (fasterWhisperModelsLoading && models.length === 0) {
      status = "checking";
      summary = "正在检查本地语音模型...";
    } else if (asrProvider === "faster_whisper" && recommendedModel) {
      summary = `推荐下载 Faster-Whisper ${recommendedModel.label || recommendedModel.id}，或改用阿里云百炼`;
    }

    const canRecommendLocalAsr =
      asrProvider === "faster_whisper" && ui.runtimeCapabilities?.fasterWhisperAvailable !== false;

    const asrTargetTab = status === "ready" ? "providers" : "runtime";
    const asrTargetSection = status === "ready" ? "asr" : undefined;

    asrItem = {
      id: "asr",
      required: true,
      tab: asrTargetTab,
      section: asrTargetSection,
      title: `语音转写（${asrProvider === "whisper_cpp" ? "whisper.cpp" : "Faster-Whisper"}）`,
      status,
      summary,
      description: "推荐使用本地 Faster-Whisper（有 NVIDIA 显卡，需下载 1 个语音模型）或阿里云百炼云端转写。",
      provider: asrProvider,
      recommendedModelId: canRecommendLocalAsr ? (recommendedModel?.id ?? null) : null,
      recommendedModelLabel: canRecommendLocalAsr ? (recommendedModel?.label || recommendedModel?.id || null) : null,
    };
  }

  const ragEmbeddingProvider =
    ui.ragEmbeddingProvider === "openai_compatible" ? "openai_compatible" : "fastembed";
  const fastembedAvailable = ui.runtimeCapabilities?.fastembedAvailable !== false;
  const ragList = Array.isArray(ragModels) ? ragModels : [];
  const embeddingModel = ragList.find((m) => m.key === "embedding") ?? null;
  let ragStatus = "missing";
  let ragSummary = "尚未下载向量模型 bge-small-zh-v1.5";
  let ragTab = "runtime";
  let ragSection;

  if (ragEmbeddingProvider === "openai_compatible") {
    ragTab = "providers";
    ragSection = "rag";
    const missingParts = [];
    if (!ui.ragEmbeddingEndpoint?.trim()) missingParts.push("接口地址");
    if (!ui.ragEmbeddingModel?.trim()) missingParts.push("模型名称");
    if (!(ui.hasRagEmbeddingApiKey || ui.ragEmbeddingApiKeyMasked)) {
      missingParts.push("API Key");
    }
    if (missingParts.length === 0) {
      ragStatus = "ready";
      const customDimSuffix =
        typeof ui.ragEmbeddingDimensions === "number" && ui.ragEmbeddingDimensions > 0
          ? `（${ui.ragEmbeddingDimensions} 维）`
          : "";
      ragSummary = `已配置云端向量：${ui.ragEmbeddingModel.trim()}${customDimSuffix}`;
    } else {
      ragStatus = "missing";
      ragSummary = `云端向量缺少：${missingParts.join("、")}`;
    }
  } else if (!fastembedAvailable) {
    ragTab = "providers";
    ragSection = "rag";
    ragStatus = "missing";
    ragSummary = "当前轻量版未内置本地向量引擎（推荐切换为云端 Embedding API）";
  } else if (embeddingModel?.status === "running") {
    ragStatus = "downloading";
    ragSummary = "正在下载向量模型 bge-small-zh-v1.5...";
  } else if (embeddingModel?.downloaded) {
    ragTab = "providers";
    ragSection = "rag";
    ragStatus = "ready";
    ragSummary = `已就绪：${embeddingModel.label || "bge-small-zh-v1.5"}`;
  } else if (ragModelsLoading && ragList.length === 0) {
    ragStatus = "checking";
    ragSummary = "正在检查向量模型状态...";
  }

  const ragItem = {
    id: "rag",
    required: true,
    tab: ragTab,
    section: ragSection,
    title: ragEmbeddingProvider === "openai_compatible" ? "知识检索向量模型（云端 API）" : "知识检索向量模型（RAG）",
    status: ragStatus,
    summary: ragSummary,
    description:
      ragEmbeddingProvider === "openai_compatible"
        ? "使用 OpenAI 兼容的云端 Embedding API 建立视频知识库索引与跨视频检索，无需下载本地运行环境。"
        : "用于自动建立视频知识库索引、跨视频检索与 AI 问答引用；缺失会导致索引任务无法运行（也可改用云端 Embedding API）。",
    provider: ragEmbeddingProvider,
    modelKey: "embedding",
  };

  const requiredItems = [llmItem, asrItem, ragItem];

  const isHighChatReasoning = ui.reasoningEffort === "high";
  const isHighGenerationReasoning = ui.generationReasoningEffort === "high";
  const reasoningLabelMap = { none: "无", low: "低", medium: "中", high: "高" };
  const chatReasoningLabel = reasoningLabelMap[ui.reasoningEffort] ?? "无";
  const generationReasoningLabel = reasoningLabelMap[ui.generationReasoningEffort] ?? "无";
  const advisories = [
    {
      id: "reasoning_effort",
      required: false,
      tab: "chat",
      title: "对话思考强度",
      status: isHighChatReasoning ? "warning" : "ready",
      summary: isHighChatReasoning
        ? "当前为「高」，会显著拖慢 AI 助手对话首字与回复速度"
        : `当前为「${chatReasoningLabel}」（响应速度正常）`,
      description: isHighChatReasoning
        ? "高思考深度会消耗大量推理 token，容易拉长对话等待时间；日常问答建议设为「低」或「无」。"
        : "保持「无」或「低」可在回答质量与对话响应速度之间获得最佳平衡。",
    },
    {
      id: "generation_reasoning_effort",
      required: false,
      tab: "summary",
      title: "内容生成思考强度",
      status: isHighGenerationReasoning ? "warning" : "ready",
      summary: isHighGenerationReasoning
        ? "当前为「高」，会显著拖慢 AI 概括、导图与知识卡片生成速度"
        : `当前为「${generationReasoningLabel}」（生成速度正常）`,
      description: isHighGenerationReasoning
        ? "高思考深度会消耗大量推理 token，容易拉长批量整理等待时间或触发输出截断；日常总结建议设为「无」或「低」。"
        : "保持「无」或「低」可在总结质量、生成速度与 token 消耗之间获得最佳平衡。",
    },
  ];

  const missingRequired = requiredItems.filter((item) => item.status === "missing");
  const downloadingItems = requiredItems.filter((item) => item.status === "downloading");
  const checkingItems = requiredItems.filter((item) => item.status === "checking");
  const warningAdvisories = advisories.filter((item) => item.status === "warning");

  const readyRequiredCount = requiredItems.filter((item) => item.status === "ready").length;
  const allRequiredReady = missingRequired.length === 0 && downloadingItems.length === 0 && checkingItems.length === 0;

  let overallStatus = "ready";
  if (missingRequired.length > 0) {
    overallStatus = "missing";
  } else if (downloadingItems.length > 0) {
    overallStatus = "downloading";
  } else if (checkingItems.length > 0) {
    overallStatus = "checking";
  } else if (warningAdvisories.length > 0) {
    overallStatus = "warning";
  }

  return {
    requiredItems,
    advisories,
    missingRequired,
    missingRequiredCount: missingRequired.length,
    downloadingCount: downloadingItems.length,
    warningCount: warningAdvisories.length,
    readyRequiredCount,
    totalRequiredCount: requiredItems.length,
    allRequiredReady,
    overallStatus,
  };
}
