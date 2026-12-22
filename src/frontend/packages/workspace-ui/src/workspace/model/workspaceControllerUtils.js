const activeGenerationSubscriptionsByApi = new WeakMap();

function getActiveGenerationSubscriptionSet(api) {
  if (!api || typeof api !== "object") {
    return null;
  }
  let set = activeGenerationSubscriptionsByApi.get(api);
  if (!set) {
    set = new Set();
    activeGenerationSubscriptionsByApi.set(api, set);
  }
  return set;
}

export function hasActiveGenerationSubscription(api, subscriptionKey) {
  if (!subscriptionKey) {
    return false;
  }
  return Boolean(getActiveGenerationSubscriptionSet(api)?.has(subscriptionKey));
}

export function registerActiveGenerationSubscription(api, subscriptionKey) {
  const set = getActiveGenerationSubscriptionSet(api);
  if (!set || !subscriptionKey) {
    return () => {};
  }
  set.add(subscriptionKey);
  let released = false;
  return () => {
    if (released) {
      return;
    }
    released = true;
    set.delete(subscriptionKey);
  };
}

export function buildVideoKey(seriesId, videoId) {
  if (!seriesId || !videoId) {
    return null;
  }
  return `${seriesId}/${videoId}`;
}

export function updateVideoCardInLibrary(library, seriesId, videoId, updater) {
  if (!library) {
    return library;
  }

  return {
    ...library,
    series: library.series.map((series) =>
      series.id !== seriesId
        ? series
        : {
            ...series,
            videos: series.videos.map((video) => (video.id === videoId ? updater(video) : video)),
          },
    ),
  };
}
