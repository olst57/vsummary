import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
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

// jsdom does not implement scrolling; the panel resets the scroller on tab change.
const originalScrollTo = Element.prototype.scrollTo;
beforeAll(() => {
  Element.prototype.scrollTo = function scrollTo() {};
});
afterAll(() => {
  Element.prototype.scrollTo = originalScrollTo;
});

describe("Control Center key inputs", () => {
  it("binds the ASR key field to the draft, never the persisted mask", () => {
    const { onChangeSetting } = renderPanel({ initialTab: "ai", uiOverrides: aliyunUi });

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
    renderPanel({ initialTab: "ai", uiOverrides: aliyunUi, props: { onSaveAsrSettings } });

    const input = screen.getByPlaceholderText(/已保存：sk-a\*\*\*\*wxyz/);
    fireEvent.change(input, { target: { value: "sk-new" } });
    expect(onSaveAsrSettings).not.toHaveBeenCalled();

    fireEvent.keyDown(input, { key: "Enter" });
    expect(onSaveAsrSettings).toHaveBeenCalledTimes(1);
  });

  it("keeps the quick-setup editor mounted while a key draft is typed", () => {
    const onSaveApiKey = vi.fn();
    const onSaveProviderSettings = vi.fn();
    renderPanel({ props: { onSaveApiKey, onSaveProviderSettings } });

    const input = screen.getByPlaceholderText(/输入 API Key/);
    fireEvent.change(input, { target: { value: "sk-typed" } });

    expect(input).toBeInTheDocument();
    expect(input.value).toBe("sk-typed");
    expect(screen.getByRole("button", { name: "保存接口与 Key" })).toBeEnabled();

    fireEvent.click(screen.getByRole("button", { name: "保存接口与 Key" }));
    expect(onSaveApiKey).toHaveBeenCalledTimes(1);
    expect(onSaveProviderSettings).not.toHaveBeenCalled();
  });

  it("uses the provider-settings save when no key draft exists", () => {
    const onSaveApiKey = vi.fn();
    const onSaveProviderSettings = vi.fn();
    renderPanel({ props: { onSaveApiKey, onSaveProviderSettings } });

    fireEvent.click(screen.getByRole("button", { name: "保存接口与 Key" }));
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
});
