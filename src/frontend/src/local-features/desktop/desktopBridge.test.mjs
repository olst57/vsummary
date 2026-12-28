/**
 * Native `node --test` unit tests for the desktop-shell thin bridge.
 * Zero dependencies: no jsdom, no vitest, no window.
 */

import test from "node:test";
import assert from "node:assert/strict";

import {
  MAX_UPDATE_EXIT_DELAY_SECONDS,
  SUPPORTED_MEDIA_EXTENSIONS,
  createDesktopBridge,
  desktopBridge,
  filterSupportedMediaPaths,
} from "./desktopBridge.js";

function createFakeWindow({ callImpl, onImpl, documentHidden = false, windowActive } = {}) {
  const calls = [];
  const subscriptions = [];
  const win = {
    document: { hidden: documentHidden },
    mygo: {
      async call(method, ...args) {
        calls.push({ method, args });
        return callImpl ? callImpl(method, args) : undefined;
      },
      on(eventName, handler) {
        const subscription = { eventName, handler, unsubscribed: false };
        subscriptions.push(subscription);
        return () => {
          subscription.unsubscribed = true;
        };
      },
    },
  };
  if (windowActive !== undefined) {
    win.mygo.windowActive = windowActive;
  }
  return { win, calls, subscriptions };
}

test("without a window every method degrades safely", async () => {
  const bridge = createDesktopBridge(undefined);

  assert.equal(bridge.isDesktop(), false);
  assert.deepEqual(await bridge.pickMediaFiles(), []);
  assert.equal(await bridge.pickSingleMediaFile(), null);
  assert.equal(await bridge.pickDirectory(), null);
  assert.equal(await bridge.revealInFolder("C:\\media\\a.mp4"), false);
  assert.equal(await bridge.notify("导出完成", "a.mp4"), false);
  assert.equal(await bridge.getRuntimeInfo(), null);
  assert.equal(await bridge.consumePendingFileDrop(), null);
  assert.equal(bridge.isWindowInactive(), false);

  const unsubscribeFileDrop = bridge.onFileDrop(() => {
    throw new Error("listener must never fire outside the desktop shell");
  });
  const unsubscribeDownload = bridge.onDownloadSaved(() => {
    throw new Error("listener must never fire outside the desktop shell");
  });
  assert.equal(typeof unsubscribeFileDrop, "function");
  assert.equal(typeof unsubscribeDownload, "function");
  assert.doesNotThrow(unsubscribeFileDrop);
  assert.doesNotThrow(unsubscribeDownload);
});

test("a window without mygo is treated as a plain browser", async () => {
  const bridge = createDesktopBridge({ document: { hidden: false } });

  assert.equal(bridge.isDesktop(), false);
  assert.deepEqual(await bridge.pickMediaFiles(), []);
  assert.equal(await bridge.pickSingleMediaFile("标题"), null);
  assert.equal(await bridge.pickDirectory("标题"), null);
  assert.equal(await bridge.notify("t", "b"), false);
  assert.equal(typeof bridge.onFileDrop(() => {}), "function");
});

test("the default export is not desktop outside the shell", async () => {
  assert.equal(desktopBridge.isDesktop(), false);
  assert.deepEqual(await desktopBridge.pickMediaFiles(), []);
  assert.equal(await desktopBridge.getRuntimeInfo(), null);
});

test("pickMediaFiles keeps trimmed unique media path strings", async () => {
  const picks = ["C:\\media\\a.mp4", " C:\\media\\a.mp4 ", "", "   ", 7, null, "C:\\media\\B.MOV"];
  const { win, calls } = createFakeWindow({ callImpl: () => picks });
  const bridge = createDesktopBridge(win);

  assert.equal(bridge.isDesktop(), true);
  assert.deepEqual(await bridge.pickMediaFiles(), ["C:\\media\\a.mp4", "C:\\media\\B.MOV"]);
  assert.deepEqual(calls, [{ method: "DesktopBridge.PickMediaFiles", args: [] }]);
});

test("pickMediaFiles treats cancellation, junk returns and errors as empty", async () => {
  const cases = [
    { callImpl: () => null },
    { callImpl: () => [] },
    { callImpl: () => "C:\\media\\a.mp4" },
    { callImpl: () => { throw new Error("dialog unavailable"); } },
  ];

  for (const options of cases) {
    const { win } = createFakeWindow(options);
    const bridge = createDesktopBridge(win);
    assert.deepEqual(await bridge.pickMediaFiles(), []);
  }
});

test("pickSingleMediaFile uses the default title and normalises blanks to null", async () => {
  const { win, calls } = createFakeWindow({ callImpl: () => "  C:\\media\\picked.mp4  " });
  const bridge = createDesktopBridge(win);

  assert.equal(await bridge.pickSingleMediaFile(), "C:\\media\\picked.mp4");
  assert.deepEqual(calls, [{ method: "DesktopBridge.PickSingleMediaFile", args: ["选择媒体文件"] }]);

  const blankCases = ["", "   ", 42, null, undefined];
  for (const value of blankCases) {
    const fake = createFakeWindow({ callImpl: () => value });
    assert.equal(await createDesktopBridge(fake.win).pickSingleMediaFile("自定义标题"), null);
  }
});

test("pickDirectory forwards its title and normalises cancellation to null", async () => {
  const { win, calls } = createFakeWindow({ callImpl: () => "C:\\media\\folder" });
  const bridge = createDesktopBridge(win);

  assert.equal(await bridge.pickDirectory("选择旧版 VSummary 数据目录"), "C:\\media\\folder");
  assert.deepEqual(calls, [{ method: "DesktopBridge.PickDirectory", args: ["选择旧版 VSummary 数据目录"] }]);

  const defaultTitle = createFakeWindow({ callImpl: () => "C:\\media\\folder" });
  assert.equal(await createDesktopBridge(defaultTitle.win).pickDirectory(), "C:\\media\\folder");
  assert.deepEqual(defaultTitle.calls, [{ method: "DesktopBridge.PickDirectory", args: ["选择文件夹"] }]);

  const cancelled = createFakeWindow({ callImpl: () => "" });
  assert.equal(await createDesktopBridge(cancelled.win).pickDirectory(), null);
});

test("revealInFolder requires a real path and reports success without throwing", async () => {
  const { win, calls } = createFakeWindow({ callImpl: () => undefined, onImpl: () => () => {} });
  const bridge = createDesktopBridge(win);

  assert.equal(await bridge.revealInFolder("C:\\media\\a.mp4"), true);
  assert.deepEqual(calls, [{ method: "DesktopBridge.RevealInFolder", args: ["C:\\media\\a.mp4"] }]);

  const before = calls.length;
  for (const invalid of ["", "   ", null, undefined, 42]) {
    assert.equal(await bridge.revealInFolder(invalid), false);
  }
  assert.equal(calls.length, before, "invalid paths must not reach the shell");

  const failing = createFakeWindow({ callImpl: () => { throw new Error("no explorer"); } });
  assert.equal(await createDesktopBridge(failing.win).revealInFolder("C:\\media\\a.mp4"), false);
});

test("notify forwards title and body and never throws", async () => {
  const { win, calls } = createFakeWindow({ callImpl: () => undefined });
  const bridge = createDesktopBridge(win);

  assert.equal(await bridge.notify("导出完成", "a.mp4"), true);
  assert.deepEqual(calls, [{ method: "DesktopBridge.Notify", args: ["导出完成", "a.mp4"] }]);

  const failing = createFakeWindow({ callImpl: () => { throw new Error("notifications disabled"); } });
  assert.equal(await createDesktopBridge(failing.win).notify("t", "b"), false);
  assert.equal(await createDesktopBridge(undefined).notify("t", "b"), false);
});

test("getRuntimeInfo returns the object payload and null on junk", async () => {
  const info = { isDesktop: true, version: "1.2.3", mode: "desktop", port: 51234, preferredPort: 51234, portFallbackReason: "", origin: "http://127.0.0.1:51234", dataRoot: "D:\\data" };
  const ok = createFakeWindow({ callImpl: () => info });
  assert.deepEqual(await createDesktopBridge(ok.win).getRuntimeInfo(), info);
  assert.deepEqual(ok.calls, [{ method: "DesktopBridge.GetRuntimeInfo", args: [] }]);

  for (const value of [null, "desktop", 42]) {
    const fake = createFakeWindow({ callImpl: () => value });
    assert.equal(await createDesktopBridge(fake.win).getRuntimeInfo(), null);
  }

  const failing = createFakeWindow({ callImpl: () => { throw new Error("boom"); } });
  assert.equal(await createDesktopBridge(failing.win).getRuntimeInfo(), null);
});

test("onFileDrop normalises payloads, ignores junk and unsubscribes", async () => {
  const { win, subscriptions } = createFakeWindow({ callImpl: () => undefined });
  const bridge = createDesktopBridge(win);
  const received = [];

  const unsubscribe = bridge.onFileDrop((payload) => received.push(payload));

  assert.equal(subscriptions.length, 1);
  assert.equal(subscriptions[0].eventName, "vsummary:file-drop");

  subscriptions[0].handler({ paths: [" C:\\a\\b.mp4 ", "", 3, "C:\\a\\b.mp4", "C:\\c\\d.mkv"], source: "launch" });
  subscriptions[0].handler({});
  subscriptions[0].handler({ paths: "not-an-array", source: "  " });
  subscriptions[0].handler(null);
  subscriptions[0].handler(JSON.stringify({ paths: ["C:\\e\\f.mp4"], source: "drop" }));

  assert.deepEqual(received, [
    { paths: ["C:\\a\\b.mp4", "C:\\c\\d.mkv"], source: "launch" },
    { paths: [], source: "drop" },
    { paths: [], source: "drop" },
    { paths: [], source: "drop" },
    { paths: ["C:\\e\\f.mp4"], source: "drop" },
  ]);

  unsubscribe();
  assert.equal(subscriptions[0].unsubscribed, true);
});

test("onFileDrop falls back to a no-op without a listener or an on() hook", () => {
  const { win } = createFakeWindow({ callImpl: () => undefined });
  const bridge = createDesktopBridge(win);

  assert.equal(typeof bridge.onFileDrop(null), "function");
  assert.equal(typeof bridge.onFileDrop("listener"), "function");

  const withoutOn = createDesktopBridge({ mygo: { call: async () => undefined } });
  assert.equal(typeof withoutOn.onFileDrop(() => {}), "function");
  assert.equal(typeof withoutOn.onDownloadSaved(() => {}), "function");
});

test("onDownloadSaved normalises the saved payload and unsubscribes", async () => {
  const { win, subscriptions } = createFakeWindow({ callImpl: () => undefined });
  const bridge = createDesktopBridge(win);
  const received = [];

  const unsubscribe = bridge.onDownloadSaved((saved) => received.push(saved));

  assert.equal(subscriptions.length, 1);
  assert.equal(subscriptions[0].eventName, "vsummary:download-saved");

  subscriptions[0].handler({ path: "C:\\out\\a.mp4", dir: "C:\\out", name: "a.mp4", bytes: 2048 });
  subscriptions[0].handler({});
  subscriptions[0].handler({ path: 7, dir: null, name: undefined, bytes: "2048" });

  assert.deepEqual(received, [
    { path: "C:\\out\\a.mp4", dir: "C:\\out", name: "a.mp4", bytes: 2048 },
    { path: "", dir: "", name: "", bytes: 0 },
    { path: "", dir: "", name: "", bytes: 0 },
  ]);

  unsubscribe();
  assert.equal(subscriptions[0].unsubscribed, true);
});

test("consumePendingFileDrop pulls and normalises the buffered cold-start batch", async () => {
  const pending = {
    paths: [" C:\\a\\b.mp4 ", "", 3, "C:\\a\\b.mp4", "C:\\c\\d.mkv"],
    source: "launch",
  };
  const { win, calls } = createFakeWindow({ callImpl: () => pending });
  const bridge = createDesktopBridge(win);

  assert.deepEqual(await bridge.consumePendingFileDrop(), {
    paths: ["C:\\a\\b.mp4", "C:\\c\\d.mkv"],
    source: "launch",
  });
  assert.deepEqual(calls, [{ method: "DesktopBridge.ConsumePendingFileDrop", args: [] }]);
});

test("consumePendingFileDrop keeps non-media paths for the caller to filter", async () => {
  const { win } = createFakeWindow({ callImpl: () => ({ paths: ["notes.txt", "C:\\a\\b.mp4"], source: "drop" }) });

  assert.deepEqual(await createDesktopBridge(win).consumePendingFileDrop(), {
    paths: ["notes.txt", "C:\\a\\b.mp4"],
    source: "drop",
  });
});

test("consumePendingFileDrop accepts a JSON string payload", async () => {
  const { win } = createFakeWindow({ callImpl: () => JSON.stringify({ paths: ["C:\\e\\f.mp4"], source: "drop" }) });

  assert.deepEqual(await createDesktopBridge(win).consumePendingFileDrop(), {
    paths: ["C:\\e\\f.mp4"],
    source: "drop",
  });
});

test("consumePendingFileDrop answers null when nothing is buffered", async () => {
  const cases = [null, undefined, {}, { paths: [] }, { paths: "not-an-array" }, { paths: ["", "   "] }, { paths: [3, null] }, 42];

  for (const [index, value] of cases.entries()) {
    const { win } = createFakeWindow({ callImpl: () => value });
    assert.equal(await createDesktopBridge(win).consumePendingFileDrop(), null, `case #${index} must yield null`);
  }
});

test("consumePendingFileDrop swallows shell errors and stays a no-op outside the shell", async () => {
  const failing = createFakeWindow({ callImpl: () => { throw new Error("no binding"); } });
  assert.equal(await createDesktopBridge(failing.win).consumePendingFileDrop(), null);

  assert.equal(await createDesktopBridge(undefined).consumePendingFileDrop(), null);
  assert.equal(await createDesktopBridge({}).consumePendingFileDrop(), null);
  assert.equal(await desktopBridge.consumePendingFileDrop(), null);
});

test("isWindowInactive reflects hidden documents and inactive windows", () => {
  assert.equal(createDesktopBridge({ document: { hidden: true } }).isWindowInactive(), true);
  assert.equal(createDesktopBridge({ document: { hidden: false }, mygo: { windowActive: false } }).isWindowInactive(), true);
  assert.equal(createDesktopBridge({ document: { hidden: false }, mygo: { windowActive: true } }).isWindowInactive(), false);
  assert.equal(createDesktopBridge({}).isWindowInactive(), false);
  assert.equal(createDesktopBridge({ mygo: {} }).isWindowInactive(), false);
});

test("filterSupportedMediaPaths matches the backend extension set", () => {
  assert.deepEqual(SUPPORTED_MEDIA_EXTENSIONS, [
    ".mp4", ".mov", ".mkv", ".avi", ".webm", ".m4v",
    ".mp3", ".wav", ".m4a", ".aac", ".flac", ".ogg", ".opus", ".wma",
  ]);

  assert.deepEqual(
    filterSupportedMediaPaths(["A.MP4", "b.Mov", " c.mkv ", "", null, 3, "notes.txt", "A.MP4", "d.opus", "no-extension"]),
    ["A.MP4", "b.Mov", "c.mkv", "d.opus"],
  );
  assert.deepEqual(filterSupportedMediaPaths([]), []);
  assert.deepEqual(filterSupportedMediaPaths("a.mp4"), []);
  assert.deepEqual(filterSupportedMediaPaths(["x.MP3", "x.MP3"]), ["x.MP3"]);
});

// ---------------------------------------------------------------------------
// M3-A: requestUpdateExit — graceful shell shutdown for a scheduled update.
// ---------------------------------------------------------------------------

test("requestUpdateExit is a harmless no-op outside the desktop shell", async () => {
  assert.equal(MAX_UPDATE_EXIT_DELAY_SECONDS, 30);
  assert.equal(await createDesktopBridge(undefined).requestUpdateExit(3), false);
  assert.equal(await createDesktopBridge({}).requestUpdateExit(3), false);
  assert.equal(await createDesktopBridge({ document: { hidden: false } }).requestUpdateExit(), false);
  assert.equal(await desktopBridge.requestUpdateExit(), false);

  const { win, calls } = createFakeWindow({ callImpl: () => undefined });
  const browser = createDesktopBridge({ document: win.document });
  assert.equal(await browser.requestUpdateExit(5), false);
  assert.deepEqual(calls, [], "a browser must never reach the native binding");
});

test("requestUpdateExit forwards the clamped delay to the shell", async () => {
  const { win, calls } = createFakeWindow({ callImpl: () => undefined });
  const bridge = createDesktopBridge(win);

  assert.equal(bridge.isDesktop(), true);
  assert.equal(await bridge.requestUpdateExit(), true);
  assert.deepEqual(calls.at(-1), { method: "DesktopBridge.RequestUpdateExit", args: [0] });

  assert.equal(await bridge.requestUpdateExit(3), true);
  assert.deepEqual(calls.at(-1), { method: "DesktopBridge.RequestUpdateExit", args: [3] });

  assert.equal(await bridge.requestUpdateExit(0), true);
  assert.deepEqual(calls.at(-1), { method: "DesktopBridge.RequestUpdateExit", args: [0] });
});

test("requestUpdateExit clamps junk delays to the shell's own range", async () => {
  const cases = [
    { input: -5, expected: 0 },
    { input: -0.4, expected: 0 },
    { input: 2.9, expected: 2 },
    { input: 29.99, expected: 29 },
    { input: 30, expected: 30 },
    { input: 31, expected: 30 },
    { input: 1e9, expected: 30 },
    { input: Number.NaN, expected: 0 },
    { input: Number.POSITIVE_INFINITY, expected: 0 },
    { input: "5", expected: 0 },
    { input: null, expected: 0 },
    { input: undefined, expected: 0 },
    { input: {}, expected: 0 },
    { input: true, expected: 0 },
  ];

  for (const { input, expected } of cases) {
    const { win, calls } = createFakeWindow({ callImpl: () => undefined });
    assert.equal(await createDesktopBridge(win).requestUpdateExit(input), true);
    assert.deepEqual(
      calls,
      [{ method: "DesktopBridge.RequestUpdateExit", args: [expected] }],
      `requestUpdateExit(${String(input)}) must clamp to ${expected}`,
    );
  }
});

test("requestUpdateExit returns false when the shell refuses or throws", async () => {
  const throwing = createFakeWindow({ callImpl: () => { throw new Error("update exit disabled"); } });
  assert.equal(await createDesktopBridge(throwing.win).requestUpdateExit(3), false);

  const rejecting = createFakeWindow({ callImpl: () => Promise.reject(new Error("no handler")) });
  assert.equal(await createDesktopBridge(rejecting.win).requestUpdateExit(3), false);

  const garbage = createFakeWindow({ callImpl: () => "unexpected" });
  assert.equal(await createDesktopBridge(garbage.win).requestUpdateExit(3), true);
});

test("getCloseBehavior and setCloseBehavior degrade safely outside the desktop shell", async () => {
  assert.equal(await createDesktopBridge(undefined).getCloseBehavior(), null);
  assert.equal(await createDesktopBridge({}).setCloseBehavior("quit"), null);
  assert.equal(await desktopBridge.getCloseBehavior(), null);
  assert.equal(await desktopBridge.setCloseBehavior("tray"), null);
});

test("getCloseBehavior and setCloseBehavior forward valid modes and ignore invalid input", async () => {
  const { win, calls } = createFakeWindow({
    callImpl: (method, arg) => (method === "DesktopBridge.GetCloseBehavior" ? "quit" : arg),
  });
  const bridge = createDesktopBridge(win);

  assert.equal(await bridge.getCloseBehavior(), "quit");
  assert.equal(await bridge.setCloseBehavior("quit"), "quit");
  assert.equal(await bridge.setCloseBehavior("tray"), "tray");
  assert.equal(await bridge.setCloseBehavior("bogus"), null);
  assert.deepEqual(calls, [
    { method: "DesktopBridge.GetCloseBehavior", args: [] },
    { method: "DesktopBridge.SetCloseBehavior", args: ["quit"] },
    { method: "DesktopBridge.SetCloseBehavior", args: ["tray"] },
  ]);
});

test("restartBackend invokes DesktopBridge.RestartBackend and degrades cleanly outside desktop", async () => {
  const outside = await createDesktopBridge(undefined).restartBackend();
  assert.equal(outside.ok, false);
  assert.equal(outside.supported, false);

  const { win, calls } = createFakeWindow({ callImpl: () => null });
  const okResult = await createDesktopBridge(win).restartBackend();
  assert.deepEqual(okResult, { ok: true, supported: true });
  assert.deepEqual(calls, [{ method: "DesktopBridge.RestartBackend", args: [] }]);

  const failing = createFakeWindow({ callImpl: () => Promise.reject(new Error("health check failed")) });
  const errResult = await createDesktopBridge(failing.win).restartBackend();
  assert.equal(errResult.ok, false);
  assert.equal(errResult.supported, true);
  assert.match(errResult.message, /health check failed/);
});

test("getTheme, setTheme and syncDesktopTheme degrade safely outside the desktop shell", async () => {
  assert.equal(await createDesktopBridge(undefined).getTheme(), null);
  assert.equal(await createDesktopBridge({}).setTheme("dark"), null);
  assert.equal(await createDesktopBridge({}).syncDesktopTheme("dark"), null);
  assert.equal(await desktopBridge.getTheme(), null);
  assert.equal(await desktopBridge.setTheme("dark"), null);
  assert.equal(await desktopBridge.syncDesktopTheme("dark"), null);
});

test("syncDesktopTheme deduplicates per instance, retries failures and ignores stale responses", async () => {
  const { win, calls } = createFakeWindow({
    callImpl: (method, args) => (method === "DesktopBridge.GetTheme" ? "dark" : args[0]),
  });
  const bridge = createDesktopBridge(win);

  assert.equal(await bridge.getTheme(), "dark");
  assert.equal(await bridge.setTheme("invalid"), null);
  assert.equal(await bridge.syncDesktopTheme("invalid"), null);
  assert.equal(await bridge.syncDesktopTheme("light"), "light");
  assert.equal(await bridge.syncDesktopTheme(" LIGHT "), "light");
  assert.equal(await bridge.syncDesktopTheme("dark"), "dark");
  assert.deepEqual(calls, [
    { method: "DesktopBridge.GetTheme", args: [] },
    { method: "DesktopBridge.SetTheme", args: ["light"] },
    { method: "DesktopBridge.SetTheme", args: ["dark"] },
  ]);

  // A failed sync must not poison the dedupe cache.
  let shouldFail = true;
  const retryFake = createFakeWindow({
    callImpl: (_method, args) => {
      if (shouldFail) {
        throw new Error("bridge offline");
      }
      return args[0];
    },
  });
  const retryBridge = createDesktopBridge(retryFake.win);
  assert.equal(await retryBridge.syncDesktopTheme("dark"), null);
  shouldFail = false;
  assert.equal(await retryBridge.syncDesktopTheme("dark"), "dark");
  assert.equal(retryFake.calls.length, 2);

  // Out-of-order response: stale "dark" resolving after newer "light" must not revert lastSyncedTheme.
  const resolvers = [];
  const raceFake = createFakeWindow({
    callImpl: (_method, args) => new Promise((resolve) => {
      resolvers.push({ arg: args[0], resolve });
    }),
  });
  const raceBridge = createDesktopBridge(raceFake.win);
  const first = raceBridge.syncDesktopTheme("dark");
  const second = raceBridge.syncDesktopTheme("light");
  resolvers[1].resolve("light");
  assert.equal(await second, "light");
  resolvers[0].resolve("dark");
  assert.equal(await first, "dark");
  // Now syncing "light" again should dedupe (no extra IPC), proving "dark" did not overwrite cache.
  assert.equal(await raceBridge.syncDesktopTheme("light"), "light");
  assert.equal(raceFake.calls.length, 2);
});
