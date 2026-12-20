import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import "../../../../extensions/bilibili-sidepanel/content-seek-core";

const { observePlaybackVideo, seekVideo, waitForPlaybackVideo } = globalThis.VSummaryContentSeek;

function setVideoRect(video, width = 640, height = 360) {
  video.getBoundingClientRect = () => ({ width, height });
}

describe("content seek", () => {
  beforeEach(() => {
    document.body.replaceChildren();
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("waits for metadata only for a bounded duration", async () => {
    const video = document.createElement("video");
    Object.defineProperty(video, "readyState", { value: 0 });
    const result = expect(seekVideo(video, 12, false, 100)).rejects.toThrow("未能加载视频元数据");

    await vi.advanceTimersByTimeAsync(100);
    await result;
  });

  it("selects the player video instead of an unrelated page video", async () => {
    const preview = document.createElement("video");
    setVideoRect(preview);
    document.body.append(preview);
    const player = document.createElement("video");
    setVideoRect(player);
    const wrapper = document.createElement("div");
    wrapper.className = "bpx-player-video-wrap";
    wrapper.append(player);
    document.body.append(wrapper);

    await expect(waitForPlaybackVideo()).resolves.toBe(player);
  });

  it("skips rescanning DOM on unrelated mutations while bound video stays visible", async () => {
    const player = document.createElement("video");
    setVideoRect(player);
    Object.defineProperty(player, "readyState", { value: 1 });
    Object.defineProperty(player, "currentTime", { value: 12.5, writable: true });
    const wrapper = document.createElement("div");
    wrapper.className = "bpx-player-video-wrap";
    wrapper.append(player);
    document.body.append(wrapper);

    const onTimeUpdate = vi.fn();
    const stop = observePlaybackVideo(onTimeUpdate);
    const querySpy = vi.spyOn(document, "querySelectorAll");

    const danmaku = document.createElement("div");
    document.body.append(danmaku);
    await vi.advanceTimersByTimeAsync(50);

    expect(querySpy).not.toHaveBeenCalled();
    expect(onTimeUpdate).toHaveBeenCalledWith(12.5);
    stop();
  });

});
