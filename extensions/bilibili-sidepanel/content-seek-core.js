(() => {
  if (globalThis.VSummaryContentSeek) return;
  const VIDEO_SELECTORS = [
    ".bpx-player-video-wrap video",
    ".bilibili-player-video video",
  ];
  const DEFAULT_TIMEOUT_MS = 5000;

  function isVisiblePlaybackVideo(video) {
    const rect = video.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0 && getComputedStyle(video).visibility !== "hidden";
  }

  function findPlaybackVideo() {
    for (const selector of VIDEO_SELECTORS) {
      const candidate = Array.from(document.querySelectorAll(selector))
        .find((video) => video instanceof HTMLVideoElement && isVisiblePlaybackVideo(video));
      if (candidate) {
        return candidate;
      }
    }
    return null;
  }

  function scheduleFrame(callback) {
    if (typeof window.requestAnimationFrame === "function") {
      const id = window.requestAnimationFrame(callback);
      return () => window.cancelAnimationFrame(id);
    }
    const id = window.setTimeout(callback, 16);
    return () => window.clearTimeout(id);
  }

  function waitForPlaybackVideo(timeoutMs = DEFAULT_TIMEOUT_MS) {
    const existing = findPlaybackVideo();
    if (existing) {
      return Promise.resolve(existing);
    }
    return new Promise((resolve, reject) => {
      let cancelScheduledCheck = null;
      const cleanup = () => {
        if (cancelScheduledCheck) {
          cancelScheduledCheck();
          cancelScheduledCheck = null;
        }
        window.clearTimeout(timeoutId);
        observer.disconnect();
      };
      const check = () => {
        cancelScheduledCheck = null;
        const video = findPlaybackVideo();
        if (video) {
          cleanup();
          resolve(video);
        }
      };
      const observer = new MutationObserver(() => {
        if (!cancelScheduledCheck) {
          cancelScheduledCheck = scheduleFrame(check);
        }
      });
      const timeoutId = window.setTimeout(() => {
        cleanup();
        reject(new Error("未找到 Bilibili 播放器"));
      }, timeoutMs);
      observer.observe(document.documentElement, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ["class", "style"],
      });
    });
  }

  function seekVideo(video, seconds, autoplay, timeoutMs = DEFAULT_TIMEOUT_MS) {
    const seek = () => {
      const maximum = Number.isFinite(video.duration) ? Math.max(0, video.duration - 0.1) : seconds;
      video.currentTime = Math.max(0, Math.min(seconds, maximum));
      if (autoplay) {
        void video.play().catch(() => {});
      }
      return video.currentTime;
    };
    if (video.readyState >= HTMLMediaElement.HAVE_METADATA) {
      return Promise.resolve(seek());
    }
    return new Promise((resolve, reject) => {
      const timeoutId = window.setTimeout(() => {
        cleanup();
        reject(new Error("Bilibili 播放器未能加载视频元数据"));
      }, timeoutMs);
      const complete = () => {
        cleanup();
        resolve(seek());
      };
      const fail = () => {
        cleanup();
        reject(new Error("Bilibili 播放器加载视频元数据失败"));
      };
      const cleanup = () => {
        window.clearTimeout(timeoutId);
        video.removeEventListener("loadedmetadata", complete);
        video.removeEventListener("error", fail);
        video.removeEventListener("abort", fail);
      };
      video.addEventListener("loadedmetadata", complete, { once: true });
      video.addEventListener("error", fail, { once: true });
      video.addEventListener("abort", fail, { once: true });
    });
  }

  function observePlaybackVideo(onTimeUpdate) {
    const events = ["timeupdate", "seeking", "seeked", "loadedmetadata", "emptied"];
    let video = null;
    let cancelScheduledBind = null;
    const publish = () => onTimeUpdate(
      video && video.readyState >= HTMLMediaElement.HAVE_METADATA ? video.currentTime : null,
    );
    const bindVideo = () => {
      cancelScheduledBind = null;
      if (video && video.isConnected && isVisiblePlaybackVideo(video)) {
        return;
      }
      const nextVideo = findPlaybackVideo();
      if (nextVideo === video) return;
      events.forEach((event) => video?.removeEventListener(event, publish));
      video?.removeEventListener("emptied", scheduleRebind);
      video = nextVideo;
      events.forEach((event) => video?.addEventListener(event, publish));
      video?.addEventListener("emptied", scheduleRebind);
      publish();
    };
    const scheduleRebind = () => {
      if (!cancelScheduledBind) {
        cancelScheduledBind = scheduleFrame(bindVideo);
      }
    };
    const observer = new MutationObserver(() => {
      // Pure DOM connectedness check avoids getBoundingClientRect/getComputedStyle reflow on danmaku churn.
      if (video && video.isConnected) {
        return;
      }
      scheduleRebind();
    });
    observer.observe(document.documentElement, { childList: true, subtree: true });
    bindVideo();
    if (!video) publish();
    return () => {
      if (cancelScheduledBind) {
        cancelScheduledBind();
        cancelScheduledBind = null;
      }
      observer.disconnect();
      events.forEach((event) => video?.removeEventListener(event, publish));
      video?.removeEventListener("emptied", scheduleRebind);
    };
  }

  globalThis.VSummaryContentSeek = Object.freeze({
    observePlaybackVideo,
    seekVideo,
    waitForPlaybackVideo,
  });
})();
