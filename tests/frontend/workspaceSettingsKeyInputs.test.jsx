import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { WorkspaceSettingsPanel } from "../../src/frontend/src/local-features/workspace/ui/WorkspaceSettingsPanel";
import { normalizeUiSettings } from "../../src/frontend/src/local-features/workspace/model/localUiNormalizer";

const baseUi = normalizeUiSettings({
  llmProvider: "openai",
  openaiBaseUrl: "https://api.example.com/v1",
  openaiModel: "gpt-4o-mini",
  openaiApiKey: "",
  hasOpenaiApiKey: false,
  asrProvider: "faster_whisper",
  asrModelQuality: "medium",
  reasoningEffort: "none",
});

const downloadedWhisperModels = [
  { id: "medium", label: "Medium", downloaded: true, recommended: true, status: "idle" },
];
const downloadedRagModels = [{ key: "embedding", label: "bge-small-zh-v1.5", downloaded: true }];

function renderPanel({ initialTab = "general", uiOverrides = {}, props = {} } = {}) {
  const onChangeSetting = vi.fn();
  function Harness() {
    const [ui, setUi] = useState(() => normalizeUiSettings({ ...baseUi, ...uiOverrides }));
    return (
      <WorkspaceSettingsPanel
        ui={ui}
        initialTab={initialTab}
        fasterWhisperModels={downloadedWhisperModels}
        ragModels={downloadedRagModels}
        onChangeSetting={(key, value) => {
          onChangeSetting(key, value);
          setUi((prev) => normalizeUiSettings({ ...prev, [key]: value }));
        }}
        onClose={vi.fn()}
        {...props}
      />
    );
  }
  render(<Harness />);
  return { onChangeSetting };
}

const aliyunUi = {
  asrProvider: "aliyun_bailian",
  hasAsrApiKey: true,
  asrApiKeyMasked: "sk-a****wxyz",
  asrApiKey: "",
};

const originalScrollTo = Element.prototype.scrollTo;
beforeAll(() => {
  Element.prototype.scrollTo = function scrollTo() {};
});
afterAll(() => {
  Element.prototype.scrollTo = originalScrollTo;
});

describe("Control Center key inputs", () => {
  it("binds the ASR key field to the draft, never the persisted mask", () => {
    const { onChangeSetting } = renderPanel({ initialTab: "providers#asr", uiOverrides: aliyunUi });

    const input = screen.getByPlaceholderText(/已保存：sk-a\*\*\*\*wxyz/);
    expect(input.value).toBe("");

    fireEvent.change(input, { target: { value: "sk-new" } });

    expect(input.value).toBe("sk-new");
    expect(onChangeSetting).toHaveBeenLastCalledWith("asrApiKey", "sk-new");
    expect(
      onChangeSetting.mock.calls.some(([, value]) => String(value).includes("*")),
    ).toBe(false);
  });

  it("saves the ASR key only on the explicit action", () => {
    const onSaveAsrSettings = vi.fn();
    renderPanel({ initialTab: "providers#asr", uiOverrides: aliyunUi, props: { onSaveAsrSettings } });

    const input = screen.getByPlaceholderText(/已保存：sk-a\*\*\*\*wxyz/);
    fireEvent.change(input, { target: { value: "sk-new" } });
    expect(onSaveAsrSettings).not.toHaveBeenCalled();

    fireEvent.keyDown(input, { key: "Enter" });
    expect(onSaveAsrSettings).toHaveBeenCalledTimes(1);
  });

  it("routes from Setup LLM card to providers#llm and keeps the key editor mounted while typing", () => {
    const onSaveApiKey = vi.fn();
    const onSaveProviderSettings = vi.fn();
    renderPanel({ props: { onSaveApiKey, onSaveProviderSettings } });

    // Setup unready LLM card converges to a pure jump button
    const jumpBtn = screen.getByRole("button", { name: /前往填写大模型接口与 API Key/ });
    fireEvent.click(jumpBtn);

    const input = screen.getByPlaceholderText("sk-...");
    fireEvent.change(input, { target: { value: "sk-typed" } });

    expect(input).toBeInTheDocument();
    expect(input.value).toBe("sk-typed");
    expect(screen.getByRole("button", { name: "保存 Key" })).toBeEnabled();

    fireEvent.click(screen.getByRole("button", { name: "保存 Key" }));
    expect(onSaveApiKey).toHaveBeenCalledTimes(1);
    expect(onSaveProviderSettings).not.toHaveBeenCalled();
  });

  it("saves provider text fields on blur without calling onSaveApiKey", () => {
    const onSaveApiKey = vi.fn();
    const onSaveProviderSettings = vi.fn();
    renderPanel({
      initialTab: "providers#llm",
      props: { onSaveApiKey, onSaveProviderSettings },
    });

    const baseUrlInput = screen.getByLabelText("API 根地址");
    fireEvent.blur(baseUrlInput);
    expect(onSaveProviderSettings).toHaveBeenCalledTimes(1);
    expect(onSaveApiKey).not.toHaveBeenCalled();
  });

  it("dismisses the reset confirmation on Escape without closing the panel", () => {
    const onClose = vi.fn();
    renderPanel({ props: { onClose } });

    fireEvent.click(screen.getByRole("button", { name: "恢复默认设置" }));
    expect(screen.getByText("恢复默认设置？")).toBeInTheDocument();

    fireEvent.keyDown(screen.getByRole("button", { name: "取消" }), { key: "Escape" });
    expect(onClose).not.toHaveBeenCalled();

    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("shows failure feedback and preserves UnsavedBadge when LLM key or provider save fails", async () => {
    const onSaveApiKey = vi.fn().mockResolvedValue({ ok: false, message: "后端写入 .env 失败" });
    const onSaveProviderSettings = vi
      .fn()
      .mockResolvedValue({ ok: false, message: "模型接口地址必须包含 http:// 或 https://。" });
    renderPanel({
      initialTab: "providers#llm",
      props: { onSaveApiKey, onSaveProviderSettings },
    });

    const baseUrlInput = screen.getByLabelText("API 根地址");
    fireEvent.change(baseUrlInput, { target: { value: "invalid-url" } });
    expect(screen.getByText("未保存更改")).toBeInTheDocument();

    fireEvent.blur(baseUrlInput);
    await waitFor(() => expect(onSaveProviderSettings).toHaveBeenCalledTimes(1));
    expect(screen.getByText("未保存更改")).toBeInTheDocument();

    const keyInput = screen.getByPlaceholderText("sk-...");
    fireEvent.change(keyInput, { target: { value: "sk-fail" } });
    fireEvent.click(screen.getByRole("button", { name: "保存 Key" }));

    expect(await screen.findByText("后端写入 .env 失败")).toBeInTheDocument();
    expect(screen.queryByText(/API Key 已保存/)).not.toBeInTheDocument();
  });

  it("shows failure feedback and preserves UnsavedBadge when ASR save fails", async () => {
    const onSaveAsrSettings = vi
      .fn()
      .mockResolvedValue({ ok: false, message: "ASR API 地址必须包含 http:// 或 https://。" });
    renderPanel({
      initialTab: "providers#asr",
      uiOverrides: { asrProvider: "aliyun_bailian", asrBaseUrl: "https://dashscope.aliyuncs.com" },
      props: { onSaveAsrSettings },
    });

    const urlInput = screen.getByPlaceholderText("https://dashscope.aliyuncs.com");
    fireEvent.change(urlInput, { target: { value: "bad-asr-url" } });
    expect(screen.getByText("未保存更改")).toBeInTheDocument();

    fireEvent.blur(urlInput);
    expect(await screen.findByText("ASR API 地址必须包含 http:// 或 https://。")).toBeInTheDocument();
    expect(screen.getByText("未保存更改")).toBeInTheDocument();
    expect(screen.queryByText(/ASR 配置已保存/)).not.toBeInTheDocument();
  });
});
