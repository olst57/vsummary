import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createWorkspaceChatActions } from "@workspace/workspace/model/workspaceChatActions";
import { workspaceReducer } from "@workspace/workspace/model/workspaceReducer";
import { createInitialWorkspaceState } from "@workspace/workspace/model/workspaceState";

function createDeferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function createState(overrides = {}) {
  const initial = createInitialWorkspaceState();
  return {
    ...initial,
    selectedContextType: "video",
    selectedSeriesId: "series-1",
    selectedVideoId: "video-1",
    chatBaseScopeKey: "video|series-1|video-1",
    chatScopeKey: "video|series-1|video-1",
    chatSessionListsByScope: {
      "video|series-1|video-1": [
        { id: "video|series-1|video-1", title: "默认对话" },
        { id: "video|series-1|video-1::2", title: "第二个话题" },
      ],
    },
    library: {
      workspace: { id: "ws-1", title: "Workspace" },
      series: [
        {
          id: "series-1",
          title: "Series 1",
          videos: [
            { id: "video-1", title: "Video 1", processed: true },
            { id: "video-2", title: "Video 2", processed: true },
          ],
        },
      ],
    },
    ...overrides,
  };
}

describe("workspaceChatActions stream abort & session lifecycle regressions", () => {
  const originalRaf = window.requestAnimationFrame;
  const originalCancelRaf = window.cancelAnimationFrame;
  let rafQueue;
  let nextFrameId;
  let cancelAnimationFrameSpy;

  beforeEach(() => {
    rafQueue = new Map();
    nextFrameId = 1;
    window.requestAnimationFrame = vi.fn((cb) => {
      const id = nextFrameId++;
      rafQueue.set(id, cb);
      return id;
    });
    cancelAnimationFrameSpy = vi.fn((id) => {
      rafQueue.delete(id);
    });
    window.cancelAnimationFrame = cancelAnimationFrameSpy;
  });

  afterEach(() => {
    window.requestAnimationFrame = originalRaf;
    window.cancelAnimationFrame = originalCancelRaf;
    vi.restoreAllMocks();
  });

  function flushAllRafs() {
    const callbacks = Array.from(rafQueue.values());
    rafQueue.clear();
    for (const cb of callbacks) {
      cb(0);
    }
  }

  it.each([
    ["onClearChat", (actions) => actions.onClearChat()],
    ["onSelectChatSession", (actions) => actions.onSelectChatSession("video|series-1|video-1::2")],
    ["onStartNewChat", (actions) => actions.onStartNewChat()],
  ])("aborts in-flight stream and drops queued rAF delta when %s fires mid-stream", async (actionName, trigger) => {
    const dispatch = vi.fn();
    const streamDeferred = createDeferred();
    let capturedSignal = null;
    let capturedOnEvent = null;

    const chatAbortControllerRef = { current: new Map() };
    const currentChatScopeKeyRef = { current: "video|series-1|video-1" };

    const actions = createWorkspaceChatActions({
      api: {
        streamAgentChat: vi.fn((_sessionId, _msg, _ctx, onEvent, { signal }) => {
          capturedSignal = signal;
          capturedOnEvent = onEvent;
          return streamDeferred.promise;
        }),
        loadAgentContextUsage: vi.fn().mockResolvedValue({ usagePercent: 50 }),
        clearAgentSession: vi.fn().mockResolvedValue({ cleared: true }),
      },
      state: createState(),
      dispatch,
      contentActions: { onGenerateVideo: vi.fn(), onGenerateMindmap: vi.fn() },
      chatAbortControllerRef,
      currentChatScopeKeyRef,
    });

    const submitPromise = actions.onSubmitChat("解释一下原理");
    await capturedOnEvent({ type: "answer_started", payload: {} });
    await capturedOnEvent({ type: "answer_delta", payload: { delta: "不该落盘的残片" } });

    expect(rafQueue.size).toBe(1);
    expect(capturedSignal.aborted).toBe(false);

    // Snapshot the queued rAF callback before triggering abort so we can also
    // verify even a stale rAF execution cannot dispatch ghost deltas.
    const staleRafCallback = Array.from(rafQueue.values())[0];

    await trigger(actions);

    expect(capturedSignal.aborted).toBe(true);
    expect(cancelAnimationFrameSpy).toHaveBeenCalledTimes(1);
    expect(rafQueue.size).toBe(0);

    // Fire the stale rAF callback and a late SSE event + side effect.
    staleRafCallback(0);
    await capturedOnEvent({ type: "answer_delta", payload: { delta: "晚到分片" } });
    await capturedOnEvent({
      type: "tool_completed",
      payload: { status: "ok", payload: { seek_seconds: 99 } },
    });

    streamDeferred.resolve();
    await submitPromise;

    const dispatchedActions = dispatch.mock.calls.map(([action]) => action);
    const deltaDispatches = dispatchedActions.filter(
      (action) => action.type === "chat_stream_event_received" && action.event?.type === "answer_delta",
    );
    expect(deltaDispatches).toHaveLength(0);
    expect(dispatchedActions.some((action) => action.type === "player_seek_requested")).toBe(false);
    expect(dispatchedActions.some((action) => action.type === "context_usage_loaded")).toBe(false);

    if (actionName === "onClearChat") {
      expect(dispatchedActions).toContainEqual(
        expect.objectContaining({
          type: "chat_session_removed",
          sessionId: "video|series-1|video-1",
        }),
      );
    } else {
      expect(dispatchedActions).toContainEqual(
        expect.objectContaining({
          type: "chat_stream_event_received",
          chatScopeKey: "video|series-1|video-1",
          event: expect.objectContaining({ type: "cancelled" }),
        }),
      );
    }
  });

  it("reads currentChatScopeKeyRef.current instead of stale state.chatScopeKey in onClearChat", async () => {
    const dispatch = vi.fn();
    const clearAgentSession = vi.fn().mockResolvedValue({ cleared: true });
    const chatAbortControllerRef = { current: new Map() };
    const currentChatScopeKeyRef = { current: "video|series-1|video-1::fresh" };

    const staleClosureActions = createWorkspaceChatActions({
      api: {
        streamAgentChat: vi.fn(),
        loadAgentContextUsage: vi.fn(),
        clearAgentSession,
      },
      state: createState({
        chatBaseScopeKey: "video|series-1|video-1",
        chatScopeKey: "video|series-1|video-1::stale",
      }),
      dispatch,
      contentActions: { onGenerateVideo: vi.fn(), onGenerateMindmap: vi.fn() },
      chatAbortControllerRef,
      currentChatScopeKeyRef,
    });

    await staleClosureActions.onClearChat();

    expect(clearAgentSession).toHaveBeenCalledTimes(1);
    expect(clearAgentSession).toHaveBeenCalledWith(
      "video|series-1|video-1::fresh",
      expect.any(Object),
    );
    expect(dispatch).toHaveBeenCalledWith({
      type: "chat_session_removed",
      chatBaseScopeKey: "video|series-1|video-1",
      sessionId: "video|series-1|video-1::fresh",
    });
  });

  it("drops late loadAgentContextUsage response when onClearChat runs after stream completes", async () => {
    const dispatch = vi.fn();
    const usageDeferred = createDeferred();
    const clearAgentSession = vi.fn().mockResolvedValue({ cleared: true });
    const chatAbortControllerRef = { current: new Map() };
    const currentChatScopeKeyRef = { current: "video|series-1|video-1" };

    const actions = createWorkspaceChatActions({
      api: {
        streamAgentChat: vi.fn(async (_sessionId, _msg, _ctx, onEvent) => {
          await onEvent({ type: "answer_delta", payload: { delta: "完整回复" } });
          await onEvent({ type: "answer_completed", payload: { message: "完整回复" } });
        }),
        loadAgentContextUsage: vi.fn(() => usageDeferred.promise),
        clearAgentSession,
      },
      state: createState(),
      dispatch,
      contentActions: { onGenerateVideo: vi.fn(), onGenerateMindmap: vi.fn() },
      chatAbortControllerRef,
      currentChatScopeKeyRef,
    });

    const submitPromise = actions.onSubmitChat("总结核心结论");
    // Allow streamAgentChat to finish and reach awaiting loadAgentContextUsage.
    await Promise.resolve();
    await Promise.resolve();

    await actions.onClearChat();

    // Usage returns AFTER the session has already been cleared.
    usageDeferred.resolve({ usagePercent: 82, level: "warning" });
    await submitPromise;
    flushAllRafs();

    const dispatchedActions = dispatch.mock.calls.map(([action]) => action);
    expect(dispatchedActions).toContainEqual(
      expect.objectContaining({
        type: "chat_session_removed",
        sessionId: "video|series-1|video-1",
      }),
    );
    expect(dispatchedActions.some((action) => action.type === "context_usage_loaded")).toBe(false);
  });

  it("recovers chatPending cleanly when clearAgentSession fails mid-stream and allows retry", async () => {
    const dispatch = vi.fn();
    const streamDeferred = createDeferred();
    let capturedOnEvent = null;
    const clearAgentSession = vi
      .fn()
      .mockRejectedValueOnce(new Error("后端清空失败"))
      .mockResolvedValueOnce({ cleared: true });

    const chatAbortControllerRef = { current: new Map() };
    const currentChatScopeKeyRef = { current: "video|series-1|video-1" };

    const actions = createWorkspaceChatActions({
      api: {
        streamAgentChat: vi.fn((_sessionId, _msg, _ctx, onEvent) => {
          capturedOnEvent = onEvent;
          return streamDeferred.promise;
        }),
        loadAgentContextUsage: vi.fn().mockResolvedValue(null),
        clearAgentSession,
      },
      state: createState(),
      dispatch,
      contentActions: { onGenerateVideo: vi.fn(), onGenerateMindmap: vi.fn() },
      chatAbortControllerRef,
      currentChatScopeKeyRef,
    });

    const submitPromise = actions.onSubmitChat("正在流式回答的问题");
    await capturedOnEvent({ type: "answer_started", payload: {} });

    // First clear attempt aborts stream, then backend clear fails.
    await actions.onClearChat();
    streamDeferred.reject(new DOMException("Aborted", "AbortError"));
    await submitPromise;

    const firstPassActions = dispatch.mock.calls.map(([action]) => action);
    expect(firstPassActions).toContainEqual(
      expect.objectContaining({
        type: "chat_stream_event_received",
        chatScopeKey: "video|series-1|video-1",
        event: expect.objectContaining({ type: "cancelled" }),
      }),
    );
    expect(firstPassActions).toContainEqual({
      type: "chat_pending_cleared",
      chatScopeKey: "video|series-1|video-1",
    });
    expect(firstPassActions).toContainEqual({
      type: "load_failed",
      chatScopeKey: "video|series-1|video-1",
      message: "后端清空失败",
    });
    expect(firstPassActions.some((action) => action.type === "chat_session_removed")).toBe(false);

    // Retry succeeds because clearingSessions was cleaned up in finally.
    await actions.onClearChat();
    expect(clearAgentSession).toHaveBeenCalledTimes(2);
    expect(dispatch).toHaveBeenCalledWith({
      type: "chat_session_removed",
      chatBaseScopeKey: "video|series-1|video-1",
      sessionId: "video|series-1|video-1",
    });
  });

  it("deduplicates concurrent onClearChat calls and suppresses load_failed on AbortError", async () => {
    const dispatch = vi.fn();
    const clearDeferred = createDeferred();
    const clearAgentSession = vi.fn(() => clearDeferred.promise);
    const chatAbortControllerRef = { current: new Map() };
    const currentChatScopeKeyRef = { current: "video|series-1|video-1" };

    const actions = createWorkspaceChatActions({
      api: {
        streamAgentChat: vi.fn(),
        loadAgentContextUsage: vi.fn(),
        clearAgentSession,
      },
      state: createState(),
      dispatch,
      contentActions: { onGenerateVideo: vi.fn(), onGenerateMindmap: vi.fn() },
      chatAbortControllerRef,
      currentChatScopeKeyRef,
    });

    const first = actions.onClearChat();
    const second = actions.onClearChat();
    expect(clearAgentSession).toHaveBeenCalledTimes(1);

    clearDeferred.reject(new DOMException("Aborted", "AbortError"));
    await Promise.all([first, second]);

    expect(dispatch).not.toHaveBeenCalledWith(expect.objectContaining({ type: "load_failed" }));
  });

  it("dispatches tool_focus_requested('notes') with unique nonces on ok open_notes in video scope only", async () => {
    const dispatch = vi.fn();
    const chatAbortControllerRef = { current: new Map() };
    const currentChatScopeKeyRef = { current: "video|series-1|video-1" };

    const runToolEvent = async (toolPayload, stateOverrides = {}) => {
      const actions = createWorkspaceChatActions({
        api: {
          streamAgentChat: vi.fn(async (_sid, _msg, _ctx, onEvent) => {
            await onEvent({ type: "tool_completed", payload: toolPayload });
            await onEvent({ type: "answer_completed", payload: { message: "done" } });
          }),
          loadAgentContextUsage: vi.fn(async () => null),
          clearAgentSession: vi.fn(),
        },
        state: createState(stateOverrides),
        dispatch,
        contentActions: { onGenerateVideo: vi.fn(), onGenerateMindmap: vi.fn() },
        chatAbortControllerRef,
        currentChatScopeKeyRef,
      });
      await actions.onSubmitChat("打开笔记");
    };

    // Error status must NOT trigger notes focus.
    await runToolEvent({ tool_name: "open_notes", status: "error", payload: { action: "open_notes" } });
    expect(dispatch).not.toHaveBeenCalledWith(expect.objectContaining({ type: "tool_focus_requested" }));

    // Series scope must NOT trigger single-video notes focus.
    currentChatScopeKeyRef.current = "series|series-1";
    await runToolEvent(
      { tool_name: "open_notes", status: "ok", payload: { action: "open_notes" } },
      {
        selectedContextType: "series",
        selectedVideoId: null,
        chatBaseScopeKey: "series|series-1",
        chatScopeKey: "series|series-1",
      },
    );
    expect(dispatch).not.toHaveBeenCalledWith(expect.objectContaining({ type: "tool_focus_requested" }));

    // Video scope ok status dispatches tool_focus_requested('notes') with distinct requestIds.
    currentChatScopeKeyRef.current = "video|series-1|video-1";
    await runToolEvent({ tool_name: "open_notes", status: "ok", payload: { action: "open_notes" } });
    await runToolEvent({ tool_name: "open_notes", status: "ok", payload: {} });

    const focusActions = dispatch.mock.calls
      .map(([action]) => action)
      .filter((action) => action.type === "tool_focus_requested");
    expect(focusActions).toHaveLength(2);
    expect(focusActions[0].toolId).toBe("notes");
    expect(focusActions[1].toolId).toBe("notes");
    expect(focusActions[0].requestId).not.toBe(focusActions[1].requestId);
  });

  it("clears active contextUsage on chat_session_removed and isolates cross-video removals from the live video scope", () => {
    const scopeA = "video|series-1|video-1";
    const sessionA = "video|series-1|video-1::100";
    const scopeB = "video|series-1|video-2";
    const sessionB = "video|series-1|video-2::200";
    const usageA = { usagePercent: 62, estimatedTotalTokens: 80000, windowTokens: 128000, level: "normal" };
    const usageB = { usagePercent: 18, estimatedTotalTokens: 23000, windowTokens: 128000, level: "normal" };

    // 1. Clearing the active single session immediately resets state.contextUsage to null.
    const activeScopeState = {
      ...createInitialWorkspaceState(),
      chatBaseScopeKey: scopeA,
      chatScopeKey: sessionA,
      chatSessionIdsByScope: { [scopeA]: sessionA },
      chatSessionListsByScope: { [scopeA]: [{ id: sessionA, title: "视频 1 对话" }] },
      chatThreads: { [sessionA]: [{ id: "u1", role: "user", content: "提问" }] },
      chatMessages: [{ id: "u1", role: "user", content: "提问" }],
      contextUsageByScope: { [sessionA]: usageA },
      contextUsage: usageA,
    };
    const clearedActive = workspaceReducer(activeScopeState, {
      type: "chat_session_removed",
      chatBaseScopeKey: scopeA,
      sessionId: sessionA,
    });
    expect(clearedActive.contextUsage).toBeNull();
    expect(clearedActive.contextUsageByScope[sessionA]).toBeUndefined();
    expect(clearedActive.chatThreads[sessionA]).toBeUndefined();

    // 2. Cross-video race: user already switched to Video B while Video A's clearAgentSession resolves.
    const sessionA2 = "video|series-1|video-1::101";
    const switchedToBState = {
      ...createInitialWorkspaceState(),
      chatBaseScopeKey: scopeB,
      chatScopeKey: sessionB,
      chatSessionIdsByScope: { [scopeA]: sessionA, [scopeB]: sessionB },
      chatSessionListsByScope: {
        [scopeA]: [
          { id: sessionA, title: "视频 1 对话" },
          { id: sessionA2, title: "视频 1 备用对话" },
        ],
        [scopeB]: [{ id: sessionB, title: "视频 2 对话" }],
      },
      chatThreads: {
        [sessionA]: [{ id: "u1", role: "user", content: "旧视频提问" }],
        [sessionB]: [{ id: "u2", role: "user", content: "当前视频提问" }],
      },
      chatMessages: [{ id: "u2", role: "user", content: "当前视频提问" }],
      chatPendingByScope: { [sessionB]: true },
      chatPending: true,
      contextUsageByScope: { [sessionA]: usageA, [sessionB]: usageB },
      contextUsage: usageB,
    };

    const afterStaleRemoval = workspaceReducer(switchedToBState, {
      type: "chat_session_removed",
      chatBaseScopeKey: scopeA,
      sessionId: sessionA,
    });

    // Live Video B state must stay completely intact.
    expect(afterStaleRemoval.chatBaseScopeKey).toBe(scopeB);
    expect(afterStaleRemoval.chatScopeKey).toBe(sessionB);
    expect(afterStaleRemoval.chatMessages).toEqual(switchedToBState.chatMessages);
    expect(afterStaleRemoval.chatPending).toBe(true);
    expect(afterStaleRemoval.contextUsage).toEqual(usageB);

    // Background Video A caches must still be cleaned up and re-pointed to sessionA2.
    expect(afterStaleRemoval.chatThreads[sessionA]).toBeUndefined();
    expect(afterStaleRemoval.contextUsageByScope[sessionA]).toBeUndefined();
    expect(afterStaleRemoval.chatSessionIdsByScope[scopeA]).toBe(sessionA2);
    expect(afterStaleRemoval.chatSessionListsByScope[scopeA]).toEqual([
      { id: sessionA2, title: "视频 1 备用对话" },
    ]);
  });
});
