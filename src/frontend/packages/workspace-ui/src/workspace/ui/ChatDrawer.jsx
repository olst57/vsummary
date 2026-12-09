import { useEffect } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { Sparkles, X } from "lucide-react";

import { WorkspaceChatPanel, WorkspaceChatSessionManager } from "./WorkspaceChatPanel";

export function ChatDrawer({ isOpen, onClose, width, onWidthChange, fullWidth = false, escapeDisabled = false, ...chatPanelProps }) {
  useEffect(() => {
    if (!isOpen) {
      return undefined;
    }
    function handleKey(event) {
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

  function beginResize(startEvent) {
    startEvent.preventDefault();
    startEvent.stopPropagation();
    const startX = startEvent.clientX;
    const startWidth = width;

    function handlePointerMove(event) {
      onWidthChange(startWidth + startX - event.clientX);
    }

    function handlePointerUp() {
      window.removeEventListener("pointermove", handlePointerMove);
      window.removeEventListener("pointerup", handlePointerUp);
      document.body.style.cursor = "";
      document.body.style.userSelect = "";
    }

    document.body.style.cursor = "col-resize";
    document.body.style.userSelect = "none";
    window.addEventListener("pointermove", handlePointerMove);
    window.addEventListener("pointerup", handlePointerUp, { once: true });
  }

  function handleResizeKeyDown(event) {
    if (event.key === "ArrowLeft") {
      event.preventDefault();
      onWidthChange(width + 32);
    } else if (event.key === "ArrowRight") {
      event.preventDefault();
      onWidthChange(width - 32);
    }
  }

  const contextLabel = chatPanelProps.selectedContextType === "series"
    ? chatPanelProps.activeSeries?.title
    : (chatPanelProps.selectedVideo?.title || chatPanelProps.activeSeries?.title || null);

  return (
    <AnimatePresence>
      {isOpen ? (
        <>
          <motion.div
            className="fixed inset-0 z-30 bg-black/20 backdrop-blur-[1px]"
            onClick={onClose}
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.18 }}
            aria-hidden="true"
          />
          <motion.aside
            className="fixed right-0 top-0 bottom-0 z-40 flex flex-col overflow-hidden border-l border-line bg-surface shadow-2xl md:right-3 md:top-3 md:bottom-3 md:rounded-3xl md:border"
            style={{ width: fullWidth ? "100%" : `min(${width}px, calc(100vw - 32px))` }}
            initial={{ x: "100%" }}
            animate={{ x: 0 }}
            exit={{ x: "100%" }}
            transition={{ type: "tween", duration: 0.22 }}
            role="dialog"
            aria-label="分析助手"
          >
            {!fullWidth ? (
              <div
                role="separator"
                tabIndex={0}
                aria-orientation="vertical"
                aria-label="调整分析助手宽度"
                onPointerDown={beginResize}
                onKeyDown={handleResizeKeyDown}
                className="group absolute -left-2 top-0 z-10 flex h-full w-4 cursor-col-resize touch-none items-center justify-center outline-none"
              >
                <div className="h-10 w-[5px] rounded-full border border-line-strong/80 bg-surface shadow-sm transition-all group-hover:border-accent group-hover:bg-accent group-focus-visible:border-accent group-focus-visible:bg-accent" />
              </div>
            ) : null}
            <header className="flex h-12 shrink-0 items-center justify-between gap-3 border-b border-line bg-surface px-4">
              <div className="flex min-w-0 items-center gap-2.5">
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
                {chatPanelProps.onSelectChatSession || chatPanelProps.onStartNewChat ? (
                  <WorkspaceChatSessionManager
                    chatSessions={chatPanelProps.chatSessions}
                    activeSessionId={chatPanelProps.activeSessionId}
                    onSelectChatSession={chatPanelProps.onSelectChatSession}
                    onStartNewChat={chatPanelProps.onStartNewChat}
                  />
                ) : null}
                <button
                  type="button"
                  onClick={onClose}
                  aria-label="关闭对话"
                  title="关闭对话"
                  className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-subtle transition-colors hover:bg-soft hover:text-strong focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40"
                >
                  <X size={16} aria-hidden="true" />
                </button>
              </div>
            </header>
            <div className="min-h-0 flex-1 overflow-hidden">
              <WorkspaceChatPanel {...chatPanelProps} />
            </div>
          </motion.aside>
        </>
      ) : null}
    </AnimatePresence>
  );
}
