import { useEffect, useRef } from "react";

/** Close a floating surface only when a pointer gesture starts and ends outside it. */
export function useOutsidePointerUp(active, refs, onOutside) {
  const pointerStartedOutsideRef = useRef(false);
  // Callers routinely pass a fresh refs array / inline callback every render.
  // Keep the latest values in refs so listeners are only bound when `active` changes.
  const refsRef = useRef(refs);
  const onOutsideRef = useRef(onOutside);
  refsRef.current = refs;
  onOutsideRef.current = onOutside;

  useEffect(() => {
    if (!active) {
      pointerStartedOutsideRef.current = false;
      return undefined;
    }

    const isInside = (target) => refsRef.current.some((ref) => ref.current?.contains(target));
    const onPointerDown = (event) => {
      pointerStartedOutsideRef.current = !isInside(event.target);
    };
    const onPointerUp = (event) => {
      if (pointerStartedOutsideRef.current && !isInside(event.target)) {
        onOutsideRef.current?.();
      }
      pointerStartedOutsideRef.current = false;
    };

    window.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("pointerup", onPointerUp);
    return () => {
      pointerStartedOutsideRef.current = false;
      window.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("pointerup", onPointerUp);
    };
  }, [active]);
}
