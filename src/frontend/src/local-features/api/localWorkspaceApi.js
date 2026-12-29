import { desktopBridge as defaultDesktopBridge } from "../desktop/desktopBridge.js";

export function createLocalWorkspaceApi(coreApi, options = {}){const {fetchJson,toProgressSnapshot,loadProviderUsage}=coreApi;
const bridge = options.desktopBridge ?? defaultDesktopBridge;
const isDesktopShell = () => Boolean(bridge?.isDesktop?.());


async function loadApplicationUpdateStatus() {
  const payload = await fetchJson("/api/application-update", { cache: "no-store" });
  return {
    installationKind: payload.installation_kind,
    currentVersion: payload.current_version,
    variant: payload.variant,
    checkFailed: payload.check_failed,
    updateAvailable: Boolean(payload.update_available),
    canApply: Boolean(payload.can_apply),
    requiresFullPackage: Boolean(payload.requires_full_package),
    latestVersion: payload.latest_version,
    fullPackageUrl: payload.full_package_url,
    releasesUrl: payload.releases_url,
    releaseNotes: payload.release_notes ?? [],
    message: typeof payload.message === "string" ? payload.message : "",
  };
}

/**
 * Desktop-only follow-up for a scheduled update.
 *
 * In the desktop shell the Python backend deliberately does not kill itself:
 * the shell process owns the `VSummary.exe` file lock and the ordered
 * `managed_mysql.stop()` shutdown, so it must exit gracefully. Asking the
 * bridge right after the POST is what drives `App.QuitForUpdate`; the updater
 * then waits for the shell PID and relaunches it.
 *
 * The `typeof` guard is a hard requirement: a browser bridge (or an older
 * shell) has no `requestUpdateExit` at all, and browser mode must stay
 * byte-for-byte unchanged.
 */
function requestDesktopUpdateExit(restartAfterSeconds) {
  if (!isDesktopShell() || typeof bridge?.requestUpdateExit !== "function") {
    return;
  }
  try {
    const pending = bridge.requestUpdateExit(restartAfterSeconds);
    if (pending && typeof pending.catch === "function") {
      pending.catch(() => {});
    }
  } catch {
    // The update is already scheduled server-side; a failed exit handshake is
    // logged by the shell and must never surface as a UI error here.
  }
}

async function scheduleApplicationUpdate() {
  const payload = await fetchJson("/api/application-update/apply", { method: "POST" });
  const result = { targetVersion: payload.target_version, restartAfterSeconds: payload.restart_after_seconds };
  requestDesktopUpdateExit(result.restartAfterSeconds);
  return result;
}

async function selectLegacyMigrationSource() {
  if (isDesktopShell()) {
    const directory = await bridge.pickDirectory("选择旧版 VSummary 数据目录");
    return { path: directory ?? null };
  }
  return fetchJson("/api/legacy-migration/select-source", { method: "POST" });
}

const inspectLegacyMigration = (path, convertHardlinks = false) => fetchJson("/api/legacy-migration/inspect", {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ path, convert_hardlinks: convertHardlinks }),
});

const createLegacyMigrationRun = (path, includeData, convertHardlinks) => fetchJson("/api/legacy-migration/runs", {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ path, include_data: includeData, convert_hardlinks: convertHardlinks, delete_verified_videos: true }),
});

const startLegacyMigrationRun = (runId) => fetchJson(`/api/legacy-migration/runs/${encodeURIComponent(runId)}/start`, { method: "POST" });
const loadLegacyMigrationRun = (runId) => fetchJson(`/api/legacy-migration/runs/${encodeURIComponent(runId)}`);
const loadLatestLegacyMigrationRun = () => fetchJson("/api/legacy-migration/latest");
const cancelLegacyMigrationRun = (runId) => fetchJson(`/api/legacy-migration/runs/${encodeURIComponent(runId)}/cancel`, { method: "POST" });

async function loadWorkspaceSettings() {
  return toWorkspaceSettings(await fetchJson("/api/settings"));
}

async function loadProviderSettings() {
  const payload = await fetchJson("/api/provider-settings");
  return toProviderSettings(payload);
}

async function loadOpenaiApiKey() {
  const payload = await fetchJson("/api/provider-settings/openai-api-key");
  return typeof payload.openai_api_key === "string" ? payload.openai_api_key : "";
}

async function loadAsrApiKey() {
  const payload = await fetchJson("/api/settings/asr-api-key");
  return typeof payload.asr_api_key === "string" ? payload.asr_api_key : "";
}

async function loadRagEmbeddingApiKey() {
  const payload = await fetchJson("/api/settings/rag-embedding-api-key");
  return typeof payload.rag_embedding_api_key === "string" ? payload.rag_embedding_api_key : "";
}

async function loadRagRerankApiKey() {
  const payload = await fetchJson("/api/settings/rag-rerank-api-key");
  return typeof payload.rag_rerank_api_key === "string" ? payload.rag_rerank_api_key : "";
}

async function updateWorkspaceSettings(
  settings,
  { includeAsrApiKey = false, includeRagEmbeddingApiKey = false, includeRagRerankApiKey = false } = {},
) {
  const hasAsrBaseUrl = typeof settings.asrBaseUrl === "string";
  const hasRagEmbeddingProvider =
    typeof settings.ragEmbeddingProvider === "string" && settings.ragEmbeddingProvider.trim() !== "";
  const hasRagEmbeddingEndpoint = typeof settings.ragEmbeddingEndpoint === "string";
  const hasRagEmbeddingModel = typeof settings.ragEmbeddingModel === "string";
  const hasRagEmbeddingDimensions =
    Object.prototype.hasOwnProperty.call(settings, "ragEmbeddingDimensions")
    && settings.ragEmbeddingDimensions !== undefined;
  const hasRagRerankProvider =
    typeof settings.ragRerankProvider === "string" && settings.ragRerankProvider.trim() !== "";
  const hasRagRerankEndpoint = typeof settings.ragRerankEndpoint === "string";
  const hasRagRerankModel = typeof settings.ragRerankModel === "string";
  const parsedDimensions =
    typeof settings.ragEmbeddingDimensions === "number" && Number.isInteger(settings.ragEmbeddingDimensions) && settings.ragEmbeddingDimensions > 0
      ? settings.ragEmbeddingDimensions
      : typeof settings.ragEmbeddingDimensions === "string" && /^\d+$/.test(settings.ragEmbeddingDimensions.trim())
        ? Number.parseInt(settings.ragEmbeddingDimensions.trim(), 10)
        : null;
  const payload = await fetchJson("/api/settings", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      theme: settings.theme,
      show_takeaways: settings.showTakeaways,
      transcript_enhancement_enabled: settings.transcriptEnhancementEnabled,
      asr_provider: settings.asrProvider,
      asr_model_quality: settings.asrModelQuality,
      transcription_mode: settings.transcriptionMode,
      asr_cloud_model: settings.asrCloudModel,
      ...(hasAsrBaseUrl ? { asr_base_url: settings.asrBaseUrl } : {}),
      // Only the explicit 保存 action may write the secret. Implicit saves
      // (theme changes, model-download completion, base-URL blur) must send
      // null so a half-typed draft can never overwrite the stored key.
      asr_api_key: includeAsrApiKey && settings.asrApiKey && settings.asrApiKey.trim() ? settings.asrApiKey : null,
      ...(hasRagEmbeddingProvider ? { rag_embedding_provider: settings.ragEmbeddingProvider } : {}),
      ...(hasRagEmbeddingEndpoint ? { rag_embedding_endpoint: settings.ragEmbeddingEndpoint } : {}),
      ...(hasRagEmbeddingModel ? { rag_embedding_model: settings.ragEmbeddingModel } : {}),
      ...(hasRagEmbeddingProvider && hasRagEmbeddingDimensions ? { rag_embedding_dimensions: parsedDimensions } : {}),
      rag_embedding_api_key:
        includeRagEmbeddingApiKey && settings.ragEmbeddingApiKey && settings.ragEmbeddingApiKey.trim()
          ? settings.ragEmbeddingApiKey
          : null,
      rag_embedding_device: settings.ragEmbeddingDevice,
      rag_max_hits: settings.ragMaxHits,
      rag_rerank_enabled: settings.ragRerankEnabled,
      ...(hasRagRerankProvider ? { rag_rerank_provider: settings.ragRerankProvider } : {}),
      ...(hasRagRerankEndpoint ? { rag_rerank_endpoint: settings.ragRerankEndpoint } : {}),
      ...(hasRagRerankModel ? { rag_rerank_model: settings.ragRerankModel } : {}),
      rag_rerank_api_key:
        includeRagRerankApiKey && settings.ragRerankApiKey && settings.ragRerankApiKey.trim()
          ? settings.ragRerankApiKey
          : null,
      web_search_enabled: settings.webSearchEnabled,
      window_tokens: settings.windowTokens,
      answer_detail_level: settings.answerDetailLevel,
      reasoning_effort: settings.reasoningEffort,
      generation_reasoning_effort: settings.generationReasoningEffort ?? "none",
      talk_custom_prompt: settings.talkCustomPrompt,
      video_generation_concurrency: settings.videoGenerationConcurrency,
      chapter_visual_mode: settings.chapterVisualMode,
      max_visual_input_images: settings.maxVisualInputImages,
      note_visual_mode: settings.noteVisualMode,
      ai_summary_multimodal_enabled: settings.aiSummaryMultimodalEnabled,
      mindmap_visual_input: settings.mindmapVisualInput,
      cards_visual_input: settings.cardsVisualInput,
      note_max_images: settings.noteMaxImages,
      auto_generate_artifacts: settings.autoGenerateArtifacts,
      chaoxing_request_delay_seconds: settings.chaoxingRequestDelaySeconds,
      chaoxing_init_course_delay_seconds: settings.chaoxingInitCourseDelaySeconds,
      output_language: settings.outputLanguage,
      ai_summary_template: settings.aiSummaryTemplate ?? "general",
    }),
  });
  return toWorkspaceSettings(payload);
}

async function updateProviderSettings(settings, { includeApiKey = false } = {}) {
  const payload = await fetchJson("/api/provider-settings", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      llm_provider: settings.llmProvider,
      openai_base_url: settings.openaiBaseUrl,
      openai_model: settings.openaiModel,
      // Only the explicit 保存 Key action writes the secret. Blur-saves of the
      // base URL / model / HF mirror and provider switches must not persist a
      // partial draft over a working key.
      openai_api_key: includeApiKey && settings.openaiApiKey.trim() ? settings.openaiApiKey : null,
      hf_endpoint: settings.hfEndpoint,
    }),
  });
  return toProviderSettings(payload);
}

function testProviderSettings(settings) {
  return withTimeout(45000, (signal) => fetchJson("/api/provider-settings/test", {
    method: "POST", signal, headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ llm_provider: settings.llmProvider, openai_base_url: settings.openaiBaseUrl, openai_model: settings.openaiModel, openai_api_key: settings.openaiApiKey.trim() ? settings.openaiApiKey : null, hf_endpoint: settings.hfEndpoint }),
  }));
}

function discoverProviderModels(settings) {
  return withTimeout(20000, async (signal) => {
    const payload = await fetchJson("/api/provider-settings/models", {
      method: "POST", signal, headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ llm_provider: settings.llmProvider, openai_base_url: settings.openaiBaseUrl, openai_api_key: settings.openaiApiKey.trim() ? settings.openaiApiKey : null }),
    });
    if (!Array.isArray(payload.models)) throw new Error("模型探测响应无效");
    return payload.models.filter((model) => typeof model === "string" && model.trim());
  });
}

function testAsrSettings(settings) {
  return withTimeout(10000, (signal) => fetchJson("/api/settings/asr/test", {
    method: "POST", signal, headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ asr_provider: settings.asrProvider, asr_cloud_model: settings.asrCloudModel, asr_base_url: settings.asrBaseUrl, asr_api_key: settings.asrApiKey.trim() ? settings.asrApiKey : null }),
  }));
}

function testRagEmbeddingSettings(settings) {
  const rawDim = settings.ragEmbeddingDimensions;
  const parsedDim =
    typeof rawDim === "number" && Number.isInteger(rawDim) && rawDim > 0
      ? rawDim
      : typeof rawDim === "string" && /^\d+$/.test(rawDim.trim())
        ? Number.parseInt(rawDim.trim(), 10)
        : null;
  return withTimeout(20000, (signal) => fetchJson("/api/settings/rag/embedding/test", {
    method: "POST", signal, headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      rag_embedding_endpoint: settings.ragEmbeddingEndpoint ?? "",
      rag_embedding_model: settings.ragEmbeddingModel ?? "",
      rag_embedding_dimensions: parsedDim,
      rag_embedding_api_key: settings.ragEmbeddingApiKey?.trim() ? settings.ragEmbeddingApiKey : null,
    }),
  }));
}

function testRagRerankSettings(settings) {
  return withTimeout(20000, (signal) => fetchJson("/api/settings/rag/rerank/test", {
    method: "POST", signal, headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      rag_rerank_endpoint: settings.ragRerankEndpoint ?? "",
      rag_rerank_model: settings.ragRerankModel ?? "",
      rag_rerank_api_key: settings.ragRerankApiKey?.trim() ? settings.ragRerankApiKey : null,
    }),
  }));
}

const loadFasterWhisperModels = (provider = "faster_whisper") => fetchJson(`/api/asr/${encodeURIComponent(provider)}/models`);
const loadRagModels = () => fetchJson("/api/rag/models");
const downloadRagModel = async (modelKey) => toDurableModelJob(await fetchJson(`/api/rag/models/${encodeURIComponent(modelKey)}/download`, { method: "POST" }));
const cancelRagModelDownload = (modelKey) => fetchJson(`/api/rag/models/${encodeURIComponent(modelKey)}/download/cancel`, { method: "POST" });
const downloadFasterWhisperModel = async (provider, modelId) => toDurableModelJob(await fetchJson(`/api/asr/${encodeURIComponent(provider)}/models/${encodeURIComponent(modelId)}/download`, { method: "POST" }));
const cancelFasterWhisperModelDownload = (provider, modelId) => fetchJson(`/api/asr/${encodeURIComponent(provider)}/models/${encodeURIComponent(modelId)}/download/cancel`, { method: "POST" });
const subscribeRagModelDownloadProgress = (modelKey, listener) => subscribeProgress(`/api/rag/models/${encodeURIComponent(modelKey)}/download/progress`, listener, "RAG 模型下载进度连接已中断");
const subscribeFasterWhisperModelDownloadProgress = (provider, modelId, listener) => subscribeProgress(`/api/asr/${encodeURIComponent(provider)}/models/${encodeURIComponent(modelId)}/download/progress`, listener, "模型下载进度连接已中断");

function toRuntimeAddonItem(raw) {
  return {
    id: typeof raw?.id === "string" ? raw.id : "",
    name: typeof raw?.name === "string" ? raw.name : "",
    description: typeof raw?.description === "string" ? raw.description : "",
    version: typeof raw?.version === "string" ? raw.version : "",
    installedVersion: typeof raw?.installed_version === "string" ? raw.installed_version : null,
    accelerator: typeof raw?.accelerator === "string" ? raw.accelerator : "cpu",
    minDriver: typeof raw?.min_driver === "string" ? raw.min_driver : null,
    sizeBytes: typeof raw?.size_bytes === "number" && Number.isFinite(raw.size_bytes) ? raw.size_bytes : 0,
    provides: Array.isArray(raw?.provides) ? raw.provides.filter((item) => typeof item === "string") : [],
    conflicts: Array.isArray(raw?.conflicts) ? raw.conflicts.filter((item) => typeof item === "string") : [],
    installed: Boolean(raw?.installed),
    active: Boolean(raw?.active),
    builtin: Boolean(raw?.builtin),
    pendingDelete: Boolean(raw?.pending_delete),
    restartRequired: Boolean(raw?.restart_required),
    downloadAvailable: Boolean(raw?.download_available),
    hardwareSupported: raw?.hardware_supported !== false,
    hardwareReason: typeof raw?.hardware_reason === "string" ? raw.hardware_reason : null,
    recommended: Boolean(raw?.recommended),
    taskStatus: typeof raw?.task_status === "string" ? raw.task_status : "idle",
    taskStage: typeof raw?.task_stage === "string" ? raw.task_stage : null,
    progress: typeof raw?.progress === "number" && Number.isFinite(raw.progress) ? raw.progress : null,
    detail: typeof raw?.detail === "string" ? raw.detail : null,
    error: typeof raw?.error === "string" ? raw.error : null,
  };
}

async function loadRuntimeAddons({ refresh = false } = {}) {
  const query = refresh ? "?refresh=true" : "";
  const payload = await fetchJson(`/api/runtime-addons${query}`);
  return {
    pythonAbi: typeof payload?.python_abi === "string" ? payload.python_abi : "",
    addonsDir: typeof payload?.addons_dir === "string" ? payload.addons_dir : "",
    manifestSource: typeof payload?.manifest_source === "string" ? payload.manifest_source : "builtin_fallback",
    manifestError: typeof payload?.manifest_error === "string" ? payload.manifest_error : null,
    restartRequired: Boolean(payload?.restart_required),
    pendingDelete: Array.isArray(payload?.pending_delete) ? payload.pending_delete : [],
    nvidiaDriverVersion: typeof payload?.nvidia_driver_version === "string" ? payload.nvidia_driver_version : null,
    addons: Array.isArray(payload?.addons) ? payload.addons.map(toRuntimeAddonItem) : [],
  };
}

const installRuntimeAddon = (addonId) => fetchJson(`/api/runtime-addons/${encodeURIComponent(addonId)}/install`, { method: "POST" });
const cancelRuntimeAddonInstall = (addonId) => fetchJson(`/api/runtime-addons/${encodeURIComponent(addonId)}/cancel`, { method: "POST" });
const uninstallRuntimeAddon = (addonId) => fetchJson(`/api/runtime-addons/${encodeURIComponent(addonId)}`, { method: "DELETE" });
const subscribeRuntimeAddonProgress = (addonId, listener) => subscribeProgress(`/api/runtime-addons/${encodeURIComponent(addonId)}/progress`, listener, "运行时扩展下载进度连接已中断");

async function restartDesktopBackend() {
  if (!isDesktopShell() || typeof bridge?.restartBackend !== "function") {
    return {
      ok: false,
      supported: false,
      message: "仅桌面端支持一键重启后台服务，请手动重启本地服务以生效。",
    };
  }
  return bridge.restartBackend();
}

async function inspectLocalMediaPaths(sourcePaths) {
  const payload = await fetchJson("/api/import/local/inspect-paths", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ source_paths: Array.isArray(sourcePaths) ? sourcePaths : [] }) });
  return {
    sourcePaths: Array.isArray(payload.source_paths) ? payload.source_paths.filter((path) => typeof path === "string" && path) : [],
    hardlinkAvailable: payload.hardlink_available !== false,
    incompatibleSourceNames: Array.isArray(payload.incompatible_source_names) ? payload.incompatible_source_names.filter((name) => typeof name === "string" && name) : [],
  };
}

async function selectLocalMedia() {
  if (isDesktopShell()) {
    const pickedPaths = await bridge.pickMediaFiles();
    if (!Array.isArray(pickedPaths) || !pickedPaths.length) {
      return { sourcePaths: [], hardlinkAvailable: true, incompatibleSourceNames: [] };
    }
    return inspectLocalMediaPaths(pickedPaths);
  }
  const payload = await fetchJson("/api/import/local/select", { method: "POST" });
  return { sourcePaths: Array.isArray(payload.source_paths) ? payload.source_paths.filter((path) => typeof path === "string" && path) : [], hardlinkAvailable: payload.hardlink_available !== false };
}

const relinkExternalVideo = async (seriesId, videoId) => {
  const url = `/api/videos/${encodeURIComponent(seriesId)}/${encodeURIComponent(videoId)}/relink`;
  if (!isDesktopShell()) {
    return fetchJson(url, { method: "POST" });
  }
  const sourcePath = await bridge.pickSingleMediaFile("重新链接媒体文件");
  if (!sourcePath) {
    return { relinked: false, relinked_count: 0 };
  }
  return fetchJson(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ source_path: sourcePath }) });
};
const relinkSeriesFromFolder = async (seriesId, videoId = null) => {
  const url = `/api/series/${encodeURIComponent(seriesId)}/relink-folder${videoId ? `?video_id=${encodeURIComponent(videoId)}` : ""}`;
  if (!isDesktopShell()) {
    return fetchJson(url, { method: "POST" });
  }
  const directory = await bridge.pickDirectory("选择媒体所在文件夹（按文件名自动匹配）");
  if (!directory) {
    return { relinked: false, relinked_count: 0 };
  }
  return fetchJson(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ directory }) });
};
const importLocalSeries = (seriesTitle, sourcePaths, storageMode) => fetchJson("/api/import/local/series/from-paths", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ series_title: seriesTitle, source_paths: sourcePaths, storage_mode: storageMode }) });
const importLocalPlaygroundVideos = (sourcePaths) => fetchJson("/api/import/local/playground/from-paths", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ source_paths: sourcePaths }) });
const importLocalSeriesVideos = (seriesId, sourcePaths) => fetchJson(`/api/import/local/series/${encodeURIComponent(seriesId)}/from-paths`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ source_paths: sourcePaths }) });

async function initExternalCookie(provider, options = {}) {
  const payload = await fetchJson(`/api/linked/${encodeURIComponent(provider)}/cookie/init`, { method: "POST", signal: options.signal });
  return { configured: payload.configured === true };
}

async function loadChaoxingStatus() { return { initialized: (await fetchJson("/api/linked/chaoxing/status")).initialized === true }; }
async function initChaoxing(options = {}) { return { initialized: (await fetchJson("/api/linked/chaoxing/init", { method: "POST", signal: options.signal })).initialized === true }; }
const cancelChaoxingInit = () => fetchJson("/api/linked/chaoxing/init/cancel", { method: "POST" });
async function loadChaoxingCourses() {
  const payload = await fetchJson("/api/linked/chaoxing/courses");
  return Array.isArray(payload) ? payload.map((course) => ({ courseKey: typeof course.course_key === "string" ? course.course_key : "", title: typeof course.title === "string" ? course.title : "", teacher: typeof course.teacher === "string" ? course.teacher : "", openTime: typeof course.open_time === "string" ? course.open_time : "" })).filter((course) => course.courseKey && course.title) : [];
}
async function importChaoxingCourse(courseKey) {
  const payload = await fetchJson("/api/linked/chaoxing/import/course", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ course_key: courseKey }) });
  const jobId = typeof payload.job_id === "string" ? payload.job_id : "";
  if (!jobId) throw new Error("超星导入任务未返回 job_id。");
  return { jobId, seriesId: typeof payload.series_id === "string" ? payload.series_id : "" };
}
const cancelChaoxingImport = (jobId) => fetchJson(`/api/linked/chaoxing/import/course/${encodeURIComponent(jobId)}/cancel`, { method: "POST" });

function toRuntimeCapabilities(raw) {
  if (!raw || typeof raw !== "object") {
    return null;
  }
  return {
    platform: typeof raw.platform === "string" ? raw.platform : "unknown",
    accelerator: typeof raw.accelerator === "string" ? raw.accelerator : "unknown",
    fasterWhisperAvailable: raw.faster_whisper_available === true || raw.fasterWhisperAvailable === true,
    gpuEmbeddingAvailable: raw.gpu_embedding_available === true || raw.gpuEmbeddingAvailable === true,
    fastembedAvailable:
      raw.fastembed_available !== undefined
        ? raw.fastembed_available === true
        : raw.fastembedAvailable !== undefined
          ? raw.fastembedAvailable === true
          : true,
    onnxruntimeAvailable:
      raw.onnxruntime_available !== undefined
        ? raw.onnxruntime_available === true
        : raw.onnxruntimeAvailable !== undefined
          ? raw.onnxruntimeAvailable === true
          : true,
    unavailableReason:
      typeof raw.unavailable_reason === "string"
        ? raw.unavailable_reason
        : typeof raw.unavailableReason === "string"
          ? raw.unavailableReason
          : "",
  };
}

function toWorkspaceSettings(payload) {
  return {
    theme: payload.theme,
    showTakeaways: payload.show_takeaways,
    transcriptEnhancementEnabled: payload.transcript_enhancement_enabled,
    asrProvider: payload.asr_provider,
    asrModelQuality: payload.asr_model_quality,
    transcriptionMode: payload.transcription_mode,
    asrCloudModel: payload.asr_cloud_model,
    asrBaseUrl: payload.asr_base_url,
    hasAsrApiKey: payload.has_asr_api_key,
    asrApiKeyMasked: payload.asr_api_key_masked,
    asrApiKey: "",
    ragEmbeddingProvider: payload.rag_embedding_provider ?? "fastembed",
    ragEmbeddingEndpoint: payload.rag_embedding_endpoint ?? "",
    ragEmbeddingModel:
      payload.rag_embedding_model
      ?? (payload.rag_embedding_provider === "openai_compatible" ? "" : "BAAI/bge-small-zh-v1.5"),
    ragEmbeddingDimensions: payload.rag_embedding_dimensions ?? null,
    hasRagEmbeddingApiKey: Boolean(payload.has_rag_embedding_api_key),
    ragEmbeddingApiKeyMasked: payload.rag_embedding_api_key_masked ?? "",
    ragEmbeddingApiKey: "",
    ragEmbeddingDevice: payload.rag_embedding_device,
    ragMaxHits: payload.rag_max_hits,
    ragRerankEnabled: payload.rag_rerank_enabled,
    ragRerankProvider: payload.rag_rerank_provider ?? "fastembed",
    ragRerankEndpoint: payload.rag_rerank_endpoint ?? "",
    ragRerankModel: payload.rag_rerank_model ?? "",
    hasRagRerankApiKey: Boolean(payload.has_rag_rerank_api_key),
    ragRerankApiKeyMasked: payload.rag_rerank_api_key_masked ?? "",
    ragRerankApiKey: "",
    webSearchEnabled: payload.web_search_enabled,
    windowTokens: payload.window_tokens,
    answerDetailLevel: payload.answer_detail_level,
    reasoningEffort: payload.reasoning_effort,
    generationReasoningEffort:
      payload.generation_reasoning_effort === "low"
      || payload.generation_reasoning_effort === "medium"
      || payload.generation_reasoning_effort === "high"
        ? payload.generation_reasoning_effort
        : "none",
    talkCustomPrompt: payload.talk_custom_prompt,
    videoGenerationConcurrency: payload.video_generation_concurrency,
    chapterVisualMode: payload.chapter_visual_mode,
    maxVisualInputImages: payload.max_visual_input_images,
    noteVisualMode: payload.note_visual_mode,
    aiSummaryMultimodalEnabled: payload.ai_summary_multimodal_enabled === true,
    mindmapVisualInput: payload.mindmap_visual_input,
    cardsVisualInput: payload.cards_visual_input,
    noteMaxImages: payload.note_max_images,
    autoGenerateArtifacts: Array.isArray(payload.auto_generate_artifacts) ? payload.auto_generate_artifacts : [],
    chaoxingRequestDelaySeconds: payload.chaoxing_request_delay_seconds,
    chaoxingInitCourseDelaySeconds: payload.chaoxing_init_course_delay_seconds,
    outputLanguage: payload.output_language ?? "auto",
    aiSummaryTemplate: payload.ai_summary_template ?? "general",
    runtimeCapabilities: toRuntimeCapabilities(payload.runtime_capabilities),
  };
}

function toDurableModelJob(payload) {
  const jobId = typeof payload?.job_id === "string" ? payload.job_id.trim() : "";
  if (!jobId) throw new Error("模型准备任务未返回 job_id。");
  return { jobId, status: typeof payload.status === "string" ? payload.status : "queued" };
}

function toProviderSettings(payload) { return { llmProvider: payload.llm_provider, openaiBaseUrl: payload.openai_base_url, openaiModel: payload.openai_model, hasOpenaiApiKey: payload.has_openai_api_key, openaiApiKeyMasked: payload.openai_api_key_masked, hfEndpoint: payload.hf_endpoint, openaiApiKey: "" }; }
function subscribeProgress(path, listener, connectionErrorMessage) {
  const eventSource = new EventSource(path); let terminal = false;
  eventSource.onmessage = (event) => {
    let parsed;
    try { parsed = JSON.parse(event.data); } catch { return; }
    const snapshot = toProgressSnapshot(parsed);
    listener(snapshot);
    if (["completed", "failed", "cancelled"].includes(snapshot.status)) { terminal = true; eventSource.close(); }
  };
  eventSource.onerror = () => { if (!terminal) listener({ status: "failed", stage: "failed", progress: null, detail: null, error: connectionErrorMessage }); eventSource.close(); };
  return () => { terminal = true; eventSource.close(); };
}
async function withTimeout(milliseconds, operation) { const controller = new AbortController(); const timeoutId = window.setTimeout(() => controller.abort(), milliseconds); try { return await operation(controller.signal); } finally { window.clearTimeout(timeoutId); } }

return {loadApplicationUpdateStatus,scheduleApplicationUpdate,selectLegacyMigrationSource,inspectLegacyMigration,createLegacyMigrationRun,startLegacyMigrationRun,loadLegacyMigrationRun,loadLatestLegacyMigrationRun,cancelLegacyMigrationRun,loadWorkspaceSettings,loadProviderSettings,loadProviderUsage,loadOpenaiApiKey,loadAsrApiKey,loadRagEmbeddingApiKey,loadRagRerankApiKey,updateWorkspaceSettings,updateProviderSettings,testProviderSettings,discoverProviderModels,testAsrSettings,testRagEmbeddingSettings,testRagRerankSettings,loadFasterWhisperModels,loadRagModels,downloadRagModel,cancelRagModelDownload,downloadFasterWhisperModel,cancelFasterWhisperModelDownload,subscribeRagModelDownloadProgress,subscribeFasterWhisperModelDownloadProgress,loadRuntimeAddons,installRuntimeAddon,cancelRuntimeAddonInstall,uninstallRuntimeAddon,subscribeRuntimeAddonProgress,restartDesktopBackend,selectLocalMedia,inspectLocalMediaPaths,relinkExternalVideo,relinkSeriesFromFolder,importLocalSeries,importLocalPlaygroundVideos,importLocalSeriesVideos,initExternalCookie,loadChaoxingStatus,initChaoxing,cancelChaoxingInit,loadChaoxingCourses,importChaoxingCourse,cancelChaoxingImport};
}
