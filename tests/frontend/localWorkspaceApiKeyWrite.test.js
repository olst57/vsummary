import { describe, expect, it } from "vitest";
import { createLocalWorkspaceApi } from "../../src/frontend/src/local-features/api/localWorkspaceApi";

function createApi() {
  const calls = [];
  const coreApi = {
    async fetchJson(path, options = {}) {
      calls.push({
        path,
        method: options.method ?? "GET",
        body: options.body ? JSON.parse(options.body) : null,
      });
      if (path === "/api/provider-settings") {
        return {
          llm_provider: "openai",
          openai_base_url: "https://api.example.com/v1",
          openai_model: "gpt-4o-mini",
          has_openai_api_key: false,
          openai_api_key_masked: "",
          hf_endpoint: "https://hf-mirror.com",
        };
      }
      if (path === "/api/settings") {
        return {};
      }
      throw new Error(`unexpected request: ${path}`);
    },
    toProgressSnapshot: (snapshot) => snapshot,
    loadProviderUsage: async () => ({ usage: [] }),
  };
  const api = createLocalWorkspaceApi(coreApi, {
    desktopBridge: { isDesktop: () => false },
  });
  return { api, calls };
}

const providerSettings = {
  llmProvider: "openai",
  openaiBaseUrl: "https://api.example.com/v1",
  openaiModel: "gpt-4o-mini",
  openaiApiKey: "sk-partial-draft",
  hfEndpoint: "https://hf-mirror.com",
};

const workspaceSettings = {
  theme: "light",
  asrProvider: "aliyun_bailian",
  asrCloudModel: "paraformer-v2",
  asrBaseUrl: "https://dashscope.aliyuncs.com",
  asrApiKey: "sk-asr-partial-draft",
};

describe("local workspace API key writes", () => {
  it("implicit provider saves never send the in-progress key draft", async () => {
    const { api, calls } = createApi();
    await api.updateProviderSettings(providerSettings);

    expect(calls).toHaveLength(1);
    expect(calls[0].path).toBe("/api/provider-settings");
    expect(calls[0].body.openai_api_key).toBeNull();
    expect(calls[0].body.openai_base_url).toBe("https://api.example.com/v1");
  });

  it("explicit key saves send the draft", async () => {
    const { api, calls } = createApi();
    await api.updateProviderSettings(providerSettings, { includeApiKey: true });

    expect(calls[0].body.openai_api_key).toBe("sk-partial-draft");
  });

  it("implicit workspace saves never send the in-progress ASR draft", async () => {
    const { api, calls } = createApi();
    await api.updateWorkspaceSettings(workspaceSettings);

    expect(calls).toHaveLength(1);
    expect(calls[0].path).toBe("/api/settings");
    expect(calls[0].body.asr_api_key).toBeNull();
    expect(calls[0].body.asr_provider).toBe("aliyun_bailian");
  });

  it("explicit ASR saves send the draft", async () => {
    const { api, calls } = createApi();
    await api.updateWorkspaceSettings(workspaceSettings, { includeAsrApiKey: true });

    expect(calls[0].body.asr_api_key).toBe("sk-asr-partial-draft");
  });
});
