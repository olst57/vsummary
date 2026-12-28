import { useState } from "react";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { WorkspaceOverflowMenu } from "@workspace/workspace/ui/shared/WorkspaceOverflowMenu";
import { WorkspaceToolbar } from "@workspace/workspace/ui/WorkspaceToolbar";

const originalInnerWidth = window.innerWidth;
const originalInnerHeight = window.innerHeight;

function makeRect(left, top, width, height) {
  return {
    x: left,
    y: top,
    left,
    top,
    right: left + width,
    bottom: top + height,
    width,
    height,
    toJSON: () => ({}),
  };
}

function ZIndexOf(element) {
  const match = /(?:^|\s)z-\[(\d+)\]/.exec(element.className);
  return match ? Number(match[1]) : null;
}

afterEach(() => {
  Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: originalInnerWidth });
  Object.defineProperty(window, "innerHeight", { configurable: true, writable: true, value: originalInnerHeight });
  document.body.style.cursor = "";
  document.body.style.userSelect = "";
  vi.restoreAllMocks();
});

function MenuHarness({ label = "测试菜单", onSelect = () => {}, hasPopup, menuRole, menuLabel, placement, children }) {
  const [open, setOpen] = useState(false);
  return (
    <WorkspaceOverflowMenu
      open={open}
      onOpenChange={setOpen}
      label={label}
      placement={placement}
      hasPopup={hasPopup}
      menuRole={menuRole}
      menuLabel={menuLabel}
    >
      {children ?? (
        <div role="menu" aria-label={label}>
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              onSelect("第一项");
              setOpen(false);
            }}
          >
            第一项
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              onSelect("第二项");
              setOpen(false);
            }}
          >
            第二项
          </button>
        </div>
      )}
    </WorkspaceOverflowMenu>
  );
}

describe("WorkspaceOverflowMenu focus management", () => {
  it("moves focus into the first menu item on open and restores it to the trigger after selection", async () => {
    const onSelect = vi.fn();
    render(<MenuHarness onSelect={onSelect} />);
    const trigger = screen.getByRole("button", { name: "测试菜单" });

    fireEvent.click(trigger);
    const menu = screen.getByRole("menu", { name: "测试菜单" });
    const firstItem = within(menu).getByRole("menuitem", { name: "第一项" });
    await waitFor(() => {
      expect(firstItem).toHaveFocus();
    });

    fireEvent.click(within(menu).getByRole("menuitem", { name: "第二项" }));
    expect(onSelect).toHaveBeenCalledWith("第二项");
    await waitFor(() => {
      expect(screen.queryByRole("menu", { name: "测试菜单" })).not.toBeInTheDocument();
    });
    await waitFor(() => {
      expect(trigger).toHaveFocus();
    });
  });

  it("falls back to focusing the menu container when it has no focusable items", async () => {
    render(
      <MenuHarness>
        <p>没有可操作项</p>
      </MenuHarness>,
    );
    fireEvent.click(screen.getByRole("button", { name: "测试菜单" }));
    const text = screen.getByText("没有可操作项");
    const menuContainer = text.parentElement;
    await waitFor(() => {
      expect(menuContainer).toHaveFocus();
    });
  });

  it("closes on Escape and returns focus to the trigger", async () => {
    render(<MenuHarness />);
    const trigger = screen.getByRole("button", { name: "测试菜单" });
    fireEvent.click(trigger);
    await waitFor(() => {
      expect(screen.getByRole("menuitem", { name: "第一项" })).toHaveFocus();
    });

    const notCanceled = fireEvent.keyDown(document.body, { key: "Escape" });
    expect(notCanceled).toBe(false);
    await waitFor(() => {
      expect(screen.queryByRole("menu", { name: "测试菜单" })).not.toBeInTheDocument();
    });
    expect(trigger).toHaveFocus();
  });

  it("does not steal focus when dismissed by an outside pointer gesture", async () => {
    render(
      <>
        <MenuHarness />
        <button type="button">外部按钮</button>
      </>,
    );
    const trigger = screen.getByRole("button", { name: "测试菜单" });
    fireEvent.click(trigger);
    await waitFor(() => {
      expect(screen.getByRole("menuitem", { name: "第一项" })).toHaveFocus();
    });

    const outside = screen.getByRole("button", { name: "外部按钮" });
    outside.focus();
    fireEvent.pointerDown(outside);
    fireEvent.pointerUp(outside);

    await waitFor(() => {
      expect(screen.queryByRole("menu", { name: "测试菜单" })).not.toBeInTheDocument();
    });
    expect(outside).toHaveFocus();
  });
});

describe("WorkspaceOverflowMenu placement and layering", () => {
  it("flips upward and caps maxHeight when the viewport is too short below, then recomputes on resize", async () => {
    Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: 1024 });
    Object.defineProperty(window, "innerHeight", { configurable: true, writable: true, value: 400 });
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function getRect() {
      if (this.tagName === "BUTTON" && this.getAttribute("aria-label") === "测试菜单") {
        return makeRect(200, 280, 40, 40);
      }
      if (this.querySelector?.('[role="menu"]')) {
        return makeRect(0, 0, 200, 300);
      }
      return makeRect(0, 0, 0, 0);
    });

    render(<MenuHarness placement="bottom" />);
    fireEvent.click(screen.getByRole("button", { name: "测试菜单" }));
    const menuOuter = screen.getByRole("menu", { name: "测试菜单" }).parentElement;

    await waitFor(() => {
      expect(menuOuter.style.bottom).toBe("128px");
    });
    expect(menuOuter.style.top).toBe("");
    expect(menuOuter.style.left).toBe("40px");
    expect(menuOuter.style.maxHeight).toBe("260px");
    expect(menuOuter.className).toContain("origin-bottom-right");
    expect(menuOuter.className).toContain("overflow-y-auto");

    // Growing the viewport gives enough room below the trigger: open downward again.
    Object.defineProperty(window, "innerHeight", { configurable: true, writable: true, value: 700 });
    fireEvent(window, new Event("resize"));
    await waitFor(() => {
      expect(menuOuter.style.top).toBe("328px");
    });
    expect(menuOuter.style.bottom).toBe("");
    expect(menuOuter.style.maxHeight).toBe("360px");
    expect(menuOuter.className).toContain("origin-top-right");
  });

  it("layers the portal popover below command palette and modal dialogs", async () => {
    render(
      <MenuHarness hasPopup="dialog" menuRole="dialog" menuLabel="自定义面板" />,
    );
    const trigger = screen.getByRole("button", { name: "测试菜单" });
    expect(trigger).toHaveAttribute("aria-haspopup", "dialog");

    fireEvent.click(trigger);
    const popover = screen.getByRole("dialog", { name: "自定义面板" });
    expect(popover).toHaveAttribute("tabindex", "-1");
    const zIndex = ZIndexOf(popover);
    expect(zIndex).toBe(55);
    expect(zIndex).toBeLessThan(60);
    expect(zIndex).toBeLessThan(65);
  });

  it("defaults aria-haspopup to menu", () => {
    render(<MenuHarness />);
    expect(screen.getByRole("button", { name: "测试菜单" })).toHaveAttribute("aria-haspopup", "menu");
  });

  it("flips downward and caps maxHeight for placement='top' when near the top of the viewport", async () => {
    Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: 1024 });
    Object.defineProperty(window, "innerHeight", { configurable: true, writable: true, value: 500 });
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function getRect() {
      if (this.tagName === "BUTTON" && this.getAttribute("aria-label") === "测试菜单") {
        return makeRect(200, 40, 40, 40);
      }
      if (this.querySelector?.('[role="menu"]')) {
        return makeRect(0, 0, 200, 280);
      }
      return makeRect(0, 0, 0, 0);
    });

    render(<MenuHarness placement="top" />);
    fireEvent.click(screen.getByRole("button", { name: "测试菜单" }));
    const menuOuter = screen.getByRole("menu", { name: "测试菜单" }).parentElement;

    await waitFor(() => {
      expect(menuOuter.style.top).toBe("88px");
    });
    expect(menuOuter.style.bottom).toBe("");
    expect(menuOuter.style.maxHeight).toBe("400px");
    expect(menuOuter.className).toContain("origin-top-right");
    expect(menuOuter.className).toContain("overflow-y-auto");
  });

  it("focuses a non-button menuitemradio on open", async () => {
    render(
      <MenuHarness>
        <div role="menu" aria-label="测试菜单">
          <div role="menuitemradio" aria-checked="true" tabIndex={0}>单选项</div>
        </div>
      </MenuHarness>,
    );
    fireEvent.click(screen.getByRole("button", { name: "测试菜单" }));
    const radioItem = screen.getByRole("menuitemradio", { name: "单选项" });
    await waitFor(() => {
      expect(radioItem).toHaveFocus();
    });
  });
});

describe("WorkspaceToolbar layout menu integration", () => {
  function renderToolbar(overrides = {}) {
    return render(
      <WorkspaceToolbar
        activeSeries={{ id: "series-1", title: "系列", videos: [] }}
        settingsOpen={false}
        onToggleSettingsPanel={vi.fn()}
        isSidebarOpen
        onToggleSidebar={vi.fn()}
        playerVisible
        onTogglePlayer={vi.fn()}
        onSelectLayoutPreset={vi.fn()}
        onSplitPanel={vi.fn()}
        onResetLayout={vi.fn()}
        canResetLayout
        focusedPanelLabel="AI 概括"
        anyModalOpen={false}
        {...overrides}
      />,
    );
  }

  it("moves focus into the layout menu and keeps arrow navigation working (IME guarded)", async () => {
    renderToolbar();
    const trigger = screen.getByRole("button", { name: "面板布局" });
    expect(trigger.textContent?.trim()).toBe("");
    fireEvent.click(trigger);

    const menu = await screen.findByRole("menu", { name: "面板布局" });
    const firstItem = within(menu).getAllByRole("menuitem")[0];
    await waitFor(() => {
      expect(firstItem).toHaveFocus();
    });
    expect(firstItem.textContent).toContain("单栏");

    fireEvent.keyDown(firstItem, { key: "ArrowDown" });
    expect(document.activeElement?.textContent).toContain("双栏");

    // Composing key events (nativeEvent.isComposing or keyCode 229) must not move focus.
    fireEvent.keyDown(document.activeElement, { key: "ArrowDown", isComposing: true });
    fireEvent.keyDown(document.activeElement, { key: "Home", keyCode: 229 });
    expect(document.activeElement?.textContent).toContain("双栏");

    fireEvent.keyDown(document.activeElement, { key: "Home" });
    expect(document.activeElement?.textContent).toContain("单栏");

    fireEvent.keyDown(document.activeElement, { key: "Escape" });
    await waitFor(() => {
      expect(screen.queryByRole("menu", { name: "面板布局" })).not.toBeInTheDocument();
    });
    expect(trigger).toHaveFocus();
  });

  it("renders a split layout button whose icon toggles 单栏/双栏 without opening the menu, and degrades to a single menu trigger without presets", async () => {
    const onSelectLayoutPreset = vi.fn();
    const view = renderToolbar({
      activeLayoutPreset: "focus-single",
      onSelectLayoutPreset,
    });

    const quickButton = screen.getByRole("button", { name: "快速切换布局" });
    expect(quickButton).toHaveAttribute("title", "当前：单栏 · 点击切换为双栏");
    expect(quickButton).toHaveAttribute("data-layout-preset", "focus-single");
    fireEvent.click(quickButton);
    expect(onSelectLayoutPreset).toHaveBeenCalledWith("content-dual");
    expect(screen.queryByRole("menu", { name: "面板布局" })).not.toBeInTheDocument();

    view.rerender(
      <WorkspaceToolbar
        activeSeries={{ id: "series-1", title: "系列", videos: [] }}
        settingsOpen={false}
        onToggleSettingsPanel={vi.fn()}
        isSidebarOpen
        onToggleSidebar={vi.fn()}
        playerVisible
        onTogglePlayer={vi.fn()}
        activeLayoutPreset="content-dual"
        onSelectLayoutPreset={onSelectLayoutPreset}
        onSplitPanel={vi.fn()}
        onResetLayout={vi.fn()}
        canResetLayout
        focusedPanelLabel="AI 概括"
      />,
    );
    expect(quickButton).toHaveAttribute("title", "当前：双栏 · 点击切换为单栏");
    fireEvent.click(quickButton);
    expect(onSelectLayoutPreset).toHaveBeenLastCalledWith("focus-single");

    // Without layout presets (e.g. series scope), no quick-toggle button is rendered and the single trigger opens the menu.
    view.rerender(
      <WorkspaceToolbar
        activeSeries={{ id: "series-1", title: "系列", videos: [] }}
        settingsOpen={false}
        onToggleSettingsPanel={vi.fn()}
        isSidebarOpen
        onToggleSidebar={vi.fn()}
        onSplitPanel={vi.fn()}
      />,
    );
    expect(screen.queryByRole("button", { name: "快速切换布局" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "面板布局" }));
    expect(await screen.findByRole("menu", { name: "面板布局" })).toBeInTheDocument();
  });

  it("closes the layout menu when a modal surface opens", async () => {
    const view = renderToolbar();
    fireEvent.click(screen.getByRole("button", { name: "面板布局" }));
    await screen.findByRole("menu", { name: "面板布局" });

    view.rerender(
      <WorkspaceToolbar
        activeSeries={{ id: "series-1", title: "系列", videos: [] }}
        settingsOpen={false}
        onToggleSettingsPanel={vi.fn()}
        isSidebarOpen
        onToggleSidebar={vi.fn()}
        playerVisible
        onTogglePlayer={vi.fn()}
        onSelectLayoutPreset={vi.fn()}
        onSplitPanel={vi.fn()}
        onResetLayout={vi.fn()}
        canResetLayout
        focusedPanelLabel="AI 概括"
        anyModalOpen
      />,
    );

    await waitFor(() => {
      expect(screen.queryByRole("menu", { name: "面板布局" })).not.toBeInTheDocument();
    });
  });

  it("uses a stable accessible name with aria-pressed and a dynamic tooltip for the player toggle", () => {
    const onTogglePlayer = vi.fn();
    const view = renderToolbar({ onTogglePlayer });
    const toggle = screen.getByRole("button", { name: "显示播放器" });
    expect(toggle).toHaveAttribute("aria-pressed", "true");
    expect(toggle).toHaveAttribute("title", "隐藏播放器 (P)");
    expect(screen.queryByRole("button", { name: "隐藏播放器" })).not.toBeInTheDocument();

    fireEvent.click(toggle);
    expect(onTogglePlayer).toHaveBeenCalledTimes(1);

    view.rerender(
      <WorkspaceToolbar
        activeSeries={{ id: "series-1", title: "系列", videos: [] }}
        settingsOpen={false}
        onToggleSettingsPanel={vi.fn()}
        isSidebarOpen
        onToggleSidebar={vi.fn()}
        playerVisible={false}
        onTogglePlayer={onTogglePlayer}
        onSelectLayoutPreset={vi.fn()}
        onSplitPanel={vi.fn()}
        onResetLayout={vi.fn()}
        canResetLayout
        focusedPanelLabel="AI 概括"
        anyModalOpen={false}
      />,
    );
    expect(screen.getByRole("button", { name: "显示播放器" })).toHaveAttribute("aria-pressed", "false");
    expect(screen.getByRole("button", { name: "显示播放器" })).toHaveAttribute("title", "显示播放器 (P)");
  });
});
