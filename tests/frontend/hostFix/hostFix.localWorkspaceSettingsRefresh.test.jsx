import { act, render } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { createLocalWorkspaceEffects } from "@src/local-features/workspace/model/LocalWorkspaceEffects";
import { defaultLocalUiSettings } from "@src/local-features/workspace/model/localUiSettings";

function makeApi() {
  return {
    loadRagModels: vi.fn().mockResolvedValue([]),
    loadFasterWhisperModels: vi.fn().mockResolvedValue([]),
    loadWorkspaceSettings: vi.fn().mockResolvedValue(defaultLocalUiSettings),
    loadProviderSettings: vi.fn().mockResolvedValue({}),
    loadProviderUsage: vi.fn().mockResolvedValue(null),
  };
}

function makeState(overrides = {}) {
  return {
    backendReady: true,
    library: { workspace: { id: "workspace", title: "Local" }, series: [] },
    ui: defaultLocalUiSettings,
    settingsPanelOpen: false,
    usagePageOpen: false,
    providerUsageRange: "7d",
    downloadingRagModelKey: null,
    ...overrides,
  };
}

describe("LocalWorkspaceEffects settings refresh", () => {
  it("refetches settings and RAG models on open and download triggers, but not when the panel closes", async () => {
    const api = makeApi();
    const Effects = createLocalWorkspaceEffects(api);
    const dispatch = vi.fn();

    const view = render(<Effects state={makeState()} dispatch={dispatch} />);
    await act(async () => {});
    expect(api.loadProviderSettings).toHaveBeenCalledTimes(1);
    expect(api.loadRagModels).toHaveBeenCalledTimes(1);

    view.rerender(<Effects state={makeState({ settingsPanelOpen: true })} dispatch={dispatch} />);
    await act(async () => {});
    expect(api.loadProviderSettings).toHaveBeenCalledTimes(2);
    expect(api.loadRagModels).toHaveBeenCalledTimes(2);

    view.rerender(<Effects state={makeState({ settingsPanelOpen: false })} dispatch={dispatch} />);
    await act(async () => {});
    expect(api.loadProviderSettings).toHaveBeenCalledTimes(2);
    expect(api.loadRagModels).toHaveBeenCalledTimes(2);

    view.rerender(
      <Effects
        state={makeState({ settingsPanelOpen: false, downloadingRagModelKey: "embedding" })}
        dispatch={dispatch}
      />,
    );
    await act(async () => {});
    expect(api.loadProviderSettings).toHaveBeenCalledTimes(2);
    expect(api.loadRagModels).toHaveBeenCalledTimes(3);

    view.unmount();
  });
});
