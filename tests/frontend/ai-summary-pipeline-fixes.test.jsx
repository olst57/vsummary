import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { WorkspaceProvider } from "@workspace/runtime/WorkspaceProvider";
import { WorkspaceAiSummaryView } from "@workspace/workspace/ui/views/WorkspaceAiSummaryView";
import { WorkspaceReadingPane } from "@workspace/workspace/ui/WorkspaceReadingPane";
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

  it("distinguishes applied vs pending template, highlights regenerate, and shows progress", () => {
    const onGenerate = vi.fn();
    const { rerender } = renderInProvider(
      <WorkspaceAiSummaryView
        aiSummary={{
          title: "已有概括",
          content: "## 第一节\n\n内容",
          citations: [],
          template: "detailed",
          updatedAt: "2026-12-26T10:00:00Z",
        }}
        loading={false}
        generating={false}
        canGenerate={true}
        canRegenerate={true}
        onGenerate={onGenerate}
      />,
    );

    const trigger = screen.getByLabelText("AI 概括风格");
    expect(trigger).toHaveTextContent("深度详记");
    fireEvent.click(trigger);
    expect(screen.getByText("当前已生成：深度详记")).toBeInTheDocument();

    // Selecting a different style keeps 2-step flow and highlights the regenerate button.
    fireEvent.click(screen.getByRole("option", { name: /操作教程/ }));
    expect(onGenerate).not.toHaveBeenCalled();
    expect(trigger).toHaveTextContent("操作教程");
    const regenBtn = screen.getByRole("button", { name: "重新生成 AI 概括" });
    expect(regenBtn).toHaveTextContent("重新生成");

    // Reopening the popover clearly distinguishes applied vs pending selection.
    fireEvent.click(trigger);
    expect(screen.getByText("已生成：深度详记")).toBeInTheDocument();
    expect(screen.getByText("已生成")).toBeInTheDocument();
    expect(screen.getByText(/已选「操作教程」/)).toBeInTheDocument();
    fireEvent.keyDown(document, { key: "Escape" });

    fireEvent.click(regenBtn);
    expect(onGenerate).toHaveBeenCalledWith("tutorial");

    // During regeneration: edit button is disabled and progress banner is visible.
    rerender(
      <WorkspaceAiSummaryView
        aiSummary={{
          title: "已有概括",
          content: "## 第一节\n\n内容",
          citations: [],
          template: "detailed",
          updatedAt: "2026-12-26T10:00:00Z",
        }}
        loading={false}
        generating={true}
        generationProgress={{
          stage: "generate_ai_summary",
          progress: 45,
          detail: "正在根据讲话内容生成概况",
          template: "tutorial",
        }}
        canGenerate={true}
        canRegenerate={true}
        onGenerate={onGenerate}
      />,
    );
    expect(screen.getByRole("button", { name: "编辑 AI 概括" })).toBeDisabled();
    const status = screen.getByRole("status");
    expect(status).toHaveTextContent("正在按「操作教程」风格重新生成 AI 概括");
    expect(status).toHaveTextContent("正在根据讲话内容生成概况");
    expect(status).toHaveTextContent("45%");
  });

  it("isolates heading IDs across dual AI summary panes and dismisses popover on modal event", async () => {
    const sharedSummary = {
      title: "双栏测试",
      content: "## 1. 现象\n\n正文一。\n\n## 2. 案例\n\n正文二。",
      citations: [],
      template: "general",
    };

    const { container } = renderInProvider(
      <div>
        <WorkspaceAiSummaryView aiSummary={sharedSummary} loading={false} generating={false} canGenerate={true} />
        <WorkspaceAiSummaryView aiSummary={sharedSummary} loading={false} generating={false} canGenerate={true} />
      </div>,
    );

    const h2Ids = Array.from(container.querySelectorAll("h2[id]")).map((node) => node.id);
    expect(h2Ids).toHaveLength(4);
    expect(new Set(h2Ids).size).toBe(4);

    // Opening the template menu and dispatching modal dismissal event closes the popover.
    const triggers = screen.getAllByLabelText("AI 概括风格");
    fireEvent.click(triggers[0]);
    expect(screen.getByRole("listbox", { name: "AI 概括风格" })).toBeInTheDocument();
    act(() => {
      window.dispatchEvent(new CustomEvent("vsummary:dismiss-popovers"));
    });
    await waitFor(() => {
      expect(screen.queryByRole("listbox", { name: "AI 概括风格" })).not.toBeInTheDocument();
    });
  });

  it("dismisses style popover when trigger scrolls outside its clipping scroll container", async () => {
    const { container } = renderInProvider(
      <div data-testid="scroller" style={{ overflowY: "auto", height: "400px" }}>
        <WorkspaceAiSummaryView
          aiSummary={{ title: "滚动测试", content: "## 一、测试\n\n内容", citations: [], template: "general" }}
          loading={false}
          generating={false}
          canGenerate={true}
        />
      </div>,
    );

    const scroller = screen.getByTestId("scroller");
    const trigger = screen.getByLabelText("AI 概括风格");
    let triggerTop = 120;
    scroller.getBoundingClientRect = () => ({
      top: 100,
      bottom: 500,
      left: 0,
      right: 600,
      width: 600,
      height: 400,
    });
    trigger.getBoundingClientRect = () => ({
      top: triggerTop,
      bottom: triggerTop + 32,
      left: 400,
      right: 520,
      width: 120,
      height: 32,
    });

    fireEvent.click(trigger);
    expect(screen.getByRole("listbox", { name: "AI 概括风格" })).toBeInTheDocument();

    // Scroll trigger above the scroller's top clip boundary -> popover closes instead of detaching.
    triggerTop = 50;
    act(() => {
      scroller.dispatchEvent(new Event("scroll", { bubbles: false }));
    });
    await waitFor(() => {
      expect(screen.queryByRole("listbox", { name: "AI 概括风格" })).not.toBeInTheDocument();
    });
    expect(container).toBeTruthy();
  });

  it("guards editing against background regeneration and external summary updates", () => {
    const onUpdate = vi.fn();
    const { rerender } = renderInProvider(
      <WorkspaceAiSummaryView
        aiSummary={{
          title: "旧标题",
          content: "旧内容",
          citations: [],
          template: "general",
          updatedAt: "2026-12-26T10:00:00Z",
        }}
        loading={false}
        generating={false}
        canGenerate={true}
        onUpdate={onUpdate}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "编辑 AI 概括" }));
    expect(screen.getByDisplayValue("旧标题")).toBeInTheDocument();

    // If regeneration starts in another pane while editing, Save is blocked with a warning.
    rerender(
      <WorkspaceAiSummaryView
        aiSummary={{
          title: "旧标题",
          content: "旧内容",
          citations: [],
          template: "general",
          updatedAt: "2026-12-26T10:00:00Z",
        }}
        loading={false}
        generating={true}
        canGenerate={true}
        onUpdate={onUpdate}
      />,
    );
    expect(screen.getByRole("button", { name: /保存/ })).toBeDisabled();
    expect(screen.getByText(/后台正在重新生成 AI 概括/)).toBeInTheDocument();

    // Once background regeneration completes with newer content, editor warns and allows reloading latest.
    rerender(
      <WorkspaceAiSummaryView
        aiSummary={{
          title: "新生成标题",
          content: "新生成内容",
          citations: [],
          template: "tutorial",
          updatedAt: "2026-12-26T10:02:00Z",
        }}
        loading={false}
        generating={false}
        canGenerate={true}
        onUpdate={onUpdate}
      />,
    );
    expect(screen.getByText(/AI 概括已在后台更新/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "载入最新内容" }));
    expect(screen.getByDisplayValue("新生成标题")).toBeInTheDocument();
    expect(screen.getByDisplayValue("新生成内容")).toBeInTheDocument();
  });

  it("disables regeneration in WorkspaceReadingPane when transcript is missing on a legacy summary", async () => {
    renderInProvider(
      <WorkspaceReadingPane
        ui={{}}
        tools={{
          aiSummary: { id: "ai-summary", title: "AI 概括", available: true, generated: true, status: "ready" },
          overview: { id: "overview", title: "逐字稿", available: true, generated: false, status: "pending" },
          preview: { id: "preview", title: "视频预览", available: false, generated: false, status: "unavailable", previewUrl: null, subtitleUrl: null },
        }}
        activeSeries={{ id: "s1", title: "系列", videos: [] }}
        selectedVideo={{ id: "v1", title: "旧视频", processed: false, hasTranscript: false }}
        selectedContextType="video"
        toolId="ai-summary"
        aiSummary={{
          title: "旧导入概括",
          content: "## 第一节\n\n正文",
          citations: [],
          template: "general",
        }}
        aiSummaryLoading={false}
        generatingAiSummary={false}
        onGenerateAiSummary={vi.fn()}
        onUpdateAiSummary={vi.fn()}
      />,
    );

    const styleBtn = await screen.findByRole("button", { name: "AI 概括风格" });
    const regenBtn = screen.getByRole("button", { name: "重新生成 AI 概括" });
    expect(styleBtn).toBeDisabled();
    expect(regenBtn).toBeDisabled();
  });

  it("tracks aiSummaryGenerationProgress and aiSummarySelectedTemplate in workspaceReducer", () => {
    const scopeState = {
      ...initialWorkspaceState,
      selectedContextType: "video",
      selectedSeriesId: "s1",
      selectedVideoId: "v1",
    };

    const selected = workspaceReducer(scopeState, {
      type: "ai_summary_template_selected",
      template: "academic",
    });
    expect(selected.aiSummarySelectedTemplate).toBe("academic");

    const started = workspaceReducer(selected, {
      type: "ai_summary_generation_started",
      template: "academic",
    });
    expect(started.generatingAiSummary).toBe(true);
    expect(started.aiSummaryGenerationProgress?.template).toBe("academic");

    const progressed = workspaceReducer(started, {
      type: "ai_summary_generation_progress_updated",
      seriesId: "s1",
      videoId: "v1",
      template: "academic",
      snapshot: { stage: "understand_frames", progress: 40, detail: "正在识别画面" },
    });
    expect(progressed.aiSummaryGenerationProgress).toEqual({
      stage: "understand_frames",
      progress: 40,
      detail: "正在识别画面",
      template: "academic",
    });

    const loaded = workspaceReducer(progressed, {
      type: "ai_summary_loaded",
      seriesId: "s1",
      videoId: "v1",
      source: "generation",
      summary: { title: "新概括", content: "正文", citations: [], template: "academic" },
    });
    expect(loaded.generatingAiSummary).toBe(false);
    expect(loaded.aiSummaryGenerationProgress).toBeNull();
    expect(loaded.aiSummarySelectedTemplate).toBeNull();
  });

  it("preserves regeneration progress on regular load while running, clears tools status on failure, and isolates edits", () => {
    const runningScope = {
      ...initialWorkspaceState,
      selectedContextType: "video",
      selectedSeriesId: "s1",
      selectedVideoId: "v1",
      tools: {
        aiSummary: { id: "ai-summary", title: "AI 概括", available: true, generated: true, status: "running" },
      },
      aiSummarySelectedTemplate: "academic",
    };

    // Returning to a running video receives SSE progress even before generatingAiSummary was set.
    const withProgress = workspaceReducer(runningScope, {
      type: "ai_summary_generation_progress_updated",
      seriesId: "s1",
      videoId: "v1",
      template: "academic",
      snapshot: { stage: "generate_ai_summary", progress: 45, detail: "正在生成" },
    });
    expect(withProgress.generatingAiSummary).toBe(true);

    // Loading the existing summary while regeneration is running must NOT wipe progress or selected template.
    const afterStaleLoad = workspaceReducer(withProgress, {
      type: "ai_summary_loaded",
      seriesId: "s1",
      videoId: "v1",
      summary: { title: "旧概括", content: "旧正文", citations: [], template: "general" },
    });
    expect(afterStaleLoad.generatingAiSummary).toBe(true);
    expect(afterStaleLoad.aiSummaryGenerationProgress?.progress).toBe(45);
    expect(afterStaleLoad.aiSummarySelectedTemplate).toBe("academic");

    // Manual edit save & failure preserve pending template and active generation state.
    const afterEditSave = workspaceReducer(afterStaleLoad, {
      type: "ai_summary_loaded",
      seriesId: "s1",
      videoId: "v1",
      source: "edit",
      summary: { title: "改字后", content: "旧正文", citations: [], template: "general" },
    });
    expect(afterEditSave.aiSummarySelectedTemplate).toBe("academic");
    expect(afterEditSave.generatingAiSummary).toBe(true);

    const afterEditFail = workspaceReducer(afterEditSave, {
      type: "ai_summary_update_failed",
      seriesId: "s1",
      videoId: "v1",
      message: "保存失败",
    });
    expect(afterEditFail.generatingAiSummary).toBe(true);
    expect(afterEditFail.aiSummaryGenerationProgress?.progress).toBe(45);

    // Generation failure must also clear stale tools.aiSummary.status === "running".
    const afterGenFail = workspaceReducer(afterEditFail, {
      type: "ai_summary_generation_failed",
      seriesId: "s1",
      videoId: "v1",
      message: "模型超时",
    });
    expect(afterGenFail.generatingAiSummary).toBe(false);
    expect(afterGenFail.aiSummaryGenerationProgress).toBeNull();
    expect(afterGenFail.tools.aiSummary.status).toBe("ready");

    // Empty-state generation start uses first-time wording (not "重新生成"), and series_context_selected clears summary state.
    const emptyStart = workspaceReducer(
      { ...initialWorkspaceState, selectedContextType: "video", selectedSeriesId: "s1", selectedVideoId: "v1" },
      { type: "ai_summary_generation_started", template: "minimal" },
    );
    expect(emptyStart.aiSummaryGenerationProgress?.detail).toContain("正在准备生成");
    expect(emptyStart.aiSummaryGenerationProgress?.detail).not.toContain("重新生成");

    const backToSeries = workspaceReducer(afterEditSave, { type: "series_context_selected" });
    expect(backToSeries.aiSummary).toBeNull();
    expect(backToSeries.generatingAiSummary).toBe(false);
    expect(backToSeries.aiSummaryGenerationProgress).toBeNull();
    expect(backToSeries.aiSummarySelectedTemplate).toBeNull();
  });

  it("normalizes unknown legacy template values cleanly without UI contradiction or invalid submission", () => {
    const onGenerate = vi.fn();
    renderInProvider(
      <WorkspaceAiSummaryView
        aiSummary={{
          title: "历史概括",
          content: "## 第一节\n\n内容",
          citations: [],
          template: "legacy_custom",
        }}
        loading={false}
        generating={false}
        canGenerate={true}
        canRegenerate={true}
        onGenerate={onGenerate}
      />,
    );

    const trigger = screen.getByLabelText("AI 概括风格");
    expect(trigger).toHaveTextContent("通用概括");
    const regenBtn = screen.getByRole("button", { name: "重新生成 AI 概括" });
    expect(regenBtn).not.toHaveTextContent("重新生成");
    fireEvent.click(regenBtn);
    expect(onGenerate).toHaveBeenCalledWith("general");
  });

  it("respects explicit tools.hasTranscript and does not falsely disable regeneration on processed videos without subtitleUrl", async () => {
    const { rerender } = renderInProvider(
      <WorkspaceReadingPane
        ui={{}}
        tools={{
          hasTranscript: false,
          aiSummary: { id: "ai-summary", title: "AI 概括", available: true, generated: true, status: "ready" },
          overview: { id: "overview", title: "逐字稿", available: true, generated: true, status: "ready" },
          preview: { id: "preview", title: "视频预览", available: false, generated: false, status: "unavailable", previewUrl: null, subtitleUrl: null },
        }}
        activeSeries={{ id: "s1", title: "系列", videos: [] }}
        selectedVideo={{ id: "v1", title: "视频", processed: true, hasTranscript: true }}
        selectedContextType="video"
        toolId="ai-summary"
        aiSummary={{ title: "旧概括", content: "## 一\n\n正文", citations: [], template: "general" }}
        aiSummaryLoading={false}
        generatingAiSummary={false}
        onGenerateAiSummary={vi.fn()}
        onUpdateAiSummary={vi.fn()}
      />,
    );
    expect(await screen.findByRole("button", { name: "重新生成 AI 概括" })).toBeDisabled();

    // Custom host without tools.hasTranscript and without preview.subtitleUrl, but processed/overview ready -> enabled.
    rerender(
      <WorkspaceReadingPane
        ui={{}}
        tools={{
          aiSummary: { id: "ai-summary", title: "AI 概括", available: true, generated: true, status: "ready" },
          overview: { id: "overview", title: "逐字稿", available: true, generated: true, status: "ready" },
          preview: { id: "preview", title: "视频预览", available: false, generated: false, status: "unavailable", previewUrl: null, subtitleUrl: null },
        }}
        activeSeries={{ id: "s1", title: "系列", videos: [] }}
        selectedVideo={{ id: "v1", title: "视频", processed: true, hasTranscript: false }}
        selectedContextType="video"
        toolId="ai-summary"
        aiSummary={{ title: "旧概括", content: "## 一\n\n正文", citations: [], template: "general" }}
        aiSummaryLoading={false}
        generatingAiSummary={false}
        onGenerateAiSummary={vi.fn()}
        onUpdateAiSummary={vi.fn()}
      />,
    );
    expect(screen.getByRole("button", { name: "重新生成 AI 概括" })).not.toBeDisabled();
  });
});
