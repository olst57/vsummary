import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import {
  assignVideosToSeriesFolder,
  createSeriesFolder,
  dissolveSeriesFolder,
  loadSeriesFolders,
  loadVideoSort,
  normalizeSeriesFolders,
  persistSeriesFolders,
  persistVideoSort,
  pruneSeriesFoldersVideos,
  renameSeriesFolder,
  toggleSeriesFolderCollapsed,
} from "../../src/frontend/packages/workspace-ui/src/workspace/ui/seriesFolderGroups";
import { WorkspaceProvider } from "../../src/frontend/packages/workspace-ui/src/runtime/WorkspaceProvider";
import { WorkspaceLibraryPanel } from "../../src/frontend/packages/workspace-ui/src/workspace/ui/WorkspaceLibraryPanel";

function createMemoryStorage() {
  const store = new Map();
  return {
    getItem: (key) => (store.has(key) ? store.get(key) : null),
    setItem: (key, value) => store.set(key, String(value)),
    removeItem: (key) => store.delete(key),
    dump: () => Object.fromEntries(store.entries()),
  };
}

describe("seriesFolderGroups", () => {
  it("creates, assigns, renames, toggles, dissolves, prunes, and persists via scoped storage", () => {
    const storage = createMemoryStorage();
    let state = loadSeriesFolders("series-1", storage);
    expect(state).toEqual({ folders: [], videoFolderMap: {} });

    state = createSeriesFolder(state, " 第一章 ", ["v1", "v2"]);
    expect(state.folders).toHaveLength(1);
    const folderId = state.folders[0].id;
    expect(state.folders[0].name).toBe("第一章");
    expect(state.videoFolderMap).toEqual({ v1: folderId, v2: folderId });

    state = renameSeriesFolder(state, folderId, "入门篇");
    expect(state.folders[0].name).toBe("入门篇");

    state = toggleSeriesFolderCollapsed(state, folderId);
    expect(state.folders[0].collapsed).toBe(true);

    persistSeriesFolders("series-1", state, storage);
    const reloaded = loadSeriesFolders("series-1", storage);
    expect(reloaded).toEqual(state);

    state = assignVideosToSeriesFolder(state, null, ["v2"]);
    expect(state.videoFolderMap).toEqual({ v1: folderId });

    state = pruneSeriesFoldersVideos(state, ["v2"]);
    expect(state.videoFolderMap).toEqual({});

    state = dissolveSeriesFolder(state, folderId);
    expect(state).toEqual({ folders: [], videoFolderMap: {} });
    persistSeriesFolders("series-1", state, storage);
    expect(storage.dump()).toEqual({});
  });

  it("drops invalid folder references when normalizing corrupted payloads", () => {
    const normalized = normalizeSeriesFolders({
      folders: [
        { id: "f1", name: "  Valid  ", collapsed: 1 },
        { id: "f1", name: "Duplicate" },
        { id: "", name: "Empty id" },
      ],
      videoFolderMap: { v1: "f1", v2: "ghost" },
    });
    expect(normalized).toEqual({
      folders: [{ id: "f1", name: "Valid", collapsed: true }],
      videoFolderMap: { v1: "f1" },
    });
  });
});

describe("WorkspaceLibraryPanel S3a multi-select & folders", () => {
  const sampleSeries = {
    id: "series-1",
    title: "测试系列",
    videos: [
      { id: "v1", title: "EP01 第一课", processed: false, hasTranscript: false },
      { id: "v2", title: "EP02 第二课", processed: false, hasTranscript: false },
      { id: "v3", title: "EP03 第三课", processed: true, hasTranscript: true },
    ],
  };

  it("supports Shift range selection and never falls back to full-series generation without onGenerateSelectedVideos", () => {
    const storage = createMemoryStorage();
    const onGenerateSeries = vi.fn();
    const host = { api: { dispose: vi.fn() }, storage, features: {} };

    render(
      <WorkspaceProvider host={host}>
        <WorkspaceLibraryPanel
          activeSeries={sampleSeries}
          preferenceStorage={storage}
          selectedContextType="series"
          selectedVideo={null}
          onGenerateSeries={onGenerateSeries}
          onSelectVideo={vi.fn()}
          onSelectSeriesContext={vi.fn()}
          onEnterLibraryHome={vi.fn()}
        />
      </WorkspaceProvider>,
    );

    // Local HEAD adaptation: seriesKindLabel must remain removed
    expect(screen.queryByText("本地文件夹")).not.toBeInTheDocument();

    // Select v1 via select button, then Shift-click v3 select button to select v1..v3
    fireEvent.click(screen.getByRole("button", { name: "选择 EP01 第一课" }));
    fireEvent.click(screen.getByRole("button", { name: "选择 EP03 第三课" }), { shiftKey: true });

    expect(screen.getByRole("button", { name: "取消选择 EP01 第一课" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "取消选择 EP02 第二课" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "取消选择 EP03 第三课" })).toBeInTheDocument();
    // Without onGenerateSelectedVideos, selected-generate button is not rendered
    expect(screen.queryByRole("button", { name: "处理所选视频" })).not.toBeInTheDocument();
    expect(onGenerateSeries).not.toHaveBeenCalled();
  });

  it("submits only pending selected video IDs when onGenerateSelectedVideos is provided (S3b)", () => {
    const storage = createMemoryStorage();
    const onGenerateSelectedVideos = vi.fn();
    const onGenerateSeries = vi.fn();
    const host = { api: { dispose: vi.fn() }, storage, features: {} };

    render(
      <WorkspaceProvider host={host}>
        <WorkspaceLibraryPanel
          activeSeries={sampleSeries}
          preferenceStorage={storage}
          selectedContextType="series"
          selectedVideo={null}
          onGenerateSeries={onGenerateSeries}
          onGenerateSelectedVideos={onGenerateSelectedVideos}
          onSelectVideo={vi.fn()}
          onSelectSeriesContext={vi.fn()}
          onEnterLibraryHome={vi.fn()}
        />
      </WorkspaceProvider>,
    );

    // Select v1..v3 (v3 is already processed, only v1 & v2 are pending)
    fireEvent.click(screen.getByRole("button", { name: "选择 EP01 第一课" }));
    fireEvent.click(screen.getByRole("button", { name: "选择 EP03 第三课" }), { shiftKey: true });

    const generateSelectedBtn = screen.getByRole("button", { name: "处理所选视频" });
    fireEvent.click(generateSelectedBtn);

    expect(onGenerateSelectedVideos).toHaveBeenCalledTimes(1);
    expect(onGenerateSelectedVideos).toHaveBeenCalledWith(["v1", "v2"]);
    expect(onGenerateSeries).not.toHaveBeenCalled();
  });

  it("persists video list sort mode per series and reorders rows (S6)", () => {
    const storage = createMemoryStorage();
    expect(loadVideoSort("series-sort", storage)).toBe("episode");
    persistVideoSort("series-sort", "recent", storage);
    expect(loadVideoSort("series-sort", storage)).toBe("recent");

    const sortSeries = {
      id: "series-sort",
      title: "排序测试",
      videos: [
        { id: "v10", title: "EP10 较旧", updatedAt: "2026-01-01T00:00:00Z", processed: false, hasTranscript: false },
        { id: "v2", title: "EP2 最新", updatedAt: "2026-01-03T00:00:00Z", processed: false, hasTranscript: false },
        { id: "v1", title: "EP1 中间", updatedAt: "2026-01-02T00:00:00Z", processed: false, hasTranscript: false },
      ],
    };
    const host = { api: { dispose: vi.fn() }, storage, features: {} };

    render(
      <WorkspaceProvider host={host}>
        <WorkspaceLibraryPanel
          activeSeries={sortSeries}
          preferenceStorage={storage}
          selectedContextType="series"
          selectedVideo={null}
          onSelectVideo={vi.fn()}
          onSelectSeriesContext={vi.fn()}
          onEnterLibraryHome={vi.fn()}
        />
      </WorkspaceProvider>,
    );

    const rowsRecent = screen.getAllByRole("button", { name: /^选择 EP/ }).map((el) => el.getAttribute("aria-label"));
    expect(rowsRecent).toEqual(["选择 EP2 最新", "选择 EP1 中间", "选择 EP10 较旧"]);

    // Switch sort to "按集数"
    fireEvent.click(screen.getByRole("button", { name: "视频列表排序" }));
    fireEvent.click(screen.getByRole("option", { name: "按集数" }));
    expect(loadVideoSort("series-sort", storage)).toBe("episode");

    const rowsEpisode = screen.getAllByRole("button", { name: /^选择 EP/ }).map((el) => el.getAttribute("aria-label"));
    expect(rowsEpisode).toEqual(["选择 EP1 中间", "选择 EP2 最新", "选择 EP10 较旧"]);
  });
});
