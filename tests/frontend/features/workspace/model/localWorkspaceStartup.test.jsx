import { act, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { WorkspaceApp } from "@workspace/runtime/WorkspaceApplication";
import { createLocalWorkspaceEffects } from "@src/local-features/workspace/model/LocalWorkspaceEffects";
import { defaultLocalUiSettings } from "@src/local-features/workspace/model/localUiSettings";
import { createApplicationUpdateStore } from "@src/local-features/workspace/model/applicationUpdate";

vi.mock("@workspace/workspace/ui/WorkspacePage", () => ({
  WorkspacePage: ({ page }) => (
    <output aria-label="workspace state">{JSON.stringify({
      theme: page.shell.ui.theme,
      ragModels: page.generation.ragModels,
      asrModels: page.generation.fasterWhisperModels,
      error: page.shell.state.error,
    })}</output>
  ),
}));

describe("Local workspace startup", () => {
  it("loads local settings and models into the live controller after backend readiness", async () => {
    let markBackendReady;
    const health = new Promise((resolve) => { markBackendReady = resolve; });
    const ragModels = [{ key: "embedding", status: "completed", downloaded: true }];
    const asrModels = [{ id: "large-v3-turbo", downloaded: true }];
    const localApi = {
      loadApplicationUpdateStatus: vi.fn().mockResolvedValue({ installationKind: "source" }),
      loadWorkspaceSettings: vi.fn().mockResolvedValue({ ...defaultLocalUiSettings, theme: "dark" }),
      loadRagModels: vi.fn().mockResolvedValue(ragModels),
      loadFasterWhisperModels: vi.fn().mockResolvedValue(asrModels),
    };
    const host = {
      api: {
        checkBackendHealth: vi.fn(() => health),
        loadWorkspaceLibrary: vi.fn().mockResolvedValue({ workspace: { id: "local", title: "Local" }, series: [] }),
        loadAgentMemoryStatus: vi.fn().mockResolvedValue({ status: "idle" }),
        dispose: vi.fn(),
      },
      storage: window.localStorage,
      applicationUpdate: createApplicationUpdateStore(),
      initialUi: defaultLocalUiSettings,
      Effects: createLocalWorkspaceEffects(localApi),
    };

    const view = render(<WorkspaceApp host={host} />);
    expect(localApi.loadRagModels).not.toHaveBeenCalled();
    expect(localApi.loadApplicationUpdateStatus).not.toHaveBeenCalled();

    await act(async () => markBackendReady());

    await waitFor(() => {
      const state = JSON.parse(screen.getByLabelText("workspace state").textContent);
      expect(state).toMatchObject({ theme: "dark", ragModels, asrModels, error: "" });
      expect(localApi.loadApplicationUpdateStatus).toHaveBeenCalledTimes(1);
    });
    view.unmount();
  });

  it("skips faster_whisper model loading before workspace settings resolve in cloud-lite mode", async () => {
    let markBackendReady;
    const health = new Promise((resolve) => { markBackendReady = resolve; });
    let resolveSettings;
    const settingsPromise = new Promise((resolve) => { resolveSettings = resolve; });
    const localApi = {
      loadWorkspaceSettings: vi.fn(() => settingsPromise),
      loadRagModels: vi.fn().mockResolvedValue([]),
      loadFasterWhisperModels: vi.fn().mockRejectedValue(new Error("HTTP 400")),
    };
    const host = {
      api: {
        checkBackendHealth: vi.fn(() => health),
        loadWorkspaceLibrary: vi.fn().mockResolvedValue({ workspace: { id: "local", title: "Local" }, series: [] }),
        loadAgentMemoryStatus: vi.fn().mockResolvedValue({ status: "idle" }),
        dispose: vi.fn(),
      },
      storage: window.localStorage,
      initialUi: defaultLocalUiSettings,
      Effects: createLocalWorkspaceEffects(localApi),
    };

    const view = render(<WorkspaceApp host={host} />);
    await act(async () => markBackendReady());

    // Settings have not resolved yet; must not prematurely call /api/asr/faster_whisper/models.
    expect(localApi.loadFasterWhisperModels).not.toHaveBeenCalled();

    await act(async () => {
      resolveSettings({
        ...defaultLocalUiSettings,
        asrProvider: "aliyun_bailian",
        runtimeCapabilities: {
          platform: "windows",
          accelerator: "nvidia",
          fasterWhisperAvailable: false,
          gpuEmbeddingAvailable: false,
          unavailableReason: "cloud-lite",
        },
      });
    });

    await waitFor(() => {
      expect(localApi.loadWorkspaceSettings).toHaveBeenCalledTimes(1);
    });
    expect(localApi.loadFasterWhisperModels).not.toHaveBeenCalled();
    const state = JSON.parse(screen.getByLabelText("workspace state").textContent);
    expect(state.error).toBe("");
    view.unmount();
  });
});
