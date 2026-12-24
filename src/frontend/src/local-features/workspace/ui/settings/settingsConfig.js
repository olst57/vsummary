/**
 * VSummary 控制中心（方案 A · 7 Tab 分层）静态配置、选项常量与深链解析。
 */

export const SETTINGS_GROUPS = [
  {
    id: "pinned",
    title: null,
    tabs: [{ id: "setup", label: "快速配置", icon: "HeartPulse" }],
  },
  {
    id: "prefs",
    title: "偏好与功能",
    tabs: [
      { id: "general", label: "常规", icon: "Settings2" },
      { id: "summary", label: "总结与生成", icon: "Sparkles" },
      { id: "chat", label: "对话", icon: "MessageSquare" },
    ],
  },
  {
    id: "models",
    title: "模型与算力",
    tabs: [
      { id: "providers", label: "模型与服务", icon: "KeyRound" },
      { id: "runtime", label: "本地环境与模型", icon: "HardDriveDownload" },
    ],
  },
  {
    id: "system",
    title: "系统",
    tabs: [{ id: "system", label: "数据与更新", icon: "RefreshCw" }],
  },
];

export const FLAT_SETTINGS_TABS = SETTINGS_GROUPS.flatMap((group) => group.tabs);

export const VALID_SETTINGS_TAB_IDS = new Set(FLAT_SETTINGS_TABS.map((tab) => tab.id));

export const TAB_PAGE_META = {
  setup: {
    title: "快速配置与健康检查",
    subtitle: "汇总使用 VSummary 所需的必填项与运行模式，一站完成初始化。",
  },
  general: {
    title: "常规",
    subtitle: "外观、界面显示与桌面窗口行为。",
  },
  summary: {
    title: "总结与生成",
    subtitle: "控制视频总结的内容产出、配图与多模态策略。",
  },
  chat: {
    title: "对话",
    subtitle: "控制问答风格、上下文窗口与检索召回深度。",
  },
  providers: {
    title: "模型与服务",
    subtitle: "集中配置大模型、语音转写与知识检索的接口、凭证与推理模式。",
  },
  runtime: {
    title: "本地环境与模型",
    subtitle: "管理本地推理运行环境、下载镜像与全部离线模型资产。",
  },
  system: {
    title: "数据与更新",
    subtitle: "管理应用版本更新与旧版数据迁移。",
  },
};

export const PROVIDER_SECTION_OPTIONS = [
  { id: "llm", label: "大模型", icon: "KeyRound" },
  { id: "asr", label: "语音转写", icon: "Mic" },
  { id: "rag", label: "向量与重排", icon: "Layers" },
];

export const VALID_PROVIDER_SECTIONS = new Set(PROVIDER_SECTION_OPTIONS.map((option) => option.id));

export function describeProviderSection(health, section) {
  const item = health?.requiredItems?.find((entry) => entry.id === section) ?? null;
  if (!item) return { label: "待配置", tone: "subtle" };
  if (item.status === "ready") return { label: "已就绪", tone: "success" };
  if (item.status === "downloading") return { label: "下载中", tone: "accent" };
  if (item.status === "checking") return { label: "检查中", tone: "accent" };
  return { label: "待配置", tone: "warning" };
}

const LEGACY_DEEP_LINK_MAP = {
  ai: { tab: "summary" },
  keys: { tab: "providers", section: "llm" },
  asr: { tab: "providers", section: "asr" },
  rag: { tab: "providers", section: "rag" },
  network: { tab: "runtime" },
  update: { tab: "system" },
  misc: { tab: "general" },
};

/**
 * 解析设置面板入口（支持新版 Tab ID、`providers#llm|asr|rag` 以及所有历史深链别名）。
 */
export function resolveSettingsTabTarget(rawTab) {
  if (rawTab && typeof rawTab === "object") {
    const base = resolveSettingsTabTarget(rawTab.tab);
    const section = VALID_PROVIDER_SECTIONS.has(rawTab.section) ? rawTab.section : base.section;
    return base.tab === "providers"
      ? { tab: "providers", section: section || "llm" }
      : { tab: base.tab };
  }
  const normalized = String(rawTab ?? "").trim();
  if (!normalized) {
    return { tab: "general" };
  }
  if (normalized.startsWith("providers#")) {
    const section = normalized.slice("providers#".length);
    return {
      tab: "providers",
      section: VALID_PROVIDER_SECTIONS.has(section) ? section : "llm",
    };
  }
  if (LEGACY_DEEP_LINK_MAP[normalized]) {
    return { ...LEGACY_DEEP_LINK_MAP[normalized] };
  }
  if (VALID_SETTINGS_TAB_IDS.has(normalized)) {
    return normalized === "providers"
      ? { tab: "providers", section: "llm" }
      : { tab: normalized };
  }
  return { tab: "general" };
}

/**
 * 将 `evaluateLocalSetupHealth` 的检查项映射到方案 A 目标位置。
 */
export function targetForHealthItem(item, { ui, runtimeCapabilities } = {}) {
  if (!item) return { tab: "general" };
  if (item.tab && VALID_SETTINGS_TAB_IDS.has(item.tab)) {
    return item.tab === "providers"
      ? { tab: "providers", section: VALID_PROVIDER_SECTIONS.has(item.section) ? item.section : "llm" }
      : { tab: item.tab };
  }
  if (item.id === "llm" || item.id === "reasoning_effort") {
    return { tab: "providers", section: "llm" };
  }
  if (item.id === "asr") {
    const provider = item.provider ?? ui?.asrProvider;
    if (provider === "aliyun_bailian") {
      return { tab: "providers", section: "asr" };
    }
    if (runtimeCapabilities?.fasterWhisperAvailable === false) {
      return { tab: "runtime" };
    }
    return item.status === "ready" ? { tab: "providers", section: "asr" } : { tab: "runtime" };
  }
  if (item.id === "rag") {
    const provider = item.provider ?? ui?.ragEmbeddingProvider;
    if (provider === "openai_compatible" || runtimeCapabilities?.fastembedAvailable === false) {
      return { tab: "providers", section: "rag" };
    }
    return item.status === "ready" ? { tab: "providers", section: "rag" } : { tab: "runtime" };
  }
  return { tab: "general" };
}

// ---------------------------------------------------------------------------
// 选项常量
// ---------------------------------------------------------------------------

export const THEME_OPTIONS = [
  { id: "system", label: "跟随系统" },
  { id: "light", label: "浅色" },
  { id: "dark", label: "深色" },
];

export const CLOSE_BEHAVIOR_OPTIONS = [
  { id: "tray", label: "最小化到托盘" },
  { id: "quit", label: "完全退出" },
];

export const OUTPUT_LANGUAGE_OPTIONS = [
  { id: "auto", label: "跟随视频" },
  { id: "zh", label: "简体中文" },
  { id: "en", label: "English" },
];

export const AUTO_GENERATE_OPTIONS = [
  { id: "mindmap", label: "思维导图" },
  { id: "knowledge_cards", label: "知识卡片" },
  { id: "courseware", label: "视频课件" },
  { id: "study_plan", label: "学习计划" },
];

export const CHAPTER_VISUAL_OPTIONS = [
  { id: "off", label: "不生成" },
  { id: "screenshots", label: "生成截图" },
];

export const NOTE_VISUAL_OPTIONS = [
  { id: "off", label: "关闭" },
  { id: "screenshots", label: "自动配图" },
];

export function buildVisualInputOptions(multimodalEnabled) {
  return [
    { id: "none", label: "关闭" },
    {
      id: "evidence",
      label: "标准",
      disabled: !multimodalEnabled,
      disabledReason: "需先开启 AI 概括多模态以生成画面证据。",
    },
    { id: "frames", label: "精细" },
  ];
}

export const ANSWER_DETAIL_OPTIONS = [
  { id: "short", label: "短" },
  { id: "medium", label: "中" },
  { id: "long", label: "长" },
];

export const REASONING_EFFORT_OPTIONS = [
  { id: "none", label: "无" },
  { id: "low", label: "低" },
  { id: "medium", label: "中" },
  { id: "high", label: "高" },
];

export const GENERATION_REASONING_EFFORT_OPTIONS = [
  { id: "follow", label: "跟随全局" },
  { id: "none", label: "无" },
  { id: "low", label: "低" },
  { id: "medium", label: "中" },
  { id: "high", label: "高" },
];

export const PROVIDER_OPTIONS = [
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
  { id: "hosted_vllm", label: "hosted_vllm", group: "本地", description: "本地运行，vLLM OpenAI 兼容服务" },
  { id: "xinference", label: "xinference", group: "本地", description: "本地运行，Xinference 模型服务" },
  { id: "oobabooga", label: "oobabooga", group: "本地", description: "本地运行，text-generation-webui 接口" },
];

export const ASR_PROVIDER_OPTIONS = [
  { id: "faster_whisper", label: "本地 faster-whisper" },
  { id: "whisper_cpp", label: "本地 whisper.cpp" },
  { id: "aliyun_bailian", label: "阿里云百炼" },
];

export const ASR_CLOUD_MODEL_OPTIONS = [
  { id: "paraformer-v2", label: "paraformer-v2（通用推荐）" },
  { id: "paraformer-8k-v2", label: "paraformer-8k-v2（8kHz 语音）" },
];

export const TRANSCRIPTION_MODE_OPTIONS = [
  { id: "fast", label: "极速" },
  { id: "balanced", label: "平衡" },
  { id: "accurate", label: "高精度(建议)" },
];

export const CLOUD_EMBEDDING_PRESETS = [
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

export const CLOUD_RERANK_PRESETS = [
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

export const RUNTIME_EXTENSION_PACKAGES = [
  {
    id: "rag-cpu",
    label: "本地检索 · CPU",
    size: "~13MB",
    hardware: "任意 CPU，免显卡",
    capability: "FastEmbed 向量化与 BGE 重排",
  },
  {
    id: "rag-gpu-cu12",
    label: "本地检索 · GPU",
    size: "~1.5GB",
    hardware: "NVIDIA 显卡（CUDA 12+）",
    capability: "FastEmbed + BGE 重排 GPU 加速",
  },
  {
    id: "asr-cpu",
    label: "本地转写 · CPU",
    size: "~90MB",
    hardware: "任意 CPU，速度较慢",
    capability: "Faster-Whisper CPU 推理（ctranslate2）",
  },
  {
    id: "asr-gpu-cu12",
    label: "本地转写 · GPU",
    size: "~1.3GB",
    hardware: "NVIDIA 显卡（CUDA 12+）",
    capability: "Faster-Whisper GPU 加速",
  },
];
