import { describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, waitFor } from "@testing-library/react";
import { WorkspaceVideoPlayer } from "../../src/frontend/packages/workspace-ui/src/workspace/ui/WorkspaceVideoPlayer";
import { WorkspacePreviewView } from "../../src/frontend/packages/workspace-ui/src/workspace/ui/views/WorkspacePreviewView";
import {
  DEFAULT_SUBTITLE_STYLE,
  SUBTITLES_ENABLED_STORAGE_KEY,
  loadSubtitleEnabledPreference,
  loadSubtitleStylePreference,
  persistSubtitleStylePreference,
  useSubtitleEnabledPreference,
} from "../../src/frontend/packages/workspace-ui/src/workspace/ui/WorkspaceNativeSubtitleSettings";

function createMemoryStorage(initial = {}) {
  const store = new Map(Object.entries(initial));
  return {
    getItem: (key) => (store.has(key) ? store.get(key) : null),
    setItem: (key, value) => store.set(key, String(value)),
    removeItem: (key) => store.delete(key),
    dump: () => Object.fromEntries(store.entries()),
  };
}

describe("S5a playback progress, volume, and mute memory", () => {
  it("restores and persists volume/mute via scoped preferenceStorage and resets resume on source switch A->B->A", () => {
    const storage = createMemoryStorage({
      "video-include.playback-audio": JSON.stringify({ volume: 0.35, muted: true }),
    });
    const onTimeUpdate = vi.fn();

    const { container, rerender } = render(
      <WorkspaceVideoPlayer
        compactStage
        videoSource="/api/video-a.mp4"
        resumeSeconds={42}
        playbackRate={1.5}
        onTimeUpdate={onTimeUpdate}
        preferenceStorage={storage}
      />,
    );

    const videoA = container.querySelector("video");
    expect(videoA).not.toBeNull();
    expect(videoA.volume).toBeCloseTo(0.35);
    expect(videoA.muted).toBe(true);
    expect(videoA.playbackRate).toBeCloseTo(1.5);

    Object.defineProperty(videoA, "readyState", { value: 1, configurable: true });
    Object.defineProperty(videoA, "duration", { value: 120, configurable: true });
    fireEvent(videoA, new Event("loadedmetadata"));
    expect(videoA.currentTime).toBe(42);

    // volumechange persists to scoped storage
    videoA.volume = 0.7;
    videoA.muted = false;
    fireEvent(videoA, new Event("volumechange"));
    expect(JSON.parse(storage.getItem("video-include.playback-audio"))).toEqual({
      volume: 0.7,
      muted: false,
    });

    // onTimeUpdate ignored when ended === true
    Object.defineProperty(videoA, "ended", { value: true, configurable: true });
    videoA.currentTime = 120;
    fireEvent(videoA, new Event("timeupdate"));
    expect(onTimeUpdate).not.toHaveBeenCalled();

    // Switch A -> B -> A must re-apply resumeSeconds on A
    rerender(
      <WorkspaceVideoPlayer
        compactStage
        videoSource="/api/video-b.mp4"
        resumeSeconds={10}
        playbackRate={1.5}
        onTimeUpdate={onTimeUpdate}
        preferenceStorage={storage}
      />,
    );
    rerender(
      <WorkspaceVideoPlayer
        compactStage
        videoSource="/api/video-a.mp4"
        resumeSeconds={55}
        playbackRate={1.5}
        onTimeUpdate={onTimeUpdate}
        preferenceStorage={storage}
      />,
    );
    const videoA2 = container.querySelector("video");
    Object.defineProperty(videoA2, "duration", { value: 120, configurable: true });
    fireEvent(videoA2, new Event("loadedmetadata"));
    expect(videoA2.currentTime).toBe(55);
  });

  it("saves and clears per-video progress in WorkspacePreviewView using scoped storage", async () => {
    const storage = createMemoryStorage({
      "video-include.playback-progress:s1/v1": "33",
    });

    const { container } = render(
      <WorkspacePreviewView
        previewSource="/api/v1.mp4"
        seriesId="s1"
        videoId="v1"
        preferenceStorage={storage}
      />,
    );

    const video = container.querySelector("video");
    Object.defineProperty(video, "duration", { value: 100, configurable: true });
    await waitFor(() => {
      fireEvent(video, new Event("loadedmetadata"));
      expect(video.currentTime).toBe(33);
    });

    Object.defineProperty(video, "ended", { value: false, configurable: true });
    video.currentTime = 64.9;
    fireEvent(video, new Event("timeupdate"));
    expect(storage.getItem("video-include.playback-progress:s1/v1")).toBe("64");

    fireEvent(video, new Event("ended"));
    expect(storage.getItem("video-include.playback-progress:s1/v1")).toBeNull();
  });

  it("syncs global subtitle switch and persists subtitle style via canonical scoped storage (S7)", () => {
    const storage = createMemoryStorage();
    expect(loadSubtitleEnabledPreference(storage, true)).toBe(true);

    let setFirst;
    function DualProbe() {
      const [a, setA] = useSubtitleEnabledPreference(storage, true);
      const [b] = useSubtitleEnabledPreference(storage, true);
      setFirst = setA;
      return <div data-a={String(a)} data-b={String(b)} />;
    }

    const { container } = render(<DualProbe />);
    expect(container.firstChild.getAttribute("data-a")).toBe("true");
    expect(container.firstChild.getAttribute("data-b")).toBe("true");

    act(() => {
      setFirst(false);
    });
    expect(container.firstChild.getAttribute("data-a")).toBe("false");
    expect(container.firstChild.getAttribute("data-b")).toBe("false");
    expect(storage.getItem(SUBTITLES_ENABLED_STORAGE_KEY)).toBe("false");

    const customStyle = { ...DEFAULT_SUBTITLE_STYLE, color: "#ffdd00", fontScale: 5.5, position: 70 };
    persistSubtitleStylePreference(customStyle, storage);
    expect(loadSubtitleStylePreference(storage)).toEqual(customStyle);
  });
});
