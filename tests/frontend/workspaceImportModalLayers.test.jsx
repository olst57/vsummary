import { act, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";

import { WorkspaceProvider } from "@workspace/runtime/WorkspaceProvider";
import { WorkspaceImportModal } from "@src/local-features/workspace/ui/WorkspaceImportModal";

const host = {
  api: {
    resourceUrl: (path) => path,
    dispose: vi.fn(),
  },
  storage: {
    getItem: () => null,
    setItem: () => {},
    removeItem: () => {},
  },
};

function renderModal({ onClose = vi.fn() } = {}) {
  function Harness() {
    const [open, setOpen] = useState(false);
    return (
      <WorkspaceProvider host={host}>
        <button type="button" onClick={() => setOpen(true)}>
          打开导入
        </button>
        {open ? (
          <WorkspaceImportModal
            onClose={() => {
              onClose();
              setOpen(false);
            }}
          />
        ) : null}
      </WorkspaceProvider>
    );
  }

  return { view: render(<Harness />), onClose };
}

function openModal(view) {
  const trigger = screen.getByRole("button", { name: "打开导入" });
  trigger.focus();
  fireEvent.click(trigger);
  return trigger;
}

describe("WorkspaceImportModal top-layer behavior", () => {
  it("portals the backdrop and dialog to the body and focuses the dialog", () => {
    const { view } = renderModal();
    openModal(view);

    const dialog = screen.getByRole("dialog");
    expect(view.container).not.toContainElement(dialog);
    expect(document.body).toContainElement(dialog);
    expect(dialog).toHaveFocus();

    const backdrop = dialog.parentElement;
    expect(backdrop.className).toContain("fixed");
    expect(backdrop.className).toContain("z-[65]");
  });

  it("closes on Escape, consumes the key and restores focus to the trigger", async () => {
    const { view, onClose } = renderModal();
    const trigger = openModal(view);
    expect(screen.getByRole("dialog")).toHaveFocus();

    const notCanceled = fireEvent.keyDown(window, { key: "Escape" });
    await act(async () => {});

    expect(onClose).toHaveBeenCalledTimes(1);
    expect(notCanceled).toBe(false);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
  });

  it("leaves an already-handled Escape alone", () => {
    const { view, onClose } = renderModal();
    openModal(view);
    expect(screen.getByRole("dialog")).toBeInTheDocument();

    act(() => {
      const event = new KeyboardEvent("keydown", {
        key: "Escape",
        bubbles: true,
        cancelable: true,
      });
      event.preventDefault();
      window.dispatchEvent(event);
    });

    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog")).toBeInTheDocument();
  });
});
