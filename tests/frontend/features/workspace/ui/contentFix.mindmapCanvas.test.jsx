import { fireEvent, render, waitFor } from "@testing-library/react";
import { beforeAll, describe, expect, it, vi } from "vitest";

import { MindmapCanvas, convertToMarkmapNode, escapeMarkmapContent } from "@workspace/workspace/ui/MindmapCanvas";

const SVG_NS = "http://www.w3.org/2000/svg";
const svgElementProto = typeof document !== "undefined" ? Object.getPrototypeOf(document.createElementNS(SVG_NS, "g")) : null;
const svgRootProto = typeof document !== "undefined" ? Object.getPrototypeOf(document.createElementNS(SVG_NS, "svg")) : null;

// jsdom does not implement SVG transform / viewport geometry, which markmap's
// renderData/autoFit transitions touch asynchronously. Provide inert values so
// the test can exercise the real markmap-view HTML injection path cleanly.
// (Left in place for this isolated test environment: transition timers can
// fire after a test finishes, so removing these in afterAll would race them.)
beforeAll(() => {
  if (svgElementProto && !("transform" in svgElementProto)) {
    Object.defineProperty(svgElementProto, "transform", {
      configurable: true,
      value: { baseVal: { consolidate: () => ({ matrix: { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 } }) } },
    });
  }
  if (svgRootProto) {
    if (!("width" in svgRootProto)) {
      Object.defineProperty(svgRootProto, "width", { configurable: true, value: { baseVal: { value: 800 } } });
    }
    if (!("height" in svgRootProto)) {
      Object.defineProperty(svgRootProto, "height", { configurable: true, value: { baseVal: { value: 600 } } });
    }
  }
});

function makeRoot() {
  return {
    id: "root",
    title: "<img src=x onerror=alert(1)>",
    summary: "root summary",
    start_seconds: 0,
    end_seconds: 5,
    children: [
      {
        id: "child-1",
        title: "<T>",
        start_seconds: 1,
        end_seconds: 2,
        children: [],
      },
      {
        id: "child-2",
        title: "Tom & \"Jerry\" <script>window.__xss = 1</script> 's",
        start_seconds: 3,
        end_seconds: 4,
        children: [],
      },
    ],
  };
}

describe("MindmapCanvas XSS hardening", () => {
  it("escapes titles when converting to markmap nodes while keeping raw titles in the payload", () => {
    const node = convertToMarkmapNode({
      id: "n1",
      title: "<img src=x onerror=alert(1)> & \"quoted\" 'single'",
      start_seconds: 1,
      end_seconds: 2,
      children: [{ id: "n2", title: "<T>", children: [] }],
    });

    expect(node.content).toBe("&lt;img src=x onerror=alert(1)&gt; &amp; &quot;quoted&quot; &#39;single&#39;");
    expect(node.payload.rawTitle).toBe("<img src=x onerror=alert(1)> & \"quoted\" 'single'");
    expect(node.children[0].content).toBe("&lt;T&gt;");
    expect(node.children[0].payload.rawTitle).toBe("<T>");
    expect(escapeMarkmapContent(null)).toBe("");
  });

  it("renders malicious titles as literal text and not as DOM markup", async () => {
    const { container } = render(<MindmapCanvas root={makeRoot()} onSelectNode={vi.fn()} />);

    await waitFor(() => {
      expect(container.querySelectorAll(".markmap-node").length).toBeGreaterThan(0);
    });

    const text = container.textContent;
    expect(text).toContain("<img src=x onerror=alert(1)>");
    expect(text).toContain("<T>");
    expect(text).toContain("Tom & \"Jerry\" <script>window.__xss = 1</script> 's");
    expect(container.querySelector("img")).toBeNull();
    expect(container.querySelector("script")).toBeNull();
    expect(container.querySelector("[onerror]")).toBeNull();
  });

  it("reports the original plain-text title when a node is selected", async () => {
    const onSelectNode = vi.fn();
    const { container } = render(<MindmapCanvas root={makeRoot()} onSelectNode={onSelectNode} />);

    await waitFor(() => {
      expect(container.querySelectorAll(".markmap-node").length).toBeGreaterThan(0);
    });

    const target = Array.from(container.querySelectorAll(".markmap-node")).find((node) =>
      node.textContent.includes("<T>"),
    );
    expect(target).toBeTruthy();

    fireEvent.click(target.querySelector("foreignObject") ?? target);

    expect(onSelectNode).toHaveBeenCalledTimes(1);
    expect(onSelectNode).toHaveBeenCalledWith(expect.objectContaining({
      id: "child-1",
      title: "<T>",
      start_seconds: 1,
      end_seconds: 2,
    }));
  });

  it("reports the original raw title for a node containing HTML and selects with the latest callback", async () => {
    const first = vi.fn();
    const second = vi.fn();
    const { container, rerender } = render(<MindmapCanvas root={makeRoot()} onSelectNode={first} />);

    await waitFor(() => {
      expect(container.querySelectorAll(".markmap-node").length).toBeGreaterThan(0);
    });

    rerender(<MindmapCanvas root={makeRoot()} onSelectNode={second} />);

    const target = Array.from(container.querySelectorAll(".markmap-node")).find((node) =>
      node.textContent.includes("<img src=x"),
    );
    expect(target).toBeTruthy();

    fireEvent.click(target.querySelector("foreignObject") ?? target);

    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledTimes(1);
    expect(second).toHaveBeenCalledWith(expect.objectContaining({
      id: "root",
      title: "<img src=x onerror=alert(1)>",
      summary: "root summary",
      start_seconds: 0,
      end_seconds: 5,
    }));
  });

  it("clears .mindmap-selected when selectedNodeId transitions back to null", async () => {
    const root = makeRoot();
    const { container, rerender } = render(
      <MindmapCanvas root={root} selectedNodeId="child-1" onSelectNode={vi.fn()} />,
    );

    await waitFor(() => {
      expect(container.querySelectorAll(".mindmap-selected")).toHaveLength(1);
    });

    rerender(<MindmapCanvas root={root} selectedNodeId={null} onSelectNode={vi.fn()} />);

    expect(container.querySelectorAll(".mindmap-selected")).toHaveLength(0);
  });

  it("reacts to document dark class toggles when theme is system or omitted", async () => {
    const root = makeRoot();
    document.documentElement.classList.remove("dark");
    const { container } = render(<MindmapCanvas root={root} onSelectNode={vi.fn()} />);

    const svg = container.querySelector("svg.mindmap-svg");
    expect(svg).not.toBeNull();
    expect(svg.classList.contains("markmap-dark")).toBe(false);

    document.documentElement.classList.add("dark");
    await waitFor(() => {
      expect(svg.classList.contains("markmap-dark")).toBe(true);
    });

    document.documentElement.classList.remove("dark");
    await waitFor(() => {
      expect(svg.classList.contains("markmap-dark")).toBe(false);
    });
  });

  it("refits markmap via ResizeObserver when container size changes and disconnects on unmount", async () => {
    const observers = [];
    class MockResizeObserver {
      constructor(callback) {
        this.callback = callback;
        this.observed = [];
        this.disconnected = false;
        observers.push(this);
      }
      observe(target) {
        this.observed.push(target);
      }
      disconnect() {
        this.disconnected = true;
      }
      trigger(width, height) {
        this.callback([{ contentRect: { width, height } }]);
      }
    }

    const originalResizeObserver = globalThis.ResizeObserver;
    const originalRaf = globalThis.requestAnimationFrame;
    const originalCaf = globalThis.cancelAnimationFrame;
    globalThis.ResizeObserver = MockResizeObserver;
    globalThis.requestAnimationFrame = (cb) => {
      cb();
      return 1;
    };
    globalThis.cancelAnimationFrame = vi.fn();

    try {
      const markmapRef = { current: null };
      const { container, unmount } = render(
        <MindmapCanvas root={makeRoot()} onSelectNode={vi.fn()} markmapRef={markmapRef} />,
      );

      await waitFor(() => {
        expect(markmapRef.current).not.toBeNull();
      });
      const svg = container.querySelector("svg.mindmap-svg");
      const fitSpy = vi.spyOn(markmapRef.current, "fit").mockResolvedValue();
      const canvasObserver = observers.find((obs) => obs.observed.includes(svg.parentElement));
      expect(canvasObserver).toBeTruthy();

      // 0x0 size must be ignored
      canvasObserver.trigger(0, 0);
      expect(fitSpy).not.toHaveBeenCalled();

      // Positive non-zero dimension change triggers fit()
      canvasObserver.trigger(640, 480);
      expect(fitSpy).toHaveBeenCalledTimes(1);

      // Same dimensions again must not spam fit()
      canvasObserver.trigger(640, 480);
      expect(fitSpy).toHaveBeenCalledTimes(1);

      // Subsequent resize refits
      canvasObserver.trigger(900, 480);
      expect(fitSpy).toHaveBeenCalledTimes(2);

      unmount();
      expect(canvasObserver.disconnected).toBe(true);
    } finally {
      globalThis.ResizeObserver = originalResizeObserver;
      globalThis.requestAnimationFrame = originalRaf;
      globalThis.cancelAnimationFrame = originalCaf;
    }
  });
});
