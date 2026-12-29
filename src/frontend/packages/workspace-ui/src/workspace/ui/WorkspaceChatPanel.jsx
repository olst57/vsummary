import { lazy, memo, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { AlertCircle, ArrowDown, ArrowUp, BrainCircuit, CheckCircle2, ChevronRight, Clock3, FileText, LoaderCircle, MessagesSquare, PlayCircle, Sparkles, Square, Wrench, XCircle } from "lucide-react";
import { isImeComposing } from "../../shared/lib/isImeComposing";
import { formatRange } from "../../shared/lib/time";

import { CopyToClipboardButton } from "./shared/CopyToClipboardButton";
import { WorkspaceErrorBoundary } from "./shared/WorkspaceErrorBoundary";

export { WorkspaceChatSessionManager } from "./WorkspaceChatSessionManager";

const WorkspaceMarkdownMessage = lazy(() =>
  import("./shared/WorkspaceMarkdownMessageLazy").then((module) => ({
    default: module.WorkspaceMarkdownMessage,
  })),
);

const AUTO_SCROLL_BOTTOM_THRESHOLD_PX = 64;
const SMOOTH_SCROLL_SETTLE_MS = 650;

const VIDEO_SUGGESTED_PROMPTS = [
  { title: "总结核心结论", desc: "帮我总结这个视频的核心结论和关键要点", icon: Sparkles },
  { title: "梳理知识脉络", desc: "按逻辑顺序梳理这个视频的重点内容", icon: BrainCircuit },
  { title: "定位视频片段", desc: "帮我定位视频里最关键的那一段并跳到对应时间点", icon: Clock3 },
  { title: "打开笔记面板", desc: "帮我打开笔记面板，方便我整理这个视频的要点", icon: FileText },
];

const SERIES_SUGGESTED_PROMPTS = [
  { title: "提取系列主题", desc: "这个系列主要讲了哪些核心主题和知识模块？", icon: BrainCircuit },
  { title: "梳理学习顺序", desc: "结合系列里的视频，帮我规划一个循序渐进的学习顺序", icon: Sparkles },
  { title: "对比核心观点", desc: "系列中不同视频对核心概念有哪些补充或不同角度的讲解？", icon: FileText },
  { title: "定位相关视频", desc: "系列里哪几个视频重点讲了最核心的实操或案例？", icon: Clock3 },
];

const TOOL_NAME_LABELS = {
  list_series_videos: "查看系列视频",
  open_series_overview: "打开系列概览",
  open_series_home: "打开系列首页",
  get_video_summary: "读取视频概括",
  get_video_tools: "读取视频内容",
  get_video_transcript: "读取视频逐字稿",
  open_overview: "打开视频概括",
  open_mindmap: "打开思维导图",
  open_knowledge_cards: "打开知识卡片",
  open_notes: "打开笔记",
  open_video: "打开视频预览",
  video_seek: "定位视频片段",
  generate_overview: "生成视频概括",
  generate_mindmap: "生成思维导图",
};

const STAGE_NODE_LABELS = {
  route_scope: "选择处理方式",
  prepare_series_context: "准备系列内容",
  build_video_context: "读取视频内容",
  plan_and_execute_video_actions: "规划并执行操作",
  understand_query: "理解问题",
  retrieve_evidence: "检索相关内容",
  optional_web_search: "联网搜索",
  build_evidence_items: "整理参考内容",
  synthesize_answer: "整理回答",
  answer: "生成回答",
  finalize: "完成整理",
};

export function WorkspaceChatPanel({
  workspaceTitle,
  activeSeries,
  selectedVideo,
  selectedContextType,
  chatMessages = [],
  chatSessions = [],
  activeSessionId = null,
  chatPending = false,
  contextUsage = null,
  contextUsageLoading = false,
  ragModels = [],
  knowledgeMemorySnapshot = null,
  draft = "",
  onDraftChange,
  onSelectChatSession,
  onStartNewChat,
  onOpenSeekReference,
  onOpenCitationReference,
  onOpenSettings,
  onSubmitChat,
  onCancelChat,
  summaryLocked = false,
}) {
  const [fallbackDraft, setFallbackDraft] = useState("");
  const [showScrollToBottom, setShowScrollToBottom] = useState(false);
  const currentDraft = onDraftChange ? draft : fallbackDraft;
  const updateDraft = onDraftChange ?? setFallbackDraft;
  const chatHistoryRef = useRef(null);
  const composerRef = useRef(null);
  const threadRef = useRef(null);
  const bottomAlignedSessionRef = useRef(null);
  const visibleSessionRef = useRef(null);
  const autoScrollEnabledRef = useRef(true);
  const userScrolledUpIntentRef = useRef(false);
  const isSmoothScrollingToBottomRef = useRef(false);
  const smoothScrollTargetHeightRef = useRef(0);
  const smoothScrollTimerRef = useRef(null);
  const scrollFrameRef = useRef(null);
  const pendingScrollRequestRef = useRef(null);
  const lastScrollTopRef = useRef(null);
  const lastScrollHeightRef = useRef(null);
  const touchStartYRef = useRef(null);
  const suggestedPrompts = selectedContextType === "series" ? SERIES_SUGGESTED_PROMPTS : VIDEO_SUGGESTED_PROMPTS;
  const contextUsageSummary = useMemo(() => formatContextUsageSummary(contextUsage), [contextUsage]);
  const embeddingModel = ragModels.find((model) => model.key === "embedding") ?? null;
  const seriesRagLocked = selectedContextType === "series" && embeddingModel != null && !embeddingModel.downloaded;
  const seriesIndexingLocked =
    selectedContextType === "series" &&
    knowledgeMemorySnapshot?.status === "running";
  const interactionDisabled = chatPending || summaryLocked || seriesRagLocked || seriesIndexingLocked;
  // Only surfaced while the composer is blocked — each of these tells the user
  // what to fix. Null in the normal idle state so the row is not rendered.
  // One reason at a time, shown in the middle of the panel: no summaries beats a missing model,
  // because downloading the model would not make the chat usable yet.
  const lockState = summaryLocked
    ? {
        title: "需要先生成 AI 概括",
        description: selectedContextType === "series" ? "系列中暂无已生成 AI 概括的视频。" : "对话基于这个视频的 AI 概括。",
        placeholder: "生成 AI 概括后可提问",
      }
    : seriesRagLocked
      ? {
          title: "需要下载检索模型",
          description: "对整个系列提问需要检索模型。",
          placeholder: "下载检索模型后可提问",
          actionLabel: "去设置下载",
          onAction: onOpenSettings,
        }
      : null;
  const composerHint = !lockState && seriesIndexingLocked ? "知识库构建完成后可提问" : null;
  const lockedContentClass = seriesIndexingLocked && !lockState ? "pointer-events-none select-none opacity-60" : "";
  const conversationTurns = useMemo(
    () => chatMessages
      .filter((message) => message.role === "user" && message.kind == null && typeof message.content === "string" && message.content.trim())
      .map((message) => ({ id: message.id, prompt: message.content.trim() })),
    [chatMessages],
  );

  // Message rows are memoized, so callbacks handed to them must keep a stable
  // identity while streaming. Read the latest props through refs at call time.
  const onOpenSeekReferenceRef = useRef(onOpenSeekReference);
  const onOpenCitationReferenceRef = useRef(onOpenCitationReference);
  useEffect(() => {
    onOpenSeekReferenceRef.current = onOpenSeekReference;
  }, [onOpenSeekReference]);
  useEffect(() => {
    onOpenCitationReferenceRef.current = onOpenCitationReference;
  }, [onOpenCitationReference]);
  const handleOpenSeekReference = useCallback((reference) => {
    onOpenSeekReferenceRef.current?.(reference);
  }, []);
  const handleOpenCitationReference = useCallback((reference) => {
    onOpenCitationReferenceRef.current?.(reference);
  }, []);

  const cancelQueuedScrollFrame = useCallback(() => {
    if (scrollFrameRef.current != null && typeof window !== "undefined") {
      window.cancelAnimationFrame(scrollFrameRef.current);
      scrollFrameRef.current = null;
    }
    pendingScrollRequestRef.current = null;
  }, []);

  const cancelSmoothScrollTracking = useCallback(() => {
    isSmoothScrollingToBottomRef.current = false;
    if (smoothScrollTimerRef.current != null && typeof window !== "undefined") {
      window.clearTimeout(smoothScrollTimerRef.current);
      smoothScrollTimerRef.current = null;
    }
  }, []);

  const updateScrollToBottomVisibility = useCallback((visible) => {
    setShowScrollToBottom((current) => (current === visible ? current : visible));
  }, []);

  const scheduleAutoScrollToBottom = useCallback(({ force = false, markSessionAligned = null } = {}) => {
    const previous = pendingScrollRequestRef.current;
    pendingScrollRequestRef.current = {
      force: Boolean(previous?.force || force),
      markSessionAligned: markSessionAligned ?? previous?.markSessionAligned ?? null,
    };

    const runScrollAlignment = () => {
      scrollFrameRef.current = null;
      const request = pendingScrollRequestRef.current;
      pendingScrollRequestRef.current = null;
      const chatHistory = chatHistoryRef.current;
      if (!chatHistory || !request) {
        return;
      }

      if (request.markSessionAligned && request.markSessionAligned === visibleSessionRef.current) {
        cancelSmoothScrollTracking();
        chatHistory.scrollTop = chatHistory.scrollHeight;
        bottomAlignedSessionRef.current = request.markSessionAligned;
        autoScrollEnabledRef.current = true;
        userScrolledUpIntentRef.current = false;
        lastScrollHeightRef.current = chatHistory.scrollHeight;
        lastScrollTopRef.current = chatHistory.scrollTop;
        updateScrollToBottomVisibility(false);
        return;
      }

      if (isSmoothScrollingToBottomRef.current) {
        lastScrollHeightRef.current = chatHistory.scrollHeight;
        return;
      }

      const prevHeight = lastScrollHeightRef.current;
      const wasAwayFromBottom =
        prevHeight != null
        && chatHistory.clientHeight > 0
        && prevHeight - chatHistory.scrollTop - chatHistory.clientHeight > AUTO_SCROLL_BOTTOM_THRESHOLD_PX;

      if (!request.force && (!autoScrollEnabledRef.current || wasAwayFromBottom)) {
        autoScrollEnabledRef.current = false;
        lastScrollHeightRef.current = chatHistory.scrollHeight;
        if (getDistanceFromBottom(chatHistory) > AUTO_SCROLL_BOTTOM_THRESHOLD_PX) {
          updateScrollToBottomVisibility(true);
        }
        return;
      }

      chatHistory.scrollTop = chatHistory.scrollHeight;
      lastScrollHeightRef.current = chatHistory.scrollHeight;
      lastScrollTopRef.current = chatHistory.scrollTop;
      updateScrollToBottomVisibility(false);
    };

    if (scrollFrameRef.current != null) {
      return;
    }
    if (typeof window !== "undefined" && typeof window.requestAnimationFrame === "function") {
      scrollFrameRef.current = window.requestAnimationFrame(runScrollAlignment);
    } else {
      runScrollAlignment();
    }
  }, [cancelSmoothScrollTracking, updateScrollToBottomVisibility]);

  useEffect(() => () => {
    cancelQueuedScrollFrame();
    cancelSmoothScrollTracking();
  }, [cancelQueuedScrollFrame, cancelSmoothScrollTracking]);

  useEffect(() => {
    if (!activeSessionId) {
      return undefined;
    }
    if (visibleSessionRef.current !== activeSessionId) {
      visibleSessionRef.current = activeSessionId;
      bottomAlignedSessionRef.current = null;
      autoScrollEnabledRef.current = true;
      userScrolledUpIntentRef.current = false;
      lastScrollTopRef.current = null;
      lastScrollHeightRef.current = null;
      cancelQueuedScrollFrame();
      cancelSmoothScrollTracking();
      updateScrollToBottomVisibility(false);
    }
    if (chatMessages.length === 0 || bottomAlignedSessionRef.current === activeSessionId) {
      return undefined;
    }

    scheduleAutoScrollToBottom({ force: true, markSessionAligned: activeSessionId });
    return undefined;
  }, [
    activeSessionId,
    chatMessages.length,
    cancelQueuedScrollFrame,
    cancelSmoothScrollTracking,
    scheduleAutoScrollToBottom,
    updateScrollToBottomVisibility,
  ]);

  useEffect(() => {
    if (lockState) {
      return;
    }
    const chatHistory = chatHistoryRef.current;
    if (!chatHistory) {
      return;
    }
    if (chatMessages.length === 0 && !chatPending) {
      lastScrollHeightRef.current = chatHistory.scrollHeight;
      lastScrollTopRef.current = chatHistory.scrollTop;
      updateScrollToBottomVisibility(false);
      return;
    }
    if (activeSessionId && bottomAlignedSessionRef.current !== activeSessionId) {
      return;
    }
    scheduleAutoScrollToBottom();
  }, [
    activeSessionId,
    chatMessages,
    chatPending,
    lockState,
    scheduleAutoScrollToBottom,
    updateScrollToBottomVisibility,
  ]);

  useEffect(() => {
    if (lockState || typeof ResizeObserver === "undefined") {
      return undefined;
    }
    const thread = threadRef.current;
    if (!thread) {
      return undefined;
    }
    const observer = new ResizeObserver(() => {
      const chatHistory = chatHistoryRef.current;
      if (!chatHistory) {
        return;
      }
      const nextHeight = chatHistory.scrollHeight;
      const prevHeight = lastScrollHeightRef.current;
      if (prevHeight != null && nextHeight <= prevHeight) {
        lastScrollHeightRef.current = nextHeight;
        return;
      }
      if (autoScrollEnabledRef.current && !isSmoothScrollingToBottomRef.current) {
        scheduleAutoScrollToBottom();
      } else {
        lastScrollHeightRef.current = nextHeight;
      }
    });
    observer.observe(thread);
    return () => observer.disconnect();
  }, [lockState, scheduleAutoScrollToBottom]);

  const handleChatHistoryScroll = useCallback(() => {
    const chatHistory = chatHistoryRef.current;
    if (!chatHistory) {
      return;
    }
    const distance = getDistanceFromBottom(chatHistory);
    const nearBottom = distance <= AUTO_SCROLL_BOTTOM_THRESHOLD_PX;
    const prevScrollTop = lastScrollTopRef.current;
    const scrolledUp = prevScrollTop != null && chatHistory.scrollTop < prevScrollTop - 1;
    const scrolledDown = prevScrollTop != null && chatHistory.scrollTop > prevScrollTop + 1;
    lastScrollTopRef.current = chatHistory.scrollTop;
    lastScrollHeightRef.current = chatHistory.scrollHeight;

    if (isSmoothScrollingToBottomRef.current) {
      if (nearBottom) {
        cancelSmoothScrollTracking();
        autoScrollEnabledRef.current = true;
        userScrolledUpIntentRef.current = false;
        updateScrollToBottomVisibility(false);
        return;
      }
      if (scrolledUp) {
        cancelSmoothScrollTracking();
        autoScrollEnabledRef.current = false;
        userScrolledUpIntentRef.current = true;
        updateScrollToBottomVisibility(true);
      }
      return;
    }

    if (!nearBottom) {
      autoScrollEnabledRef.current = false;
      updateScrollToBottomVisibility(true);
      return;
    }

    if (scrolledUp && userScrolledUpIntentRef.current) {
      autoScrollEnabledRef.current = false;
      return;
    }

    if (scrolledDown || distance <= 4 || !userScrolledUpIntentRef.current) {
      userScrolledUpIntentRef.current = false;
      autoScrollEnabledRef.current = true;
      updateScrollToBottomVisibility(false);
    }
  }, [cancelSmoothScrollTracking, updateScrollToBottomVisibility]);

  const handleChatHistoryWheel = useCallback((event) => {
    const chatHistory = chatHistoryRef.current;
    if (!chatHistory) {
      return;
    }
    const scrollable = chatHistory.scrollHeight - chatHistory.clientHeight > 1;
    if (event.deltaY < 0 && scrollable) {
      cancelQueuedScrollFrame();
      cancelSmoothScrollTracking();
      autoScrollEnabledRef.current = false;
      userScrolledUpIntentRef.current = true;
      if (getDistanceFromBottom(chatHistory) > AUTO_SCROLL_BOTTOM_THRESHOLD_PX) {
        updateScrollToBottomVisibility(true);
      }
    } else if (event.deltaY > 0) {
      userScrolledUpIntentRef.current = false;
      if (getDistanceFromBottom(chatHistory) <= AUTO_SCROLL_BOTTOM_THRESHOLD_PX) {
        autoScrollEnabledRef.current = true;
        updateScrollToBottomVisibility(false);
      }
    }
  }, [cancelQueuedScrollFrame, cancelSmoothScrollTracking, updateScrollToBottomVisibility]);

  const handleChatHistoryTouchStart = useCallback((event) => {
    touchStartYRef.current = event.touches?.[0]?.clientY ?? null;
  }, []);

  const handleChatHistoryTouchMove = useCallback((event) => {
    const chatHistory = chatHistoryRef.current;
    const currentY = event.touches?.[0]?.clientY;
    if (!chatHistory || touchStartYRef.current == null || typeof currentY !== "number") {
      return;
    }
    const deltaY = currentY - touchStartYRef.current;
    touchStartYRef.current = currentY;
    const scrollable = chatHistory.scrollHeight - chatHistory.clientHeight > 1;
    if (deltaY > 2 && scrollable) {
      cancelQueuedScrollFrame();
      cancelSmoothScrollTracking();
      autoScrollEnabledRef.current = false;
      userScrolledUpIntentRef.current = true;
      if (getDistanceFromBottom(chatHistory) > AUTO_SCROLL_BOTTOM_THRESHOLD_PX) {
        updateScrollToBottomVisibility(true);
      }
    } else if (deltaY < -2) {
      userScrolledUpIntentRef.current = false;
    }
  }, [cancelQueuedScrollFrame, cancelSmoothScrollTracking, updateScrollToBottomVisibility]);

  const handleChatHistoryTouchEnd = useCallback(() => {
    touchStartYRef.current = null;
  }, []);

  const handleScrollToBottom = useCallback(() => {
    const chatHistory = chatHistoryRef.current;
    cancelQueuedScrollFrame();
    cancelSmoothScrollTracking();
    autoScrollEnabledRef.current = true;
    userScrolledUpIntentRef.current = false;
    updateScrollToBottomVisibility(false);
    if (!chatHistory) {
      return;
    }
    if (typeof chatHistory.scrollTo === "function") {
      isSmoothScrollingToBottomRef.current = true;
      smoothScrollTargetHeightRef.current = chatHistory.scrollHeight;
      if (typeof window !== "undefined") {
        smoothScrollTimerRef.current = window.setTimeout(() => {
          smoothScrollTimerRef.current = null;
          isSmoothScrollingToBottomRef.current = false;
          const currentEl = chatHistoryRef.current;
          if (!currentEl) {
            return;
          }
          if (autoScrollEnabledRef.current && currentEl.scrollHeight > smoothScrollTargetHeightRef.current) {
            currentEl.scrollTop = currentEl.scrollHeight;
          }
          lastScrollTopRef.current = currentEl.scrollTop;
          lastScrollHeightRef.current = currentEl.scrollHeight;
        }, SMOOTH_SCROLL_SETTLE_MS);
      }
      chatHistory.scrollTo({ top: chatHistory.scrollHeight, behavior: "smooth" });
    } else {
      chatHistory.scrollTop = chatHistory.scrollHeight;
      lastScrollTopRef.current = chatHistory.scrollTop;
      lastScrollHeightRef.current = chatHistory.scrollHeight;
    }
  }, [cancelQueuedScrollFrame, cancelSmoothScrollTracking, updateScrollToBottomVisibility]);

  // Grow the composer with its content instead of reserving a fixed block.
  // A tall fixed height wasted ~48px of chat space whenever the box was empty,
  // which is the common case. Height is reset to "auto" first so the box can
  // also shrink back down when the draft is shortened or cleared.
  useEffect(() => {
    const composer = composerRef.current;
    if (!composer) {
      return;
    }
    composer.style.height = "auto";
    const nextHeight = composer.scrollHeight;
    composer.style.height = `${nextHeight}px`;
    // Only allow a scrollbar once the box is pinned at its max height, so an
    // empty or single-line draft never shows a scrollbar track.
    const maxHeight = parseFloat(window.getComputedStyle(composer).maxHeight);
    const capped = Number.isFinite(maxHeight) && nextHeight > maxHeight;
    composer.style.overflowY = capped ? "auto" : "hidden";
  }, [currentDraft]);

  function handleSubmit() {
    const trimmed = currentDraft.trim();
    if (!trimmed || interactionDisabled) {
      return;
    }
    onSubmitChat(trimmed);
    updateDraft("");
  }

  const jumpToConversationTurn = useCallback((messageId) => {
    cancelQueuedScrollFrame();
    cancelSmoothScrollTracking();
    autoScrollEnabledRef.current = false;
    userScrolledUpIntentRef.current = true;
    const target = document.getElementById(`chat-message-${messageId}`);
    target?.scrollIntoView?.({ behavior: "smooth", block: "start" });
  }, [cancelQueuedScrollFrame, cancelSmoothScrollTracking]);

  const renderMessageContent = useCallback((message, isAssistant) => {
    if (message.kind === "thought-trace") {
      return <WorkspaceThoughtTraceMessage message={message} />;
    }

    if (message.kind === "tool-trace") {
      return <WorkspaceToolTraceMessage message={message} />;
    }

    if (message.kind === "seek-reference") {
      return <WorkspaceSeekReferenceMessage message={message} onOpenSeekReference={handleOpenSeekReference} />;
    }

    if (!isAssistant) {
      return message.content;
    }

    return (
      <WorkspaceErrorBoundary
        resetKeys={[message.id, message.streamingStatus ?? null]}
        fallback={<AssistantMessageFallback content={message.content} />}
      >
        <Suspense fallback={<AssistantMessageFallback content={message.content} />}>
          <WorkspaceMarkdownMessage
            content={message.content}
            isStreaming={message.streamingStatus === "running"}
            citations={message.citations}
            onOpenCitationReference={handleOpenCitationReference}
          />
        </Suspense>
      </WorkspaceErrorBoundary>
    );
  }, [handleOpenSeekReference, handleOpenCitationReference]);

  return (
    <div className="@container flex h-full w-full flex-col bg-muted/45">

      {seriesIndexingLocked ? (
        <div className="border-b border-info-border/80 bg-info-subtle/90 px-6 py-3 text-sm text-info">
          <div className="flex items-center gap-2 font-semibold">
            <LoaderCircle size={15} className="animate-spin" />
            知识库正在构建
          </div>
          <p className="mt-1 text-xs leading-5 text-info">
            正在扫描视频并建立关联索引，系列问答将在构建完成后恢复。
          </p>
        </div>
      ) : null}



      {/* Chat History Area.
          The thread sits in a centered column whose width matches the composer
          (`max-w-4xl`), so the two zones line up. Earlier the scroll container
          used an asymmetric `pl-14 md:pl-16` to clear the jump rail parked at
          `left-2`; that produced a 56px left gutter against a 32px right one and
          the whole thread read as shifted off-centre. The rail is now anchored to
          this container instead, and vertical space was freed at the top (the
          header lost a line) to offset the gutter it needs. */}
      {lockState ? (
        <div className="flex min-h-0 flex-1 flex-col items-center justify-center px-6 text-center" role="status">
          <div className="mb-4 flex h-12 w-12 items-center justify-center rounded-2xl border border-line-soft bg-soft text-faint">
            <MessagesSquare size={22} />
          </div>
          <h2 className="text-base font-semibold text-strong">{lockState.title}</h2>
          <p className="mt-1.5 max-w-sm text-sm leading-relaxed text-subtle">{lockState.description}</p>
          {lockState.actionLabel && lockState.onAction ? (
            <button
              type="button"
              onClick={lockState.onAction}
              className="mt-5 inline-flex items-center rounded-xl border border-line bg-surface px-4 py-2 text-sm font-semibold text-body transition-colors hover:border-accent/40 hover:text-accent"
            >
              {lockState.actionLabel}
            </button>
          ) : null}
        </div>
      ) : (
      <div className={`relative z-0 min-h-0 flex-1 transition ${lockedContentClass}`}>
        <div
          ref={chatHistoryRef}
          onScroll={handleChatHistoryScroll}
          onWheel={handleChatHistoryWheel}
          onTouchStart={handleChatHistoryTouchStart}
          onTouchMove={handleChatHistoryTouchMove}
          onTouchEnd={handleChatHistoryTouchEnd}
          onTouchCancel={handleChatHistoryTouchEnd}
          className="h-full overflow-auto px-4 py-4"
        >
          <div ref={threadRef} className="mx-auto flex w-full max-w-4xl flex-col gap-3.5">
            {chatMessages.length === 0 ? (
              <div className="mt-6 flex flex-1 flex-col items-center justify-center px-2 py-8">
            <div className="mb-4 flex h-12 w-12 items-center justify-center rounded-2xl border border-accent/20 bg-accent/10 shadow-sm">
              <Sparkles size={22} className="text-accent" />
            </div>
            <h2 className="mb-1.5 text-base font-bold text-strong">想问点什么？</h2>
            <p className="mb-6 max-w-sm text-center text-xs leading-relaxed text-subtle">直接输入问题，或者点下面的快捷提问。</p>

            <div className="grid w-full max-w-2xl grid-cols-1 gap-2.5 @sm:grid-cols-2">
              {suggestedPrompts.map((prompt) => {
                const Icon = prompt.icon;
                return (
                  <button
                    key={prompt.title}
                    type="button"
                    onClick={() => updateDraft(prompt.desc)}
                    disabled={summaryLocked || seriesRagLocked || seriesIndexingLocked}
                    className="group flex flex-col items-start gap-1.5 rounded-2xl border border-line bg-surface p-3.5 text-left shadow-sm transition-all hover:border-accent/40 hover:bg-accent/5 disabled:cursor-not-allowed disabled:opacity-50 dark:hover:border-accent/30 dark:hover:bg-accent/10"
                  >
                    <div className="flex items-center gap-2 text-xs font-bold text-strong transition-colors group-hover:text-accent">
                      <Icon size={14} />
                      {prompt.title}
                    </div>
                    <div className="text-xs leading-relaxed text-subtle">
                      {prompt.desc}
                    </div>
                  </button>
                );
              })}
            </div>
          </div>
        ) : null}

            {chatMessages.map((message) => (
              <ConversationMessage
                key={message.id}
                message={message}
                renderMessageContent={renderMessageContent}
              />
            ))}

            {shouldShowPendingThinkingIndicator(chatMessages, chatPending) ? (
              <div className="flex max-w-2xl items-start gap-2.5">
                <div className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-xl bg-accent shadow-sm">
                  <LoaderCircle size={14} className="animate-spin text-on-accent" />
                </div>
                <div className="rounded-2xl rounded-tl-md border border-line bg-surface px-3.5 py-2.5 text-sm text-subtle shadow-sm">
                  正在思考…
                </div>
              </div>
            ) : null}
          </div>
        </div>
        <AnimatePresence>
          {showScrollToBottom ? (
            <motion.div
              initial={{ opacity: 0, y: 8 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: 8 }}
              transition={{ duration: 0.16, ease: "easeOut" }}
              className="pointer-events-none absolute inset-x-0 bottom-3 z-20 flex justify-center px-4"
            >
              <button
                type="button"
                onClick={handleScrollToBottom}
                aria-label="回到底部"
                className="pointer-events-auto inline-flex items-center gap-1.5 rounded-full border border-line bg-surface/95 px-3 py-1.5 text-xs font-medium text-strong shadow-md backdrop-blur transition-colors hover:border-accent/40 hover:text-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40"
              >
                <ArrowDown size={13} aria-hidden="true" />
                回到底部
              </button>
            </motion.div>
          ) : null}
        </AnimatePresence>
        <ConversationJumpRail turns={conversationTurns} onJump={jumpToConversationTurn} anchorRef={threadRef} />
      </div>
      )}

      {/* Unified Footer Composer aligned with the drawer's px-4 horizontal rail. */}
      <div
        className={`shrink-0 border-t border-line bg-surface px-4 pb-2.5 pt-3 transition-all ${lockedContentClass}`}
      >
        <div className="group relative mx-auto flex max-w-4xl items-end gap-2 overflow-hidden rounded-2xl border border-line bg-muted/60 px-3 py-1.5 shadow-sm transition-all focus-within:border-accent/55 focus-within:bg-surface focus-within:ring-2 focus-within:ring-accent/15">
          <textarea
            ref={composerRef}
            placeholder={lockState?.placeholder ?? (seriesIndexingLocked ? "知识库构建完成后可提问" : "向 AI 助手提问或下达指令...")}
            /* `overflow-y-auto` draws a permanent scrollbar track in some
               browsers even at one line, so the box scrolls only once it is
               actually capped by `max-h-32`. */
            className="block max-h-32 min-h-[32px] flex-1 resize-none overflow-y-hidden bg-transparent px-1 py-1.5 text-sm leading-5 text-body outline-none placeholder:text-ghost"
            rows={1}
            value={currentDraft}
            onChange={(event) => updateDraft(event.target.value)}
            onKeyDown={(event) => {
              if (isImeComposing(event)) return;
              if (event.key === "Enter" && !event.shiftKey) {
                event.preventDefault();
                handleSubmit();
              }
            }}
            disabled={interactionDisabled}
          />
          <button
            type="button"
            onClick={chatPending ? onCancelChat : handleSubmit}
            disabled={chatPending ? false : interactionDisabled || !currentDraft.trim()}
            aria-label={chatPending ? "中断对话" : "发送消息"}
            title={chatPending ? "中断对话" : "发送消息"}
            className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-full transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40 ${
              chatPending || (!interactionDisabled && currentDraft.trim())
                ? "bg-accent text-on-accent shadow-sm hover:bg-accent/90"
                : "cursor-not-allowed bg-soft text-faint"
            }`}
          >
            {chatPending ? <Square size={12} fill="currentColor" /> : <ArrowUp size={16} strokeWidth={2.4} />}
          </button>
        </div>
        {contextUsageSummary ? (
          <div className="mx-auto mt-1.5 flex max-w-4xl items-center justify-between gap-2 px-1">
            {composerHint ? (
              <div className="flex min-w-0 items-center gap-1.5 opacity-75">
                <Sparkles size={11} className="shrink-0 text-faint" />
                <p className="truncate text-[11px] font-medium text-faint">{composerHint}</p>
              </div>
            ) : (
              <p className="min-w-0 truncate text-[11px] text-faint">回答由 AI 生成，可能有误</p>
            )}
            <span
              data-context-usage-level={contextUsageSummary.level}
              title={contextUsageSummary.title}
              aria-label={contextUsageSummary.title}
              className={`shrink-0 whitespace-nowrap text-[11px] tabular-nums transition-opacity ${
                contextUsageLoading ? "opacity-65" : ""
              } ${contextUsageSummary.toneClass}`}
            >
              {contextUsageSummary.label}
            </span>
          </div>
        ) : composerHint ? (
          <div className="mt-2 flex items-center justify-center gap-1.5 opacity-75">
            <Sparkles size={11} className="text-faint" />
            <p className="text-[11px] font-medium text-faint">{composerHint}</p>
          </div>
        ) : (
          <p className="mt-1.5 text-center text-[11px] text-faint">回答由 AI 生成，可能有误</p>
        )}
      </div>
    </div>
  );
}

function shouldShowPendingThinkingIndicator(chatMessages, chatPending) {
  if (!chatPending) {
    return false;
  }
  let latestUserIndex = -1;
  for (let index = chatMessages.length - 1; index >= 0; index -= 1) {
    if (chatMessages[index]?.role === "user") {
      latestUserIndex = index;
      break;
    }
  }
  if (latestUserIndex === -1) {
    return chatMessages.length === 0 || chatMessages.every((message) => message.id === "assistant-welcome");
  }
  const trailingMessages = chatMessages.slice(latestUserIndex + 1);
  return !trailingMessages.some(
    (message) => message?.role === "assistant" || message?.kind != null,
  );
}

function AssistantMessageFallback({ content }) {
  return <div className="whitespace-pre-wrap break-words">{content}</div>;
}

// Hoisted out of `WorkspaceChatPanel`: the composer resizes on every keystroke,
// and rendering the list inline recreated this element 60 times a second. As a
// module-level function it stays reference-equal between renders, so the thread
// is cheap to re-render while typing. Wrapped in memo so streaming one message
// does not re-render every earlier message in the thread.
const ConversationMessage = memo(function ConversationMessage({ message, renderMessageContent }) {
  const isAssistant = message.role === "assistant";
  const isTraceMessage =
    message.kind === "thought-trace"
    || message.kind === "tool-trace"
    || message.kind === "seek-reference";
  const canCopy = message.kind == null && typeof message.content === "string" && message.content.trim();

  if (isTraceMessage) {
    return (
      <div
        id={`chat-message-${message.id}`}
        className="w-full max-w-2xl pl-[38px]"
      >
        {renderMessageContent(message, isAssistant)}
      </div>
    );
  }

  return (
    <div
      id={`chat-message-${message.id}`}
      className={`flex max-w-2xl items-start gap-2.5 ${isAssistant ? "" : "self-end justify-end"}`}
    >
      {isAssistant ? (
        <div className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-xl bg-accent shadow-sm">
          <Sparkles size={14} className="text-on-accent" aria-hidden="true" />
        </div>
      ) : null}
      <div className={`min-w-0 flex flex-col gap-1.5 ${isAssistant ? "" : "items-end"}`}>
        <div
          className={
            isAssistant
              ? "markdown-body rounded-2xl rounded-tl-md border border-line bg-surface px-3.5 py-2.5 text-sm leading-relaxed text-body shadow-sm"
              : "rounded-2xl rounded-tr-md border border-accent/80 bg-accent px-3.5 py-2.5 text-sm leading-relaxed text-on-accent shadow-sm"
          }
        >
          {renderMessageContent(message, isAssistant)}
        </div>
        {/* 窄面板下这一行会被压到宽度不足，`复制` 按钮里的两个字被折成竖排
            （复 / 制 各占一行），而 meta 文本也折成两行。两者都禁止换行：
            文本允许截断，按钮整体不参与收缩。 */}
        <div className={`flex items-center gap-2 text-[11px] text-faint ${isAssistant ? "ml-0.5" : ""}`}>
          <span className="min-w-0 truncate">{message.meta}</span>
          {canCopy ? (
            <CopyToClipboardButton
              text={message.content}
              iconSize={11}
              className="shrink-0 whitespace-nowrap gap-1 rounded-md bg-transparent px-1.5 py-0.5 font-medium text-faint hover:bg-soft hover:text-strong dark:bg-transparent"
            />
          ) : null}
        </div>
      </div>
    </div>
  );
});

function ConversationJumpRail({ turns, onJump, anchorRef }) {
  const [activeTurnId, setActiveTurnId] = useState(null);
  // Keep the rail just outside the centred thread column instead of pinned to
  // the panel edge. At wide widths the thread is centred, so a `left-2` rail
  // drifted far away from the messages it indexes; at narrow widths the thread
  // fills the panel and the rail clamps back to the gutter.
  const [railLeft, setRailLeft] = useState(8);
  const activeIndex = turns.findIndex((turn) => turn.id === activeTurnId);
  const activeTurn = activeIndex >= 0 ? turns[activeIndex] : null;

  useEffect(() => {
    const anchor = anchorRef?.current;
    if (!anchor || typeof window === "undefined") {
      return undefined;
    }
    function syncRailPosition() {
      const parent = anchor.offsetParent ?? anchor.parentElement;
      if (!parent) {
        return;
      }
      const anchorRect = anchor.getBoundingClientRect();
      const parentRect = parent.getBoundingClientRect();
      setRailLeft(Math.max(8, Math.round(anchorRect.left - parentRect.left) - 36));
    }
    syncRailPosition();
    const observer = new ResizeObserver(syncRailPosition);
    observer.observe(anchor);
    observer.observe(anchor.parentElement ?? anchor);
    return () => observer.disconnect();
  }, [anchorRef, turns.length]);

  if (!turns.length) {
    return null;
  }

  function getNearestTurn(event) {
    const rect = event.currentTarget.getBoundingClientRect();
    const relativePosition = rect.height > 0 ? (event.clientY - rect.top) / rect.height : 0;
    const index = Math.max(0, Math.min(turns.length - 1, Math.round(relativePosition * (turns.length - 1))));
    return turns[index];
  }

  function activateNearestTurn(event, shouldJump = false) {
    const turn = getNearestTurn(event);
    setActiveTurnId(turn.id);
    if (shouldJump) {
      onJump(turn.id);
    }
  }

  return (
    <nav
      aria-label="对话快速跳转"
      onPointerMove={(event) => activateNearestTurn(event)}
      onClick={(event) => activateNearestTurn(event, true)}
      onMouseLeave={() => setActiveTurnId(null)}
      className="absolute top-1/2 z-20 -translate-y-1/2"
      style={{ left: `${railLeft}px` }}
    >
      <div className="relative flex flex-col items-start gap-1.5 py-2">
        {turns.map((turn, index) => {
          const distance = activeIndex < 0 ? null : Math.abs(index - activeIndex);
          const width = distance == null ? 10 : Math.max(10, 34 - distance * 7);
          const selected = index === activeIndex;
          return (
            <button
              key={turn.id}
              type="button"
              aria-label={`跳转到：${turn.prompt}`}
              aria-current={selected ? "true" : undefined}
              onMouseEnter={() => setActiveTurnId(turn.id)}
              onFocus={() => setActiveTurnId(turn.id)}
              onBlur={() => setActiveTurnId(null)}
              onClick={(event) => {
                event.stopPropagation();
                setActiveTurnId(turn.id);
                onJump(turn.id);
              }}
              className={`h-1 rounded-full transition-[width,background-color] duration-200 focus:outline-none focus-visible:ring-2 focus-visible:ring-accent/70 ${
                selected
                  ? "bg-surface shadow-[0_0_0_1px_rgba(0,0,0,0.16)]"
                  : "bg-softer/80 hover:bg-softer"
              }`}
              style={{ width: `${width}px` }}
            />
          );
        })}
      </div>
      {activeTurn ? (
        <div className="pointer-events-none absolute left-full top-1/2 ml-3 w-52 -translate-y-1/2 rounded-md border border-line/90 bg-surface/95 px-3 py-2 text-xs font-medium leading-5 text-body shadow-lg backdrop-blur">
          {truncateConversationPrompt(activeTurn.prompt)}
        </div>
      ) : null}
    </nav>
  );
}

function truncateConversationPrompt(prompt) {
  const maximumLength = 42;
  return prompt.length > maximumLength ? `${prompt.slice(0, maximumLength).trimEnd()}...` : prompt;
}

function WorkspaceToolTraceMessage({ message }) {
  const steps = Array.isArray(message.toolTrace?.steps) ? message.toolTrace.steps : [];
  const durationLabel = formatDurationLabel(message.toolTrace?.durationMs);
  const status = message.toolTrace?.status ?? "completed";
  const isRunning = status === "running";
  const isFailed = status === "failed";
  const isCancelled = status === "cancelled";
  const summaryTitle = buildToolTraceSummaryTitle(steps, status);

  return (
    <details
      className={`group rounded-xl border text-xs transition-colors ${
        isFailed
          ? "border-danger/30 bg-danger-subtle/35"
          : "border-line/70 bg-surface/70 hover:border-line"
      }`}
    >
      <summary className="flex cursor-pointer list-none items-center gap-2 px-3 py-1.5 select-none [&::-webkit-details-marker]:hidden">
        {isRunning ? (
          <LoaderCircle size={13} className="shrink-0 animate-spin text-warning" aria-hidden="true" />
        ) : isFailed ? (
          <AlertCircle size={13} className="shrink-0 text-danger" aria-hidden="true" />
        ) : isCancelled ? (
          <XCircle size={13} className="shrink-0 text-faint" aria-hidden="true" />
        ) : (
          <Wrench size={12} className="shrink-0 text-faint" aria-hidden="true" />
        )}
        <span className={`min-w-0 flex-1 truncate font-medium ${isFailed ? "text-danger" : "text-subtle"}`}>
          {summaryTitle}
        </span>
        {isRunning ? (
          <span className="shrink-0 rounded-full bg-warning-subtle px-1.5 py-0.5 text-[10px] font-medium text-warning">
            执行中
          </span>
        ) : isFailed ? (
          <span className="shrink-0 rounded-full bg-danger-subtle px-1.5 py-0.5 text-[10px] font-medium text-danger">
            失败
          </span>
        ) : isCancelled ? (
          <span className="shrink-0 rounded-full bg-soft px-1.5 py-0.5 text-[10px] font-medium text-subtle">
            已中断
          </span>
        ) : null}
        {durationLabel ? (
          <span className="shrink-0 text-[11px] tabular-nums text-faint">{durationLabel}</span>
        ) : null}
        <ChevronRight size={13} className="shrink-0 text-faint transition-transform group-open:rotate-90" aria-hidden="true" />
      </summary>

      <div className="border-t border-line/60 px-3 py-2">
        {steps.length > 0 ? (
          <div className="flex flex-col gap-1.5">
            {steps.map((step, index) => {
              const stepRunning = step.status === "running";
              const stepFailed = step.status === "failed";
              const stepCancelled = step.status === "cancelled";
              const stepTitle = getFriendlyToolStepTitle(step);
              return (
                <div
                  key={`${step.id ?? step.toolName ?? "step"}-${index}`}
                  className="flex items-center justify-between gap-2 text-xs"
                >
                  <div className="flex min-w-0 items-center gap-1.5">
                    {stepRunning ? (
                      <LoaderCircle size={12} className="shrink-0 animate-spin text-warning" aria-hidden="true" />
                    ) : stepFailed ? (
                      <AlertCircle size={12} className="shrink-0 text-danger" aria-hidden="true" />
                    ) : stepCancelled ? (
                      <XCircle size={12} className="shrink-0 text-faint" aria-hidden="true" />
                    ) : (
                      <CheckCircle2 size={12} className="shrink-0 text-success" aria-hidden="true" />
                    )}
                    <span className="truncate font-medium text-body">{stepTitle}</span>
                    {step.target ? (
                      <span className="min-w-0 truncate text-[11px] text-faint">· {step.target}</span>
                    ) : null}
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5 text-[11px]">
                    <span
                      className={
                        stepRunning
                          ? "text-warning"
                          : stepFailed
                            ? "text-danger"
                            : stepCancelled
                              ? "text-faint"
                              : "text-faint"
                      }
                    >
                      {stepRunning ? "进行中" : stepFailed ? "失败" : stepCancelled ? "已中断" : "已完成"}
                    </span>
                    {shouldShowDuration(step.durationMs) ? (
                      <span className="tabular-nums text-faint">{formatDurationLabel(step.durationMs)}</span>
                    ) : null}
                  </div>
                </div>
              );
            })}
          </div>
        ) : (
          <p className="text-xs text-subtle">
            {isRunning ? "正在执行操作..." : isFailed ? "操作执行失败。" : isCancelled ? "操作已中断。" : "操作已完成。"}
          </p>
        )}
      </div>
    </details>
  );
}

function WorkspaceSeekReferenceMessage({ message, onOpenSeekReference }) {
  const [expanded, setExpanded] = useState(false);
  const reference = message.seekReference ?? {};
  const hasRange = typeof reference.seconds === "number";
  const title = hasRange
    ? `已定位 ${formatRange(reference.seconds, reference.endSeconds ?? reference.seconds)}${reference.chapterTitle ? ` · ${reference.chapterTitle}` : ""}`
    : "已找到相关转写片段";

  return (
    <div className="rounded-xl border border-info/25 bg-info-subtle/65 text-xs transition-colors dark:border-info/15">
      <div className="flex items-center gap-2 px-3 py-1.5">
        <button
          type="button"
          aria-expanded={expanded}
          onClick={() => setExpanded((current) => !current)}
          className="flex min-w-0 flex-1 items-center gap-2 text-left text-subtle transition-colors hover:text-strong focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40 rounded-md"
        >
          <Clock3 size={13} className="shrink-0 text-accent" aria-hidden="true" />
          <span className="min-w-0 flex-1 truncate font-medium text-body">{title}</span>
          <ChevronRight
            size={13}
            className={`shrink-0 text-faint transition-transform ${expanded ? "rotate-90" : ""}`}
            aria-hidden="true"
          />
        </button>
        <button
          type="button"
          onClick={() => onOpenSeekReference?.(reference)}
          className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full border border-accent/30 bg-surface/90 px-2.5 py-0.5 text-[11px] font-medium text-accent transition hover:border-accent/50 hover:bg-accent/5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40 dark:hover:bg-accent/10"
        >
          <PlayCircle size={12} aria-hidden="true" />
          跳到视频定位
        </button>
      </div>

      {expanded ? (
        <div className="border-t border-info/20 px-3 py-2.5 dark:border-info/10">
          {reference.query ? (
            <p className="text-[11px] text-subtle">
              相关问题：{reference.query}
            </p>
          ) : null}
          {reference.matchedText ? (
            <blockquote className="mt-1.5 rounded-lg border border-line/60 bg-surface/80 px-2.5 py-2 text-xs leading-5 text-body">
              {reference.matchedText}
            </blockquote>
          ) : (
            <p className="mt-1.5 text-xs text-subtle">
              已定位到对应时间点，可点击上方按钮跳转播放。
            </p>
          )}
        </div>
      ) : null}
    </div>
  );
}

function WorkspaceThoughtTraceMessage({ message }) {
  const status = message.thoughtTrace?.status ?? "completed";
  const isRunning = status === "running";
  const isFailed = status === "failed";
  const isCancelled = status === "cancelled";
  const durationLabel = formatDurationLabel(message.thoughtTrace?.durationMs);
  const summary = typeof message.thoughtTrace?.summary === "string" ? message.thoughtTrace.summary.trim() : "";
  const stages = Array.isArray(message.thoughtTrace?.stages) ? message.thoughtTrace.stages : [];
  const hasStages = stages.length > 0;
  const activeStage = hasStages ? stages.find((stage) => stage.status === "running") ?? stages[stages.length - 1] : null;

  const activeStageLabel = activeStage ? getFriendlyStageLabel(activeStage) : "";
  const summaryTitle = hasStages
    ? isRunning
      ? (activeStageLabel ? (activeStageLabel.endsWith("中") ? activeStageLabel : `${activeStageLabel}中`) : "处理中")
      : isFailed
        ? "处理失败"
        : isCancelled
          ? "已中断"
          : "已完成分析"
    : isRunning
      ? "思考中"
      : isFailed
        ? "思考过程失败"
        : isCancelled
          ? "思考已中断"
          : "思考过程";

  const displaySummary = summary || (
    isRunning
      ? "正在整理思路..."
      : isFailed
        ? "处理过程中发生错误。"
        : isCancelled
          ? "本次思考已中断。"
          : "暂无思考过程摘要。"
  );

  return (
    <details
      className={`group rounded-xl border text-xs transition-colors ${
        isFailed
          ? "border-danger/30 bg-danger-subtle/35"
          : "border-line/70 bg-surface/70 hover:border-line"
      }`}
    >
      <summary className="flex cursor-pointer list-none items-center gap-2 px-3 py-1.5 select-none [&::-webkit-details-marker]:hidden">
        {isRunning ? (
          <LoaderCircle size={13} className="shrink-0 animate-spin text-accent" aria-hidden="true" />
        ) : isFailed ? (
          <AlertCircle size={13} className="shrink-0 text-danger" aria-hidden="true" />
        ) : isCancelled ? (
          <XCircle size={13} className="shrink-0 text-faint" aria-hidden="true" />
        ) : (
          <BrainCircuit size={13} className="shrink-0 text-faint" aria-hidden="true" />
        )}
        <span className={`min-w-0 flex-1 truncate font-medium ${isFailed ? "text-danger" : "text-subtle"}`}>
          {summaryTitle}
        </span>
        {isRunning ? (
          <span className="shrink-0 rounded-full bg-info-subtle px-1.5 py-0.5 text-[10px] font-medium text-info">
            进行中
          </span>
        ) : isFailed ? (
          <span className="shrink-0 rounded-full bg-danger-subtle px-1.5 py-0.5 text-[10px] font-medium text-danger">
            失败
          </span>
        ) : isCancelled ? (
          <span className="shrink-0 rounded-full bg-soft px-1.5 py-0.5 text-[10px] font-medium text-subtle">
            已中断
          </span>
        ) : null}
        {durationLabel ? (
          <span className="shrink-0 text-[11px] tabular-nums text-faint">{durationLabel}</span>
        ) : null}
        <ChevronRight size={13} className="shrink-0 text-faint transition-transform group-open:rotate-90" aria-hidden="true" />
      </summary>

      <div className="border-t border-line/60 px-3 py-2">
        {hasStages ? (
          <div className="flex flex-col gap-1.5">
            {stages.map((stage) => {
              const stageRunning = stage.status === "running";
              const stageFailed = stage.status === "failed";
              const stageCancelled = stage.status === "cancelled";
              const stageDurationLabel = formatDurationLabel(stage.durationMs);
              return (
                <div
                  key={stage.id}
                  className="flex items-center justify-between gap-2 text-xs"
                >
                  <div className="flex min-w-0 items-center gap-1.5">
                    {stageRunning ? (
                      <LoaderCircle size={12} className="shrink-0 animate-spin text-info" aria-hidden="true" />
                    ) : stageFailed ? (
                      <AlertCircle size={12} className="shrink-0 text-danger" aria-hidden="true" />
                    ) : stageCancelled ? (
                      <XCircle size={12} className="shrink-0 text-faint" aria-hidden="true" />
                    ) : (
                      <CheckCircle2 size={12} className="shrink-0 text-success" aria-hidden="true" />
                    )}
                    <span className="truncate font-medium text-body">{getFriendlyStageLabel(stage)}</span>
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5 text-[11px]">
                    <span
                      className={
                        stageRunning
                          ? "text-info"
                          : stageFailed
                            ? "text-danger"
                            : "text-faint"
                      }
                    >
                      {stageRunning ? "进行中" : stageFailed ? "失败" : stageCancelled ? "已中断" : "已完成"}
                    </span>
                    {stageDurationLabel ? (
                      <span className="tabular-nums text-faint">{stageDurationLabel}</span>
                    ) : null}
                  </div>
                </div>
              );
            })}
          </div>
        ) : (
          <p className="whitespace-pre-wrap text-xs leading-5 text-subtle">
            {displaySummary}
          </p>
        )}
      </div>
    </details>
  );
}

function getDistanceFromBottom(element) {
  if (!element) {
    return 0;
  }
  return Math.max(0, element.scrollHeight - element.scrollTop - element.clientHeight);
}

function getFriendlyToolLabel(toolName) {
  if (typeof toolName !== "string") {
    return "执行操作";
  }
  const normalized = toolName.trim().toLowerCase();
  return TOOL_NAME_LABELS[normalized] ?? "执行操作";
}

function getFriendlyToolStepTitle(step) {
  const rawLabel = typeof step?.label === "string" ? step.label.trim() : "";
  const rawToolName = typeof step?.toolName === "string" ? step.toolName.trim() : "";
  if (
    rawLabel
    && rawLabel !== rawToolName
    && !/^[a-z0-9_]+$/i.test(rawLabel)
    && rawLabel !== "执行工作流步骤"
  ) {
    return rawLabel;
  }
  return getFriendlyToolLabel(rawToolName);
}

function buildToolTraceSummaryTitle(steps, status) {
  if (status === "failed") {
    return steps.length === 1 ? `${getFriendlyToolStepTitle(steps[0])}失败` : "操作执行失败";
  }
  if (status === "cancelled") {
    return "操作已中断";
  }
  if (steps.length === 1) {
    const title = getFriendlyToolStepTitle(steps[0]);
    return status === "running" ? (title.startsWith("正在") ? title : `正在${title}`) : title;
  }
  if (steps.length > 1) {
    return status === "running" ? `正在执行 ${steps.length} 项操作` : `已执行 ${steps.length} 项操作`;
  }
  return status === "running" ? "正在执行操作" : "操作已完成";
}

function getFriendlyStageLabel(stage) {
  const rawLabel = typeof stage?.label === "string" ? stage.label.trim() : "";
  const rawNodeId = typeof stage?.nodeId === "string" ? stage.nodeId.trim() : "";
  if (rawLabel && rawLabel !== rawNodeId && !/^[a-z0-9_]+$/i.test(rawLabel)) {
    return rawLabel;
  }
  if (rawNodeId && STAGE_NODE_LABELS[rawNodeId]) {
    return STAGE_NODE_LABELS[rawNodeId];
  }
  if (rawLabel && STAGE_NODE_LABELS[rawLabel]) {
    return STAGE_NODE_LABELS[rawLabel];
  }
  return "处理步骤";
}

function formatCompactTokens(tokens) {
  if (typeof tokens !== "number" || !Number.isFinite(tokens) || tokens < 0) {
    return "";
  }
  if (tokens >= 1_000_000) {
    return `${(tokens / 1_000_000).toFixed(1)}M`;
  }
  if (tokens >= 1_000) {
    return `${(tokens / 1_000).toFixed(1)}k`;
  }
  return `${Math.round(tokens)}`;
}

function formatContextUsageSummary(contextUsage) {
  if (!contextUsage || typeof contextUsage !== "object") {
    return null;
  }
  const hasDirectPercent =
    typeof contextUsage.usagePercent === "number" && Number.isFinite(contextUsage.usagePercent);
  const hasTokenRatio =
    typeof contextUsage.estimatedTotalTokens === "number"
    && Number.isFinite(contextUsage.estimatedTotalTokens)
    && typeof contextUsage.windowTokens === "number"
    && Number.isFinite(contextUsage.windowTokens)
    && contextUsage.windowTokens > 0;
  if (!hasDirectPercent && !hasTokenRatio) {
    return null;
  }

  const rawPercent = (() => {
    if (hasDirectPercent) {
      if (contextUsage.usagePercent === 0 && hasTokenRatio && contextUsage.estimatedTotalTokens > 0) {
        return (contextUsage.estimatedTotalTokens / contextUsage.windowTokens) * 100;
      }
      return contextUsage.usagePercent;
    }
    return (contextUsage.estimatedTotalTokens / contextUsage.windowTokens) * 100;
  })();
  const clampedPercent = Math.max(0, Math.min(100, rawPercent));
  const isSubOnePercent = clampedPercent > 0 && clampedPercent < 1;
  const roundedPercent = Math.round(clampedPercent);
  const percentDisplay = isSubOnePercent ? "<1%" : `${roundedPercent}%`;
  const level = typeof contextUsage.level === "string" ? contextUsage.level.trim().toLowerCase() : "normal";

  const toneClass = level === "blocking"
    ? "rounded-full border border-danger/25 bg-danger-subtle/80 px-2 py-0.5 font-medium text-danger"
    : level === "warning" || level === "compact"
      ? "rounded-full border border-warning/25 bg-warning-subtle/80 px-2 py-0.5 font-medium text-warning"
      : "text-faint";

  const tokenDetail = hasTokenRatio
    ? `（约 ${formatCompactTokens(contextUsage.estimatedTotalTokens)} / ${formatCompactTokens(contextUsage.windowTokens)} tokens）`
    : "";
  const levelHint = level === "blocking"
    ? " · 接近上下文上限，建议新建对话"
    : level === "warning" || level === "compact"
      ? " · 上下文占用较高"
      : "";

  return {
    level,
    percent: roundedPercent,
    label: `上下文 ${percentDisplay}`,
    title: `上下文占用 ${percentDisplay}${tokenDetail}${levelHint}`,
    toneClass,
  };
}

function shouldShowDuration(durationMs) {
  return typeof durationMs === "number" && durationMs > 0;
}

function formatDurationLabel(durationMs) {
  if (typeof durationMs !== "number" || Number.isNaN(durationMs) || durationMs < 0) {
    return "";
  }
  if (durationMs < 1000) {
    return `${durationMs}ms`;
  }
  return `${(durationMs / 1000).toFixed(1)}秒`;
}
