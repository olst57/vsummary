import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ChatDrawer } from "@workspace/workspace/ui/ChatDrawer";

vi.mock("@workspace/workspace/ui/WorkspaceChatPanel", () => ({
  WorkspaceChatPanel: () => null,
  WorkspaceChatSessionManager: () => null,
}));

const originalInnerWidth = window.innerWidth;

function renderDrawer(overrides = {}) {
  const onWidthChange = vi.fn();
  const onClose = vi.fn();
  const props = {
    isOpen: true,
    onClose,
    width: 480,
    onWidthChange,
    ...overrides,
  };
  const view = render(<ChatDrawer {...props} />);
  return { ...view, props, onWidthChange, onClose };
}

function separator() {
  return screen.getByRole("separator", { name: "调整分析助手宽度" });
}

afterEach(() => {
  Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: originalInnerWidth });
  document.body.style.cursor = "";
  document.body.style.userSelect = "";
  vi.restoreAllMocks();
});

describe("ChatDrawer resize handle ARIA and keyboard", () => {
  it("exposes value attributes in pixels and updates them with the drawer width", () => {
    Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: 1024 });
    const view = renderDrawer({ width: 480 });
    const handle = separator();
    expect(handle).toHaveAttribute("aria-orientation", "vertical");
    expect(handle).toHaveAttribute("aria-valuenow", "480");
    expect(handle).toHaveAttribute("aria-valuemin", "360");
    expect(handle).toHaveAttribute("aria-valuemax", "870");

    view.rerender(<ChatDrawer isOpen onClose={view.onClose} width={520} onWidthChange={view.onWidthChange} />);
    expect(separator()).toHaveAttribute("aria-valuenow", "520");
  });

  it("resizes with arrows, Home/End, and ignores IME-composing keys", () => {
    Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: 1024 });
    const { onWidthChange } = renderDrawer({ width: 480 });
    const handle = separator();

    fireEvent.keyDown(handle, { key: "ArrowLeft" });
    expect(onWidthChange).toHaveBeenLastCalledWith(512);
    fireEvent.keyDown(handle, { key: "ArrowRight" });
    expect(onWidthChange).toHaveBeenLastCalledWith(448);
    fireEvent.keyDown(handle, { key: "Home" });
    expect(onWidthChange).toHaveBeenLastCalledWith(360);
    fireEvent.keyDown(handle, { key: "End" });
    expect(onWidthChange).toHaveBeenLastCalledWith(870);

    const callsBeforeIme = onWidthChange.mock.calls.length;
    fireEvent.keyDown(handle, { key: "ArrowLeft", isComposing: true });
    fireEvent.keyDown(handle, { key: "ArrowRight", keyCode: 229 });
    expect(onWidthChange).toHaveBeenCalledTimes(callsBeforeIme);
  });

  it("hides the separator in fullWidth mode", () => {
    renderDrawer({ fullWidth: true });
    expect(screen.queryByRole("separator")).not.toBeInTheDocument();
  });
});

describe("ChatDrawer drag-resize cleanup", () => {
  it("clears body styles and removes listeners on pointercancel and window blur", () => {
    const { onWidthChange } = renderDrawer();
    const handle = separator();

    fireEvent.pointerDown(handle, { clientX: 500 });
    expect(document.body.style.cursor).toBe("col-resize");
    expect(document.body.style.userSelect).toBe("none");

    fireEvent.pointerMove(window, { clientX: 480 });
    expect(onWidthChange).toHaveBeenCalledTimes(1);
    expect(onWidthChange).toHaveBeenLastCalledWith(500);

    fireEvent(window, new Event("pointercancel"));
    expect(document.body.style.cursor).toBe("");
    expect(document.body.style.userSelect).toBe("");
    fireEvent.pointerMove(window, { clientX: 400 });
    expect(onWidthChange).toHaveBeenCalledTimes(1);

    fireEvent.pointerDown(handle, { clientX: 500 });
    expect(document.body.style.cursor).toBe("col-resize");
    fireEvent(window, new Event("blur"));
    expect(document.body.style.cursor).toBe("");
    expect(document.body.style.userSelect).toBe("");
    fireEvent.pointerMove(window, { clientX: 300 });
    expect(onWidthChange).toHaveBeenCalledTimes(1);
  });

  it("cleans up on unmount and when the drawer closes, and when a drag restarts", () => {
    const { onWidthChange, rerender, unmount, props } = renderDrawer();
    const handle = separator();

    fireEvent.pointerDown(handle, { clientX: 500 });
    expect(document.body.style.cursor).toBe("col-resize");
    rerender(<ChatDrawer {...props} isOpen={false} />);
    expect(document.body.style.cursor).toBe("");
    expect(document.body.style.userSelect).toBe("");
    fireEvent.pointerMove(window, { clientX: 400 });
    expect(onWidthChange).not.toHaveBeenCalled();

    rerender(<ChatDrawer {...props} isOpen />);
    const reopenedHandle = separator();
    fireEvent.pointerDown(reopenedHandle, { clientX: 500 });
    fireEvent.pointerDown(reopenedHandle, { clientX: 600 });
    fireEvent.pointerMove(window, { clientX: 550 });
    expect(onWidthChange).toHaveBeenCalledTimes(1);

    unmount();
    expect(document.body.style.cursor).toBe("");
    expect(document.body.style.userSelect).toBe("");
    fireEvent.pointerMove(window, { clientX: 500 });
    expect(onWidthChange).toHaveBeenCalledTimes(1);
  });
});

describe("ChatDrawer Escape IME guard", () => {
  it("does not close the drawer while an IME composition is active", () => {
    const { onClose } = renderDrawer();
    fireEvent.keyDown(window, { key: "Escape", isComposing: true });
    fireEvent.keyDown(window, { key: "Escape", keyCode: 229 });
    expect(onClose).not.toHaveBeenCalled();

    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
