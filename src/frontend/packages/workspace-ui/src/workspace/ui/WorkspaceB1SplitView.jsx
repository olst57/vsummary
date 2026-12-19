import { useEffect, useRef, useState } from "react";

import { useElementWidth } from "../../shared/lib/useElementWidth";
import {
  WORKSPACE_LAYOUT_LIMITS,
  clampPlayerWidth,
  getPlayerMaxWidth,
  resolveEffectivePlayerWidth,
} from "./workspaceLayout";

export function WorkspaceB1SplitView({
  leftPanelId,
  rightPanelId,
  rightToolId,
  playerWidth,
  playerWidthCustomized = false,
  playerVisible = true,
  onEnsurePlayerVisible = null,
  initialSplitRatio = null,
  onPlayerWidthChange,
  onAdoptSplitRatio = null,
  onResetPlayerWidth,
  renderPlayerPane,
  renderContentPane,
  renderCustomContentPane = null,
  narrow = false,
  revealSeekRequestKey = null,
  activePane: controlledActivePane = null,
  onActivePaneChange = null,
}) {
  const containerRef = useRef(null);
  const measuredMainWidth = useElementWidth(containerRef);
  const [uncontrolledActivePane, setUncontrolledActivePane] = useState("content");
  const [isResizing, setIsResizing] = useState(false);
  const activePane = controlledActivePane ?? uncontrolledActivePane;
  const setActivePane = onActivePaneChange ?? setUncontrolledActivePane;
  const adoptedRatioRef = useRef(null);

  const mainWidth = measuredMainWidth ?? (typeof window !== "undefined" ? window.innerWidth : 1094);
  const isSinglePaneMode = narrow || mainWidth < WORKSPACE_LAYOUT_LIMITS.b1DualPaneMinMainWidth;

  useEffect(() => {
    if (revealSeekRequestKey) {
      setActivePane("player");
    }
  }, [revealSeekRequestKey, setActivePane]);

  useEffect(() => {
    if (
      initialSplitRatio == null
      || !Number.isFinite(initialSplitRatio)
      || initialSplitRatio <= 0
      || initialSplitRatio >= 1
      || measuredMainWidth == null
      || measuredMainWidth < WORKSPACE_LAYOUT_LIMITS.b1DualPaneMinMainWidth
    ) {
      return;
    }
    const ratioKey = `${initialSplitRatio}:${measuredMainWidth}`;
    if (adoptedRatioRef.current === ratioKey) {
      return;
    }
    adoptedRatioRef.current = ratioKey;
    const convertedWidth = clampPlayerWidth({
      proposedWidth: Math.round(measuredMainWidth * initialSplitRatio),
      mainWidth: measuredMainWidth,
    });
    onAdoptSplitRatio?.(convertedWidth);
  }, [initialSplitRatio, measuredMainWidth, onAdoptSplitRatio]);

  const inputPlayerWidth = (
    initialSplitRatio != null
    && Number.isFinite(initialSplitRatio)
    && initialSplitRatio > 0
    && initialSplitRatio < 1
    && measuredMainWidth != null
  )
    ? Math.round(measuredMainWidth * initialSplitRatio)
    : playerWidth;

  const renderedPlayerWidth = resolveEffectivePlayerWidth({
    playerWidth: inputPlayerWidth,
    playerWidthCustomized,
    mainWidth,
  });
  const maxPlayerWidth = getPlayerMaxWidth(mainWidth);

  function beginPlayerResize(startEvent) {
    if (startEvent.button !== 0 && startEvent.pointerType === "mouse") {
      return;
    }
    startEvent.preventDefault();
    startEvent.stopPropagation();

    const separatorEl = startEvent.currentTarget;
    const pointerId = startEvent.pointerId;
    try {
      separatorEl?.setPointerCapture?.(pointerId);
    } catch {
      // Synthetic mouse events in automated tests may not support pointer capture.
    }

    const startX = startEvent.clientX;
    const startWidth = renderedPlayerWidth;
    setIsResizing(true);

    function handlePointerMove(event) {
      const currentMainWidth = containerRef.current?.getBoundingClientRect().width ?? mainWidth;
      const nextWidth = clampPlayerWidth({
        proposedWidth: startWidth + (event.clientX - startX),
        mainWidth: currentMainWidth,
      });
      onPlayerWidthChange?.(nextWidth, currentMainWidth);
    }

    function finishResize() {
      try {
        if (separatorEl?.hasPointerCapture?.(pointerId)) {
          separatorEl.releasePointerCapture(pointerId);
        }
      } catch {
        // Ignore release errors if element unmounted.
      }
      window.removeEventListener("pointermove", handlePointerMove);
      window.removeEventListener("pointerup", finishResize);
      window.removeEventListener("pointercancel", finishResize);
      window.removeEventListener("blur", finishResize);
      document.body.style.cursor = "";
      document.body.style.userSelect = "";
      setIsResizing(false);
    }

    document.body.style.cursor = "col-resize";
    document.body.style.userSelect = "none";
    window.addEventListener("pointermove", handlePointerMove);
    window.addEventListener("pointerup", finishResize);
    window.addEventListener("pointercancel", finishResize);
    window.addEventListener("blur", finishResize);
  }

  function handlePlayerResizeKeyDown(event) {
    if (
      event.key !== "ArrowLeft"
      && event.key !== "ArrowRight"
      && event.key !== "Home"
      && event.key !== "End"
    ) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();

    const currentMainWidth = containerRef.current?.getBoundingClientRect().width ?? mainWidth;
    const liveMaxWidth = getPlayerMaxWidth(currentMainWidth);
    let proposedWidth = renderedPlayerWidth;
    if (event.key === "Home") {
      proposedWidth = WORKSPACE_LAYOUT_LIMITS.playerMinWidth;
    } else if (event.key === "End") {
      proposedWidth = liveMaxWidth;
    } else {
      const step = event.shiftKey ? 64 : 16;
      const delta = event.key === "ArrowLeft" ? -step : step;
      proposedWidth = renderedPlayerWidth + delta;
    }
    onPlayerWidthChange?.(
      clampPlayerWidth({ proposedWidth, mainWidth: currentMainWidth }),
      currentMainWidth,
    );
  }

  function handleSwitchPane(nextPane) {
    if (nextPane === "player" && !playerVisible) {
      onEnsurePlayerVisible?.();
    }
    setActivePane(nextPane);
  }

  const showPlayerPane = isSinglePaneMode ? (playerVisible && activePane === "player") : playerVisible;
  const showContentPane = isSinglePaneMode ? !showPlayerPane : true;
  const singlePaneActiveTab = showPlayerPane ? "player" : "content";

  return (
    <div
      ref={containerRef}
      data-b1-split="true"
      data-b1-mode={renderCustomContentPane ? "anchored-mosaic" : "dual-pane"}
      data-b1-single-pane={isSinglePaneMode ? "true" : undefined}
      data-player-visible={playerVisible ? "true" : "false"}
      className="flex h-full w-full min-w-0 bg-surface"
    >
      <div
        data-b1-pane="player"
        tabIndex={-1}
        inert={!showPlayerPane ? true : undefined}
        aria-hidden={!showPlayerPane ? "true" : undefined}
        style={!isSinglePaneMode && showPlayerPane ? { width: `${renderedPlayerWidth}px` } : undefined}
        className={showPlayerPane
          ? (isSinglePaneMode
            ? "flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-surface outline-none"
            : "flex min-h-0 shrink-0 flex-col overflow-hidden border-r border-line bg-surface outline-none")
          : "hidden"}
      >
        {renderPlayerPane(
          leftPanelId,
          isSinglePaneMode
            ? {
              compactSinglePane: true,
              activePane: singlePaneActiveTab,
              onSwitchPane: handleSwitchPane,
              rightPanelId,
              rightToolId,
            }
            : null,
          showPlayerPane,
        )}
      </div>
      {!isSinglePaneMode && showPlayerPane ? (
        <div
          role="separator"
          tabIndex={0}
          aria-orientation="vertical"
          aria-label="调整播放列宽度"
          aria-valuenow={renderedPlayerWidth}
          aria-valuemin={WORKSPACE_LAYOUT_LIMITS.playerMinWidth}
          aria-valuemax={maxPlayerWidth}
          title="拖拽调整播放列宽度（双击恢复居中）"
          onPointerDown={beginPlayerResize}
          onKeyDown={handlePlayerResizeKeyDown}
          onDoubleClick={onResetPlayerWidth}
          className="group relative z-30 flex w-0 shrink-0 cursor-col-resize touch-none select-none items-center justify-center outline-none"
        >
          <div className="absolute inset-y-0 -left-[7px] w-[14px] cursor-col-resize touch-none" />
          <div
            className={`pointer-events-none absolute inset-y-0 -left-[1px] w-[3px] transition-colors ${
              isResizing
                ? "bg-accent"
                : "bg-transparent group-hover:bg-accent/80 group-focus-visible:bg-accent"
            }`}
          />
          <div
            className={`pointer-events-none absolute left-1/2 top-1/2 z-10 h-10 w-[5px] -translate-x-1/2 -translate-y-1/2 rounded-full border shadow-sm transition-all ${
              isResizing
                ? "scale-y-110 border-accent bg-accent"
                : "border-line-strong/80 bg-surface group-hover:border-accent group-hover:bg-accent group-focus-visible:border-accent group-focus-visible:bg-accent"
            }`}
          />
        </div>
      ) : null}
      {isResizing ? (
        <div className="fixed inset-0 z-[70] cursor-col-resize select-none" aria-hidden="true" />
      ) : null}
      <div
        data-b1-pane="content"
        tabIndex={-1}
        inert={!showContentPane ? true : undefined}
        aria-hidden={!showContentPane ? "true" : undefined}
        className={showContentPane
          ? "flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-surface outline-none"
          : "hidden"}
      >
        {renderCustomContentPane
          ? renderCustomContentPane()
          : renderContentPane(
            rightPanelId,
            rightToolId,
            isSinglePaneMode
              ? {
                compactSinglePane: true,
                activePane: singlePaneActiveTab,
                onSwitchPane: handleSwitchPane,
              }
              : null,
          )}
      </div>
    </div>
  );
}
