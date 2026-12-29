import { useEffect, useMemo, useRef, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { Check, ChevronDown, LoaderCircle, MessagesSquare, Plus, Trash2 } from "lucide-react";

import { isImeComposing } from "../../shared/lib/isImeComposing";
import { useOutsidePointerUp } from "../../shared/lib/useOutsidePointerUp";

export function WorkspaceChatSessionManager({
  chatSessions = [],
  activeSessionId = null,
  chatMessages,
  chatPending = false,
  onSelectChatSession,
  onStartNewChat,
  onClearChat,
}) {
  const [open, setOpen] = useState(false);
  const [clearing, setClearing] = useState(false);
  const containerRef = useRef(null);
  const triggerRef = useRef(null);
  const clearingRef = useRef(false);
  const mountedRef = useRef(true);
  const outsideRefs = useMemo(() => [containerRef], []);
  const chatSessionOptions = useMemo(
    () => chatSessions.map((session) => ({ id: session.id, label: session.title || "新话题" })),
    [chatSessions],
  );
  const activeSessionLabel = useMemo(() => {
    const active = chatSessionOptions.find((session) => session.id === activeSessionId);
    return active?.label ?? chatSessionOptions[0]?.label ?? "对话";
  }, [chatSessionOptions, activeSessionId]);

  const hasKnownMessages = Array.isArray(chatMessages);
  const hasConversationContent = hasKnownMessages
    ? chatMessages.some((message) => message && message.id !== "assistant-welcome")
    : true;
  const isEmptySingleSession = hasKnownMessages
    && !chatPending
    && !hasConversationContent
    && chatSessionOptions.length <= 1;
  const clearDisabled = clearing || !activeSessionId || isEmptySingleSession;
  const showSessionSwitcher = Boolean(onSelectChatSession || chatSessionOptions.length > 0);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useOutsidePointerUp(open, outsideRefs, () => setOpen(false));

  useEffect(() => {
    if (!open) {
      return undefined;
    }
    function handleKeyDown(event) {
      if (isImeComposing(event)) {
        return;
      }
      if (event.key !== "Escape" || event.defaultPrevented) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
      triggerRef.current?.focus?.({ preventScroll: true });
    }
    function handleDismissPopovers() {
      setOpen(false);
    }
    document.addEventListener("keydown", handleKeyDown);
    window.addEventListener("vsummary:dismiss-popovers", handleDismissPopovers);
    return () => {
      document.removeEventListener("keydown", handleKeyDown);
      window.removeEventListener("vsummary:dismiss-popovers", handleDismissPopovers);
    };
  }, [open]);

  function handleStartNewChat() {
    setOpen(false);
    onStartNewChat?.();
  }

  function handleSelectSession(sessionId) {
    setOpen(false);
    onSelectChatSession?.(sessionId);
    triggerRef.current?.focus?.({ preventScroll: true });
  }

  async function handleClearChat() {
    if (!onClearChat || clearDisabled || clearingRef.current) {
      return;
    }
    setOpen(false);
    clearingRef.current = true;
    setClearing(true);
    try {
      await onClearChat();
    } finally {
      clearingRef.current = false;
      if (mountedRef.current) {
        setClearing(false);
      }
    }
  }

  const clearButtonTitle = clearing
    ? "正在清空对话…"
    : !activeSessionId
      ? "当前无可清空对话"
      : isEmptySingleSession
        ? "当前对话为空"
        : "清空当前对话";

  return (
    <div ref={containerRef} className="relative flex h-full items-center gap-0.5">
      {showSessionSwitcher ? (
        <button
          ref={triggerRef}
          type="button"
          onClick={() => setOpen((current) => !current)}
          aria-label={open ? "收起对话管理" : "展开对话管理"}
          aria-expanded={open}
          aria-haspopup="listbox"
          title={`切换话题：${activeSessionLabel}`}
          className={`inline-flex h-7 max-w-[136px] items-center gap-1 rounded-lg px-2 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40 ${
            open
              ? "bg-soft text-strong"
              : "text-subtle hover:bg-soft hover:text-strong"
          }`}
        >
          <MessagesSquare size={13} className="shrink-0 text-faint" aria-hidden="true" />
          <span className="min-w-0 truncate">{activeSessionLabel}</span>
          <ChevronDown
            size={12}
            aria-hidden="true"
            className={`shrink-0 text-faint transition-transform duration-150 ${open ? "rotate-180" : ""}`}
          />
        </button>
      ) : null}

      {onStartNewChat ? (
        <button
          type="button"
          onClick={handleStartNewChat}
          aria-label="新建对话"
          title="新建对话"
          className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-subtle transition-colors hover:bg-accent/10 hover:text-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40"
        >
          <Plus size={15} aria-hidden="true" />
        </button>
      ) : null}

      {onClearChat ? (
        <button
          type="button"
          onClick={handleClearChat}
          disabled={clearDisabled}
          aria-label="清空当前对话"
          title={clearButtonTitle}
          className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-subtle transition-colors hover:bg-danger-subtle hover:text-danger focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40 disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-transparent disabled:hover:text-subtle"
        >
          {clearing ? (
            <LoaderCircle size={13} className="animate-spin" aria-hidden="true" />
          ) : (
            <Trash2 size={14} aria-hidden="true" />
          )}
        </button>
      ) : null}

      <AnimatePresence initial={false}>
        {open ? (
          <motion.div
            initial={{ opacity: 0, y: -4, scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -4, scale: 0.98 }}
            transition={{ duration: 0.14, ease: "easeOut" }}
            className="workspace-elevated-panel absolute right-0 top-full z-50 mt-2 w-60 rounded-2xl border border-line bg-surface p-1.5 shadow-xl"
          >
            <div className="flex items-center justify-between px-2.5 py-1.5 text-[11px] font-semibold text-faint">
              <span>切换话题</span>
              {chatSessionOptions.length > 0 ? (
                <span className="rounded-full bg-soft px-1.5 py-0.5 text-[10px] font-medium text-subtle">
                  {chatSessionOptions.length}
                </span>
              ) : null}
            </div>

            {chatSessionOptions.length ? (
              <div
                role="listbox"
                aria-label="切换对话"
                className="max-h-60 space-y-0.5 overflow-y-auto py-0.5"
              >
                {chatSessionOptions.map((session) => {
                  const isActive = session.id === activeSessionId;
                  return (
                    <button
                      key={session.id}
                      type="button"
                      role="option"
                      aria-selected={isActive}
                      onClick={() => handleSelectSession(session.id)}
                      className={`flex w-full items-center gap-2 rounded-xl px-2.5 py-2 text-left text-xs transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40 ${
                        isActive
                          ? "bg-accent/10 font-semibold text-accent dark:bg-accent/15"
                          : "font-medium text-body hover:bg-soft/80"
                      }`}
                    >
                      <MessagesSquare
                        size={13}
                        aria-hidden="true"
                        className={`shrink-0 ${isActive ? "text-accent" : "text-faint"}`}
                      />
                      <span className="min-w-0 flex-1 truncate">{session.label}</span>
                      {isActive ? <Check size={13} className="shrink-0 text-accent" aria-hidden="true" /> : null}
                    </button>
                  );
                })}
              </div>
            ) : (
              <div className="px-2.5 py-3 text-center text-xs text-faint">暂无历史话题</div>
            )}

            {onStartNewChat ? (
              <div className="mt-1 border-t border-line pt-1">
                <button
                  type="button"
                  onClick={handleStartNewChat}
                  aria-label="新建话题"
                  title="新建话题"
                  className="flex w-full items-center gap-2 rounded-xl px-2.5 py-2 text-xs font-semibold text-subtle transition-colors hover:bg-accent/10 hover:text-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40 dark:hover:bg-accent/15"
                >
                  <Plus size={14} aria-hidden="true" />
                  新建话题
                </button>
              </div>
            ) : null}
          </motion.div>
        ) : null}
      </AnimatePresence>
    </div>
  );
}
