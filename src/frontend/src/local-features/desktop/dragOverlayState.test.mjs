/**
 * Native `node --test` unit tests for the desktop drag-overlay state helpers.
 * Zero dependencies: no jsdom, no vitest, no window — like `desktopBridge.test.mjs`.
 */

import test from "node:test";
import assert from "node:assert/strict";

import { createDragOverlayTracker, hasFileDragPayload } from "./dragOverlayState.js";

/** A minimal stand-in for the legacy `DOMStringList` WebView2 hands us. */
function makeDomStringList(entries) {
  return {
    length: entries.length,
    item(index) {
      return entries[index] ?? null;
    },
    contains(name) {
      return entries.includes(name);
    },
  };
}

/** A minimal stand-in for `DataTransferItemList`. */
function makeItemList(kinds) {
  const items = kinds.map((kind) => ({ kind, type: kind === "file" ? "video/mp4" : "text/plain" }));
  return {
    length: items.length,
    item(index) {
      return items[index] ?? null;
    },
    [Symbol.iterator]() {
      return items[Symbol.iterator]();
    },
  };
}

test("hasFileDragPayload ignores missing and empty payloads", () => {
  assert.equal(hasFileDragPayload(null), false);
  assert.equal(hasFileDragPayload(undefined), false);
  assert.equal(hasFileDragPayload({}), false);
  assert.equal(hasFileDragPayload({ types: [], items: [] }), false);
  assert.equal(hasFileDragPayload({ types: ["text/plain"] }), false);
  assert.equal(hasFileDragPayload({ types: ["text/plain", "text/html"] }), false);
  assert.equal(hasFileDragPayload({ items: [{ kind: "string" }] }), false);
  assert.equal(hasFileDragPayload({ items: [] }), false);
});

test("hasFileDragPayload recognises a Files type array", () => {
  assert.equal(hasFileDragPayload({ types: ["Files"] }), true);
  assert.equal(hasFileDragPayload({ types: ["text/plain", "Files"] }), true);
  // Browsers are inconsistent about casing across platforms.
  assert.equal(hasFileDragPayload({ types: ["files"] }), true);
  assert.equal(hasFileDragPayload({ types: ["FILES"] }), true);
});

test("hasFileDragPayload recognises a DOMStringList types collection", () => {
  assert.equal(hasFileDragPayload({ types: makeDomStringList(["Files"]) }), true);
  assert.equal(hasFileDragPayload({ types: makeDomStringList(["text/plain", "Files"]) }), true);
  assert.equal(hasFileDragPayload({ types: makeDomStringList(["text/plain"]) }), false);
  assert.equal(hasFileDragPayload({ types: makeDomStringList([]) }), false);
});

test("hasFileDragPayload recognises file items without a usable types list", () => {
  assert.equal(hasFileDragPayload({ items: makeItemList(["file"]) }), true);
  assert.equal(hasFileDragPayload({ items: [{ kind: "file" }] }), true);
  assert.equal(hasFileDragPayload({ items: makeItemList(["string", "file"]) }), true);
  assert.equal(hasFileDragPayload({ items: makeItemList(["string", "string"]) }), false);
});

test("hasFileDragPayload never throws on malformed dataTransfer shapes", () => {
  assert.equal(hasFileDragPayload({ types: "Files" }), false);
  assert.equal(hasFileDragPayload({ types: 42 }), false);
  assert.equal(hasFileDragPayload({ types: [null, undefined] }), false);
  assert.equal(hasFileDragPayload({ items: [null, { kind: null }] }), false);
  assert.equal(hasFileDragPayload({ items: "nope" }), false);
});

test("tracker ignores non-file drags", () => {
  const tracker = createDragOverlayTracker();

  assert.equal(tracker.isActive(), false);
  assert.equal(tracker.enter({ types: ["text/plain"] }), 0);
  assert.equal(tracker.enter(undefined), 0);
  assert.equal(tracker.isActive(), false);
  assert.equal(tracker.depth(), 0);

  // A non-file drag must not close an overlay that is already showing.
  tracker.enter({ types: ["Files"] });
  assert.equal(tracker.depth(), 1);
  assert.equal(tracker.enter({ types: ["text/plain"] }), 1);
  assert.equal(tracker.isActive(), true);
});

test("tracker activates on one enter and clears on the matching leave", () => {
  const tracker = createDragOverlayTracker();

  assert.equal(tracker.enter({ types: ["Files"] }), 1);
  assert.equal(tracker.isActive(), true);

  assert.equal(tracker.leave(), 0);
  assert.equal(tracker.isActive(), false);
});

test("tracker counts nested enters and leaves", () => {
  const tracker = createDragOverlayTracker();

  tracker.enter({ types: ["Files"] });
  tracker.enter({ items: [{ kind: "file" }] });
  tracker.enter({ types: makeDomStringList(["Files"]) });
  assert.equal(tracker.depth(), 3);
  assert.equal(tracker.isActive(), true);

  assert.equal(tracker.leave(), 2);
  assert.equal(tracker.isActive(), true);
  assert.equal(tracker.leave(), 1);
  assert.equal(tracker.isActive(), true);
  assert.equal(tracker.leave(), 0);
  assert.equal(tracker.isActive(), false);
});

test("unbalanced leaves never push the depth below zero", () => {
  const tracker = createDragOverlayTracker();

  assert.equal(tracker.leave(), 0);
  assert.equal(tracker.leave(), 0);
  assert.equal(tracker.depth(), 0);
  assert.equal(tracker.isActive(), false);

  tracker.enter({ types: ["Files"] });
  tracker.leave();
  tracker.leave();
  assert.equal(tracker.depth(), 0);
  assert.equal(tracker.isActive(), false);

  // A stray leave must not corrupt the next session either.
  tracker.enter({ types: ["Files"] });
  assert.equal(tracker.depth(), 1);
  assert.equal(tracker.isActive(), true);
});

test("reset clears a partially counted session", () => {
  const tracker = createDragOverlayTracker();

  tracker.enter({ types: ["Files"] });
  tracker.enter({ types: ["Files"] });
  tracker.enter({ types: ["Files"] });
  assert.equal(tracker.reset(), 0);
  assert.equal(tracker.depth(), 0);
  assert.equal(tracker.isActive(), false);
});

test("drop always zeroes the depth", () => {
  const tracker = createDragOverlayTracker();

  tracker.enter({ types: ["Files"] });
  tracker.enter({ types: ["Files"] });
  assert.equal(tracker.drop(), 0);
  assert.equal(tracker.isActive(), false);

  // Dropping without an active drag is a no-op, not a negative count.
  assert.equal(tracker.drop(), 0);
  assert.equal(tracker.depth(), 0);
});

test("window blur zeroes the depth", () => {
  const tracker = createDragOverlayTracker();

  tracker.enter({ types: ["Files"] });
  assert.equal(tracker.isActive(), true);
  assert.equal(tracker.blur(), 0);
  assert.equal(tracker.isActive(), false);
});

test("leaving the window (reset) hides the overlay even after nested enters", () => {
  const tracker = createDragOverlayTracker();

  tracker.enter({ types: ["Files"] });
  tracker.enter({ types: ["Files"] });
  tracker.enter({ types: ["Files"] });
  tracker.leave();
  assert.equal(tracker.isActive(), true);

  tracker.reset();
  assert.equal(tracker.isActive(), false);
  assert.equal(tracker.depth(), 0);
});

test("trackers are independent instances", () => {
  const first = createDragOverlayTracker();
  const second = createDragOverlayTracker();

  first.enter({ types: ["Files"] });
  assert.equal(first.isActive(), true);
  assert.equal(second.isActive(), false);
  assert.equal(second.depth(), 0);
});
