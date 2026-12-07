import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { WorkspaceSettingsPanel } from "../../src/frontend/src/local-features/workspace/ui/WorkspaceSettingsPanel";
import { normalizeUiSettings } from "../../src/frontend/src/local-features/workspace/model/localUiNormalizer";

const baseUi = normalizeUiSettings({
  llmProvider: "openai",
  openaiBaseUrl: "https://api.example.com/v1",
  openaiModel: "gpt-4o-mini",
  hasOpenaiApiKey: true,
  openaiApiKeyMasked: "gpt-****abcd",
  asrProvider: "faster_whisper",
  asrModelQuality: "medium",
  reasoningEffort: "none",
});

const readyModels = {
  fasterWhisperModels: [{ id: "medium", label: "Medium", downloaded: true }],
  ragModels: [{ key: "embedding", label: "bge", downloaded: true }],
};

const originalScrollTo = Element.prototype.scrollTo;
beforeAll(() => {
  Element.prototype.scrollTo = function scrollTo() {};
});
afterAll(() => {
  Element.prototype.scrollTo = originalScrollTo;
});

function renderPanel({ initialTab, uiOverrides = {}, props = {} } = {}) {
  function Harness() {
    const [ui, setUi] = useState(() => normalizeUiSettings({ ...baseUi, ...uiOverrides }));
    return (
      <WorkspaceSettingsPanel
        ui={ui}
        initialTab={initialTab}
        onChangeSetting={(key, value) => setUi((prev) => normalizeUiSettings({ ...prev, [key]: value }))}
        onClose={vi.fn()}
        onLoadLatestLegacyMigrationRun={() => Promise.resolve(null)}
        {...readyModels}
        {...props}
      />
    );
  }
  render(<Harness />);
}

describe("Control Center tablist accessibility", () => {
  it("exposes APG tab/tabpanel semantics with a single roving tab stop", () => {
    renderPanel({ initialTab: "general" });

    const tablist = screen.getByRole("tablist", { name: "控制中心分区" });
    expect(tablist).toHaveAttribute("aria-orientation", "vertical");

    const general = screen.getByRole("tab", { name: "常规与显示" });
    expect(general).toHaveAttribute("id", "settings-tab-general");
    expect(general).toHaveAttribute("aria-controls", "settings-tabpanel-general");
    expect(general).toHaveAttribute("tabindex", "0");

    const setup = screen.getByRole("tab", { name: /快速配置/ });
    expect(setup).toHaveAttribute("id", "settings-tab-setup");
    expect(setup).toHaveAttribute("aria-controls", "settings-tabpanel-setup");
    expect(setup).toHaveAttribute("tabindex", "-1");

    const panel = screen.getByRole("tabpanel");
    expect(panel).toHaveAttribute("id", "settings-tabpanel-general");
    expect(panel).toHaveAttribute("aria-labelledby", "settings-tab-general");
  });

  it("moves and activates tabs with ArrowDown/ArrowUp/Home/End", () => {
    renderPanel({ initialTab: "general" });
    const general = screen.getByRole("tab", { name: "常规与显示" });
    general.focus();

    fireEvent.keyDown(general, { key: "ArrowDown" });
    const ai = screen.getByRole("tab", { name: "AI 总结能力" });
    expect(ai).toHaveAttribute("aria-selected", "true");
    expect(ai).toHaveAttribute("tabindex", "0");
    expect(ai).toHaveFocus();
    expect(screen.getByRole("tabpanel")).toHaveAttribute("id", "settings-tabpanel-ai");
    expect(screen.getByRole("tabpanel")).toHaveAttribute("aria-labelledby", "settings-tab-ai");

    fireEvent.keyDown(ai, { key: "End" });
    const update = screen.getByRole("tab", { name: "应用更新" });
    expect(update).toHaveAttribute("aria-selected", "true");
    expect(update).toHaveFocus();

    fireEvent.keyDown(update, { key: "Home" });
    const setup = screen.getByRole("tab", { name: /快速配置/ });
    expect(setup).toHaveAttribute("aria-selected", "true");
    expect(setup).toHaveFocus();

    fireEvent.keyDown(setup, { key: "ArrowUp" });
    expect(screen.getByRole("tab", { name: "应用更新" })).toHaveFocus();
  });

  it("ignores unrelated keys so typing is not hijacked", () => {
    renderPanel({ initialTab: "general" });
    const general = screen.getByRole("tab", { name: "常规与显示" });
    general.focus();

    fireEvent.keyDown(general, { key: "Enter" });
    expect(general).toHaveAttribute("aria-selected", "true");
    expect(general).toHaveFocus();
  });
});

describe("Control Center ASR save wiring", () => {
  const aliyunUi = {
    asrProvider: "aliyun_bailian",
    asrBaseUrl: "https://dashscope.aliyuncs.com",
    asrCloudModel: "paraformer-v2",
    hasAsrApiKey: false,
    asrApiKeyMasked: "",
  };

  it("treats base-URL blur/Enter as an implicit save", () => {
    const onSaveAsrSettings = vi.fn();
    renderPanel({
      initialTab: "ai",
      uiOverrides: aliyunUi,
      props: { onSaveAsrSettings },
    });

    const baseUrl = screen.getByPlaceholderText("https://dashscope.aliyuncs.com");
    fireEvent.blur(baseUrl);
    expect(onSaveAsrSettings).toHaveBeenLastCalledWith({ includeAsrApiKey: false });

    fireEvent.keyDown(baseUrl, { key: "Enter" });
    expect(onSaveAsrSettings).toHaveBeenLastCalledWith({ includeAsrApiKey: false });
    expect(onSaveAsrSettings).toHaveBeenCalledTimes(2);
  });

  it("treats the ASR key Enter and 保存 button as explicit saves", () => {
    const onSaveAsrSettings = vi.fn();
    renderPanel({
      initialTab: "ai",
      uiOverrides: aliyunUi,
      props: { onSaveAsrSettings },
    });

    const keyInput = screen.getByPlaceholderText("填写 DASHSCOPE_API_KEY");
    fireEvent.keyDown(keyInput, { key: "Enter" });
    expect(onSaveAsrSettings).toHaveBeenLastCalledWith({ includeAsrApiKey: true });

    fireEvent.click(screen.getByRole("button", { name: "保存" }));
    expect(onSaveAsrSettings).toHaveBeenLastCalledWith({ includeAsrApiKey: true });
    expect(onSaveAsrSettings).toHaveBeenCalledTimes(2);
  });
});
