import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { WorkspaceMindmapView } from "@workspace/workspace/ui/views/WorkspaceMindmapView";
import { WorkspaceSeriesMindmapView } from "@workspace/workspace/ui/views/WorkspaceSeriesMindmapView";

const exportState = vi.hoisted(() => ({ calls: [], reject: true }));

vi.mock("@workspace/workspace/ui/MindmapCanvas", () => ({
  MindmapCanvas: ({ markmapRef }) => {
    if (markmapRef) markmapRef.current = { fakeMarkmap: true };
    return <svg className="mindmap-svg" />;
  },
}));

vi.mock("@workspace/workspace/ui/mindmapSVGExport", () => ({
  exportMindmapAsSVG: (mm, filename) => {
    exportState.calls.push({ mm, filename });
    return exportState.reject
      ? Promise.reject(new Error("state.rect is empty"))
      : Promise.resolve();
  },
}));

const mindmap = {
  id: "root",
  title: "根节点",
  start_seconds: 0,
  end_seconds: 10,
  children: [{ id: "child", title: "子节点", start_seconds: 1, end_seconds: 2, children: [] }],
};

describe("Mindmap view SVG export failure handling", () => {
  beforeEach(() => {
    exportState.calls = [];
    exportState.reject = true;
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("surfaces a failed export in the video mindmap view instead of an unhandled rejection", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    render(
      <WorkspaceMindmapView
        tools={{ mindmap: { available: true, generated: true } }}
        mindmap={mindmap}
        selectedNode={null}
        mindmapLoading={false}
        isGeneratingMindmapSelectedVideo={false}
        onFocusNode={vi.fn()}
        onGenerateMindmap={vi.fn()}
        seriesId="series-1"
        videoId="video-1"
        theme="light"
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "展开导图工具" }));
    fireEvent.click(await screen.findByRole("button", { name: "导出 SVG" }));

    await waitFor(() => {
      expect(screen.getByRole("alert")).toHaveTextContent("导出 SVG 失败，请稍后重试。");
    });
    expect(exportState.calls).toHaveLength(1);
    expect(exportState.calls[0].filename).toBe("mindmap-video-1.svg");
    expect(errorSpy).toHaveBeenCalled();

    exportState.reject = false;
    fireEvent.click(screen.getByRole("button", { name: "导出 SVG" }));
    await waitFor(() => {
      expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    });
    expect(exportState.calls).toHaveLength(2);
  });

  it("surfaces a failed export in the series mindmap view", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    render(
      <WorkspaceSeriesMindmapView
        seriesId="series-1"
        seriesMindmap={mindmap}
        seriesMindmapAvailable
        seriesMindmapLoading={false}
        generatingSeriesMindmap={false}
        selectedNode={null}
        onFocusNode={vi.fn()}
        onGenerateSeriesMindmap={vi.fn()}
        theme="light"
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "展开导图工具" }));
    fireEvent.click(await screen.findByRole("button", { name: "导出 SVG" }));

    await waitFor(() => {
      expect(screen.getByRole("alert")).toHaveTextContent("导出 SVG 失败，请稍后重试。");
    });
    expect(exportState.calls[0].filename).toBe("series-mindmap-series-1.svg");
    expect(errorSpy).toHaveBeenCalled();
  });

  it("renders retry and regenerate fallback instead of blank screen when video mindmap failed to load", () => {
    const onRetryLoadMindmap = vi.fn();
    const onGenerateMindmap = vi.fn();
    render(
      <WorkspaceMindmapView
        tools={{ mindmap: { available: true, generated: true } }}
        mindmap={null}
        mindmapLoadError="mindmap.title 缺失或不是有效文本。"
        selectedNode={null}
        mindmapLoading={false}
        isGeneratingMindmapSelectedVideo={false}
        onFocusNode={vi.fn()}
        onGenerateMindmap={onGenerateMindmap}
        onRetryLoadMindmap={onRetryLoadMindmap}
        seriesId="series-1"
        videoId="video-1"
        theme="light"
      />,
    );

    expect(screen.getByText("思维导图加载失败")).toBeInTheDocument();
    expect(screen.getByText("mindmap.title 缺失或不是有效文本。")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "重试加载" }));
    expect(onRetryLoadMindmap).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: "重新生成思维导图" }));
    expect(onGenerateMindmap).toHaveBeenCalledWith(null);
  });

  it("renders retry and regenerate fallback when series mindmap failed to load", () => {
    const onRetryLoadSeriesMindmap = vi.fn();
    const onGenerateSeriesMindmap = vi.fn();
    render(
      <WorkspaceSeriesMindmapView
        seriesId="series-1"
        seriesMindmap={null}
        seriesMindmapAvailable
        seriesMindmapLoading={false}
        seriesMindmapLoadError="系列导图请求超时"
        generatingSeriesMindmap={false}
        selectedNode={null}
        onFocusNode={vi.fn()}
        onGenerateSeriesMindmap={onGenerateSeriesMindmap}
        onRetryLoadSeriesMindmap={onRetryLoadSeriesMindmap}
        theme="light"
      />,
    );

    expect(screen.getByText("系列思维导图加载失败")).toBeInTheDocument();
    expect(screen.getByText("系列导图请求超时")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "重试加载" }));
    expect(onRetryLoadSeriesMindmap).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: "重新生成系列导图" }));
    expect(onGenerateSeriesMindmap).toHaveBeenCalledWith(null);
  });
});
