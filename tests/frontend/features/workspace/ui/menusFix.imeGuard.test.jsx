import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { isImeComposing } from "@workspace/shared/lib/isImeComposing";
import { WorkspaceCommandPalette } from "@workspace/workspace/ui/WorkspaceCommandPalette";
import { WorkspacePanelToolBar } from "@workspace/workspace/ui/shared/WorkspacePanelToolBar";

vi.mock("@workspace/runtime/WorkspaceProvider", () => ({
  useWorkspaceRuntime: () => ({ host: { features: {} } }),
}));

function makePalettePage() {
  return {
    shell: {
      ui: { theme: "light" },
      library: { series: [] },
      summary: null,
      notes: null,
      activeSeries: null,
      selectedVideo: null,
      selectedContextType: "library",
    },
    chat: { drawerOpen: false },
    generation: { isGeneratingSummary: false },
    actions: {},
  };
}

describe("isImeComposing", () => {
  it("reads nativeEvent.isComposing, keyCode 229, and tolerates missing events", () => {
    expect(isImeComposing({ nativeEvent: { isComposing: true }, keyCode: 13 })).toBe(true);
    expect(isImeComposing({ keyCode: 229 })).toBe(true);
    expect(isImeComposing({ nativeEvent: { isComposing: false }, keyCode: 13 })).toBe(false);
    expect(isImeComposing({ isComposing: true, keyCode: 13 })).toBe(true);
    expect(isImeComposing(null)).toBe(false);
    expect(isImeComposing(undefined)).toBe(false);
  });
});

describe("IME guards in workspace overlays", () => {
  it("WorkspaceCommandPalette ignores composition keys for navigation and Escape", () => {
    const onClose = vi.fn();
    render(<WorkspaceCommandPalette open onClose={onClose} page={makePalettePage()} />);
    const dialog = screen.getByRole("dialog", { name: "命令面板" });
    const input = screen.getByRole("combobox");
    const initialActive = input.getAttribute("aria-activedescendant");
    expect(initialActive).toBeTruthy();

    fireEvent.keyDown(input, { key: "ArrowDown", isComposing: true });
    expect(input).toHaveAttribute("aria-activedescendant", initialActive);
    fireEvent.keyDown(input, { key: "ArrowDown", keyCode: 229 });
    expect(input).toHaveAttribute("aria-activedescendant", initialActive);
    fireEvent.keyDown(dialog, { key: "Escape", isComposing: true });
    expect(onClose).not.toHaveBeenCalled();

    fireEvent.keyDown(input, { key: "ArrowDown" });
    expect(input.getAttribute("aria-activedescendant")).not.toBe(initialActive);
    fireEvent.keyDown(dialog, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("WorkspacePanelToolBar ignores composing arrow keys on the tablist", () => {
    render(
      <WorkspacePanelToolBar
        scope="video"
        toolId="ai-summary"
        onSelectTool={vi.fn()}
        tools={null}
        activeSeries={null}
        selectedVideo={null}
        mediaPreviewEnabled
      />,
    );
    const tablist = screen.getByRole("tablist", { name: "内容工具切换" });
    const summaryTab = within(tablist).getByRole("tab", { name: "AI 概括" });
    summaryTab.focus();

    fireEvent.keyDown(summaryTab, { key: "ArrowRight", isComposing: true });
    expect(summaryTab).toHaveFocus();
    fireEvent.keyDown(summaryTab, { key: "ArrowRight", keyCode: 229 });
    expect(summaryTab).toHaveFocus();

    fireEvent.keyDown(summaryTab, { key: "ArrowRight" });
    expect(within(tablist).getByRole("tab", { name: "逐字稿" })).toHaveFocus();
  });
});
