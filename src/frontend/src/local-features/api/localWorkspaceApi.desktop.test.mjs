/**
 * Native `node --test` unit tests for the dual-mode local workspace API.
 * A fake `coreApi.fetchJson` records every HTTP call and a fake desktop bridge
 * records every native dialog call, so nothing touches a real browser, window
 * or backend.
 */

import test from "node:test";
import assert from "node:assert/strict";

import { createLocalWorkspaceApi } from "./localWorkspaceApi.js";

const CANCELLED_RELINK = { relinked: false, relinked_count: 0 };

function createCoreApi(handler = () => ({})) {
  const calls = [];
  return {
    calls,
    api: {
      async fetchJson(path, options = {}) {
        calls.push({ path, options });
        return handler(path, options);
      },
      toProgressSnapshot: (snapshot) => snapshot,
      loadProviderUsage: async () => ({ usage: [] }),
    },
  };
}

function createBridge({
  desktop = true,
  mediaPaths = [],
  singleFile = null,
  directory = null,
  updateExitError = null,
} = {}) {
  const calls = [];
  const bridge = {
    isDesktop: () => desktop,
    async pickMediaFiles() {
      calls.push({ method: "pickMediaFiles" });
      return mediaPaths;
    },
    async pickSingleMediaFile(title) {
      calls.push({ method: "pickSingleMediaFile", title });
      return singleFile;
    },
    async pickDirectory(title) {
      calls.push({ method: "pickDirectory", title });
      return directory;
    },
    async revealInFolder() {
      return false;
    },
    async notify() {
      return false;
    },
    async getRuntimeInfo() {
      return null;
    },
    onFileDrop() {
      return () => {};
    },
    onDownloadSaved() {
      return () => {};
    },
    async requestUpdateExit(delaySeconds) {
      calls.push({ method: "requestUpdateExit", delaySeconds });
      if (updateExitError) {
        throw updateExitError;
      }
      return true;
    },
    isWindowInactive() {
      return false;
    },
  };
  return { bridge, calls };
}

/**
 * A pre-M3 desktop bridge: it knows about native dialogs but has no
 * `requestUpdateExit` at all. `scheduleApplicationUpdate` must not explode.
 */
function createLegacyBridge() {
  const { bridge } = createBridge();
  delete bridge.requestUpdateExit;
  return bridge;
}

function jsonBody(call) {
  return JSON.parse(call.options.body);
}

test("browser mode keeps every original HTTP route and request shape", async () => {
  const { api: coreApi, calls } = createCoreApi((path) => {
    if (path === "/api/import/local/select") {
      return { source_paths: ["C:\\media\\a.mp4", "", 7], hardlink_available: false };
    }
    return {};
  });
  const { bridge, calls: bridgeCalls } = createBridge({ desktop: false });
  const api = createLocalWorkspaceApi(coreApi, { desktopBridge: bridge });

  const selection = await api.selectLocalMedia();
  assert.deepEqual(selection, { sourcePaths: ["C:\\media\\a.mp4"], hardlinkAvailable: false });
  assert.deepEqual(bridgeCalls, [], "browser mode must never touch the native bridge");

  await api.relinkExternalVideo("series 1", "video/2");
  await api.relinkSeriesFromFolder("series 1", "video/2");
  await api.relinkSeriesFromFolder("series 1");
  await api.selectLegacyMigrationSource();

  assert.deepEqual(calls.map((call) => call.path), [
    "/api/import/local/select",
    "/api/videos/series%201/video%2F2/relink",
    "/api/series/series%201/relink-folder?video_id=video%2F2",
    "/api/series/series%201/relink-folder",
    "/api/legacy-migration/select-source",
  ]);
  for (const call of calls) {
    assert.equal(call.options.method, "POST");
    assert.equal(call.options.body, undefined, "browser mode must not add a request body");
    assert.equal(call.options.headers, undefined, "browser mode must not add JSON headers");
  }
  assert.deepEqual(bridgeCalls, []);
});

test("the default bridge falls back to browser mode outside the shell", async () => {
  const { api: coreApi, calls } = createCoreApi(() => ({ source_paths: [], hardlink_available: true }));
  const api = createLocalWorkspaceApi(coreApi);

  const selection = await api.selectLocalMedia();

  assert.deepEqual(selection, { sourcePaths: [], hardlinkAvailable: true });
  assert.deepEqual(calls.map((call) => call.path), ["/api/import/local/select"]);
});

test("inspectLocalMediaPaths posts snake_case and answers camelCase", async () => {
  const { api: coreApi, calls } = createCoreApi(() => ({
    source_paths: ["C:\\media\\a.mp4", "", 3],
    hardlink_available: false,
    incompatible_source_names: ["a.mp4", ""],
  }));
  const api = createLocalWorkspaceApi(coreApi, { desktopBridge: createBridge().bridge });

  const inspected = await api.inspectLocalMediaPaths(["C:\\media\\a.mp4", "D:\\media\\b.mp4"]);

  assert.deepEqual(inspected, {
    sourcePaths: ["C:\\media\\a.mp4"],
    hardlinkAvailable: false,
    incompatibleSourceNames: ["a.mp4"],
  });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].path, "/api/import/local/inspect-paths");
  assert.equal(calls[0].options.method, "POST");
  assert.deepEqual(calls[0].options.headers, { "Content-Type": "application/json" });
  assert.deepEqual(jsonBody(calls[0]), { source_paths: ["C:\\media\\a.mp4", "D:\\media\\b.mp4"] });
});

test("inspectLocalMediaPaths tolerates a sparse payload", async () => {
  const { api: coreApi } = createCoreApi(() => ({}));
  const api = createLocalWorkspaceApi(coreApi, { desktopBridge: createBridge().bridge });

  assert.deepEqual(await api.inspectLocalMediaPaths([]), {
    sourcePaths: [],
    hardlinkAvailable: true,
    incompatibleSourceNames: [],
  });
});

test("desktop selectLocalMedia inspects the natively picked files", async () => {
  const { api: coreApi, calls } = createCoreApi(() => ({
    source_paths: ["C:\\media\\a.mp4"],
    hardlink_available: true,
    incompatible_source_names: [],
  }));
  const { bridge, calls: bridgeCalls } = createBridge({ mediaPaths: ["C:\\media\\a.mp4"] });
  const api = createLocalWorkspaceApi(coreApi, { desktopBridge: bridge });

  const selection = await api.selectLocalMedia();

  assert.deepEqual(bridgeCalls, [{ method: "pickMediaFiles" }]);
  assert.deepEqual(selection, {
    sourcePaths: ["C:\\media\\a.mp4"],
    hardlinkAvailable: true,
    incompatibleSourceNames: [],
  });
  assert.deepEqual(calls.map((call) => call.path), ["/api/import/local/inspect-paths"]);
  assert.deepEqual(jsonBody(calls[0]), { source_paths: ["C:\\media\\a.mp4"] });
});

test("desktop selectLocalMedia cancellation makes no HTTP request", async () => {
  const { api: coreApi, calls } = createCoreApi(() => ({}));
  const { bridge, calls: bridgeCalls } = createBridge({ mediaPaths: [] });
  const api = createLocalWorkspaceApi(coreApi, { desktopBridge: bridge });

  assert.deepEqual(await api.selectLocalMedia(), {
    sourcePaths: [],
    hardlinkAvailable: true,
    incompatibleSourceNames: [],
  });
  assert.deepEqual(bridgeCalls, [{ method: "pickMediaFiles" }]);
  assert.deepEqual(calls, []);
});

test("desktop relinkExternalVideo sends the picked file as source_path", async () => {
  const { api: coreApi, calls } = createCoreApi(() => ({ relinked: true, relinked_count: 1 }));
  const { bridge, calls: bridgeCalls } = createBridge({ singleFile: "C:\\media\\relinked.mp4" });
  const api = createLocalWorkspaceApi(coreApi, { desktopBridge: bridge });

  assert.deepEqual(await api.relinkExternalVideo("series-1", "video-1"), { relinked: true, relinked_count: 1 });
  assert.deepEqual(bridgeCalls, [{ method: "pickSingleMediaFile", title: "重新链接媒体文件" }]);
  assert.equal(calls[0].path, "/api/videos/series-1/video-1/relink");
  assert.equal(calls[0].options.method, "POST");
  assert.deepEqual(jsonBody(calls[0]), { source_path: "C:\\media\\relinked.mp4" });
});

test("desktop relinkExternalVideo cancellation makes no HTTP request", async () => {
  const { api: coreApi, calls } = createCoreApi(() => ({}));
  const { bridge } = createBridge({ singleFile: null });
  const api = createLocalWorkspaceApi(coreApi, { desktopBridge: bridge });

  assert.deepEqual(await api.relinkExternalVideo("series-1", "video-1"), CANCELLED_RELINK);
  assert.deepEqual(calls, []);
});

test("desktop relinkSeriesFromFolder sends the picked directory and keeps video_id", async () => {
  const { api: coreApi, calls } = createCoreApi(() => ({ relinked: true, relinked_count: 4 }));
  const { bridge, calls: bridgeCalls } = createBridge({ directory: "C:\\media\\folder" });
  const api = createLocalWorkspaceApi(coreApi, { desktopBridge: bridge });

  assert.deepEqual(await api.relinkSeriesFromFolder("series-1", "video-1"), { relinked: true, relinked_count: 4 });
  assert.deepEqual(bridgeCalls, [{ method: "pickDirectory", title: "选择媒体所在文件夹（按文件名自动匹配）" }]);
  assert.equal(calls[0].path, "/api/series/series-1/relink-folder?video_id=video-1");
  assert.equal(calls[0].options.method, "POST");
  assert.deepEqual(jsonBody(calls[0]), { directory: "C:\\media\\folder" });
});

test("desktop relinkSeriesFromFolder cancellation makes no HTTP request", async () => {
  const { api: coreApi, calls } = createCoreApi(() => ({}));
  const { bridge } = createBridge({ directory: null });
  const api = createLocalWorkspaceApi(coreApi, { desktopBridge: bridge });

  assert.deepEqual(await api.relinkSeriesFromFolder("series-1"), CANCELLED_RELINK);
  assert.deepEqual(calls, []);
});

test("desktop selectLegacyMigrationSource returns the picked directory without HTTP", async () => {
  const { api: coreApi, calls } = createCoreApi(() => ({}));
  const { bridge, calls: bridgeCalls } = createBridge({ directory: "C:\\old-vsummary" });
  const api = createLocalWorkspaceApi(coreApi, { desktopBridge: bridge });

  assert.deepEqual(await api.selectLegacyMigrationSource(), { path: "C:\\old-vsummary" });
  assert.deepEqual(bridgeCalls, [{ method: "pickDirectory", title: "选择旧版 VSummary 数据目录" }]);
  assert.deepEqual(calls, []);
});

test("desktop selectLegacyMigrationSource normalises cancellation to a null path", async () => {
  const { api: coreApi, calls } = createCoreApi(() => ({}));
  const { bridge } = createBridge({ directory: null });
  const api = createLocalWorkspaceApi(coreApi, { desktopBridge: bridge });

  assert.deepEqual(await api.selectLegacyMigrationSource(), { path: null });
  assert.deepEqual(calls, []);
});

test("the API surface still exposes every pre-existing method", () => {
  const { api: coreApi } = createCoreApi();
  const api = createLocalWorkspaceApi(coreApi, { desktopBridge: createBridge().bridge });

  for (const method of [
    "loadApplicationUpdateStatus",
    "scheduleApplicationUpdate",
    "selectLegacyMigrationSource",
    "inspectLegacyMigration",
    "createLegacyMigrationRun",
    "startLegacyMigrationRun",
    "loadLegacyMigrationRun",
    "loadLatestLegacyMigrationRun",
    "cancelLegacyMigrationRun",
    "loadWorkspaceSettings",
    "loadProviderSettings",
    "loadProviderUsage",
    "loadOpenaiApiKey",
    "loadAsrApiKey",
    "updateWorkspaceSettings",
    "updateProviderSettings",
    "testProviderSettings",
    "discoverProviderModels",
    "testAsrSettings",
    "loadFasterWhisperModels",
    "loadRagModels",
    "downloadRagModel",
    "cancelRagModelDownload",
    "downloadFasterWhisperModel",
    "cancelFasterWhisperModelDownload",
    "subscribeRagModelDownloadProgress",
    "subscribeFasterWhisperModelDownloadProgress",
    "selectLocalMedia",
    "inspectLocalMediaPaths",
    "relinkExternalVideo",
    "relinkSeriesFromFolder",
    "importLocalSeries",
    "importLocalPlaygroundVideos",
    "importLocalSeriesVideos",
    "initExternalCookie",
    "loadChaoxingStatus",
    "initChaoxing",
    "cancelChaoxingInit",
    "loadChaoxingCourses",
    "importChaoxingCourse",
    "cancelChaoxingImport",
  ]) {
    assert.equal(typeof api[method], "function", `${method} must stay exported`);
  }
});

// ---------------------------------------------------------------------------
// M3-A: scheduleApplicationUpdate drives the shell's graceful exit in desktop
// mode and stays byte-for-byte identical in browser mode.
// ---------------------------------------------------------------------------

test("desktop scheduleApplicationUpdate asks the shell to exit after the restart delay", async () => {
  const { api: coreApi, calls } = createCoreApi((path) => {
    if (path === "/api/application-update/apply") {
      return { target_version: "v0.7.0", restart_after_seconds: 3 };
    }
    return {};
  });
  const { bridge, calls: bridgeCalls } = createBridge();
  const api = createLocalWorkspaceApi(coreApi, { desktopBridge: bridge });

  const result = await api.scheduleApplicationUpdate();

  assert.deepEqual(result, { targetVersion: "v0.7.0", restartAfterSeconds: 3 });
  assert.deepEqual(calls.map((call) => call.path), ["/api/application-update/apply"]);
  assert.equal(calls[0].options.method, "POST");
  assert.equal(calls[0].options.body, undefined, "the apply route takes no body");
  assert.deepEqual(bridgeCalls, [{ method: "requestUpdateExit", delaySeconds: 3 }]);
});

test("desktop scheduleApplicationUpdate forwards whatever delay the backend reported", async () => {
  const { api: coreApi } = createCoreApi(() => ({ target_version: "v9", restart_after_seconds: 0 }));
  const { bridge, calls: bridgeCalls } = createBridge();
  const api = createLocalWorkspaceApi(coreApi, { desktopBridge: bridge });

  assert.deepEqual(await api.scheduleApplicationUpdate(), { targetVersion: "v9", restartAfterSeconds: 0 });
  assert.deepEqual(bridgeCalls, [{ method: "requestUpdateExit", delaySeconds: 0 }]);
});

test("browser scheduleApplicationUpdate never touches the native bridge", async () => {
  const { api: coreApi, calls } = createCoreApi(() => ({
    target_version: "v0.7.0",
    restart_after_seconds: 3,
  }));
  const { bridge, calls: bridgeCalls } = createBridge({ desktop: false });
  const api = createLocalWorkspaceApi(coreApi, { desktopBridge: bridge });

  assert.deepEqual(await api.scheduleApplicationUpdate(), {
    targetVersion: "v0.7.0",
    restartAfterSeconds: 3,
  });
  assert.deepEqual(calls.map((call) => call.path), ["/api/application-update/apply"]);
  assert.deepEqual(bridgeCalls, [], "browser mode must keep the pre-M3 behaviour exactly");
});

test("scheduleApplicationUpdate tolerates a bridge without requestUpdateExit", async () => {
  const { api: coreApi } = createCoreApi(() => ({ target_version: "v0.7.0", restart_after_seconds: 3 }));
  const api = createLocalWorkspaceApi(coreApi, { desktopBridge: createLegacyBridge() });

  assert.deepEqual(await api.scheduleApplicationUpdate(), {
    targetVersion: "v0.7.0",
    restartAfterSeconds: 3,
  });
});

test("scheduleApplicationUpdate swallows a failing exit handshake", async () => {
  const { api: coreApi } = createCoreApi(() => ({ target_version: "v0.7.0", restart_after_seconds: 3 }));
  const { bridge, calls: bridgeCalls } = createBridge({
    updateExitError: new Error("quit handler missing"),
  });
  const api = createLocalWorkspaceApi(coreApi, { desktopBridge: bridge });

  assert.deepEqual(await api.scheduleApplicationUpdate(), {
    targetVersion: "v0.7.0",
    restartAfterSeconds: 3,
  });
  assert.deepEqual(bridgeCalls, [{ method: "requestUpdateExit", delaySeconds: 3 }]);
});

test("loadWorkspaceSettings and updateWorkspaceSettings normalize runtime_capabilities to camelCase", async () => {
  const snakePayload = {
    theme: "light",
    show_takeaways: true,
    transcript_enhancement_enabled: false,
    asr_provider: "aliyun_bailian",
    asr_model_quality: "large-v3-turbo",
    transcription_mode: "accurate",
    asr_cloud_model: "paraformer-v2",
    asr_base_url: "https://dashscope.aliyuncs.com",
    has_asr_api_key: true,
    asr_api_key_masked: "sk-****",
    runtime_capabilities: {
      platform: "windows",
      accelerator: "nvidia",
      faster_whisper_available: false,
      gpu_embedding_available: false,
      fastembed_available: false,
      onnxruntime_available: false,
      unavailable_reason: "cloud-lite",
    },
  };
  const { api: coreApi } = createCoreApi(() => snakePayload);
  const { bridge } = createBridge({ desktop: false });
  const api = createLocalWorkspaceApi(coreApi, { desktopBridge: bridge });

  const loaded = await api.loadWorkspaceSettings();
  assert.deepEqual(loaded.runtimeCapabilities, {
    platform: "windows",
    accelerator: "nvidia",
    fasterWhisperAvailable: false,
    gpuEmbeddingAvailable: false,
    fastembedAvailable: false,
    onnxruntimeAvailable: false,
    unavailableReason: "cloud-lite",
  });

  const saved = await api.updateWorkspaceSettings(loaded);
  assert.equal(saved.runtimeCapabilities.fasterWhisperAvailable, false);
  assert.equal(saved.runtimeCapabilities.fastembedAvailable, false);
});
