import { WorkspaceVideoPlayer } from "@workspace/workspace/ui/WorkspaceVideoPlayer";
import { render } from "@src/testing/renderWorkspace";
import { cleanup, fireEvent, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

let pauseSpy;

beforeEach(() => {
  pauseSpy = vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
});

afterEach(() => {
  cleanup();
  pauseSpy.mockRestore();
});

describe("WorkspaceVideoPlayer", () => {
  it("seeks the <video> and calls play() when playerSeekRequest arrives", () => {
    const playMock = vi.fn(() => Promise.resolve());
    const playSpy = vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(playMock);

    try {
      const { rerender, container } = render(
        <WorkspaceVideoPlayer videoSource="/api/videos/s1/v1/preview" playerSeekRequest={null} />,
      );
      const video = container.querySelector("video");
      // jsdom: readyState is 0 by default; the effect attaches a one-time 'loadedmetadata' listener.
      expect(video).toBeInTheDocument();

      rerender(
        <WorkspaceVideoPlayer
          videoSource="/api/videos/s1/v1/preview"
          playerSeekRequest={{
            seconds: 12.5,
            endSeconds: 18,
            query: "",
            matchedText: "",
            chapterTitle: "Chapter 1",
            requestId: "1",
          }}
        />,
      );

      // Simulate metadata loaded → triggers the seek handler.
      Object.defineProperty(video, "readyState", { value: 1, configurable: true });
      Object.defineProperty(video, "duration", { value: 60, configurable: true });
      fireEvent.loadedMetadata(video);

      expect(video.currentTime).toBe(12.5);
      expect(playMock).toHaveBeenCalled();
    } finally {
      playSpy.mockRestore();
    }
  });

  it("clamps the seek to the video duration", () => {
    const playMock = vi.fn(() => Promise.resolve());
    const playSpy = vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(playMock);

    try {
      const { rerender, container } = render(
        <WorkspaceVideoPlayer videoSource="/api/videos/s1/v1/preview" playerSeekRequest={null} />,
      );
      const video = container.querySelector("video");
      Object.defineProperty(video, "readyState", { value: 1, configurable: true });
      Object.defineProperty(video, "duration", { value: 30, configurable: true });
      fireEvent.loadedMetadata(video);

      rerender(
        <WorkspaceVideoPlayer
          videoSource="/api/videos/s1/v1/preview"
          playerSeekRequest={{ seconds: 999, endSeconds: null, query: "", matchedText: "", chapterTitle: "", requestId: "2" }}
        />,
      );

      fireEvent.loadedMetadata(video);
      expect(video.currentTime).toBe(30);
    } finally {
      playSpy.mockRestore();
    }
  });

  it("restores the saved position only once for the current video source", () => {
    const { rerender, container } = render(
      <WorkspaceVideoPlayer
        videoSource="/api/videos/s1/v1/preview"
        resumeSeconds={12}
      />,
    );
    const video = container.querySelector("video");
    Object.defineProperty(video, "readyState", { value: 1, configurable: true });
    Object.defineProperty(video, "duration", { value: 60, configurable: true });
    fireEvent.loadedMetadata(video);

    rerender(
      <WorkspaceVideoPlayer
        videoSource="/api/videos/s1/v1/preview"
        resumeSeconds={12}
      />,
    );
    expect(video.currentTime).toBe(12);

    rerender(
      <WorkspaceVideoPlayer
        videoSource="/api/videos/s1/v1/preview"
        resumeSeconds={24}
      />,
    );
    expect(video.currentTime).toBe(12);
  });

  it("pauses the media when the preview panel unmounts", () => {
    const { unmount } = render(<WorkspaceVideoPlayer videoSource="/api/videos/s1/v1/preview" />);

    unmount();

    expect(pauseSpy).toHaveBeenCalledTimes(1);
  });

  it("keeps native track showing with overlay captions class outside fullscreen and syncs CC menu changes", async () => {
    const onSubtitlesEnabledChange = vi.fn();
    const { container, rerender } = render(
      <WorkspaceVideoPlayer
        videoSource="/api/videos/s1/v1/preview"
        subtitleSource="/api/videos/s1/v1/subtitles.vtt"
        subtitlesEnabled={false}
        onSubtitlesEnabledChange={onSubtitlesEnabledChange}
      />,
    );
    const video = container.querySelector("video");
    const trackElement = container.querySelector("track");
    const track = new EventTarget();
    const textTracks = new EventTarget();
    Object.defineProperty(track, "mode", { value: "disabled", writable: true, configurable: true });
    Object.defineProperty(trackElement, "track", { value: track, configurable: true });
    Object.defineProperty(video, "textTracks", { value: textTracks, configurable: true });

    // Toggle subtitlesEnabled to re-run the layout effect with mocked track/textTracks
    rerender(
      <WorkspaceVideoPlayer
        videoSource="/api/videos/s1/v1/preview"
        subtitleSource="/api/videos/s1/v1/subtitles.vtt"
        subtitlesEnabled
        onSubtitlesEnabledChange={onSubtitlesEnabledChange}
      />,
    );

    expect(video.className).toContain("workspace-video-overlay-captions");

    // Trigger track-added sync and verify native track stays "showing"
    textTracks.dispatchEvent(new Event("addtrack"));
    await waitFor(() => expect(track.mode).toBe("showing"));

    // Entering fullscreen removes overlay-captions class so native cues paint
    Object.defineProperty(document, "fullscreenElement", { value: video, configurable: true });
    fireEvent(document, new Event("fullscreenchange"));
    await waitFor(() => expect(video.className).not.toContain("workspace-video-overlay-captions"));

    // Leaving fullscreen restores overlay-captions class
    Object.defineProperty(document, "fullscreenElement", { value: null, configurable: true });
    fireEvent(document, new Event("fullscreenchange"));
    await waitFor(() => expect(video.className).toContain("workspace-video-overlay-captions"));

    // Turning captions off via native CC menu syncs back via onSubtitlesEnabledChange(false)
    track.mode = "disabled";
    textTracks.dispatchEvent(new Event("change"));
    expect(onSubtitlesEnabledChange).toHaveBeenCalledWith(false);
  });
});
