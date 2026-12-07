import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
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

// jsdom does not implement scrolling; the panel resets the scroller on tab change.
const originalScrollTo = Element.prototype.scrollTo;
beforeAll(() => {
  Element.prototype.scrollTo = function scrollTo() {};
});
afterAll(() => {
  Element.prototype.scrollTo = originalScrollTo;
});

function renderPanel({ initialTab, props = {} } = {}) {
  function Harness() {
    const [ui, setUi] = useState(baseUi);
    return (
      <WorkspaceSettingsPanel
        ui={ui}
        initialTab={initialTab}
        onChangeSetting={(key, value) => setUi((prev) => normalizeUiSettings({ ...prev, [key]: value }))}
        onClose={vi.fn()}
        {...props}
      />
    );
  }
  render(<Harness />);
}

describe("Control Center download progress", () => {
  it("shows the active ASR model's own progress on the setup tab", () => {
    renderPanel({
      initialTab: "setup",
      props: {
        fasterWhisperModels: [
          { id: "medium", label: "Medium", downloaded: false, status: "running", progress: null },
        ],
        modelDownloadsById: { medium: { status: "running", progress: 42, error: null } },
        downloadingModelId: "medium",
        modelDownloadStatus: "running",
        // Another download's scalar must not leak onto this card.
        modelDownloadProgress: 99,
        ragModels: [{ key: "embedding", downloaded: true }],
      },
    });

    expect(screen.getByText(/正在下载语音模型（42%）/)).toBeInTheDocument();
    expect(screen.queryByText(/正在下载语音模型（99%）/)).not.toBeInTheDocument();
  });

  it("does not show another model's scalar progress on an idle AI-tab row", () => {
    renderPanel({
      initialTab: "ai",
      props: {
        fasterWhisperModels: [
          { id: "medium", label: "Medium", downloaded: false, status: "running", progress: 25 },
          { id: "large-v3", label: "Large", downloaded: false, status: "idle", progress: null },
        ],
        modelDownloadsById: { medium: { status: "running", progress: 25, error: null } },
        downloadingModelId: "large-v3",
        modelDownloadStatus: "running",
        modelDownloadProgress: 77,
        ragModels: [{ key: "embedding", downloaded: true }],
      },
    });

    expect(screen.getByText(/正在下载\.\.\. 25%/)).toBeInTheDocument();
    expect(screen.getByText(/正在下载\.\.\. 77%/)).toBeInTheDocument();
  });
});
