export function findNodeById(root, targetId) {
  if (!root || !targetId) {
    return null;
  }

  let match = null;
  walkTree(root, (node) => {
    if (node.id === targetId) {
      match = node;
      return true;
    }
    return false;
  });
  return match;
}

export function hasMindmapTimeAnchor(node) {
  if (!node || typeof node !== "object") {
    return false;
  }
  const start = node.start_seconds;
  const end = node.end_seconds;
  if (typeof start !== "number" || !Number.isFinite(start) || start < 0) {
    return false;
  }
  if (start > 0) {
    // Allow both normal ranges (start > 0, end > start) and clamped point anchors (start > 0, end === start).
    return true;
  }
  // start === 0: allow Chapter 1 (0, end > 0), skip unanchored (0, 0) / (0, null/NaN).
  return typeof end === "number" && Number.isFinite(end) && end > 0;
}

export function findChapterForNode(chapters, node) {
  if (!Array.isArray(chapters) || chapters.length === 0 || !hasMindmapTimeAnchor(node)) {
    return null;
  }
  const start = node.start_seconds;
  const end = typeof node.end_seconds === "number" && Number.isFinite(node.end_seconds)
    ? Math.max(node.end_seconds, start)
    : start;
  const contained = chapters.find(
    (chapter) => start >= chapter.start_seconds && end <= chapter.end_seconds,
  );
  if (contained) {
    return contained;
  }
  const containingStart = chapters.find(
    (chapter) => start >= chapter.start_seconds && start < chapter.end_seconds,
  );
  if (containingStart) {
    return containingStart;
  }
  let bestChapter = null;
  let bestOverlap = 0;
  for (const chapter of chapters) {
    const overlap = Math.min(end, chapter.end_seconds) - Math.max(start, chapter.start_seconds);
    if (overlap > bestOverlap) {
      bestOverlap = overlap;
      bestChapter = chapter;
    }
  }
  return bestChapter;
}

function walkTree(root, visitor, ancestors = []) {
  if (!root) {
    return false;
  }
  if (visitor(root, ancestors)) {
    return true;
  }
  return (root.children ?? []).some((child) => walkTree(child, visitor, [...ancestors, root]));
}
