import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { WorkspaceVideoScopePicker } from "@workspace/workspace/ui/shared/WorkspaceVideoScopePicker";

const videos = [
  { id: "v1", title: "第一讲" },
  { id: "v2", title: "第二讲" },
];

describe("WorkspaceVideoScopePicker IME handling", () => {
  it("ignores keyboard actions while an IME composition is in progress", () => {
    const onChange = vi.fn();
    render(<WorkspaceVideoScopePicker videos={videos} value="v1" onChange={onChange} />);
    const trigger = screen.getByRole("button", { name: "选择视频概括" });

    fireEvent.keyDown(trigger, { key: "ArrowDown", keyCode: 229 });
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();

    fireEvent.click(trigger);
    const listbox = screen.getByRole("listbox");

    fireEvent.keyDown(trigger, { key: "Enter", keyCode: 229 });
    expect(onChange).not.toHaveBeenCalled();
    expect(listbox).toBeInTheDocument();

    // Safari fires keyCode 229 after compositionend; `isComposing` covers other browsers.
    fireEvent.keyDown(trigger, { key: "Enter", isComposing: true });
    expect(onChange).not.toHaveBeenCalled();
    expect(listbox).toBeInTheDocument();

    fireEvent.keyDown(trigger, { key: "Enter" });
    expect(onChange).toHaveBeenCalledWith("all");
  });

  it("ignores Enter in the search input while composing and commits otherwise", () => {
    const manyVideos = Array.from({ length: 10 }, (_, index) => ({
      id: `v${index + 1}`,
      title: `第${index + 1}讲`,
    }));
    const onChange = vi.fn();
    render(<WorkspaceVideoScopePicker videos={manyVideos} value="v1" onChange={onChange} />);

    fireEvent.click(screen.getByRole("button", { name: "选择视频概括" }));
    const input = screen.getByRole("textbox", { name: "搜索视频标题" });
    fireEvent.change(input, { target: { value: "第3讲" } });

    fireEvent.keyDown(input, { key: "Enter", keyCode: 229 });
    expect(onChange).not.toHaveBeenCalled();

    fireEvent.keyDown(input, { key: "Enter" });
    expect(onChange).toHaveBeenCalledWith("v3");
  });
});
