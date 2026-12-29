import { describe, expect, it } from "vitest";
import {
  allowsEmptyLlmApiKey,
  evaluateLocalSetupHealth,
} from "../../src/frontend/src/local-features/workspace/model/localSetupHealth";

describe("evaluateLocalSetupHealth", () => {
  it("reports all three required items missing on a fresh installation", () => {
    const health = evaluateLocalSetupHealth({
      ui: {
        llmProvider: "openai",
        openaiBaseUrl: "",
        openaiModel: "",
        hasOpenaiApiKey: false,
        asrProvider: "faster_whisper",
        asrModelQuality: "small",
        reasoningEffort: "none",
      },
      fasterWhisperModels: [{ id: "small", label: "Small", downloaded: false, recommended: true }],
      ragModels: [{ key: "embedding", label: "bge-small-zh-v1.5", downloaded: false }],
    });

    expect(health.missingRequiredCount).toBe(3);
    expect(health.allRequiredReady).toBe(false);
    expect(health.overallStatus).toBe("missing");
    expect(health.requiredItems.map((item) => item.status)).toEqual(["missing", "missing", "missing"]);
  });

  it("marks Ollama ready without an API key when baseUrl and model are set", () => {
    const health = evaluateLocalSetupHealth({
      ui: {
        llmProvider: "ollama",
        openaiBaseUrl: "http://127.0.0.1:11434",
        openaiModel: "qwen2.5:7b",
        hasOpenaiApiKey: false,
        asrProvider: "faster_whisper",
        asrModelQuality: "small",
        reasoningEffort: "low",
      },
      fasterWhisperModels: [{ id: "small", label: "Small", downloaded: true }],
      ragModels: [{ key: "embedding", label: "bge-small-zh-v1.5", downloaded: true }],
    });

    expect(health.missingRequiredCount).toBe(0);
    expect(health.allRequiredReady).toBe(true);
    expect(health.overallStatus).toBe("ready");
  });

  it("raises independent speed advisories when chat or generation reasoningEffort is high", () => {
    const chatHigh = evaluateLocalSetupHealth({
      ui: {
        llmProvider: "openai",
        openaiBaseUrl: "https://api.example.com/v1",
        openaiModel: "agnes-2.5-flash",
        hasOpenaiApiKey: true,
        asrProvider: "faster_whisper",
        asrModelQuality: "large-v3-turbo",
        reasoningEffort: "high",
        generationReasoningEffort: "none",
      },
      fasterWhisperModels: [{ id: "large-v3-turbo", label: "Large V3 Turbo", downloaded: true }],
      ragModels: [{ key: "embedding", label: "bge-small-zh-v1.5", downloaded: true }],
    });

    expect(chatHigh.allRequiredReady).toBe(true);
    expect(chatHigh.warningCount).toBe(1);
    expect(chatHigh.overallStatus).toBe("warning");
    expect(chatHigh.advisories.find((item) => item.id === "reasoning_effort")).toMatchObject({
      tab: "chat",
      status: "warning",
    });
    expect(chatHigh.advisories.find((item) => item.id === "generation_reasoning_effort")).toMatchObject({
      tab: "summary",
      status: "ready",
    });

    const genHigh = evaluateLocalSetupHealth({
      ui: {
        llmProvider: "openai",
        openaiBaseUrl: "https://api.example.com/v1",
        openaiModel: "agnes-2.5-flash",
        hasOpenaiApiKey: true,
        asrProvider: "faster_whisper",
        asrModelQuality: "large-v3-turbo",
        reasoningEffort: "none",
        generationReasoningEffort: "high",
      },
      fasterWhisperModels: [{ id: "large-v3-turbo", label: "Large V3 Turbo", downloaded: true }],
      ragModels: [{ key: "embedding", label: "bge-small-zh-v1.5", downloaded: true }],
    });
    expect(genHigh.warningCount).toBe(1);
    expect(genHigh.overallStatus).toBe("warning");
    expect(genHigh.advisories.find((item) => item.id === "generation_reasoning_effort")).toMatchObject({
      tab: "summary",
      status: "warning",
    });
  });

  it("does not count an unsaved API Key draft as configured", () => {
    const health = evaluateLocalSetupHealth({
      ui: {
        llmProvider: "openai",
        // Remote endpoint: a loopback URL is keyless by policy and would be
        // ready regardless of the draft.
        openaiBaseUrl: "https://api.example.com/v1",
        openaiModel: "group/hy4-flash",
        openaiApiKey: "sk-typed-but-not-saved",
        hasOpenaiApiKey: false,
        openaiApiKeyMasked: "",
        asrProvider: "faster_whisper",
        asrModelQuality: "medium",
        reasoningEffort: "none",
      },
      fasterWhisperModels: [{ id: "medium", label: "Medium", downloaded: true }],
      ragModels: [{ key: "embedding", label: "bge-small-zh-v1.5", downloaded: true }],
    });

    const llm = health.requiredItems.find((item) => item.id === "llm");
    expect(llm.status).toBe("missing");
    expect(llm.missingParts).toEqual(["API Key"]);
    expect(health.missingRequiredCount).toBe(1);
    expect(health.readyRequiredCount).toBe(2);
    expect(health.allRequiredReady).toBe(false);
  });

  it("counts a persisted (masked) API Key as configured", () => {
    const health = evaluateLocalSetupHealth({
      ui: {
        llmProvider: "openai",
        openaiBaseUrl: "http://127.0.0.1:3425/v1",
        openaiModel: "group/hy4-flash",
        openaiApiKey: "",
        hasOpenaiApiKey: true,
        openaiApiKeyMasked: "sk-...abcd",
        asrProvider: "faster_whisper",
        asrModelQuality: "medium",
        reasoningEffort: "none",
      },
      fasterWhisperModels: [{ id: "medium", label: "Medium", downloaded: true }],
      ragModels: [{ key: "embedding", label: "bge-small-zh-v1.5", downloaded: true }],
    });

    expect(health.requiredItems.find((item) => item.id === "llm").status).toBe("ready");
    expect(health.allRequiredReady).toBe(true);
  });

  it("does not count an unsaved Aliyun ASR Key draft as configured", () => {
    const health = evaluateLocalSetupHealth({
      ui: {
        llmProvider: "openai",
        openaiBaseUrl: "https://api.example.com/v1",
        openaiModel: "gpt-4o-mini",
        hasOpenaiApiKey: true,
        asrProvider: "aliyun_bailian",
        asrCloudModel: "paraformer-v2",
        asrApiKey: "sk-asr-draft",
        hasAsrApiKey: false,
        asrApiKeyMasked: "",
        reasoningEffort: "none",
      },
      ragModels: [{ key: "embedding", label: "bge-small-zh-v1.5", downloaded: true }],
    });

    const asr = health.requiredItems.find((item) => item.id === "asr");
    expect(asr.status).toBe("missing");
    expect(health.missingRequiredCount).toBe(1);
  });
});

describe("allowsEmptyLlmApiKey", () => {
  it("accepts named local providers without a key", () => {
    for (const provider of ["ollama", "lm_studio", "hosted_vllm", "xinference", "oobabooga"]) {
      expect(allowsEmptyLlmApiKey(provider, "")).toBe(true);
    }
  });

  it("accepts loopback http(s) endpoints regardless of provider", () => {
    for (const baseUrl of [
      "http://127.0.0.1:1234/v1",
      "http://localhost:8000/v1",
      "http://[::1]:8000/v1",
      "https://127.0.0.1/v1",
    ]) {
      expect(allowsEmptyLlmApiKey("openai", baseUrl)).toBe(true);
    }
  });

  it("rejects remote providers and lookalike hosts", () => {
    for (const [provider, baseUrl] of [
      ["openai", "https://api.openai.com/v1"],
      ["deepseek", "https://api.deepseek.com/v1"],
      ["openai", ""],
      ["openai", "http://127.0.0.1.evil.example/v1"],
      ["openai", "ftp://127.0.0.1/v1"],
    ]) {
      expect(allowsEmptyLlmApiKey(provider, baseUrl)).toBe(false);
    }
  });
});

describe("evaluateLocalSetupHealth for keyless local providers", () => {
  const readyModels = {
    fasterWhisperModels: [{ id: "small", label: "Small", downloaded: true }],
    ragModels: [{ key: "embedding", label: "bge-small-zh-v1.5", downloaded: true }],
  };

  it("marks lm_studio ready without a key when address and model are set", () => {
    const health = evaluateLocalSetupHealth({
      ui: {
        llmProvider: "lm_studio",
        openaiBaseUrl: "http://127.0.0.1:1234/v1",
        openaiModel: "qwen2.5-7b",
        hasOpenaiApiKey: false,
        asrProvider: "faster_whisper",
        asrModelQuality: "small",
        reasoningEffort: "none",
      },
      ...readyModels,
    });

    const llm = health.requiredItems.find((item) => item.id === "llm");
    expect(llm.status).toBe("ready");
    expect(llm.missingParts).toEqual([]);
    expect(llm.description).toContain("无需 API Key");
    expect(health.allRequiredReady).toBe(true);
  });

  it("marks a loopback openai endpoint ready without a persisted key", () => {
    const health = evaluateLocalSetupHealth({
      ui: {
        llmProvider: "openai",
        openaiBaseUrl: "http://127.0.0.1:3425/v1",
        openaiModel: "local-model",
        hasOpenaiApiKey: false,
        openaiApiKeyMasked: "",
        asrProvider: "faster_whisper",
        asrModelQuality: "small",
        reasoningEffort: "none",
      },
      ...readyModels,
    });

    expect(health.requiredItems.find((item) => item.id === "llm").status).toBe("ready");
    expect(health.allRequiredReady).toBe(true);
  });

  it("still requires an API key for a remote openai endpoint", () => {
    const health = evaluateLocalSetupHealth({
      ui: {
        llmProvider: "openai",
        openaiBaseUrl: "https://api.openai.com/v1",
        openaiModel: "gpt-4o-mini",
        hasOpenaiApiKey: false,
        asrProvider: "faster_whisper",
        asrModelQuality: "small",
        reasoningEffort: "none",
      },
      ...readyModels,
    });

    const llm = health.requiredItems.find((item) => item.id === "llm");
    expect(llm.status).toBe("missing");
    expect(llm.missingParts).toContain("API Key");
  });

  it("requires an interface address for local keyless providers", () => {
    const health = evaluateLocalSetupHealth({
      ui: {
        llmProvider: "hosted_vllm",
        openaiBaseUrl: "",
        openaiModel: "qwen2.5-7b",
        hasOpenaiApiKey: false,
        asrProvider: "faster_whisper",
        asrModelQuality: "small",
        reasoningEffort: "none",
      },
      ...readyModels,
    });

    const llm = health.requiredItems.find((item) => item.id === "llm");
    expect(llm.status).toBe("missing");
    expect(llm.missingParts).toContain("接口地址");
    expect(llm.missingParts).not.toContain("API Key");
  });

  it("still requires the Ollama address for Ollama", () => {
    const health = evaluateLocalSetupHealth({
      ui: {
        llmProvider: "ollama",
        openaiBaseUrl: "",
        openaiModel: "qwen2.5:7b",
        hasOpenaiApiKey: false,
        asrProvider: "faster_whisper",
        asrModelQuality: "small",
        reasoningEffort: "none",
      },
      ...readyModels,
    });

    expect(health.requiredItems.find((item) => item.id === "llm").missingParts).toContain("Ollama 地址");
  });
});

describe("evaluateLocalSetupHealth for cloud RAG and cloud-lite runtime", () => {
  it("marks cloud openai_compatible embedding ready without local fastembed models", () => {
    const health = evaluateLocalSetupHealth({
      ui: {
        llmProvider: "openai",
        openaiBaseUrl: "https://api.example.com/v1",
        openaiModel: "gpt-4o-mini",
        hasOpenaiApiKey: true,
        asrProvider: "aliyun_bailian",
        asrCloudModel: "paraformer-v2",
        hasAsrApiKey: true,
        ragEmbeddingProvider: "openai_compatible",
        ragEmbeddingEndpoint: "https://api.siliconflow.cn/v1/embeddings",
        ragEmbeddingModel: "BAAI/bge-m3",
        ragEmbeddingDimensions: null,
        hasRagEmbeddingApiKey: true,
        reasoningEffort: "none",
        runtimeCapabilities: {
          platform: "windows",
          accelerator: "nvidia",
          fasterWhisperAvailable: false,
          gpuEmbeddingAvailable: false,
          fastembedAvailable: false,
          onnxruntimeAvailable: false,
        },
      },
      fasterWhisperModels: [],
      ragModels: [{ key: "embedding", label: "bge-small-zh-v1.5", downloaded: false }],
    });

    const rag = health.requiredItems.find((item) => item.id === "rag");
    expect(rag.status).toBe("ready");
    expect(rag.summary).toContain("BAAI/bge-m3");
    expect(health.allRequiredReady).toBe(true);
    expect(health.overallStatus).toBe("ready");
  });

  it("reports missing fields for incomplete cloud embedding and guides cloud-lite users when fastembed is absent", () => {
    const incompleteCloud = evaluateLocalSetupHealth({
      ui: {
        llmProvider: "openai",
        openaiModel: "gpt-4o-mini",
        hasOpenaiApiKey: true,
        asrProvider: "aliyun_bailian",
        hasAsrApiKey: true,
        ragEmbeddingProvider: "openai_compatible",
        ragEmbeddingEndpoint: "https://api.siliconflow.cn/v1/embeddings",
        ragEmbeddingModel: "BAAI/bge-m3",
        ragEmbeddingDimensions: null,
        hasRagEmbeddingApiKey: false,
      },
      ragModels: [],
    });
    const ragCloud = incompleteCloud.requiredItems.find((item) => item.id === "rag");
    expect(ragCloud.status).toBe("missing");
    expect(ragCloud.summary).not.toContain("向量维度");
    expect(ragCloud.summary).toContain("API Key");

    const missingLocalEngine = evaluateLocalSetupHealth({
      ui: {
        llmProvider: "openai",
        openaiModel: "gpt-4o-mini",
        hasOpenaiApiKey: true,
        asrProvider: "faster_whisper",
        ragEmbeddingProvider: "fastembed",
        runtimeCapabilities: {
          platform: "windows",
          accelerator: "nvidia",
          fasterWhisperAvailable: false,
          gpuEmbeddingAvailable: false,
          fastembedAvailable: false,
          onnxruntimeAvailable: false,
        },
      },
      fasterWhisperModels: [],
      ragModels: [{ key: "embedding", label: "bge-small-zh-v1.5", downloaded: false }],
    });
    expect(missingLocalEngine.requiredItems.find((item) => item.id === "asr").recommendedModelId).toBeNull();
    expect(missingLocalEngine.requiredItems.find((item) => item.id === "rag").summary).toContain("云端 Embedding API");
  });
});
