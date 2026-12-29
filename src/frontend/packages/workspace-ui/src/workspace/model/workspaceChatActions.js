import { buildAgentChatContextPayload } from "./workspaceChatRuntime";
import { createNextChatSessionMeta } from "./workspaceState";

function getAbortControllersMap(chatAbortControllerRef) {
  if (chatAbortControllerRef?.current instanceof Map) {
    return chatAbortControllerRef.current;
  }
  const map = new Map();
  if (chatAbortControllerRef) {
    chatAbortControllerRef.current = map;
  }
  return map;
}

const sessionLifecycleByControllersMap = new WeakMap();

function getSessionLifecycle(abortControllers) {
  let lifecycle = sessionLifecycleByControllersMap.get(abortControllers);
  if (!lifecycle) {
    lifecycle = {
      clearingSessions: new Set(),
      clearEpochBySession: new Map(),
    };
    sessionLifecycleByControllersMap.set(abortControllers, lifecycle);
  }
  return lifecycle;
}

function getSessionClearEpoch(lifecycle, sessionId) {
  return lifecycle.clearEpochBySession.get(sessionId) ?? 0;
}

function bumpSessionClearEpoch(lifecycle, sessionId) {
  const nextEpoch = getSessionClearEpoch(lifecycle, sessionId) + 1;
  lifecycle.clearEpochBySession.set(sessionId, nextEpoch);
  return nextEpoch;
}

function resolveChatBaseScopeKey(sessionId, fallbackBaseScopeKey) {
  if (!sessionId) {
    return fallbackBaseScopeKey ?? null;
  }
  if (
    fallbackBaseScopeKey
    && (sessionId === fallbackBaseScopeKey || sessionId.startsWith(`${fallbackBaseScopeKey}::`))
  ) {
    return fallbackBaseScopeKey;
  }
  const separatorIndex = sessionId.indexOf("::");
  if (separatorIndex > 0) {
    return sessionId.slice(0, separatorIndex);
  }
  if (sessionId.startsWith("video|") || sessionId.startsWith("series|")) {
    return sessionId;
  }
  return fallbackBaseScopeKey ?? null;
}

let nextToolFocusNonce = 0;
let lastChatRequestId = 0;
let lastNewSessionTimestamp = 0;

function allocateChatRequestId() {
  const now = Date.now();
  const nextId = now > lastChatRequestId ? now : lastChatRequestId + 1;
  lastChatRequestId = nextId;
  return nextId;
}

function allocateSessionTimestamp() {
  const now = Date.now();
  const nextTimestamp = now > lastNewSessionTimestamp ? now : lastNewSessionTimestamp + 1;
  lastNewSessionTimestamp = nextTimestamp;
  return nextTimestamp;
}

export function createWorkspaceChatActions({
  api,
  state,
  dispatch,
  contentActions,
  chatAbortControllerRef,
  currentChatScopeKeyRef = null,
}) {
  const { streamAgentChat, loadAgentContextUsage, clearAgentSession } = api;
  const abortControllers = getAbortControllersMap(chatAbortControllerRef);
  const lifecycle = getSessionLifecycle(abortControllers);

  function abortActiveSessionRequest(sessionId, { markCancelled = true } = {}) {
    if (!sessionId) {
      return null;
    }
    const activeRequest = abortControllers.get(sessionId);
    if (!activeRequest) {
      return null;
    }
    abortControllers.delete(sessionId);
    activeRequest.dropPendingDelta?.();
    activeRequest.controller.abort();
    if (markCancelled) {
      dispatch({
        type: "chat_stream_event_received",
        chatScopeKey: activeRequest.sessionId,
        requestId: activeRequest.requestId,
        event: {
          type: "cancelled",
          payload: { message: "本次对话已中断" },
        },
      });
    }
    return activeRequest;
  }

  async function onSubmitChat(message) {
    const trimmedMessage = message.trim();
    const sessionId = currentChatScopeKeyRef?.current ?? state.chatScopeKey;
    if (!trimmedMessage || (sessionId === state.chatScopeKey && state.chatPending)) {
      return;
    }

    const activeSeries = state.library?.series?.find((item) => item.id === state.selectedSeriesId);
    const selectedVideo = activeSeries?.videos?.find((item) => item.id === state.selectedVideoId);
    const hasSummary = state.selectedContextType === "series"
      ? activeSeries?.videos?.some((video) => video.processed)
      : selectedVideo?.processed === true;
    if (!hasSummary) {
      dispatch({ type: "load_failed", chatScopeKey: sessionId, message: "先生成 AI 概括，再开始对话。" });
      return;
    }

    if (state.selectedContextType === "series") {
      const series = state.library?.series?.find((item) => item.id === state.selectedSeriesId);
      if (series && (!Array.isArray(series.videos) || series.videos.length === 0)) {
        dispatch({ type: "load_failed", chatScopeKey: sessionId, message: "此系列没有视频" });
        return;
      }
    }

    if (!sessionId) {
      throw new Error("先选一个系列或视频，再开始对话。");
    }
    if (abortControllers.has(sessionId) || lifecycle.clearingSessions.has(sessionId)) {
      return;
    }
    const context = buildAgentChatContextPayload(
      state.library,
      state.selectedContextType,
      state.selectedSeriesId,
      state.selectedVideoId,
    );

    const requestId = allocateChatRequestId();
    const clearEpochAtStart = getSessionClearEpoch(lifecycle, sessionId);
    const abortController = new AbortController();
    let pendingDeltaEvent = null;
    let cancelPendingFlush = null;

    const isRequestActive = () => (
      !abortController.signal.aborted
      && abortControllers.get(sessionId)?.requestId === requestId
      && !lifecycle.clearingSessions.has(sessionId)
      && getSessionClearEpoch(lifecycle, sessionId) === clearEpochAtStart
    );

    const clearScheduledFlush = () => {
      if (cancelPendingFlush) {
        cancelPendingFlush();
        cancelPendingFlush = null;
      }
    };

    const dropPendingDelta = () => {
      clearScheduledFlush();
      pendingDeltaEvent = null;
    };

    const flushPendingDelta = () => {
      clearScheduledFlush();
      if (!pendingDeltaEvent) {
        return;
      }
      if (!isRequestActive()) {
        pendingDeltaEvent = null;
        return;
      }
      const nextEvent = pendingDeltaEvent;
      pendingDeltaEvent = null;
      dispatch({
        type: "chat_stream_event_received",
        chatScopeKey: sessionId,
        requestId,
        event: nextEvent,
      });
    };

    const scheduleDeltaFlush = () => {
      if (cancelPendingFlush) {
        return;
      }
      if (typeof window !== "undefined" && typeof window.requestAnimationFrame === "function") {
        const frameId = window.requestAnimationFrame(() => {
          cancelPendingFlush = null;
          flushPendingDelta();
        });
        cancelPendingFlush = () => window.cancelAnimationFrame(frameId);
      } else {
        flushPendingDelta();
      }
    };

    abortControllers.set(sessionId, {
      controller: abortController,
      requestId,
      sessionId,
      dropPendingDelta,
    });

    dispatch({
      type: "chat_request_started",
      chatScopeKey: sessionId,
      userMessageId: `user-${requestId}`,
      message: trimmedMessage,
    });

    try {
      await streamAgentChat(sessionId, trimmedMessage, context, async (event) => {
        if (!isRequestActive()) {
          dropPendingDelta();
          return;
        }
        if (
          (event?.type === "answer_delta" || event?.type === "thinking_delta")
          && typeof event.payload?.delta === "string"
        ) {
          if (pendingDeltaEvent && pendingDeltaEvent.type === event.type) {
            pendingDeltaEvent = {
              ...event,
              payload: {
                ...event.payload,
                delta: pendingDeltaEvent.payload.delta + event.payload.delta,
              },
            };
          } else {
            flushPendingDelta();
            if (!isRequestActive()) {
              return;
            }
            pendingDeltaEvent = {
              ...event,
              payload: { ...event.payload },
            };
          }
          scheduleDeltaFlush();
          return;
        }

        flushPendingDelta();
        if (!isRequestActive()) {
          return;
        }
        dispatch({
          type: "chat_stream_event_received",
          chatScopeKey: sessionId,
          requestId,
          event,
        });

        await applyAgentStreamSideEffects(event, sessionId, requestId, clearEpochAtStart);
      }, { signal: abortController.signal });

      if (!isRequestActive()) {
        dropPendingDelta();
        return;
      }
      flushPendingDelta();
      if (!isRequestActive()) {
        return;
      }
      try {
        const usage = await loadAgentContextUsage(sessionId, context);
        if (!isRequestActive()) {
          return;
        }
        dispatch({
          type: "context_usage_loaded",
          chatScopeKey: sessionId,
          usage,
        });
      } catch {
        // Context-usage refresh is best-effort and must never mark a completed reply as failed.
      }
    } catch (error) {
      if (isChatRequestAborted(error) || !isRequestActive()) {
        dropPendingDelta();
        return;
      }
      flushPendingDelta();
      const message = error instanceof Error ? error.message : "AI 对话失败";
      if (!error?.streamErrorDispatched) {
        dispatch({
          type: "chat_stream_event_received",
          chatScopeKey: sessionId,
          requestId,
          event: {
            type: "error",
            payload: { message },
          },
        });
      }
      dispatch({ type: "chat_pending_cleared", chatScopeKey: sessionId });
      dispatch({
        type: "load_failed",
        chatScopeKey: sessionId,
        message,
      });
    } finally {
      dropPendingDelta();
      if (abortControllers.get(sessionId)?.requestId === requestId) {
        abortControllers.delete(sessionId);
      }
    }
  }

  function onCancelChat() {
    const activeSessionId = currentChatScopeKeyRef?.current ?? state.chatScopeKey;
    abortActiveSessionRequest(activeSessionId, { markCancelled: true });
  }

  function onStartNewChat() {
    const chatBaseScopeKey = state.chatBaseScopeKey;
    if (!chatBaseScopeKey) {
      throw new Error("先选一个系列或视频，再新建对话。");
    }
    const activeSessionId = currentChatScopeKeyRef?.current ?? state.chatScopeKey;
    abortActiveSessionRequest(activeSessionId, { markCancelled: true });
    const sessionId = `${chatBaseScopeKey}::${allocateSessionTimestamp()}`;
    const sessionMeta = createNextChatSessionMeta(state.chatSessionListsByScope, chatBaseScopeKey, sessionId);
    if (currentChatScopeKeyRef) {
      currentChatScopeKeyRef.current = sessionId;
    }
    dispatch({
      type: "chat_session_started",
      chatBaseScopeKey,
      sessionId,
      sessionMeta,
    });
  }

  function onSelectChatSession(sessionId) {
    if (!state.chatBaseScopeKey || !sessionId) {
      return;
    }
    const activeSessionId = currentChatScopeKeyRef?.current ?? state.chatScopeKey;
    if (activeSessionId === sessionId) {
      return;
    }
    abortActiveSessionRequest(activeSessionId, { markCancelled: true });
    if (currentChatScopeKeyRef) {
      currentChatScopeKeyRef.current = sessionId;
    }
    dispatch({
      type: "chat_session_selected",
      chatBaseScopeKey: state.chatBaseScopeKey,
      sessionId,
    });
  }

  async function onClearChat() {
    const sessionId = currentChatScopeKeyRef?.current ?? state.chatScopeKey;
    if (!sessionId) {
      throw new Error("先选一个系列或视频，再清空对话。");
    }
    if (lifecycle.clearingSessions.has(sessionId)) {
      return;
    }
    lifecycle.clearingSessions.add(sessionId);
    bumpSessionClearEpoch(lifecycle, sessionId);

    const activeRequest = abortActiveSessionRequest(sessionId, { markCancelled: false });
    const chatBaseScopeKey = resolveChatBaseScopeKey(sessionId, state.chatBaseScopeKey);
    const context = buildAgentChatContextPayload(
      state.library,
      state.selectedContextType,
      state.selectedSeriesId,
      state.selectedVideoId,
    );
    try {
      await clearAgentSession(sessionId, context);
      bumpSessionClearEpoch(lifecycle, sessionId);
      dispatch({
        type: "chat_session_removed",
        chatBaseScopeKey,
        sessionId,
      });
    } catch (error) {
      if (activeRequest) {
        dispatch({
          type: "chat_stream_event_received",
          chatScopeKey: activeRequest.sessionId,
          requestId: activeRequest.requestId,
          event: {
            type: "cancelled",
            payload: { message: "本次对话已中断" },
          },
        });
        dispatch({
          type: "chat_pending_cleared",
          chatScopeKey: activeRequest.sessionId,
        });
      }
      if (!isChatRequestAborted(error)) {
        dispatch({
          type: "load_failed",
          chatScopeKey: sessionId,
          message: error instanceof Error ? error.message : "清空对话失败",
        });
      }
    } finally {
      lifecycle.clearingSessions.delete(sessionId);
    }
  }

  function onOpenCitationReference(reference) {
    if (!reference) {
      return;
    }

    if (reference.videoId && reference.videoId !== state.selectedVideoId) {
      if (state.selectedContextType !== "series") {
        return;
      }
      dispatch({
        type: "citation_focus_requested",
        focus: {
          ...reference,
          requestId: `${Date.now()}-${reference.videoId}`,
        },
      });
      return;
    }
    if (typeof reference.seconds !== "number" && !reference.chapterId) {
      return;
    }
    if (typeof reference.seconds === "number") {
      dispatchPlayerSeek(reference);
    }
    if (reference.chapterId || typeof reference.seconds === "number") {
      dispatch({
        type: "citation_focus_requested",
        focus: {
          ...reference,
          requestId: `${Date.now()}-${reference.seconds ?? reference.chapterId}`,
        },
      });
    }
  }

  function onOpenSeekReference(reference) {
    if (!reference || typeof reference.seconds !== "number") {
      return;
    }
    dispatchPlayerSeek(reference);
  }

  function dispatchPlayerSeek(reference) {
    dispatch({
      type: "player_seek_requested",
      seconds: reference.seconds,
      endSeconds: typeof reference.endSeconds === "number" ? reference.endSeconds : null,
      query: typeof reference.query === "string" ? reference.query : "",
      matchedText: typeof reference.matchedText === "string" ? reference.matchedText : "",
      chapterTitle: typeof reference.chapterTitle === "string" ? reference.chapterTitle : "",
      requestId: `${Date.now()}-${reference.seconds}`,
      ...(reference.reveal === true ? { reveal: true } : {}),
    });
  }

  async function applyAgentStreamSideEffects(event, sessionId, requestId, clearEpochAtStart = null) {
    if (event?.type !== "tool_completed") {
      return;
    }
    const activeRequest = abortControllers.get(sessionId);
    if (!activeRequest || activeRequest.requestId !== requestId || activeRequest.controller.signal.aborted) {
      return;
    }
    if (
      lifecycle.clearingSessions.has(sessionId)
      || (clearEpochAtStart != null && getSessionClearEpoch(lifecycle, sessionId) !== clearEpochAtStart)
    ) {
      return;
    }
    if (currentChatScopeKeyRef && currentChatScopeKeyRef.current !== sessionId) {
      return;
    }

    const toolStatus = event.payload?.status;
    if (toolStatus != null && toolStatus !== "ok") {
      return;
    }

    const payload = event.payload?.payload ?? {};
    const toolName = event.payload?.tool_name;
    const isSeriesScope = state.selectedContextType === "series" || String(sessionId ?? "").startsWith("series|");

    if (typeof payload.seek_seconds === "number") {
      dispatch({
        type: "player_seek_requested",
        seconds: payload.seek_seconds,
        endSeconds: typeof payload.match_end_seconds === "number" ? payload.match_end_seconds : null,
        query: typeof payload.query === "string" ? payload.query : "",
        matchedText: typeof payload.matched_text === "string" ? payload.matched_text : "",
        chapterTitle: typeof payload.chapter_title === "string" ? payload.chapter_title : "",
        requestId: `${Date.now()}-${payload.seek_seconds}`,
      });
    }

    if (payload.action === "generate_overview") {
      void contentActions.onGenerateVideo();
    }

    const isOpenMindmap = payload.action === "open_mindmap" || toolName === "open_mindmap";
    const isGenerateMindmap = payload.action === "generate_mindmap" || toolName === "generate_mindmap";
    const isOpenKnowledgeCards = payload.action === "open_knowledge_cards" || toolName === "open_knowledge_cards";
    const isOpenNotes = payload.action === "open_notes" || toolName === "open_notes";

    if (toolStatus === "ok" && (isOpenMindmap || isGenerateMindmap)) {
      nextToolFocusNonce += 1;
      const mindmapToolId = isSeriesScope ? "series-mindmap" : "mindmap";
      dispatch({
        type: "tool_focus_requested",
        toolId: mindmapToolId,
        requestId: `${Date.now()}-${nextToolFocusNonce}-${mindmapToolId}`,
      });
      if (isGenerateMindmap) {
        if (isSeriesScope) {
          void contentActions.onGenerateSeriesMindmap?.();
        } else {
          void contentActions.onGenerateMindmap?.();
        }
      }
    }

    if (toolStatus === "ok" && !isSeriesScope && isOpenKnowledgeCards) {
      nextToolFocusNonce += 1;
      dispatch({
        type: "tool_focus_requested",
        toolId: "knowledge-cards",
        requestId: `${Date.now()}-${nextToolFocusNonce}-knowledge-cards`,
      });
    }

    if (toolStatus === "ok" && !isSeriesScope && isOpenNotes) {
      nextToolFocusNonce += 1;
      dispatch({
        type: "tool_focus_requested",
        toolId: "notes",
        requestId: `${Date.now()}-${nextToolFocusNonce}-notes`,
      });
    }
  }

  return {
    onSubmitChat,
    onCancelChat,
    onStartNewChat,
    onSelectChatSession,
    onClearChat,
    onOpenSeekReference,
    onOpenCitationReference,
  };
}

function isChatRequestAborted(error) {
  return (error instanceof DOMException && error.name === "AbortError") || error?.name === "AbortError";
}
