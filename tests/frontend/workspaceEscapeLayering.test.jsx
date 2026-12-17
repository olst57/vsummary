import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { ChatDrawer } from "@workspace/workspace/ui/ChatDrawer";
import {
  DEFAULT_SUBTITLE_STYLE,
  WorkspaceNativeSubtitleSettings,
} from "@workspace/workspace/ui/WorkspaceNativeSubtitleSettings";
import { WorkspaceDialog } from "@workspace/workspace/ui/shared/WorkspaceDialog";
import { WorkspaceOverflowMenu } from "@workspace/workspace/ui/shared/WorkspaceOverflowMenu";

vi.mock("@workspace/workspace/ui/WorkspaceChatPanel", () => ({
  WorkspaceChatPanel: () => null,
  WorkspaceChatSessionManager: () => null,
}));

function dispatchPreventedEscape() {
  const event = new KeyboardEvent("keydown", {
    key: "Escape",
    bubbles: true,
    cancelable: true,
  });
  event.preventDefault();
  act(() => {
    window.dispatchEvent(event);
  });
}

describe("ChatDrawer Escape layering", () => {
  it("closes and consumes Escape", () => {
    const onClose = vi.fn();
    render(<ChatDrawer isOpen onClose={onClose} width={400} onWidthChange={vi.fn()} />);

    const notCanceled = fireEvent.keyDown(window, { key: "Escape" });

    expect(onClose).toHaveBeenCalledTimes(1);
    expect(notCanceled).toBe(false);
  });

  it("stands down while a top-level modal owns the screen", () => {
    const onClose = vi.fn();
    render(<ChatDrawer isOpen escapeDisabled onClose={onClose} width={400} onWidthChange={vi.fn()} />);

    const notCanceled = fireEvent.keyDown(window, { key: "Escape" });

    expect(onClose).not.toHaveBeenCalled();
    expect(notCanceled).toBe(true);
  });

  it("does not act on an Escape another layer already handled", () => {
    const onClose = vi.fn();
    render(<ChatDrawer isOpen onClose={onClose} width={400} onWidthChange={vi.fn()} />);

    dispatchPreventedEscape();

    expect(onClose).not.toHaveBeenCalled();
  });

  it("ignores Escape when the drawer is closed", () => {
    const onClose = vi.fn();
    render(<ChatDrawer isOpen={false} onClose={onClose} width={400} onWidthChange={vi.fn()} />);

    fireEvent.keyDown(window, { key: "Escape" });

    expect(onClose).not.toHaveBeenCalled();
  });
});

describe("WorkspaceNativeSubtitleSettings Escape layering", () => {
  function renderSettings() {
    return render(
      <WorkspaceNativeSubtitleSettings
        subtitlesEnabled
        onSubtitlesEnabledChange={vi.fn()}
        style={DEFAULT_SUBTITLE_STYLE}
        onStyleChange={vi.fn()}
      />,
    );
  }

  it("closes the popover, restores focus to the gear and consumes Escape", async () => {
    const view = renderSettings();
    const trigger = screen.getByRole("button", { name: "字幕设置" });
    fireEvent.click(trigger);

    const heading = screen.getByText("字幕外观");
    expect(view.container).not.toContainElement(heading);
    expect(document.body).toContainElement(heading);

    const notCanceled = fireEvent.keyDown(window, { key: "Escape" });

    expect(notCanceled).toBe(false);
    expect(trigger).toHaveAttribute("aria-expanded", "false");
    expect(trigger).toHaveFocus();
    await waitFor(() => {
      expect(screen.queryByText("字幕外观")).not.toBeInTheDocument();
    });
  });

  it("leaves an already-handled Escape alone", () => {
    renderSettings();
    fireEvent.click(screen.getByRole("button", { name: "字幕设置" }));
    expect(screen.getByText("字幕外观")).toBeInTheDocument();

    dispatchPreventedEscape();

    expect(screen.getByText("字幕外观")).toBeInTheDocument();
  });
});

describe("WorkspaceDialog Escape layering", () => {
  it("stops the Escape key from reaching a host-level window listener", () => {
    const onClose = vi.fn();
    const windowListener = vi.fn();
    render(<WorkspaceDialog open title="确认删除" onClose={onClose} />);
    window.addEventListener("keydown", windowListener);

    const dialog = screen.getByRole("dialog", { name: "确认删除" });
    const notCanceled = fireEvent.keyDown(dialog, { key: "Escape" });

    window.removeEventListener("keydown", windowListener);
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(windowListener).not.toHaveBeenCalled();
    expect(notCanceled).toBe(false);
  });
});

describe("WorkspaceOverflowMenu Escape layering", () => {
  it("closes the menu, restores focus to trigger, and stops Escape from reaching ChatDrawer", () => {
    const onDrawerClose = vi.fn();
    const onMenuOpenChange = vi.fn();
    render(
      <>
        <ChatDrawer isOpen onClose={onDrawerClose} width={400} onWidthChange={vi.fn()} />
        <WorkspaceOverflowMenu open onOpenChange={onMenuOpenChange} label="面板布局">
          <div role="menu" aria-label="面板布局">
            <button type="button" role="menuitem">在右侧拆分面板</button>
          </div>
        </WorkspaceOverflowMenu>
      </>,
    );

    const trigger = screen.getByRole("button", { name: "面板布局" });
    const notCanceled = fireEvent.keyDown(document.body, { key: "Escape" });

    expect(onMenuOpenChange).toHaveBeenCalledWith(false);
    expect(onDrawerClose).not.toHaveBeenCalled();
    expect(notCanceled).toBe(false);
    expect(trigger).toHaveFocus();
  });

  it("leaves an already-handled Escape alone", () => {
    const onMenuOpenChange = vi.fn();
    render(
      <WorkspaceOverflowMenu open onOpenChange={onMenuOpenChange} label="面板布局">
        <div role="menu" aria-label="面板布局">
          <button type="button" role="menuitem">在右侧拆分面板</button>
        </div>
      </WorkspaceOverflowMenu>,
    );

    const event = new KeyboardEvent("keydown", {
      key: "Escape",
      bubbles: true,
      cancelable: true,
    });
    event.preventDefault();
    act(() => {
      document.dispatchEvent(event);
    });

    expect(onMenuOpenChange).not.toHaveBeenCalled();
  });
});
