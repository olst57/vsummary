import { WorkspaceNotesView } from "@workspace/workspace/ui/views/WorkspaceNotesView";
import { render } from "@src/testing/renderWorkspace";
import { fireEvent, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

const note = {
  id: "note-1",
  title: "待删除笔记",
  content: "笔记内容",
  source: "manual",
  createdAt: "2026-09-27T12:00:00Z",
  updatedAt: "2026-09-27T12:00:00Z",
};

describe("WorkspaceNotesView", () => {
  function renderNotes(overrides = {}) {
    return render(
      <WorkspaceNotesView
        notes={overrides.notes ?? { notes: [note] }}
        notesLoading={false}
        savingNote={false}
        onCreateNote={vi.fn()}
        onUpdateNote={vi.fn()}
        onDeleteNote={overrides.onDeleteNote ?? vi.fn()}
      />,
    );
  }

  it("requires confirmation before deleting a manual note", () => {
    const onDeleteNote = vi.fn();
    renderNotes({ onDeleteNote });

    fireEvent.click(screen.getByText("待删除笔记"));
    fireEvent.click(screen.getByRole("button", { name: "删除笔记" }));

    expect(screen.getByText("删除这条笔记？")).toBeInTheDocument();
    expect(onDeleteNote).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "确认删除" }));

    expect(onDeleteNote).toHaveBeenCalledWith("note-1");
  });

  it("opens a note from the keyboard and gives non-submit buttons an explicit type", () => {
    renderNotes();

    const card = screen.getByText("待删除笔记").closest('[role="button"]');
    expect(card).not.toBeNull();
    expect(card).toHaveAttribute("tabindex", "0");

    fireEvent.keyDown(card, { key: "Enter" });

    expect(screen.getByText("Manual Note")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "编辑" })).toHaveAttribute("type", "button");
    expect(screen.getByRole("button", { name: "删除笔记" })).toHaveAttribute("type", "button");

    fireEvent.click(screen.getByRole("button", { name: "编辑" }));
    expect(screen.getByRole("button", { name: "取消" })).toHaveAttribute("type", "button");
    expect(screen.getByRole("button", { name: "保存修改" })).toHaveAttribute("type", "button");
  });

  it("opens a note with Space", () => {
    renderNotes();

    const card = screen.getByText("待删除笔记").closest('[role="button"]');
    fireEvent.keyDown(card, { key: " " });

    expect(screen.getByText("Manual Note")).toBeInTheDocument();
  });
});
