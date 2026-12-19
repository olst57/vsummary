import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { AsrSection } from "@src/local-features/workspace/ui/settings/AsrSection";
import { LlmSection } from "@src/local-features/workspace/ui/settings/LlmSection";
import { RuntimeTab } from "@src/local-features/workspace/ui/settings/RuntimeTab";

describe("IME guard on settings Enter handlers", () => {
  it("does not save ASR settings while an IME composition is active", () => {
    const onSaveAsrSettings = vi.fn().mockResolvedValue({ ok: true });
    render(
      <AsrSection
        ui={{
          asrProvider: "aliyun_bailian",
          asrBaseUrl: "https://dashscope.aliyuncs.com",
          asrApiKey: "",
          asrApiKeyMasked: "",
          asrCloudModel: "paraformer-v2",
          hasAsrApiKey: false,
          transcriptionMode: "automatic",
          asrModelQuality: "medium",
        }}
        onSaveAsrSettings={onSaveAsrSettings}
      />,
    );

    const baseUrlInput = screen.getByPlaceholderText("https://dashscope.aliyuncs.com");
    fireEvent.keyDown(baseUrlInput, { key: "Enter", isComposing: true });
    fireEvent.keyDown(baseUrlInput, { key: "Enter", keyCode: 229 });
    expect(onSaveAsrSettings).not.toHaveBeenCalled();

    fireEvent.keyDown(baseUrlInput, { key: "Enter" });
    expect(onSaveAsrSettings).toHaveBeenLastCalledWith({ includeAsrApiKey: false });

    const keyInput = screen.getByPlaceholderText("填写 DASHSCOPE_API_KEY");
    fireEvent.keyDown(keyInput, { key: "Enter", isComposing: true });
    fireEvent.keyDown(keyInput, { key: "Enter", keyCode: 229 });
    expect(onSaveAsrSettings).toHaveBeenCalledTimes(1);

    fireEvent.keyDown(keyInput, { key: "Enter" });
    expect(onSaveAsrSettings).toHaveBeenLastCalledWith({ includeAsrApiKey: true });
    expect(onSaveAsrSettings).toHaveBeenCalledTimes(2);
  });

  it("does not save LLM provider fields or the API key during IME composition", () => {
    const onSaveProviderSettings = vi.fn().mockResolvedValue({ ok: true });
    const onSaveApiKey = vi.fn().mockResolvedValue({ ok: true });
    render(
      <LlmSection
        ui={{
          llmProvider: "openai",
          openaiBaseUrl: "https://api.example.com/v1",
          openaiModel: "gpt-4o-mini",
          openaiApiKey: "sk-draft",
          openaiApiKeyMasked: "",
          hasOpenaiApiKey: false,
          reasoningEffort: "none",
          webSearchEnabled: false,
        }}
        onSaveProviderSettings={onSaveProviderSettings}
        onSaveApiKey={onSaveApiKey}
      />,
    );

    const baseUrlInput = screen.getByLabelText("API 根地址");
    fireEvent.keyDown(baseUrlInput, { key: "Enter", isComposing: true });
    fireEvent.keyDown(baseUrlInput, { key: "Enter", keyCode: 229 });
    expect(onSaveProviderSettings).not.toHaveBeenCalled();

    fireEvent.keyDown(baseUrlInput, { key: "Enter" });
    expect(onSaveProviderSettings).toHaveBeenCalledTimes(1);

    const modelInput = screen.getByLabelText("模型名称");
    fireEvent.keyDown(modelInput, { key: "Enter", isComposing: true });
    expect(onSaveProviderSettings).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(modelInput, { key: "Enter" });
    expect(onSaveProviderSettings).toHaveBeenCalledTimes(2);

    const keyInput = screen.getByLabelText("API Key");
    fireEvent.keyDown(keyInput, { key: "Enter", isComposing: true });
    fireEvent.keyDown(keyInput, { key: "Enter", keyCode: 229 });
    expect(onSaveApiKey).not.toHaveBeenCalled();

    fireEvent.keyDown(keyInput, { key: "Enter" });
    expect(onSaveApiKey).toHaveBeenCalledTimes(1);
  });

  it("does not commit the HuggingFace mirror endpoint during IME composition", () => {
    const onSaveProviderSettings = vi.fn().mockResolvedValue({ ok: true });
    render(
      <RuntimeTab
        ui={{ asrProvider: "faster_whisper", hfEndpoint: "https://huggingface.co" }}
        onSaveProviderSettings={onSaveProviderSettings}
      />,
    );

    const mirrorInput = screen.getByLabelText("HuggingFace 镜像地址");
    fireEvent.keyDown(mirrorInput, { key: "Enter", isComposing: true });
    fireEvent.keyDown(mirrorInput, { key: "Enter", keyCode: 229 });
    expect(onSaveProviderSettings).not.toHaveBeenCalled();

    fireEvent.keyDown(mirrorInput, { key: "Enter" });
    expect(onSaveProviderSettings).toHaveBeenCalledTimes(1);
  });
});
