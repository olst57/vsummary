import { act, fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { WorkspaceExportMenu } from "@workspace/workspace/ui/shared/WorkspaceToolHeader";

const exportActions = [
  { href: "#export-summary", enabled: true, label: "概括导出" },
];

function dispatchPreventedEscape() {
  const event = new KeyboardEvent("keydown", {
    key: "Escape",
    bubbles: true,
    cancelable: true,
  });
  event.preventDefault();
  act(() => {
    document.dispatchEvent(event);
  });
}

describe("WorkspaceExportMenu Escape layering and focus", () => {
  it("closes on Escape, consumes the event, and returns focus to the trigger", () => {
    render(<WorkspaceExportMenu exportActions={exportActions} />);
    const trigger = screen.getByRole("button", { name: "导出" });

    fireEvent.click(trigger);
    expect(trigger).toHaveAttribute("aria-expanded", "true");
    const item = screen.getByRole("menuitem", { name: "概括导出" });
    item.focus();
    expect(item).toHaveFocus();

    const notCanceled = fireEvent.keyDown(document.body, { key: "Escape" });

    expect(notCanceled).toBe(false);
    expect(trigger).toHaveAttribute("aria-expanded", "false");
    expect(trigger).toHaveFocus();
  });

  it("leaves an already-handled Escape alone", () => {
    render(<WorkspaceExportMenu exportActions={exportActions} />);
    const trigger = screen.getByRole("button", { name: "导出" });
    fireEvent.click(trigger);
    expect(screen.getByRole("menuitem", { name: "概括导出" })).toBeInTheDocument();

    dispatchPreventedEscape();

    expect(screen.getByRole("menuitem", { name: "概括导出" })).toBeInTheDocument();
    expect(trigger).toHaveAttribute("aria-expanded", "true");
  });

  it("returns focus to the trigger after selecting an export action", () => {
    render(<WorkspaceExportMenu exportActions={exportActions} />);
    const trigger = screen.getByRole("button", { name: "导出" });
    fireEvent.click(trigger);

    const item = screen.getByRole("menuitem", { name: "概括导出" });
    item.focus();
    fireEvent.click(item);

    expect(trigger).toHaveAttribute("aria-expanded", "false");
    expect(trigger).toHaveFocus();
  });
});
