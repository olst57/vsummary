import { useEffect, useRef, useState } from "react";

/**
 * Measures an element's rendered width in pixels using ResizeObserver + rAF throttling.
 * Reads `ref.current` inside an effect (never at render time) so the observer attaches
 * reliably on initial mount as well as when a conditionally rendered node mounts later.
 * Returns `null` when ResizeObserver is unavailable (e.g. jsdom) or before measurement.
 */
export function useElementWidth(ref) {
  const [width, setWidth] = useState(null);
  const observerRef = useRef(null);
  const observedElRef = useRef(null);
  const frameIdRef = useRef(null);

  useEffect(() => {
    const element = ref?.current ?? null;
    if (observedElRef.current === element) {
      return undefined;
    }

    observerRef.current?.disconnect();
    observerRef.current = null;
    if (frameIdRef.current != null && typeof window !== "undefined") {
      window.cancelAnimationFrame(frameIdRef.current);
      frameIdRef.current = null;
    }
    observedElRef.current = element;

    if (!element || typeof ResizeObserver === "undefined") {
      setWidth(null);
      return undefined;
    }

    const measure = () => {
      const next = Math.round(element.getBoundingClientRect().width);
      if (Number.isFinite(next) && next > 0) {
        setWidth((prev) => (prev === next ? prev : next));
      }
    };

    measure();

    const observer = new ResizeObserver(() => {
      if (frameIdRef.current != null) {
        window.cancelAnimationFrame(frameIdRef.current);
      }
      frameIdRef.current = window.requestAnimationFrame(() => {
        frameIdRef.current = null;
        measure();
      });
    });

    observer.observe(element);
    observerRef.current = observer;
    return undefined;
  });

  useEffect(() => () => {
    observerRef.current?.disconnect();
    observerRef.current = null;
    observedElRef.current = null;
    if (frameIdRef.current != null && typeof window !== "undefined") {
      window.cancelAnimationFrame(frameIdRef.current);
      frameIdRef.current = null;
    }
  }, []);

  return width;
}
