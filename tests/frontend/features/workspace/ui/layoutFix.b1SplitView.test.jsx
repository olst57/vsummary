import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { WorkspaceB1SplitView } from "@workspace/workspace/ui/WorkspaceB1SplitView";

const originalInnerWidth = window.innerWidth;

function makeProps(overrides = {}) {
  const onPlayerWidthChange = overrides.onPlayerWidthChange ?? vi.fn();
  const onEnsurePlayerVisible = overrides.onEnsurePlayerVisible ?? vi.fn();
  return {
    leftPanelId: "preview::default",
    rightPanelId: "ai-summary::default",
    rightToolId: "ai-summary",
    playerWidth: 424,
    playerWidthCustomized: false,
    playerVisible: true,
    onEnsurePlayerVisible,
    initialSplitRatio: null,
    onPlayerWidthChange,
    onAdoptSplitRatio: vi.fn(),
    onResetPlayerWidth: vi.fn(),
    renderPlayerPane: (panelId, singlePaneExtra, paneVisible) => (
      <div data-testid="b1-player-render" data-pane-visible={String(Boolean(paneVisible))}>
        <span>{`player:${panelId}`}</span>
        {singlePaneExtra ? (
          <button
            type="button"
            data-testid="b1-switch-content"
            onClick={() => singlePaneExtra.onSwitchPane?.("content")}
          >
            switch-content
          </button>
        ) : null}
      </div>
    ),
    renderContentPane: (panelId, fallbackToolId, singlePaneExtra) => (
      <div data-testid="b1-content-render">
        <span>{`content:${panelId}:${fallbackToolId}`}</span>
        {singlePaneExtra ? (
          <button
            type="button"
            data-testid="b1-switch-player"
            onClick={() => singlePaneExtra.onSwitchPane?.("player")}
          >
            switch-player
          </button>
        ) : null}
      </div>
    ),
    narrow: true,
    revealSeekRequestKey: null,
    activePane: undefined,
    onActivePaneChange: undefined,
    ...overrides,
  };
}

function renderSplit(overrides = {}) {
  const props = makeProps(overrides);
  const view = render(<WorkspaceB1SplitView {...props} />);
  return { ...view, props };
}

beforeEach(() => {
  Object.defineProperty(window, "innerWidth", {
    configurable: true,
    writable: true,
    value: 1440,
  });
});

afterEach(() => {
  cleanup();
  Object.defineProperty(window, "innerWidth", {
    configurable: true,
    writable: true,
    value: originalInnerWidth,
  });
  document.body.style.cursor = "";
  document.body.style.userSelect = "";
  vi.restoreAllMocks();
});

function playerPane(container) {
  return container.querySelector('[data-b1-pane="player"]');
}

function contentPane(container) {
  return container.querySelector('[data-b1-pane="content"]');
}

describe("WorkspaceB1SplitView reveal seek requests (#14)", () => {
  it("does not force the player pane on mount and only switches on a new reveal key", () => {
    const view = renderSplit({ narrow: true, playerVisible: true, revealSeekRequestKey: "existing-reveal" });

    expect(playerPane(view.container).classList.contains("hidden")).toBe(true);
    expect(contentPane(view.container).classList.contains("hidden")).toBe(false);

    // Same key with fresh callback props must not re-trigger the reveal effect.
    const rerenderedProps = makeProps({ narrow: true, playerVisible: true, revealSeekRequestKey: "existing-reveal" });
    view.rerender(<WorkspaceB1SplitView {...rerenderedProps} />);
    expect(playerPane(view.container).classList.contains("hidden")).toBe(true);

    // A new reveal key activates the player pane.
    view.rerender(<WorkspaceB1SplitView {...rerenderedProps} revealSeekRequestKey="next-reveal" />);
    expect(playerPane(view.container).classList.contains("hidden")).toBe(false);
    expect(contentPane(view.container).classList.contains("hidden")).toBe(true);

    // Switching back to content and re-rendering with the same key keeps content selected.
    fireEvent.click(screen.getByTestId("b1-switch-content"));
    expect(playerPane(view.container).classList.contains("hidden")).toBe(true);
    expect(contentPane(view.container).classList.contains("hidden")).toBe(false);

    const rerenderAgain = makeProps({ narrow: true, playerVisible: true, revealSeekRequestKey: "next-reveal" });
    view.rerender(<WorkspaceB1SplitView {...rerenderAgain} />);
    expect(playerPane(view.container).classList.contains("hidden")).toBe(true);
    expect(contentPane(view.container).classList.contains("hidden")).toBe(false);

    // A subsequent new key still reveals.
    view.rerender(<WorkspaceB1SplitView {...rerenderAgain} revealSeekRequestKey="third-reveal" />);
    expect(playerPane(view.container).classList.contains("hidden")).toBe(false);
  });

  it("waits for playerVisible before honoring a newly arriving reveal key", () => {
    const view = renderSplit({ narrow: true, playerVisible: false, revealSeekRequestKey: null });
    expect(playerPane(view.container).classList.contains("hidden")).toBe(true);
    expect(screen.getByTestId("b1-player-render")).toHaveAttribute("data-pane-visible", "false");

    // The reveal key arrives while the player is hidden: remember nothing yet so visibility can reveal later.
    view.rerender(<WorkspaceB1SplitView {...view.props} playerVisible={false} revealSeekRequestKey="reveal-key-arrives-hidden" />);
    expect(playerPane(view.container).classList.contains("hidden")).toBe(true);

    view.rerender(<WorkspaceB1SplitView {...view.props} playerVisible revealSeekRequestKey="reveal-key-arrives-hidden" />);
    expect(playerPane(view.container).classList.contains("hidden")).toBe(false);
    expect(contentPane(view.container).classList.contains("hidden")).toBe(true);
    expect(screen.getByTestId("b1-player-render")).toHaveAttribute("data-pane-visible", "true");
  });

  it("asks the page to ensure player visibility when switching to the hidden player pane", () => {
    const onEnsurePlayerVisible = vi.fn();
    const view = renderSplit({ narrow: true, playerVisible: false, onEnsurePlayerVisible });

    fireEvent.click(screen.getByTestId("b1-switch-player"));

    expect(onEnsurePlayerVisible).toHaveBeenCalledTimes(1);
    expect(playerPane(view.container).classList.contains("hidden")).toBe(true);
    expect(contentPane(view.container).classList.contains("hidden")).toBe(false);

    view.rerender(<WorkspaceB1SplitView {...view.props} playerVisible />);
    expect(playerPane(view.container).classList.contains("hidden")).toBe(false);
    expect(contentPane(view.container).classList.contains("hidden")).toBe(true);
  });

  it("does not mutate activePane on wide viewports when revealSeekRequestKey arrives, even after shrinking narrow", () => {
    const onActivePaneChange = vi.fn();
    const view = renderSplit({
      narrow: false,
      playerVisible: true,
      revealSeekRequestKey: null,
      activePane: "content",
      onActivePaneChange,
    });

    view.rerender(
      <WorkspaceB1SplitView
        {...view.props}
        narrow={false}
        playerVisible
        revealSeekRequestKey="wide-reveal-1"
      />,
    );
    expect(onActivePaneChange).not.toHaveBeenCalled();

    // Shrinking to narrow later must not replay the already-satisfied wide reveal.
    view.rerender(
      <WorkspaceB1SplitView
        {...view.props}
        narrow
        playerVisible
        revealSeekRequestKey="wide-reveal-1"
      />,
    );
    expect(onActivePaneChange).not.toHaveBeenCalled();
    expect(contentPane(view.container).classList.contains("hidden")).toBe(false);
    expect(playerPane(view.container).classList.contains("hidden")).toBe(true);
  });
});

describe("WorkspaceB1SplitView drag-resize cleanup (#15)", () => {
  it("cleans player resize listeners on repeated drag starts and unmount", () => {
    const view = renderSplit({ narrow: false, playerVisible: true });
    const addSpy = vi.spyOn(window, "addEventListener");
    const removeSpy = vi.spyOn(window, "removeEventListener");
    const count = (spy, type) => spy.mock.calls.filter(([eventType]) => eventType === type).length;
    const separator = screen.getByRole("separator", { name: "调整播放列宽度" });

    fireEvent.pointerDown(separator, { clientX: 500, button: 0, pointerType: "mouse" });
    expect(document.body.style.cursor).toBe("col-resize");
    expect(document.body.style.userSelect).toBe("none");
    expect(count(addSpy, "pointermove")).toBe(1);
    expect(count(addSpy, "pointerup")).toBe(1);
    expect(count(addSpy, "pointercancel")).toBe(1);
    expect(count(addSpy, "blur")).toBe(1);

    fireEvent.pointerDown(separator, { clientX: 520, button: 0, pointerType: "mouse" });
    expect(count(removeSpy, "pointermove")).toBe(1);
    expect(count(removeSpy, "pointerup")).toBe(1);
    expect(count(removeSpy, "pointercancel")).toBe(1);
    expect(count(removeSpy, "blur")).toBe(1);
    expect(count(addSpy, "pointermove")).toBe(2);
    expect(document.body.style.cursor).toBe("col-resize");
    expect(document.body.style.userSelect).toBe("none");

    view.unmount();

    expect(count(removeSpy, "pointermove")).toBe(2);
    expect(count(removeSpy, "pointerup")).toBe(2);
    expect(count(removeSpy, "pointercancel")).toBe(2);
    expect(count(removeSpy, "blur")).toBe(2);
    expect(document.body.style.cursor).toBe("");
    expect(document.body.style.userSelect).toBe("");
  });

  it("finishes an in-progress resize when the player pane disappears", () => {
    const onPlayerWidthChange = vi.fn();
    const view = renderSplit({ narrow: false, playerVisible: true, onPlayerWidthChange });
    const removeSpy = vi.spyOn(window, "removeEventListener");
    const count = (spy, type) => spy.mock.calls.filter(([eventType]) => eventType === type).length;
    const separator = screen.getByRole("separator", { name: "调整播放列宽度" });

    fireEvent.pointerDown(separator, { clientX: 500, button: 0, pointerType: "mouse" });
    expect(document.body.style.cursor).toBe("col-resize");
    fireEvent.pointerMove(window, { clientX: 540 });
    expect(onPlayerWidthChange).toHaveBeenCalledTimes(1);

    view.rerender(<WorkspaceB1SplitView {...view.props} playerVisible={false} />);

    expect(playerPane(view.container).classList.contains("hidden")).toBe(true);
    expect(document.body.style.cursor).toBe("");
    expect(document.body.style.userSelect).toBe("");
    expect(count(removeSpy, "pointermove")).toBe(1);
    expect(count(removeSpy, "pointerup")).toBe(1);
    expect(count(removeSpy, "pointercancel")).toBe(1);
    expect(count(removeSpy, "blur")).toBe(1);

    fireEvent.pointerMove(window, { clientX: 560 });
    expect(onPlayerWidthChange).toHaveBeenCalledTimes(1);
  });
});
