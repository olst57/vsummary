import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { WorkspacePlayerColumn } from "@workspace/workspace/ui/WorkspacePlayerColumn";

function makePlayerProps(overrides = {}) {
  return {
    seriesId: "series-1",
    videoId: "video-1",
    selectedVideo: { id: "video-1", title: "视频一", sourceType: "video" },
    videoSource: "/media/video-1.mp4",
    prevVideo: { id: "video-0", title: "上一个" },
    nextVideo: { id: "video-2", title: "下一个" },
    onSelectPrevVideo: vi.fn(),
    onSelectNextVideo: vi.fn(),
    onSeek: vi.fn(),
    hostRenderVideoPlayer: () => (
      <div>
        <video data-testid="stage-video" />
        <input data-testid="typing-input" />
        <div role="dialog" aria-label="测试对话框" data-testid="dialog-surface">
          <button type="button">对话框按钮</button>
        </div>
      </div>
    ),
    shortcutsEnabled: true,
    playerVisible: true,
    anyModalOpen: false,
    ...overrides,
  };
}

function stubVideo() {
  const video = screen.getByTestId("stage-video");
  let paused = true;
  const play = vi.fn(() => {
    paused = false;
    return Promise.resolve();
  });
  const pause = vi.fn(() => {
    paused = true;
  });
  Object.defineProperty(video, "paused", { configurable: true, get: () => paused });
  video.play = play;
  video.pause = pause;
  return { video, play, pause, setPaused: (value) => { paused = value; } };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("WorkspacePlayerColumn keyboard shortcuts", () => {
  it("keeps Shift+N / Shift+P prev-next shortcuts working while the player is hidden", () => {
    const props = makePlayerProps({ playerVisible: false });
    render(<WorkspacePlayerColumn {...props} />);
    const { play, pause } = stubVideo();

    fireEvent.keyDown(window, { key: "N", shiftKey: true });
    expect(props.onSelectNextVideo).toHaveBeenCalledTimes(1);

    fireEvent.keyDown(window, { key: "P", shiftKey: true });
    expect(props.onSelectPrevVideo).toHaveBeenCalledTimes(1);

    // Playback shortcuts remain gated on playerVisible: Space/arrows are ignored.
    fireEvent.keyDown(window, { key: " ", code: "Space" });
    fireEvent.keyDown(window, { key: "ArrowRight" });
    fireEvent.keyDown(window, { key: "ArrowDown" });
    expect(play).not.toHaveBeenCalled();
    expect(pause).not.toHaveBeenCalled();
    expect(props.onSeek).not.toHaveBeenCalled();
  });

  it("ignores hidden-player prev/next shortcuts while typing or inside dialogs", () => {
    const props = makePlayerProps({ playerVisible: false });
    render(<WorkspacePlayerColumn {...props} />);

    fireEvent.keyDown(screen.getByTestId("typing-input"), { key: "N", shiftKey: true });
    fireEvent.keyDown(screen.getByTestId("dialog-surface"), { key: "P", shiftKey: true });
    expect(props.onSelectNextVideo).not.toHaveBeenCalled();
    expect(props.onSelectPrevVideo).not.toHaveBeenCalled();
  });

  it("toggles playback on bare Space but not on Shift+Space or Alt+Space", () => {
    const props = makePlayerProps();
    render(<WorkspacePlayerColumn {...props} />);
    const { play, pause, setPaused } = stubVideo();

    fireEvent.keyDown(window, { key: " ", code: "Space" });
    expect(play).toHaveBeenCalledTimes(1);
    expect(pause).not.toHaveBeenCalled();

    setPaused(false);
    fireEvent.keyDown(window, { key: " ", code: "Space", shiftKey: true });
    fireEvent.keyDown(window, { key: " ", code: "Space", altKey: true });
    expect(pause).not.toHaveBeenCalled();
    expect(play).toHaveBeenCalledTimes(1);

    fireEvent.keyDown(window, { key: " ", code: "Space" });
    expect(pause).toHaveBeenCalledTimes(1);
  });

  it("ignores shortcuts while an IME composition is active (nativeEvent.isComposing or keyCode 229)", () => {
    const props = makePlayerProps();
    render(<WorkspacePlayerColumn {...props} />);
    const { play, pause } = stubVideo();

    fireEvent.keyDown(window, { key: "N", shiftKey: true, isComposing: true });
    fireEvent.keyDown(window, { key: "P", shiftKey: true, keyCode: 229 });
    fireEvent.keyDown(window, { key: " ", code: "Space", isComposing: true });
    fireEvent.keyDown(window, { key: " ", code: "Space", keyCode: 229 });
    expect(props.onSelectNextVideo).not.toHaveBeenCalled();
    expect(props.onSelectPrevVideo).not.toHaveBeenCalled();
    expect(play).not.toHaveBeenCalled();
    expect(pause).not.toHaveBeenCalled();

    fireEvent.keyDown(window, { key: "N", shiftKey: true });
    expect(props.onSelectNextVideo).toHaveBeenCalledTimes(1);
  });

  it("stops all shortcuts when shortcutsEnabled is false (e.g. modal open)", () => {
    const props = makePlayerProps({ shortcutsEnabled: false, playerVisible: false });
    render(<WorkspacePlayerColumn {...props} />);
    fireEvent.keyDown(window, { key: "N", shiftKey: true });
    fireEvent.keyDown(window, { key: "P", shiftKey: true });
    expect(props.onSelectNextVideo).not.toHaveBeenCalled();
    expect(props.onSelectPrevVideo).not.toHaveBeenCalled();
  });
});
