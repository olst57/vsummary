// src/frontend/src/features/workspace/ui/mindmapSVGExport.js
import * as d3 from "d3";

const EXPORT_PADDING = 60;

const EXPORT_FALLBACK_THEME = {
  light: {
    textColor: "rgb(28, 25, 23)",
    codeColor: "rgb(68, 64, 60)",
    codeBg: "rgb(245, 245, 244)",
    circleOpenBg: "rgb(255, 255, 255)",
    surfaceBg: "rgb(255, 255, 255)",
  },
  dark: {
    textColor: "rgb(232, 230, 222)",
    codeColor: "rgb(222, 220, 211)",
    codeBg: "rgb(43, 50, 47)",
    circleOpenBg: "rgb(32, 37, 35)",
    surfaceBg: "rgb(32, 37, 35)",
  },
};

const LAYOUT_CLASSES_TO_STRIP = ["absolute", "inset-0", "w-full", "h-full"];
const RGB_TRIPLET_RE = /^\d{1,3}\s+\d{1,3}\s+\d{1,3}$/;

function isConcreteColorValue(value) {
  if (!value || typeof value !== "string") return false;
  const trimmed = value.trim();
  if (!trimmed || /var\(/i.test(trimmed)) return false;
  const lower = trimmed.toLowerCase();
  if (lower === "transparent" || lower === "rgba(0, 0, 0, 0)" || lower === "initial" || lower === "inherit") {
    return false;
  }
  return true;
}

function formatTokenFallbackColor(rawToken) {
  const trimmed = String(rawToken ?? "").trim();
  if (!trimmed || /var\(/i.test(trimmed)) return null;
  if (RGB_TRIPLET_RE.test(trimmed)) {
    const [r, g, b] = trimmed.split(/\s+/);
    return `rgb(${r}, ${g}, ${b})`;
  }
  return trimmed;
}

function resolveExportThemeColors(svgNode) {
  const isDark =
    Boolean(svgNode.classList?.contains("markmap-dark")) ||
    (typeof document !== "undefined" && Boolean(document.documentElement?.classList?.contains("dark")));
  const fallback = isDark ? EXPORT_FALLBACK_THEME.dark : EXPORT_FALLBACK_THEME.light;

  if (typeof window === "undefined" || typeof document === "undefined" || typeof window.getComputedStyle !== "function") {
    return fallback;
  }

  const computedSvg = window.getComputedStyle(svgNode);
  const hostParent = svgNode.parentNode && svgNode.parentNode.nodeType === 1
    ? svgNode.parentNode
    : document.body;

  // Use a temporary DOM probe element with non-inherited background-color so the
  // browser expands arbitrary CSS color expressions (rgb(var(--token)), #hex,
  // hsl(...), oklch(...), etc.) into concrete standalone rgb(...) values.
  const probe = hostParent ? document.createElement("span") : null;
  if (probe && hostParent) {
    probe.style.position = "fixed";
    probe.style.width = "0";
    probe.style.height = "0";
    probe.style.overflow = "hidden";
    probe.style.pointerEvents = "none";
    probe.style.visibility = "hidden";
    hostParent.appendChild(probe);
  }

  const probeCssColor = (candidate) => {
    if (!candidate || typeof candidate !== "string") return null;
    const trimmed = candidate.trim();
    if (!trimmed) return null;
    if (probe) {
      probe.style.backgroundColor = "";
      probe.style.backgroundColor = trimmed;
      const resolved = window.getComputedStyle(probe).backgroundColor;
      if (isConcreteColorValue(resolved)) {
        return resolved.trim();
      }
    }
    return isConcreteColorValue(trimmed) ? trimmed : null;
  };

  const resolveVariable = (markmapVar, tokenVar, defaultColor) => {
    const inlineValue = svgNode.style?.getPropertyValue?.(markmapVar)?.trim() || "";
    const computedValue = computedSvg?.getPropertyValue?.(markmapVar)?.trim() || "";
    const rawToken = computedSvg?.getPropertyValue?.(tokenVar)?.trim()
      || window.getComputedStyle(document.documentElement)?.getPropertyValue?.(tokenVar)?.trim()
      || "";

    const candidates = [
      inlineValue,
      computedValue,
      `rgb(var(${tokenVar}))`,
      `var(${tokenVar})`,
      rawToken ? formatTokenFallbackColor(rawToken) : null,
    ];
    for (const candidate of candidates) {
      const resolved = probeCssColor(candidate);
      if (resolved) {
        return resolved;
      }
    }
    return defaultColor;
  };

  try {
    const textColor = resolveVariable("--markmap-text-color", "--strong", fallback.textColor);
    const codeColor = resolveVariable("--markmap-code-color", "--body", fallback.codeColor);
    const codeBg = resolveVariable("--markmap-code-bg", "--soft", fallback.codeBg);
    const circleOpenBg = resolveVariable("--markmap-circle-open-bg", "--surface", fallback.circleOpenBg);
    const surfaceBg = resolveVariable("--markmap-circle-open-bg", "--surface", fallback.surfaceBg);
    return { textColor, codeColor, codeBg, circleOpenBg, surfaceBg };
  } finally {
    probe?.remove();
  }
}

/**
 * Export the full markmap as an SVG, sized to the natural content bounds
 * (not the user's current pan/zoom). Strategy:
 *
 *   1. Save the live d3-zoom transform from the SVG node's `__zoom` property.
 *   2. Clone the live SVG. The clone is mutated, the live SVG is not.
 *   3. On the clone: set `width` / `height` / `viewBox` to
 *      `state.rect + 60px padding` so the entire content renders at 1:1.
 *   4. On the clone: remove the `transform` attribute on the inner <g> so the
 *      content is positioned in the new viewBox, not by the user's pan/zoom.
 *   5. Inline resolved theme colors & insert a viewBox-aligned background
 *      `<rect>` so the exported SVG renders cleanly outside the application.
 *   6. Serialize the clone to a string, wrap in a Blob with `image/svg+xml`,
 *      trigger a download via a temporary <a download> click, revoke the blob URL.
 *   7. Restore the live SVG's d3-zoom transform in `finally` (defensive — the
 *      live SVG was never mutated, so this is a no-op safety net in case a
 *      future change accidentally writes to the live node).
 *
 * The user's pan/zoom is preserved: the live SVG's `__zoom` is restored to
 * the same value it had at the start, even on error.
 *
 * Why SVG and not PNG? Markmap renders text in `<foreignObject>` elements. When
 * an SVG with foreignObject is loaded into an <img> and rasterized to canvas,
 * the browser taints the canvas (HTML spec, security boundary). Once tainted,
 * `canvas.toDataURL()` throws SecurityError. SVG export sidesteps this entirely:
 * there is no canvas, no rasterization, no taint. The SVG is just a text file
 * with the full mindmap (including its `<style>` and `<foreignObject>`) intact.
 *
 * @param {object} mm        Markmap instance from `Markmap.create(...)`.
 * @param {string} filename  Download filename, including the `.svg` extension.
 * @returns {Promise<void>}  Resolves once the download has been triggered.
 */
export async function exportMindmapAsSVG(mm, filename) {
  if (!mm || typeof mm.svg !== "object") {
    throw new Error("exportMindmapAsSVG: a markmap instance is required");
  }

  const svgNode = mm.svg.node();
  if (!svgNode) {
    throw new Error("exportMindmapAsSVG: markmap has no SVG node attached");
  }

  // d3-zoom stores the live transform on the SVG node's `__zoom` property.
  const originalTransform = d3.zoomTransform(svgNode);

  try {
    const { x1, x2, y1, y2 } = mm.state.rect;
    const contentWidth = x2 - x1;
    const contentHeight = y2 - y1;
    if (contentWidth <= 0 || contentHeight <= 0) {
      throw new Error(
        "exportMindmapAsSVG: markmap state.rect is empty — wait for the first render",
      );
    }

    const viewBoxX = x1 - EXPORT_PADDING;
    const viewBoxY = y1 - EXPORT_PADDING;
    const paddedWidth = contentWidth + EXPORT_PADDING * 2;
    const paddedHeight = contentHeight + EXPORT_PADDING * 2;
    const resolvedTheme = resolveExportThemeColors(svgNode);

    // Clone the live SVG so the user's view is not modified by the export.
    const clone = svgNode.cloneNode(true);
    clone.setAttribute("width", String(paddedWidth));
    clone.setAttribute("height", String(paddedHeight));
    clone.setAttribute(
      "viewBox",
      `${viewBoxX} ${viewBoxY} ${paddedWidth} ${paddedHeight}`,
    );
    // Strip Tailwind layout utility classes meant only for the live viewport.
    for (const cls of LAYOUT_CLASSES_TO_STRIP) {
      clone.classList?.remove(cls);
    }
    // Replace unresolved app CSS variables (e.g. `rgb(var(--strong))`) with
    // concrete standalone colors so external SVG viewers render legibly.
    if (clone.style?.setProperty) {
      clone.style.setProperty("--markmap-text-color", resolvedTheme.textColor);
      clone.style.setProperty("--markmap-code-color", resolvedTheme.codeColor);
      clone.style.setProperty("--markmap-code-bg", resolvedTheme.codeBg);
      clone.style.setProperty("--markmap-circle-open-bg", resolvedTheme.circleOpenBg);
      clone.style.background = resolvedTheme.surfaceBg;
    }
    // Remove d3-zoom's transform on the inner <g> so the content renders at
    // 1:1 in the new viewBox, not at the user's current pan/zoom.
    const innerG = clone.querySelector("g");
    if (innerG) innerG.removeAttribute("transform");

    // Insert a background <rect> aligned to the exact (possibly negative)
    // viewBox origin before <g> so standalone tools (Figma/Illustrator/viewers
    // that ignore root CSS background) paint the full canvas behind the graph.
    const bgRect = document.createElementNS("http://www.w3.org/2000/svg", "rect");
    bgRect.setAttribute("x", String(viewBoxX));
    bgRect.setAttribute("y", String(viewBoxY));
    bgRect.setAttribute("width", String(paddedWidth));
    bgRect.setAttribute("height", String(paddedHeight));
    bgRect.setAttribute("fill", resolvedTheme.surfaceBg);
    bgRect.setAttribute("data-mindmap-export-bg", "true");
    if (innerG && innerG.parentNode === clone) {
      clone.insertBefore(bgRect, innerG);
    } else {
      clone.insertBefore(bgRect, clone.firstChild);
    }

    // Defense in depth: the live DOM is already escaped before rendering, but
    // never let executable markup ride along into the exported file either.
    sanitizeSvgClone(clone);

    const svgData = new XMLSerializer().serializeToString(clone);
    const blob = new Blob([svgData], { type: "image/svg+xml;charset=utf-8" });
    const url = URL.createObjectURL(blob);

    let scheduledRevoke = false;
    try {
      triggerDownload(url, filename);
      // Delay revocation slightly so Chromium/WebView2 finishes initiating the
      // asynchronous download from the object URL before it is invalidated.
      scheduledRevoke = true;
      setTimeout(() => {
        URL.revokeObjectURL(url);
      }, 1000);
    } finally {
      if (!scheduledRevoke) {
        URL.revokeObjectURL(url);
      }
    }
  } finally {
    // Restore the user's view. The live SVG was never mutated in this design,
    // so this is a defensive no-op for now; it guards against future changes
    // that might accidentally write to the live node.
    try {
      mm.svg.call(mm.zoom.transform, originalTransform);
    } catch {
      // Swallow restoration errors: the export itself has already failed
      // and surfacing a second error would mask the original cause.
    }
  }
}

const URL_ATTRIBUTES = new Set(["href", "src", "action", "formaction"]);

function isJavaScriptUrl(value) {
  // Strip ASCII whitespace/control characters the way URL parsing does before
  // checking the scheme, so ` java\nscript:` cannot slip through.
  const normalized = String(value ?? "").replace(/[\u0000-\u0020\u007f]+/g, "");
  return /^javascript:/i.test(normalized);
}

/**
 * Strip executable content from a cloned SVG before serialization: <script>
 * elements, inline event handler attributes (`on*`), and `javascript:` URLs.
 * Non-executable markmap output (<style>, <foreignObject>, text) is untouched.
 */
export function sanitizeSvgClone(clone) {
  for (const element of Array.from(clone.querySelectorAll("*"))) {
    if ((element.localName || "").toLowerCase() === "script") {
      element.remove();
      continue;
    }
    if (!element.attributes) continue;
    for (const attribute of Array.from(element.attributes)) {
      const attrName = attribute.name.toLowerCase();
      const localName = (attribute.localName || "").toLowerCase();
      if (attrName.startsWith("on") || localName.startsWith("on")) {
        element.removeAttribute(attribute.name);
        continue;
      }
      if ((URL_ATTRIBUTES.has(attrName) || URL_ATTRIBUTES.has(localName)) && isJavaScriptUrl(attribute.value)) {
        element.removeAttribute(attribute.name);
      }
    }
  }
  // Old-school attribute on the root itself, e.g. <svg onload="...">.
  if (clone.attributes) {
    for (const attribute of Array.from(clone.attributes)) {
      if (attribute.name.toLowerCase().startsWith("on")) {
        clone.removeAttribute(attribute.name);
      }
    }
  }
  return clone;
}

function triggerDownload(href, filename) {
  const a = document.createElement("a");
  a.download = filename;
  a.href = href;
  a.click();
}
