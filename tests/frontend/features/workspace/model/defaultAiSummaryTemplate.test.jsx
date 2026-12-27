import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { AI_SUMMARY_TEMPLATES } from "@workspace/workspace/model/aiSummaryTemplates";
import { createWorkspaceApi } from "@workspace/workspace/model/workspaceApi";
import { createWorkspaceContentActionFactory } from "@workspace/workspace/model/workspaceContentActions";
import { createInitialWorkspaceState } from "@workspace/workspace/model/workspaceState";
import { WorkspaceProvider } from "@workspace/runtime/WorkspaceProvider";
import { WorkspaceLibraryPanel } from "@workspace/workspace/ui/WorkspaceLibraryPanel";
import { WorkspaceAiSummaryView } from "@workspace/workspace/ui/views/WorkspaceAiSummaryView";
import { normalizeUiSettings as normalizeLocalUiSettings } from "@src/local-features/workspace/model/localUiNormalizer";
import { SummaryTab } from "@src/local-features/workspace/ui/settings/SummaryTab";

function renderInProvider(ui) {
  const host = {
    storage: window.localStorage,
    api: { resourceUrl: (url) => url, fetchJson: vi.fn(), dispose: () => {} },
    features: {},
  };
  const result = render(<WorkspaceProvider host={host}>{ui}</WorkspaceProvider>);
  return {
    ...result,
    rerender: (nextUi) => result.rerender(<WorkspaceProvider host={host}>{nextUi}</WorkspaceProvider>),
  };
}

describe("Default AI summary template end-to-end frontend behavior", () => {
  it("omits ai_summary_template / template in API requests unless explicitly overridden", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ job_id: "job-1", status: "queued" }),
    });
    const api = createWorkspaceApi({ fetch: fetchMock, subscribe: vi.fn() });

    await api.generateVideoSummary("s1", "v1");
    const bodyDefault = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(bodyDefault).not.toHaveProperty("ai_summary_template");

    await api.generateVideoSummary("s1", "v1", { aiSummaryTemplate: "general" });
    const bodyExplicitGeneral = JSON.parse(fetchMock.mock.calls[1][1].body);
    expect(bodyExplicitGeneral.ai_summary_template).toBe("general");

    await api.generateVideoAiSummary("s1", "v1");
    const aiBodyDefault = JSON.parse(fetchMock.mock.calls[2][1].body);
    expect(aiBodyDefault).toEqual({});

    await api.generateVideoAiSummary("s1", "v1", "tutorial");
    const aiBodyExplicit = JSON.parse(fetchMock.mock.calls[3][1].body);
    expect(aiBodyExplicit).toEqual({ template: "tutorial" });
  });

  it("onGenerateVideo omits template when called with no args and preserves explicit 'general' override", async () => {
    const generateVideoSummary = vi.fn().mockResolvedValue({ jobId: "job-1", status: "queued" });
    const createActions = createWorkspaceContentActionFactory({ generateVideoSummary });
    const state = {
      ...createInitialWorkspaceState(),
      selectedContextType: "video",
      selectedSeriesId: "s1",
      selectedVideoId: "v1",
      ui: { ...createInitialWorkspaceState().ui, aiSummaryTemplate: "detailed" },
    };

    // Unspecified call (e.g. Agent generate_overview) must NOT send "general"
    await createActions({ state, dispatch: vi.fn(), selectedVideo: { id: "v1" } }).onGenerateVideo();
    expect(generateVideoSummary).toHaveBeenLastCalledWith("s1", "v1", {
      transcriptEnhancementEnabled: true,
    });

    // Explicit "general" override when global default is "detailed" MUST be forwarded
    await createActions({ state, dispatch: vi.fn(), selectedVideo: { id: "v1" } }).onGenerateVideo("general");
    expect(generateVideoSummary).toHaveBeenLastCalledWith("s1", "v1", {
      transcriptEnhancementEnabled: true,
      aiSummaryTemplate: "general",
    });
  });

  it("WorkspaceLibraryPanel follows async/updated defaultAiSummaryTemplate and supports one-off override", () => {
    const onGenerateVideo = vi.fn();
    const activeSeries = {
      id: "s1",
      title: "Series 1",
      videos: [{ id: "v1", title: "Video 1", processed: false, status: "ready", hasTranscript: false }],
    };
    const baseProps = {
      activeSeries,
      selectedContextType: "video",
      selectedVideo: activeSeries.videos[0],
      isGeneratingSelectedVideo: false,
      isGeneratingSeries: false,
      onGenerateVideo,
      processingMode: "summary",
      summaryStyleInFooter: true,
    };

    const { rerender } = renderInProvider(
      <WorkspaceLibraryPanel {...baseProps} defaultAiSummaryTemplate="general" />,
    );
    expect(screen.getByText(/通用概括/)).toBeInTheDocument();

    // Clicking generate without manual override sends null -> follows backend live default
    fireEvent.click(screen.getByRole("button", { name: "生成 AI 概括" }));
    expect(onGenerateVideo).toHaveBeenLastCalledWith(null);

    // Settings load / change default to "detailed" -> footer syncs immediately
    rerender(<WorkspaceLibraryPanel {...baseProps} defaultAiSummaryTemplate="detailed" />);
    expect(screen.getByText(/深度详记/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "生成 AI 概括" }));
    expect(onGenerateVideo).toHaveBeenLastCalledWith(null);

    // User manually overrides back to "general" for one run -> forwards explicit "general"
    fireEvent.click(screen.getByRole("button", { name: /选择 AI 概括风格/ }));
    fireEvent.click(screen.getByRole("option", { name: /通用概括/ }));
    expect(screen.getByText(/将直接生成风格为“通用概括”的概括/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "生成 AI 概括" }));
    expect(onGenerateVideo).toHaveBeenLastCalledWith("general");

    // Changing global default again resets manual override and follows new default
    rerender(<WorkspaceLibraryPanel {...baseProps} defaultAiSummaryTemplate="tutorial" />);
    expect(screen.getByText(/将直接生成风格为“操作教程”的概括/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "生成 AI 概括" }));
    expect(onGenerateVideo).toHaveBeenLastCalledWith(null);
  });

  it("WorkspaceAiSummaryView empty state follows defaultTemplate without implicitly sending 'general'", () => {
    const onGenerate = vi.fn();
    const { rerender } = renderInProvider(
      <WorkspaceAiSummaryView
        aiSummary={null}
        loading={false}
        generating={false}
        canGenerate={true}
        defaultTemplate="detailed"
        onGenerate={onGenerate}
      />,
    );

    expect(screen.getByRole("button", { name: "AI 概括风格" })).toHaveTextContent("深度详记");
    fireEvent.click(screen.getByRole("button", { name: "生成 AI 概括" }));
    expect(onGenerate).toHaveBeenLastCalledWith(null);

    // Manual override to "general" while default is "detailed" forwards explicit "general"
    fireEvent.click(screen.getByRole("button", { name: "AI 概括风格" }));
    fireEvent.click(screen.getByRole("option", { name: /通用概括/ }));
    fireEvent.click(screen.getByRole("button", { name: "生成 AI 概括" }));
    expect(onGenerate).toHaveBeenLastCalledWith("general");

    // Default update resets manual override
    rerender(
      <WorkspaceAiSummaryView
        aiSummary={null}
        loading={false}
        generating={false}
        canGenerate={true}
        defaultTemplate="academic"
        onGenerate={onGenerate}
      />,
    );
    expect(screen.getByRole("button", { name: "AI 概括风格" })).toHaveTextContent("学术论文");
  });

  it("SummaryTab reuses shared AI_SUMMARY_TEMPLATES and localUiNormalizer falls back on invalid values", () => {
    const onChangeSetting = vi.fn();
    render(
      <SummaryTab
        ui={{
          outputLanguage: "auto",
          aiSummaryTemplate: "general",
          generationReasoningEffort: "follow",
          autoGenerateArtifacts: [],
          chapterVisualMode: "screenshots",
          noteVisualMode: "off",
          aiSummaryMultimodalEnabled: false,
          maxVisualInputImages: 10,
          noteMaxImages: 10,
          mindmapVisualInput: "none",
          cardsVisualInput: "none",
          videoGenerationConcurrency: 1,
        }}
        onChangeSetting={onChangeSetting}
      />,
    );

    const trigger = screen.getByRole("button", { name: "默认 AI 概括风格" });
    fireEvent.click(trigger);
    const options = screen.getAllByRole("option");
    expect(options).toHaveLength(AI_SUMMARY_TEMPLATES.length);

    fireEvent.click(screen.getByRole("option", { name: /深度详记/ }));
    expect(onChangeSetting).toHaveBeenCalledWith("aiSummaryTemplate", "detailed");

    expect(normalizeLocalUiSettings({ aiSummaryTemplate: "detailed" }).aiSummaryTemplate).toBe("detailed");
    expect(normalizeLocalUiSettings({ aiSummaryTemplate: "invalid_template" }).aiSummaryTemplate).toBe("general");
    expect(normalizeLocalUiSettings({}).aiSummaryTemplate).toBe("general");
  });
});
