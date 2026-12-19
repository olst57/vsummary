import { render } from "@src/testing/renderWorkspace";
import { screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { WorkspaceReadingPane } from "@workspace/workspace/ui/WorkspaceReadingPane";

const overviewMock = vi.hoisted(() => ({ shouldThrow: true }));

vi.mock("@workspace/workspace/ui/views/WorkspaceOverviewView", () => ({
  WorkspaceOverviewView: () => {
    if (overviewMock.shouldThrow) {
      throw new Error("overview render failed");
    }
    return <div data-testid="overview-ok">overview ok</div>;
  },
}));

const selectedVideo = { id: "video-1", title: "第一讲", hasTranscript: true };
const activeSeries = { id: "series-1", title: "课程", videos: [] };
const tools = { overview: { generated: true }, knowledgeCards: { available: true, generated: false }, preview: {} };

const baseProps = {
  ui: { showTakeaways: true },
  tools,
  chat: null,
  summary: null,
  aiSummary: null,
  mindmap: null,
  knowledgeCards: null,
  knowledgeCardsGenerating: false,
  knowledgeCardsFeedback: null,
  notes: null,
  activeSeries,
  selectedVideo,
  selectedContextType: "video",
  selectedNode: null,
  toolId: "overview",
  selectedChapterId: null,
  summaryLoading: false,
  mindmapLoading: false,
  knowledgeCardsLoading: false,
  notesLoading: false,
  savingNote: false,
  isGeneratingMindmapSelectedVideo: false,
  isGeneratingSelectedVideo: false,
  onSelectTool: vi.fn(),
  onFocusNode: vi.fn(),
  onSeek: vi.fn(),
  onGenerateMindmap: vi.fn(),
  onGenerateKnowledgeCards: vi.fn(),
  onClearKnowledgeCardsFeedback: vi.fn(),
  onCreateNote: vi.fn(),
  onUpdateNote: vi.fn(),
  onDeleteNote: vi.fn(),
  onOpenCitationReference: vi.fn(),
};

function pane(overrides = {}) {
  return <WorkspaceReadingPane {...baseProps} {...overrides} />;
}

describe("WorkspaceReadingPane lazy view error boundary", () => {
  afterEach(() => {
    overviewMock.shouldThrow = true;
    vi.restoreAllMocks();
  });

  it("shows recovery UI instead of blanking the page while keeping the tool header", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    render(pane());

    await waitFor(() => {
      expect(errorSpy).toHaveBeenCalled();
    });
    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent("内容加载失败");
    expect(screen.getByRole("button", { name: "重试" })).toBeInTheDocument();
    // Tool header (outside the boundary) still renders.
    expect(screen.getByRole("heading", { name: "逐字稿" })).toBeInTheDocument();
  });

  it("resets the boundary when switching tool or video", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { rerender } = render(pane());

    await waitFor(() => {
      expect(screen.getByRole("alert")).toHaveTextContent("内容加载失败");
    });

    overviewMock.shouldThrow = false;
    rerender(pane({ notes: { notes: [] }, toolId: "notes" }));

    await waitFor(() => {
      expect(screen.getByText("全部笔记")).toBeInTheDocument();
    });
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();

    // Switch back to the overview view now that it renders successfully.
    rerender(pane({ selectedVideo: { ...selectedVideo, id: "video-2" } }));

    await waitFor(() => {
      expect(screen.getByTestId("overview-ok")).toBeInTheDocument();
    });
  });
});
