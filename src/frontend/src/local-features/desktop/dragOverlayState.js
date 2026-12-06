/**
 * Pure, dependency-free state helpers for the desktop shell drag-and-drop overlay.
 *
 * The overlay is a *passive observation* of the native drag session: the
 * listeners in `DesktopShellBridgeEffects` only read state and never cancel or
 * stop the drag, so WebView2 keeps delivering the real `vsummary:file-drop`
 * event to the shell. Everything that needs testing lives here instead of
 * inside the component: file-payload detection and the nested `dragenter` /
 * `dragleave` depth counter.
 *
 * No DOM globals are touched, so this module is unit-testable under plain
 * `node --test` (no jsdom) and safe to import in a browser build.
 */

const FILE_TYPE_NAME = "files";

/** `"Files"` in any casing, as browsers and WebView2 spell it. */
function isFileTypeName(value) {
  return typeof value === "string" && value.toLowerCase() === FILE_TYPE_NAME;
}

/** Read entry `index` from an Array, a DOMStringList, or any array-like list. */
function entryAt(list, index) {
  if (!list) {
    return undefined;
  }
  if (typeof list.item === "function") {
    return list.item(index);
  }
  return list[index];
}

function listLength(list) {
  return list && typeof list.length === "number" ? list.length : 0;
}

/**
 * Does this `DataTransfer` describe a dragged file (rather than a text node,
 * an internal element drag or a URL picked up by the page)?
 *
 * Accepts both shapes the platform hands us:
 * - `types` containing `"Files"` — a plain string array in Chromium, a
 *   `DOMStringList` in older WebKit/WebView2 builds;
 * - `items` with at least one entry whose `kind === "file"`.
 *
 * A missing / empty / malformed `dataTransfer` is "not a file drag" — never a
 * throw.
 */
export function hasFileDragPayload(dataTransfer) {
  if (!dataTransfer || typeof dataTransfer !== "object") {
    return false;
  }

  const types = dataTransfer.types;
  const typeCount = listLength(types);
  for (let index = 0; index < typeCount; index += 1) {
    if (isFileTypeName(entryAt(types, index))) {
      return true;
    }
  }

  const items = dataTransfer.items;
  const itemCount = listLength(items);
  for (let index = 0; index < itemCount; index += 1) {
    const item = entryAt(items, index);
    if (item && typeof item === "object" && item.kind === "file") {
      return true;
    }
  }

  return false;
}

/**
 * Depth counter for a drag session.
 *
 * `dragenter` / `dragleave` fire for every element the pointer crosses, so the
 * only reliable "is a file still hovering the window?" signal is a counter:
 * enter increments, leave decrements, and the depth can never drop below zero
 * (unbalanced leaves are common once the pointer leaves the WebView). `drop`,
 * window `blur` and the final window-leave reset it outright.
 */
export function createDragOverlayTracker() {
  let depth = 0;

  function enter(dataTransfer) {
    // Non-file drags (selected text, a link, an internal card) must never show
    // the import overlay.
    if (!hasFileDragPayload(dataTransfer)) {
      return depth;
    }
    depth += 1;
    return depth;
  }

  function leave() {
    depth = Math.max(0, depth - 1);
    return depth;
  }

  function reset() {
    depth = 0;
    return depth;
  }

  function isActive() {
    return depth > 0;
  }

  return {
    enter,
    leave,
    /** The drag ended on us (drop): always zero, never negative. */
    drop: reset,
    /** The window lost focus mid-drag: the overlay must not stick around. */
    blur: reset,
    reset,
    isActive,
    depth() {
      return depth;
    },
  };
}
