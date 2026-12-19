import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { WorkspacePlayerColumn } from "@workspace/workspace/ui/WorkspacePlayerColumn";

function renderPlayer(overrides = {}) {
  const view = render(
    <WorkspacePlayerColumn
      seriesId="series-1"
      videoId="video-1"
      selectedVideo={{ id: "video-1", title: "视频一", sourceType: "video" }}
      videoSource="/media/video-1.mp4"
      subtitleSource="/media/video-1.vtt"
      onPlaybackRateChange={vi.fn()}
      hostRenderVideoPlayer={() => <video data-testid="stage-video" />}
      shortcutsEnabled
      playerVisible
      anyModalOpen={false}
      {...overrides}
    />,
  );
  return view;
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("WorkspacePlayerColumn popover dismissal and semantics", () => {
  it("exposes dialog popup semantics and the shared popover layer for the speed menu", async () => {
    renderPlayer();
    const speedTrigger = screen.getByRole("button", { name: "播放倍速" });
    expect(speedTrigger).toHaveAttribute("aria-haspopup", "dialog");

    fireEvent.click(speedTrigger);
    const speedDialog = await screen.findByRole("dialog", { name: "播放倍速" });
    const popover = speedDialog.parentElement;
    expect(popover.className).toContain("z-[55]");
    expect(popover.className).not.toContain("z-[70]");
  });

  it("closes the speed menu and subtitle popover when the player is hidden", async () => {
    const view = renderPlayer();
    fireEvent.click(screen.getByRole("button", { name: "播放倍速" }));
    await screen.findByRole("dialog", { name: "播放倍速" });

    fireEvent.click(screen.getByRole("button", { name: "字幕设置" }));
    const subtitleDialog = await screen.findByRole("dialog", { name: "字幕外观" });
    expect(subtitleDialog.className).toContain("z-[55]");
    expect(subtitleDialog.className).not.toContain("z-[70]");

    view.rerender(
      <WorkspacePlayerColumn
        seriesId="series-1"
        videoId="video-1"
        selectedVideo={{ id: "video-1", title: "视频一", sourceType: "video" }}
        videoSource="/media/video-1.mp4"
        subtitleSource="/media/video-1.vtt"
        onPlaybackRateChange={vi.fn()}
        hostRenderVideoPlayer={() => <video data-testid="stage-video" />}
        shortcutsEnabled
        playerVisible={false}
        anyModalOpen={false}
      />,
    );

    await waitFor(() => {
      expect(screen.queryByRole("dialog", { name: "播放倍速" })).not.toBeInTheDocument();
      expect(screen.queryByRole("dialog", { name: "字幕外观" })).not.toBeInTheDocument();
    });
  });

  it("closes open popovers when anyModalOpen becomes true", async () => {
    const view = renderPlayer();
    fireEvent.click(screen.getByRole("button", { name: "播放倍速" }));
    await screen.findByRole("dialog", { name: "播放倍速" });
    fireEvent.click(screen.getByRole("button", { name: "字幕设置" }));
    await screen.findByRole("dialog", { name: "字幕外观" });

    view.rerender(
      <WorkspacePlayerColumn
        seriesId="series-1"
        videoId="video-1"
        selectedVideo={{ id: "video-1", title: "视频一", sourceType: "video" }}
        videoSource="/media/video-1.mp4"
        subtitleSource="/media/video-1.vtt"
        onPlaybackRateChange={vi.fn()}
        hostRenderVideoPlayer={() => <video data-testid="stage-video" />}
        shortcutsEnabled
        playerVisible
        anyModalOpen
      />,
    );

    await waitFor(() => {
      expect(screen.queryByRole("dialog", { name: "播放倍速" })).not.toBeInTheDocument();
      expect(screen.queryByRole("dialog", { name: "字幕外观" })).not.toBeInTheDocument();
    });
  });
});

describe("WorkspaceNativeSubtitleSettings default props stay compatible", () => {
  it("keeps working without playerVisible/anyModalOpen props", async () => {
    renderPlayer();
    fireEvent.click(screen.getByRole("button", { name: "字幕设置" }));
    await screen.findByRole("dialog", { name: "字幕外观" });
    act(() => {
      fireEvent.keyDown(window, { key: "Escape" });
    });
    await waitFor(() => {
      expect(screen.queryByRole("dialog", { name: "字幕外观" })).not.toBeInTheDocument();
    });
  });
});
