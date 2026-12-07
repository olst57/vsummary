import { describe, expect, it } from "vitest";
import { workspaceReducer } from "@workspace/workspace/model/workspaceReducer";
import { evaluateLocalSetupHealth } from "@src/local-features/workspace/model/localSetupHealth";

function buildState(overrides = {}) {
  return {
    fasterWhisperModels: [],
    fasterWhisperModelsLoading: false,
    modelDownloadsById: {},
    downloadingModelId: null,
    modelDownloadStatus: null,
    modelDownloadProgress: null,
    modelDownloadErrorModelId: null,
    modelDownloadError: null,
    ragModels: [],
    ragModelsLoading: false,
    downloadingRagModelKeys: [],
    ...overrides,
  };
}

describe("faster_whisper_models_loaded progress merge", () => {
  it("keeps live SSE progress and the scalar state while a poll reports null", () => {
    const state = buildState({
      fasterWhisperModels: [{ id: "medium", label: "Medium", status: "running", progress: null, downloaded: false }],
      modelDownloadsById: { medium: { status: "running", progress: 42, error: null } },
      downloadingModelId: "medium",
      modelDownloadStatus: "running",
      modelDownloadProgress: 42,
    });

    const next = workspaceReducer(state, {
      type: "faster_whisper_models_loaded",
      models: [{ id: "medium", label: "Medium", status: "running", progress: null, downloaded: false }],
    });

    expect(next.modelDownloadsById.medium).toEqual({ status: "running", progress: 42, error: null });
    expect(next.downloadingModelId).toBe("medium");
    expect(next.modelDownloadStatus).toBe("running");
    expect(next.modelDownloadProgress).toBe(42);
    expect(next.fasterWhisperModels[0]).toMatchObject({ status: "running", progress: 42 });
  });

  it("never rewinds progress when the poll is behind", () => {
    const state = buildState({
      modelDownloadsById: { medium: { status: "running", progress: 42, error: null } },
      downloadingModelId: "medium",
      modelDownloadStatus: "running",
      modelDownloadProgress: 42,
    });

    const next = workspaceReducer(state, {
      type: "faster_whisper_models_loaded",
      models: [{ id: "medium", status: "running", progress: 17, downloaded: false }],
    });

    expect(next.modelDownloadsById.medium.progress).toBe(42);
    expect(next.modelDownloadProgress).toBe(42);
  });

  it("keeps a local cancel request over the poll's running status", () => {
    const state = buildState({
      fasterWhisperModels: [{ id: "medium", status: "cancelling", progress: 30, downloaded: false }],
      modelDownloadsById: { medium: { status: "cancelling", progress: 30, error: null } },
      downloadingModelId: "medium",
      modelDownloadStatus: "cancelling",
      modelDownloadProgress: 30,
    });

    const next = workspaceReducer(state, {
      type: "faster_whisper_models_loaded",
      models: [{ id: "medium", status: "running", progress: 10, downloaded: false }],
    });

    expect(next.modelDownloadsById.medium).toEqual({ status: "cancelling", progress: 30, error: null });
    expect(next.modelDownloadStatus).toBe("cancelling");
    expect(next.modelDownloadProgress).toBe(30);
    expect(next.fasterWhisperModels[0].status).toBe("cancelling");
  });

  it("derives the scalar state from the remaining active download, not another one", () => {
    const state = buildState({
      modelDownloadsById: {
        medium: { status: "running", progress: 42, error: null },
        "large-v3": { status: "running", progress: 0, error: null },
      },
      downloadingModelId: "large-v3",
      modelDownloadStatus: "running",
      modelDownloadProgress: 0,
    });

    const next = workspaceReducer(state, {
      type: "faster_whisper_models_loaded",
      models: [
        { id: "medium", status: "running", progress: null, downloaded: false },
        { id: "large-v3", status: "running", progress: 3, downloaded: false },
      ],
    });

    expect(next.downloadingModelId).toBe("large-v3");
    expect(next.modelDownloadStatus).toBe("running");
    expect(next.modelDownloadProgress).toBe(3);
    expect(next.modelDownloadsById.medium.progress).toBe(42);
  });

  it("clears the scalar state once the poll reports the model downloaded", () => {
    const state = buildState({
      modelDownloadsById: { medium: { status: "running", progress: 42, error: null } },
      downloadingModelId: "medium",
      modelDownloadStatus: "running",
      modelDownloadProgress: 42,
    });

    const next = workspaceReducer(state, {
      type: "faster_whisper_models_loaded",
      models: [{ id: "medium", status: "idle", progress: null, downloaded: true }],
    });

    expect(next.modelDownloadsById).toEqual({});
    expect(next.downloadingModelId).toBeNull();
    expect(next.modelDownloadStatus).toBeNull();
    expect(next.modelDownloadProgress).toBeNull();
  });
});

describe("faster-whisper download events keep the model list in sync", () => {
  it("marks the model as running as soon as the download starts", () => {
    const state = buildState({
      fasterWhisperModels: [{ id: "medium", label: "Medium", status: "idle", progress: null, downloaded: false }],
    });

    const next = workspaceReducer(state, {
      type: "faster_whisper_model_download_started",
      modelId: "medium",
    });

    expect(next.fasterWhisperModels[0]).toMatchObject({ status: "running", progress: 0 });

    const health = evaluateLocalSetupHealth({
      ui: {
        llmProvider: "openai",
        openaiBaseUrl: "https://api.example.com/v1",
        openaiModel: "gpt-4o-mini",
        hasOpenaiApiKey: true,
        asrProvider: "faster_whisper",
        asrModelQuality: "medium",
        reasoningEffort: "none",
      },
      fasterWhisperModels: next.fasterWhisperModels,
      modelDownloadsById: next.modelDownloadsById,
      ragModels: [{ key: "embedding", downloaded: true }],
    });
    expect(health.requiredItems.find((item) => item.id === "asr").status).toBe("downloading");
  });

  it("marks the model cancelling on cancel and idle again on completion", () => {
    let state = buildState({
      fasterWhisperModels: [{ id: "medium", status: "running", progress: 10, downloaded: false }],
      modelDownloadsById: { medium: { status: "running", progress: 10, error: null } },
      downloadingModelId: "medium",
      modelDownloadStatus: "running",
      modelDownloadProgress: 10,
    });

    state = workspaceReducer(state, {
      type: "faster_whisper_model_download_cancel_requested",
      modelId: "medium",
    });
    expect(state.fasterWhisperModels[0].status).toBe("cancelling");
    expect(state.modelDownloadsById.medium.status).toBe("cancelling");

    state = workspaceReducer(state, {
      type: "faster_whisper_model_download_progress_updated",
      modelId: "medium",
      status: "completed",
      progress: 100,
    });
    expect(state.fasterWhisperModels[0]).toMatchObject({ status: "idle", progress: 100 });
    expect(state.modelDownloadsById).toEqual({});
    expect(state.modelDownloadStatus).toBeNull();
  });
});

describe("rag_models_loaded progress merge", () => {
  const liveEmbedding = {
    key: "embedding",
    label: "bge",
    status: "running",
    progress: 45,
    downloaded: false,
    detail: "正在下载分片 2/4",
    error: null,
  };

  it("keeps non-null progress and detail when the poll is behind", () => {
    const state = buildState({
      ragModels: [liveEmbedding],
      downloadingRagModelKeys: ["embedding"],
    });

    const next = workspaceReducer(state, {
      type: "rag_models_loaded",
      models: [{
        key: "embedding",
        label: "bge",
        status: "running",
        progress: null,
        downloaded: false,
        detail: null,
        error: null,
      }],
    });

    expect(next.ragModels[0]).toMatchObject({ status: "running", progress: 45, detail: "正在下载分片 2/4" });
    expect(next.downloadingRagModelKeys).toEqual(["embedding"]);
    expect(next.downloadingRagModelKey).toBe("embedding");
    expect(next.ragModelsLoading).toBe(false);
  });

  it("keeps a local cancel request over the poll's running status", () => {
    const state = buildState({
      ragModels: [{ ...liveEmbedding, status: "cancelling" }],
      downloadingRagModelKeys: ["embedding"],
    });

    const next = workspaceReducer(state, {
      type: "rag_models_loaded",
      models: [{ ...liveEmbedding, status: "running", progress: 20 }],
    });

    expect(next.ragModels[0].status).toBe("cancelling");
    expect(next.ragModels[0].progress).toBe(45);
  });

  it("does not regress a locally completed model with a stale running poll", () => {
    const state = buildState({
      ragModels: [{ ...liveEmbedding, status: "completed", progress: 100, downloaded: true }],
    });

    const next = workspaceReducer(state, {
      type: "rag_models_loaded",
      models: [{ ...liveEmbedding, status: "running", progress: 80 }],
    });

    expect(next.ragModels[0].status).toBe("completed");
    expect(next.ragModels[0].progress).toBe(100);
  });

  it("accepts the poll once the model is downloaded", () => {
    const state = buildState({
      ragModels: [liveEmbedding],
      downloadingRagModelKeys: ["embedding"],
    });

    const next = workspaceReducer(state, {
      type: "rag_models_loaded",
      models: [{ ...liveEmbedding, status: "completed", progress: 100, downloaded: true, detail: "已完成" }],
    });

    expect(next.ragModels[0]).toMatchObject({ status: "completed", progress: 100, downloaded: true });
    expect(next.downloadingRagModelKeys).toEqual([]);
    expect(next.downloadingRagModelKey).toBeNull();
  });
});

describe("evaluateLocalSetupHealth with live download state", () => {
  it("reports downloading from modelDownloadsById when the model list still says idle", () => {
    const health = evaluateLocalSetupHealth({
      ui: {
        llmProvider: "openai",
        openaiBaseUrl: "https://api.example.com/v1",
        openaiModel: "gpt-4o-mini",
        hasOpenaiApiKey: true,
        asrProvider: "faster_whisper",
        asrModelQuality: "medium",
        reasoningEffort: "none",
      },
      fasterWhisperModels: [{ id: "medium", label: "Medium", status: "idle", downloaded: false }],
      modelDownloadsById: { medium: { status: "running", progress: 42 } },
      ragModels: [{ key: "embedding", downloaded: true }],
    });

    const asr = health.requiredItems.find((item) => item.id === "asr");
    expect(asr.status).toBe("downloading");
    expect(asr.summary).toContain("Medium");
    expect(health.overallStatus).toBe("downloading");
  });

  it("also reports cancelling downloads as in-flight rather than missing", () => {
    const health = evaluateLocalSetupHealth({
      ui: {
        llmProvider: "openai",
        openaiBaseUrl: "https://api.example.com/v1",
        openaiModel: "gpt-4o-mini",
        hasOpenaiApiKey: true,
        asrProvider: "faster_whisper",
        asrModelQuality: "medium",
        reasoningEffort: "none",
      },
      fasterWhisperModels: [{ id: "medium", label: "Medium", status: "idle", downloaded: false }],
      modelDownloadsById: { medium: { status: "cancelling", progress: 20 } },
      ragModels: [{ key: "embedding", downloaded: true }],
    });

    expect(health.requiredItems.find((item) => item.id === "asr").status).toBe("downloading");
  });
});
