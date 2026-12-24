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
    const play = vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue();
    try {
      const { rerender, container } = render(
        <WorkspaceVideoPlayer videoSource="/api/videos/s1/v1/preview" resumeSeconds={12} />,
      );
      const video = container.querySelector("video");
      Object.defineProperty(video, "readyState", { value: 1, configurable: true });
      Object.defineProperty(video, "duration", { value: 60, configurable: true });
      fireEvent.loadedMetadata(video);

      rerender(<WorkspaceVideoPlayer videoSource="/api/videos/s1/v1/preview" resumeSeconds={12} />);
      expect(video.currentTime).toBe(12);

      rerender(<WorkspaceVideoPlayer videoSource="/api/videos/s1/v1/preview" resumeSeconds={24} />);
      expect(video.currentTime).toBe(12);
      expect(play).not.toHaveBeenCalled();
    } finally {
      play.mockRestore();
    }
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

  it("auto-pauses when hidden, silently seeks while hidden, and stays paused when shown again unless reveal=true", () => {
    const playMock = vi.fn(() => Promise.resolve());
    const playSpy = vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(playMock);

    try {
      const { rerender, container } = render(
        <WorkspaceVideoPlayer
          videoSource="/api/videos/s1/v1/preview"
          active
          playerSeekRequest={null}
        />,
      );
      const video = container.querySelector("video");
      Object.defineProperty(video, "readyState", { value: 1, configurable: true });
      Object.defineProperty(video, "duration", { value: 300, configurable: true });
      Object.defineProperty(video, "paused", { value: false, writable: true, configurable: true });
      video.currentTime = 42;

      // Hiding the player (active: true -> false) auto-pauses and preserves currentTime.
      rerender(
        <WorkspaceVideoPlayer
          videoSource="/api/videos/s1/v1/preview"
          active={false}
          playerSeekRequest={null}
        />,
      );
      expect(pauseSpy).toHaveBeenCalledTimes(1);
      expect(video.currentTime).toBe(42);
      video.paused = true;

      // Normal citation seek while hidden updates currentTime silently without calling play().
      const silentSeek = {
        seconds: 120,
        endSeconds: 135,
        chapterTitle: "三区模型",
        requestId: "hidden-citation-1",
      };
      rerender(
        <WorkspaceVideoPlayer
          videoSource="/api/videos/s1/v1/preview"
          active={false}
          playerSeekRequest={silentSeek}
        />,
      );
      expect(video.currentTime).toBe(120);
      expect(playMock).not.toHaveBeenCalled();

      // Re-showing the player (active: false -> true) with the same consumed seek must NOT auto-play.
      rerender(
        <WorkspaceVideoPlayer
          videoSource="/api/videos/s1/v1/preview"
          active
          playerSeekRequest={silentSeek}
        />,
      );
      expect(video.currentTime).toBe(120);
      expect(playMock).not.toHaveBeenCalled();

      // An explicit reveal=true seek starts playback.
      rerender(
        <WorkspaceVideoPlayer
          videoSource="/api/videos/s1/v1/preview"
          active
          playerSeekRequest={{
            seconds: 120,
            endSeconds: 135,
            chapterTitle: "三区模型",
            requestId: "explicit-reveal-1",
            reveal: true,
          }}
        />,
      );
      expect(video.currentTime).toBe(120);
      expect(playMock).toHaveBeenCalledTimes(1);
    } finally {
      playSpy.mockRestore();
    }
  });

  it("clears the handled seek key before applying the same request to a new video source", () => {
    const playMock = vi.fn(() => Promise.resolve());
    const playSpy = vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(playMock);

    try {
      const seekRequest = {
        seconds: 27,
        endSeconds: 33,
        query: "",
        matchedText: "",
        chapterTitle: "Chapter 2",
        requestId: "repeat-request-1",
      };
      const { rerender, container } = render(
        <WorkspaceVideoPlayer videoSource="/api/videos/s1/v1/preview" playerSeekRequest={null} />,
      );
      const firstVideo = container.querySelector("video");
      Object.defineProperty(firstVideo, "readyState", { value: 1, configurable: true });
      Object.defineProperty(firstVideo, "duration", { value: 60, configurable: true });

      rerender(
        <WorkspaceVideoPlayer
          videoSource="/api/videos/s1/v1/preview"
          playerSeekRequest={seekRequest}
        />,
      );
      expect(firstVideo.currentTime).toBe(27);

      // A new request object with the same id on the same source is still deduplicated.
      firstVideo.currentTime = 5;
      rerender(
        <WorkspaceVideoPlayer
          videoSource="/api/videos/s1/v1/preview"
          playerSeekRequest={{ ...seekRequest }}
        />,
      );
      expect(firstVideo.currentTime).toBe(5);

      // The same request id arriving on a new source must be applied again. The source-reset
      // effect has to clear the handled key before the seek effect runs.
      rerender(
        <WorkspaceVideoPlayer
          videoSource="/api/videos/s1/v2/preview"
          playerSeekRequest={seekRequest}
        />,
      );
      const secondVideo = container.querySelector("video");
      expect(secondVideo).not.toBe(firstVideo);
      Object.defineProperty(secondVideo, "readyState", { value: 1, configurable: true });
      Object.defineProperty(secondVideo, "duration", { value: 60, configurable: true });
      fireEvent.loadedMetadata(secondVideo);

      expect(secondVideo.currentTime).toBe(27);
      expect(playMock).toHaveBeenCalled();
    } finally {
      playSpy.mockRestore();
    }
  });

  it("snaps non-standard playbackRate props onto discrete stops", () => {
    const { container, rerender } = render(
      <WorkspaceVideoPlayer videoSource="/api/videos/s1/v1/preview" playbackRate={1.75} />,
    );
    const video = container.querySelector("video");
    expect(video.defaultPlaybackRate).toBeCloseTo(1.5);
    expect(video.playbackRate).toBeCloseTo(1.5);

    rerender(
      <WorkspaceVideoPlayer videoSource="/api/videos/s1/v1/preview" playbackRate={0.25} />,
    );
    expect(video.defaultPlaybackRate).toBeCloseTo(0.5);
    expect(video.playbackRate).toBeCloseTo(0.5);
  });

  it("snaps native rate changes and reports the snapped rate only when it differs from the prop", () => {
    const onPlaybackRateChange = vi.fn();
    const { container, rerender } = render(
      <WorkspaceVideoPlayer
        videoSource="/api/videos/s1/v1/preview"
        playbackRate={1}
        onPlaybackRateChange={onPlaybackRateChange}
      />,
    );
    const video = container.querySelector("video");
    Object.defineProperty(video, "readyState", { value: 1, configurable: true });

    video.playbackRate = 1.75;
    fireEvent(video, new Event("ratechange"));
    expect(video.playbackRate).toBeCloseTo(1.5);
    expect(onPlaybackRateChange).toHaveBeenLastCalledWith(1.5);

    onPlaybackRateChange.mockClear();
    video.playbackRate = 0.25;
    fireEvent(video, new Event("ratechange"));
    expect(video.playbackRate).toBeCloseTo(0.5);
    expect(onPlaybackRateChange).toHaveBeenLastCalledWith(0.5);

    // Once the prop already matches the snapped native rate, no redundant callback is emitted.
    rerender(
      <WorkspaceVideoPlayer
        videoSource="/api/videos/s1/v1/preview"
        playbackRate={1.5}
        onPlaybackRateChange={onPlaybackRateChange}
      />,
    );
    onPlaybackRateChange.mockClear();
    video.playbackRate = 1.75;
    fireEvent(video, new Event("ratechange"));
    expect(video.playbackRate).toBeCloseTo(1.5);
    expect(onPlaybackRateChange).not.toHaveBeenCalled();

    // Rate-change events fired before metadata is ready are ignored.
    Object.defineProperty(video, "readyState", { value: 0, configurable: true });
    video.playbackRate = 1.75;
    fireEvent(video, new Event("ratechange"));
    expect(video.playbackRate).toBeCloseTo(1.75);
    expect(onPlaybackRateChange).not.toHaveBeenCalled();
  });

  it("keeps the native track selected in windowed mode and carries native CC changes through fullscreen", () => {
    const track = new EventTarget();
    track.mode = "disabled";
    const tracks = new EventTarget();
    Object.defineProperty(HTMLTrackElement.prototype, "track", { value: track, configurable: true });
    const tracksGetter = vi.spyOn(HTMLMediaElement.prototype, "textTracks", "get").mockReturnValue(tracks);
    const onSubtitlesEnabledChange = vi.fn();
    const props = {
      videoSource: "/api/videos/s1/v1/preview",
      subtitleSource: "/api/videos/s1/v1/subtitles.vtt",
      onSubtitlesEnabledChange,
    };

    try {
      const { container, rerender } = render(<WorkspaceVideoPlayer {...props} subtitlesEnabled />);
      const video = container.querySelector("video");
      expect(track.mode).toBe("showing");

      track.mode = "disabled";
      tracks.dispatchEvent(new Event("change"));
      expect(onSubtitlesEnabledChange).toHaveBeenCalledExactlyOnceWith(false);
      rerender(<WorkspaceVideoPlayer {...props} subtitlesEnabled={false} />);

      Object.defineProperty(document, "fullscreenElement", { value: video, configurable: true });
      fireEvent(document, new Event("fullscreenchange"));
      expect(track.mode).toBe("disabled");

      track.mode = "showing";
      tracks.dispatchEvent(new Event("change"));
      expect(onSubtitlesEnabledChange).toHaveBeenLastCalledWith(true);
      rerender(<WorkspaceVideoPlayer {...props} subtitlesEnabled />);
      Object.defineProperty(document, "fullscreenElement", { value: null, configurable: true });
      fireEvent(document, new Event("fullscreenchange"));
      expect(track.mode).toBe("showing");
    } finally {
      delete document.fullscreenElement;
      delete HTMLTrackElement.prototype.track;
      tracksGetter.mockRestore();
    }
  });
});
