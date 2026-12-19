import { render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@alpha03123/vsummary-workspace-ui", async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    WorkspaceUsagePage: () => {
      throw new Error("usage exploded");
    },
  };
});

vi.mock("@src/local-features/workspace/ui/WorkspaceSettingsPanel", () => ({
  WorkspaceSettingsPanel: () => {
    throw new Error("settings exploded");
  },
}));

vi.mock("@src/local-features/workspace/ui/WorkspaceImportModal", () => ({
  WorkspaceImportModal: () => {
    throw new Error("import exploded");
  },
}));

import { LocalImportPanel, LocalSettingsPanel, LocalUsagePanel } from "@src/local-features/workspace/ui/LocalPanels";

function makePage() {
  return {
    shell: { state: { settingsPanelInitialTab: "general" }, ui: {} },
    generation: {},
    actions: {},
  };
}

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("LocalPanels error boundaries", () => {
  it("catches a failing lazily loaded settings panel", async () => {
    render(<LocalSettingsPanel page={makePage()} />);

    expect(await screen.findByText("设置面板加载失败")).toBeInTheDocument();
    expect(screen.getByRole("alert")).toBeInTheDocument();
  });

  it("catches a failing lazily loaded import modal", async () => {
    render(<LocalImportPanel page={makePage()} request={{ mode: "series" }} onClose={vi.fn()} />);

    expect(await screen.findByText("导入面板加载失败")).toBeInTheDocument();
    expect(screen.getByRole("alert")).toBeInTheDocument();
  });

  it("catches a failing usage page", () => {
    render(<LocalUsagePanel page={makePage()} />);

    expect(screen.getByText("用量统计加载失败")).toBeInTheDocument();
    expect(screen.getByRole("alert")).toBeInTheDocument();
  });
});
