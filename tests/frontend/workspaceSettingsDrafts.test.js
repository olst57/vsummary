import { describe, expect, it } from "vitest";
import { workspaceReducer } from "../../src/frontend/packages/workspace-ui/src/workspace/model/workspaceReducer";

function buildState(uiOverrides = {}) {
  return {
    ui: {
      llmProvider: "openai",
      openaiBaseUrl: "http://127.0.0.1:3425/v1",
      openaiModel: "group/hy4-flash",
      openaiApiKey: "",
      hasOpenaiApiKey: false,
      openaiApiKeyMasked: "",
      asrApiKey: "",
      hasAsrApiKey: false,
      asrApiKeyMasked: "",
      ...uiOverrides,
    },
  };
}

describe("workspace settings draft protection", () => {
  it("keeps a typed OpenAI key when a passive provider reload lands", () => {
    const state = buildState({ openaiApiKey: "sk-typed" });
    const next = workspaceReducer(state, {
      type: "provider_settings_loaded",
      preserveDrafts: true,
      settings: {
        llmProvider: "openai",
        openaiBaseUrl: "http://127.0.0.1:3425/v1",
        openaiModel: "group/hy4-flash",
        openaiApiKey: "",
        hasOpenaiApiKey: false,
        openaiApiKeyMasked: "",
      },
    });

    expect(next.ui.openaiApiKey).toBe("sk-typed");
    expect(next.ui.openaiBaseUrl).toBe("http://127.0.0.1:3425/v1");
  });

  it("still applies persisted flags while preserving the draft", () => {
    const state = buildState({ openaiApiKey: "sk-typed" });
    const next = workspaceReducer(state, {
      type: "workspace_settings_loaded",
      preserveDrafts: true,
      settings: {
        openaiApiKey: "",
        hasOpenaiApiKey: true,
        openaiApiKeyMasked: "sk-...abcd",
      },
    });

    expect(next.ui.openaiApiKey).toBe("sk-typed");
    expect(next.ui.hasOpenaiApiKey).toBe(true);
    expect(next.ui.openaiApiKeyMasked).toBe("sk-...abcd");
  });

  it("keeps a typed ASR key when an unrelated settings save lands", () => {
    const state = buildState({ asrApiKey: "sk-asr-typed" });
    const next = workspaceReducer(state, {
      type: "workspace_settings_loaded",
      preserveDrafts: true,
      settings: { asrApiKey: "", reasoningEffort: "low" },
    });

    expect(next.ui.asrApiKey).toBe("sk-asr-typed");
    expect(next.ui.reasoningEffort).toBe("low");
  });

  it("clears the draft on an explicit save response (no preserveDrafts)", () => {
    const state = buildState({ openaiApiKey: "sk-typed" });
    const next = workspaceReducer(state, {
      type: "workspace_settings_loaded",
      settings: {
        openaiApiKey: "",
        hasOpenaiApiKey: true,
        openaiApiKeyMasked: "sk-...abcd",
      },
    });

    expect(next.ui.openaiApiKey).toBe("");
    expect(next.ui.hasOpenaiApiKey).toBe(true);
  });

  it("preserves only the key the request did not persist", () => {
    const state = buildState({ openaiApiKey: "sk-openai-draft", asrApiKey: "sk-asr-draft" });
    const next = workspaceReducer(state, {
      type: "workspace_settings_loaded",
      preserveDrafts: { asrApiKey: true },
      settings: { openaiApiKey: "", asrApiKey: "" },
    });

    expect(next.ui.openaiApiKey).toBe("");
    expect(next.ui.asrApiKey).toBe("sk-asr-draft");
  });
});
