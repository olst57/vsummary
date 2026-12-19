import { useRef } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { useOutsidePointerUp } from "@workspace/shared/lib/useOutsidePointerUp";

function Probe({ active = true, onOutside, guardSecondary = false }) {
  const primaryRef = useRef(null);
  const secondaryRef = useRef(null);
  useOutsidePointerUp(active, guardSecondary ? [primaryRef, secondaryRef] : [primaryRef], onOutside);
  return (
    <div>
      <div ref={primaryRef} data-testid="primary">primary</div>
      <div ref={secondaryRef} data-testid="secondary">secondary</div>
    </div>
  );
}

function countListenerSpy(spy, type) {
  return spy.mock.calls.filter(([eventType]) => eventType === type).length;
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("useOutsidePointerUp", () => {
  it("binds window listeners once per active change and keeps the latest callback and refs", () => {
    const addSpy = vi.spyOn(window, "addEventListener");
    const removeSpy = vi.spyOn(window, "removeEventListener");
    const firstCallback = vi.fn();
    const secondCallback = vi.fn();

    const view = render(<Probe active onOutside={firstCallback} />);
    expect(countListenerSpy(addSpy, "pointerdown")).toBe(1);
    expect(countListenerSpy(addSpy, "pointerup")).toBe(1);

    // Inline refs array + new callback identity must not re-bind listeners.
    view.rerender(<Probe active onOutside={secondCallback} />);
    view.rerender(<Probe active onOutside={secondCallback} guardSecondary />);
    expect(countListenerSpy(addSpy, "pointerdown")).toBe(1);
    expect(countListenerSpy(addSpy, "pointerup")).toBe(1);
    expect(countListenerSpy(removeSpy, "pointerdown")).toBe(0);

    // The latest refs array is consulted at event time: secondary is now inside.
    fireEvent.pointerDown(screen.getByTestId("secondary"));
    fireEvent.pointerUp(screen.getByTestId("secondary"));
    expect(secondCallback).not.toHaveBeenCalled();

    // The latest callback is used for outside gestures.
    fireEvent.pointerDown(document.body);
    fireEvent.pointerUp(document.body);
    expect(firstCallback).not.toHaveBeenCalled();
    expect(secondCallback).toHaveBeenCalledTimes(1);

    // Deactivating unbinds once; reactivating binds once.
    view.rerender(<Probe active={false} onOutside={secondCallback} />);
    expect(countListenerSpy(removeSpy, "pointerdown")).toBe(1);
    expect(countListenerSpy(removeSpy, "pointerup")).toBe(1);
    fireEvent.pointerDown(document.body);
    fireEvent.pointerUp(document.body);
    expect(secondCallback).toHaveBeenCalledTimes(1);

    view.rerender(<Probe active onOutside={secondCallback} />);
    expect(countListenerSpy(addSpy, "pointerdown")).toBe(2);
    expect(countListenerSpy(addSpy, "pointerup")).toBe(2);

    // Unmount removes the listeners.
    view.unmount();
    expect(countListenerSpy(removeSpy, "pointerdown")).toBe(2);
    expect(countListenerSpy(removeSpy, "pointerup")).toBe(2);
  });

  it("closes only when the gesture starts and ends outside", () => {
    const onOutside = vi.fn();
    const view = render(<Probe active onOutside={onOutside} />);
    const primary = screen.getByTestId("primary");

    // Starts inside, ends outside: not a click-away.
    fireEvent.pointerDown(primary);
    fireEvent.pointerUp(document.body);
    expect(onOutside).not.toHaveBeenCalled();

    // Starts outside, ends inside: not a click-away either.
    fireEvent.pointerDown(document.body);
    fireEvent.pointerUp(primary);
    expect(onOutside).not.toHaveBeenCalled();

    // Both outside: close.
    fireEvent.pointerDown(document.body);
    fireEvent.pointerUp(document.body);
    expect(onOutside).toHaveBeenCalledTimes(1);

    // A stale inside start from an earlier gesture must not leak into the next pair.
    fireEvent.pointerDown(primary);
    fireEvent.pointerUp(document.body);
    expect(onOutside).toHaveBeenCalledTimes(1);

    view.unmount();
  });
});
