import { useEffect, useRef } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { Sparkles, X } from "lucide-react";

import { isImeComposing } from "../../shared/lib/isImeComposing";
import { clampChatDrawerWidth, WORKSPACE_LAYOUT_LIMITS } from "./workspaceLayout";
import { WorkspaceChatPanel, WorkspaceChatSessionManager } from "./WorkspaceChatPanel";

export function ChatDrawer({ isOpen, onClose, width, onWidthChange, fullWidth = false, escapeDisabled = false, ...chatPanelProps }) {
  const resizeCleanupRef = useRef(null);

  useEffect(() => {
    if (!isOpen) {
      return undefined;
    }
    function handleKey(event) {
      if (isImeComposing(event)) {
        return;
      }
      if (event.key !== "Escape" || event.defaultPrevented || escapeDisabled) {
        return;
      }
      // The drawer is a layer of its own: consume Escape so no lower handler
      // (and no host-level shortcut) closes something else at the same time.
      event.preventDefault();
      event.stopPropagation();
      onClose();
    }
    window.addEventListener("keydown", handleKey);
    return () => window.removeEventListener("keydown", handleKey);
  }, [isOpen, onClose, escapeDisabled]);

  useEffect(() => {
    if (!isOpen) {
      resizeCleanupRef.current?.();
      resizeCleanupRef.current = null;
    }
  }, [isOpen]);

  useEffect(() => () => {
    resizeCleanupRef.current?.();
    resizeCleanupRef.current = null;
  }, []);

  function beginResize(startEvent) {
    startEvent.preventDefault();
    startEvent.stopPropagation();
    // Starting a new drag must not leak the previous drag's listeners or body styles.
    resizeCleanupRef.current?.();
    resizeCleanupRef.current = null;
    const startX = startEvent.clientX;
    const startWidth = width;

    function handlePointerMove(event) {
      onWidthChange(startWidth + startX - event.clientX);
    }

    function cleanupResize() {
      window.removeEventListener("pointermove", handlePointerMove);
      window.removeEventListener("pointerup", handlePointerUp);
      window.removeEventListener("pointercancel", handlePointerUp);
      window.removeEventListener("blur", handlePointerUp);
      document.body.style.cursor = "";
      document.body.style.userSelect = "";
      if (resizeCleanupRef.current === cleanupResize) {
        resizeCleanupRef.current = null;
      }
    }

    function handlePointerUp() {
      cleanupResize();
    }

    resizeCleanupRef.current = cleanupResize;
    document.body.style.cursor = "col-resize";
    document.body.style.userSelect = "none";
    window.addEventListener("pointermove", handlePointerMove);
    window.addEventListener("pointerup", handlePointerUp);
    window.addEventListener("pointercancel", handlePointerUp);
    window.addEventListener("blur", handlePointerUp);
  }

  function handleResizeKeyDown(event) {
    if (isImeComposing(event)) {
      return;
    }
    if (event.key === "ArrowLeft") {
      event.preventDefault();
      onWidthChange(width + 32);
    } else if (event.key === "ArrowRight") {
      event.preventDefault();
      onWidthChange(width - 32);
    } else if (event.key === "Home") {
      event.preventDefault();
      onWidthChange(WORKSPACE_LAYOUT_LIMITS.chatDrawerMinWidth);
    } else if (event.key === "End") {
      event.preventDefault();
      const viewportWidth = typeof window !== "undefined"
        ? window.innerWidth
        : WORKSPACE_LAYOUT_LIMITS.chatDrawerMaxWidth;
      const maxWidth = Math.floor(clampChatDrawerWidth({
        proposedWidth: WORKSPACE_LAYOUT_LIMITS.chatDrawerMaxWidth,
        viewportWidth,
      }));
      onWidthChange(maxWidth);
    }
  }

  const viewportWidth = typeof window !== "undefined"
    ? window.innerWidth
    : WORKSPACE_LAYOUT_LIMITS.chatDrawerMaxWidth;
  const minDrawerWidth = WORKSPACE_LAYOUT_LIMITS.chatDrawerMinWidth;
  const maxDrawerWidth = Math.floor(clampChatDrawerWidth({
    proposedWidth: WORKSPACE_LAYOUT_LIMITS.chatDrawerMaxWidth,
    viewportWidth,
  }));
  const numericWidth = Number.isFinite(width) ? width : WORKSPACE_LAYOUT_LIMITS.chatDrawerDefaultWidth;
  const ariaDrawerWidth = Math.min(Math.max(numericWidth, minDrawerWidth), maxDrawerWidth);

  const contextLabel = chatPanelProps.selectedContextType === "series"
    ? chatPanelProps.activeSeries?.title
    : (chatPanelProps.selectedVideo?.title || chatPanelProps.activeSeries?.title || null);
  const hasSessionActions = Boolean(
    chatPanelProps.onSelectChatSession
    || chatPanelProps.onStartNewChat
    || chatPanelProps.onClearChat,
  );
  const drawerClassName = fullWidth
    ? "fixed inset-0 z-40 flex max-w-full flex-col bg-surface"
    : "fixed right-0 top-14 bottom-0 z-40 flex max-w-full flex-col border-l border-line-strong/80 bg-surface shadow-[-14px_0_34px_-10px_rgba(15,23,42,0.22)] ring-1 ring-line/60 dark:shadow-[-18px_0_44px_-10px_rgba(0,0,0,0.52)] md:right-3 md:top-[68px] md:bottom-3 md:max-w-[calc(100vw-24px)] md:rounded-3xl md:border md:border-line-strong/75 md:shadow-2xl";

  return (
    <AnimatePresence>
      {isOpen ? (
        <motion.aside
          key="chat-drawer"
          className={drawerClassName}
          style={{
            width: fullWidth ? "100%" : `min(${numericWidth}px, 100vw)`,
            maxWidth: fullWidth ? "100vw" : undefined,
          }}
          initial={{ x: "100%" }}
          animate={{ x: 0 }}
          exit={{ x: "100%" }}
          transition={{ type: "tween", duration: 0.22 }}
          role="dialog"
          aria-modal={fullWidth ? "true" : "false"}
          aria-label="分析助手"
        >
          {!fullWidth ? (
            <div
              role="separator"
              tabIndex={0}
              aria-orientation="vertical"
              aria-label="调整分析助手宽度"
              aria-valuenow={ariaDrawerWidth}
              aria-valuemin={minDrawerWidth}
              aria-valuemax={maxDrawerWidth}
              onPointerDown={beginResize}
              onKeyDown={handleResizeKeyDown}
              className="group absolute -left-2 top-0 z-20 flex h-full w-4 cursor-col-resize touch-none items-center justify-center outline-none"
            >
              <div className="h-10 w-[5px] rounded-full border border-line-strong/80 bg-surface shadow-sm transition-all group-hover:border-accent group-hover:bg-accent group-focus-visible:border-accent group-focus-visible:bg-accent" />
            </div>
          ) : null}
          <header className={`flex h-12 shrink-0 items-center justify-between gap-2 border-b border-line bg-surface px-3.5 ${fullWidth ? "" : "md:rounded-t-3xl"}`}>
            <div className="flex min-w-0 flex-1 items-center gap-2.5">
              <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-accent/20 bg-accent/10 text-accent">
                <Sparkles size={14} aria-hidden="true" />
              </span>
              <div className="min-w-0">
                <h2 className="text-sm font-bold leading-tight text-strong">AI 助手</h2>
                {contextLabel ? (
                  <p className="truncate text-[11px] leading-tight text-faint">{contextLabel}</p>
                ) : null}
              </div>
            </div>
            <div className="flex shrink-0 items-center gap-1">
              {hasSessionActions ? (
                <>
                  <WorkspaceChatSessionManager
                    chatSessions={chatPanelProps.chatSessions}
                    activeSessionId={chatPanelProps.activeSessionId}
                    chatMessages={chatPanelProps.chatMessages}
                    chatPending={chatPanelProps.chatPending}
                    onSelectChatSession={chatPanelProps.onSelectChatSession}
                    onStartNewChat={chatPanelProps.onStartNewChat}
                    onClearChat={chatPanelProps.onClearChat}
                  />
                  <span aria-hidden="true" className="mx-0.5 h-4 w-px bg-line/80" />
                </>
              ) : null}
              <button
                type="button"
                onClick={onClose}
                aria-label="关闭对话"
                title="关闭对话"
                className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-subtle transition-colors hover:bg-soft hover:text-strong focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40"
              >
                <X size={16} aria-hidden="true" />
              </button>
            </div>
          </header>
          <div className={`min-h-0 flex-1 overflow-hidden ${fullWidth ? "" : "md:rounded-b-3xl"}`}>
            <WorkspaceChatPanel {...chatPanelProps} />
          </div>
        </motion.aside>
      ) : null}
    </AnimatePresence>
  );
}
