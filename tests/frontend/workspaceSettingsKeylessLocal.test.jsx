import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { WorkspaceSettingsPanel } from "../../src/frontend/src/local-features/workspace/ui/WorkspaceSettingsPanel";
import { normalizeUiSettings } from "../../src/frontend/src/local-features/workspace/model/localUiNormalizer";

const downloadedWhisperModels = [
  { id: "medium", label: "Medium", downloaded: true, recommended: true, status: "idle" },
];
const downloadedRagModels = [{ key: "embedding", label: "bge-small-zh-v1.5", downloaded: true }];

const originalScrollTo = Element.prototype.scrollTo;
beforeAll(() => {
  Element.prototype.scrollTo = function scrollTo() {};
});
afterAll(() => {
  Element.prototype.scrollTo = originalScrollTo;
});

function renderPanel({ initialTab = "general", uiOverrides = {}, props = {} } = {}) {
  function Harness() {
    const [ui, setUi] = useState(() => ({
      ...normalizeUiSettings({
        asrProvider: "faster_whisper",
        asrModelQuality: "medium",
        reasoningEffort: "none",
      }),
      ...uiOverrides,
    }));
    return (
      <WorkspaceSettingsPanel
        ui={ui}
        initialTab={initialTab}
        fasterWhisperModels={downloadedWhisperModels}
        ragModels={downloadedRagModels}
        onChangeSetting={(key, value) => setUi((prev) => ({ ...prev, [key]: value }))}
        onClose={vi.fn()}
        {...props}
      />
    );
  }
  render(<Harness />);
}

describe("Control Center keyless local providers & Setup jump convergence", () => {
  it("keeps the API Key field visible but optional for lm_studio", () => {
    renderPanel({
      initialTab: "keys",
      uiOverrides: {
        llmProvider: "lm_studio",
        openaiBaseUrl: "http://127.0.0.1:1234/v1",
        openaiModel: "qwen2.5-7b",
        hasOpenaiApiKey: false,
        openaiApiKey: "",
      },
    });

    expect(screen.getByText("可选")).toBeInTheDocument();
    expect(screen.getByPlaceholderText("可选（本地服务通常无需 API Key）")).toBeInTheDocument();
    expect(screen.getByText(/本地\/兼容服务通常无需 API Key/)).toBeInTheDocument();
  });

  it("keeps the API Key field visible but optional for a loopback openai endpoint", () => {
    renderPanel({
      initialTab: "keys",
      uiOverrides: {
        llmProvider: "openai",
        openaiBaseUrl: "http://localhost:8000/v1",
        openaiModel: "local-model",
        hasOpenaiApiKey: false,
        openaiApiKey: "",
      },
    });

    expect(screen.getByPlaceholderText("可选（本地服务通常无需 API Key）")).toBeInTheDocument();
  });

  it("still requires the key UI for a remote openai endpoint", () => {
    renderPanel({
      initialTab: "keys",
      uiOverrides: {
        llmProvider: "openai",
        openaiBaseUrl: "https://api.openai.com/v1",
        openaiModel: "gpt-4o-mini",
        hasOpenaiApiKey: false,
        openaiApiKey: "",
      },
    });

    expect(screen.getByText("未配置")).toBeInTheDocument();
    expect(screen.getByPlaceholderText("sk-...")).toBeInTheDocument();
    expect(screen.queryByPlaceholderText("可选（本地服务通常无需 API Key）")).not.toBeInTheDocument();
  });

  it("hides the API Key row for ollama as before", () => {
    renderPanel({
      initialTab: "keys",
      uiOverrides: {
        llmProvider: "ollama",
        openaiBaseUrl: "http://127.0.0.1:11434",
        openaiModel: "qwen2.5:7b",
        hasOpenaiApiKey: false,
        openaiApiKey: "",
      },
    });

    expect(screen.queryByText("API Key")).not.toBeInTheDocument();
    expect(screen.queryByPlaceholderText("sk-...")).not.toBeInTheDocument();
  });

  it("converges unready Setup LLM & cloud RAG cards to pure jump buttons", () => {
    renderPanel({
      initialTab: "setup",
      uiOverrides: {
        llmProvider: "lm_studio",
        openaiBaseUrl: "",
        openaiModel: "",
        hasOpenaiApiKey: false,
        openaiApiKey: "",
        ragEmbeddingProvider: "openai_compatible",
        ragEmbeddingEndpoint: "",
        ragEmbeddingModel: "",
        hasRagEmbeddingApiKey: false,
      },
    });

    const llmJump = screen.getByRole("button", { name: /前往填写大模型接口/ });
    const ragJump = screen.getByRole("button", { name: /前往填写云端向量配置/ });
    expect(llmJump).toBeInTheDocument();
    expect(ragJump).toBeInTheDocument();
    expect(screen.queryByLabelText("Embedding 完整接口地址")).not.toBeInTheDocument();

    fireEvent.click(llmJump);
    expect(screen.getByPlaceholderText("可选（本地服务通常无需 API Key）")).toBeInTheDocument();
  });

  it("does not show a Test button on ready local FastEmbed RAG card in Setup", () => {
    renderPanel({
      initialTab: "setup",
      uiOverrides: {
        llmProvider: "lm_studio",
        openaiBaseUrl: "http://127.0.0.1:1234/v1",
        openaiModel: "qwen2.5-7b",
        ragEmbeddingProvider: "fastembed",
      },
      props: {
        onTestProviderConnection: vi.fn(),
        onTestRagEmbeddingConnection: vi.fn(),
      },
    });

    expect(screen.getByRole("button", { name: /测试 大模型接口/ })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /测试 知识检索向量模型/ })).not.toBeInTheDocument();
  });
});
