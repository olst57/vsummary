import { describe, expect, it } from "vitest";
import { evaluateLocalSetupHealth } from "../../src/frontend/src/local-features/workspace/model/localSetupHealth";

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

  it("raises a speed advisory when reasoningEffort is high", () => {
    const health = evaluateLocalSetupHealth({
      ui: {
        llmProvider: "openai",
        openaiBaseUrl: "https://api.example.com/v1",
        openaiModel: "agnes-2.5-flash",
        hasOpenaiApiKey: true,
        asrProvider: "faster_whisper",
        asrModelQuality: "large-v3-turbo",
        reasoningEffort: "high",
      },
      fasterWhisperModels: [{ id: "large-v3-turbo", label: "Large V3 Turbo", downloaded: true }],
      ragModels: [{ key: "embedding", label: "bge-small-zh-v1.5", downloaded: true }],
    });

    expect(health.allRequiredReady).toBe(true);
    expect(health.warningCount).toBe(1);
    expect(health.overallStatus).toBe("warning");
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
