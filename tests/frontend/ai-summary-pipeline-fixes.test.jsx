import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { WorkspaceProvider } from "@workspace/runtime/WorkspaceProvider";
import { WorkspaceAiSummaryView } from "@workspace/workspace/ui/views/WorkspaceAiSummaryView";
import { workspaceReducer } from "@workspace/workspace/model/workspaceReducer";
import { initialWorkspaceState } from "@workspace/workspace/model/workspaceState";

function renderInProvider(ui) {
  const host = {
    storage: window.localStorage,
    api: { resourceUrl: (url) => url, dispose: () => {} },
    features: {},
  };
  const result = render(<WorkspaceProvider host={host}>{ui}</WorkspaceProvider>);
  return {
    ...result,
    rerender: (nextUi) => result.rerender(<WorkspaceProvider host={host}>{nextUi}</WorkspaceProvider>),
  };
}

describe("AI summary pipeline fixes", () => {
  it("blocks generation with clear guidance when transcript is not ready yet", () => {
    const onGenerate = vi.fn();
    renderInProvider(
      <WorkspaceAiSummaryView
        aiSummary={null}
        loading={false}
        generating={false}
        canGenerate={false}
        onGenerate={onGenerate}
      />,
    );

    expect(screen.getByText("尚未生成转写")).toBeInTheDocument();
    expect(screen.getByText("请先完成视频转写或生成，再生成 AI 概括。")).toBeInTheDocument();
    const button = screen.getByRole("button", { name: "生成 AI 概括" });
    expect(button).toBeDisabled();
    expect(screen.queryByLabelText("AI 概括风格")).not.toBeInTheDocument();
  });

  it("allows picking a summary style template in both empty and ready states", async () => {
    const onGenerate = vi.fn();
    const { rerender } = renderInProvider(
      <WorkspaceAiSummaryView
        aiSummary={null}
        loading={false}
        generating={false}
        canGenerate={true}
        onGenerate={onGenerate}
      />,
    );

    const emptySelect = screen.getByLabelText("AI 概括风格");
    expect(emptySelect).toHaveAttribute("aria-haspopup", "listbox");
    fireEvent.click(emptySelect);
    fireEvent.click(screen.getByRole("option", { name: /操作教程/ }));
    expect(emptySelect).toHaveTextContent("操作教程");
    fireEvent.click(screen.getByRole("button", { name: "生成 AI 概括" }));
    expect(onGenerate).toHaveBeenLastCalledWith("tutorial");

    rerender(
      <WorkspaceAiSummaryView
        aiSummary={{
          title: "已有概括",
          content: "## 第一节\n\n内容",
          citations: [],
        }}
        loading={false}
        generating={false}
        canGenerate={true}
        canRegenerate={true}
        onGenerate={onGenerate}
      />,
    );

    const readySelect = screen.getByLabelText("AI 概括风格");
    fireEvent.click(readySelect);
    expect(screen.getByRole("listbox", { name: "AI 概括风格" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("option", { name: /学术论文/ }));
    expect(readySelect).toHaveTextContent("学术论文");
    fireEvent.click(screen.getByTitle("重新生成 AI 概括"));
    expect(onGenerate).toHaveBeenLastCalledWith("academic");

    // Opening the menu and then switching to generating/disabled closes the floating listbox automatically.
    fireEvent.click(readySelect);
    expect(screen.getByRole("listbox", { name: "AI 概括风格" })).toBeInTheDocument();
    rerender(
      <WorkspaceAiSummaryView
        aiSummary={{
          title: "已有概括",
          content: "## 第一节\n\n内容",
          citations: [],
        }}
        loading={false}
        generating={true}
        canGenerate={true}
        canRegenerate={true}
        onGenerate={onGenerate}
      />,
    );
    const disabledTrigger = screen.getByRole("button", { name: "AI 概括风格" });
    expect(disabledTrigger).toBeDisabled();
    expect(disabledTrigger).toHaveAttribute("aria-expanded", "false");
    await waitFor(() => {
      expect(screen.queryByRole("listbox", { name: "AI 概括风格" })).not.toBeInTheDocument();
    });
  });

  it("preserves generatingAiSummary on ai_summary_cleared unless resetGenerating is true", () => {
    const generatingState = {
      ...initialWorkspaceState,
      generatingAiSummary: true,
      aiSummary: { title: "old", content: "old", citations: [] },
    };

    const clearedMidRun = workspaceReducer(generatingState, { type: "ai_summary_cleared" });
    expect(clearedMidRun.aiSummary).toBeNull();
    expect(clearedMidRun.generatingAiSummary).toBe(true);

    const resetOnLeave = workspaceReducer(generatingState, {
      type: "ai_summary_cleared",
      resetGenerating: true,
    });
    expect(resetOnLeave.aiSummary).toBeNull();
    expect(resetOnLeave.generatingAiSummary).toBe(false);
  });
});
