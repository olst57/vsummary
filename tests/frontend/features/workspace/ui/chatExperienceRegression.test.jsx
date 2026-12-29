import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { WorkspaceProvider } from "@workspace/runtime/WorkspaceProvider";
import { ChatDrawer } from "@workspace/workspace/ui/ChatDrawer";
import {
  WorkspaceChatPanel,
  WorkspaceChatSessionManager,
} from "@workspace/workspace/ui/WorkspaceChatPanel";
import { WorkspaceCoursewareView } from "@workspace/workspace/ui/views/WorkspaceCoursewareView";

vi.mock("@workspace/workspace/ui/shared/WorkspaceMarkdownMessage", () => ({
  WorkspaceMarkdownMessage: ({ content }) => <div data-testid="markdown-body">{content}</div>,
}));

const BASE_PANEL_PROPS = {
  selectedContextType: "video",
  activeSeries: { id: "series-1", title: "RAG 实战系列" },
  selectedVideo: { id: "video-1", title: "第一讲：架构设计", processed: true },
  activeSessionId: "video|series-1|video-1",
  chatSessions: [
    { id: "video|series-1|video-1", title: "当前话题" },
    { id: "video|series-1|video-1::2", title: "历史话题" },
  ],
  onSubmitChat: vi.fn(),
  onCancelChat: vi.fn(),
  onOpenSeekReference: vi.fn(),
  onOpenCitationReference: vi.fn(),
};

function setupScrollMetrics(element, { scrollHeight, clientHeight, scrollTop = 0 }) {
  let currentScrollHeight = scrollHeight;
  let currentClientHeight = clientHeight;
  let currentScrollTop = scrollTop;

  Object.defineProperty(element, "scrollHeight", {
    configurable: true,
    get: () => currentScrollHeight,
  });
  Object.defineProperty(element, "clientHeight", {
    configurable: true,
    get: () => currentClientHeight,
  });
  Object.defineProperty(element, "scrollTop", {
    configurable: true,
    get: () => currentScrollTop,
    set: (value) => {
      currentScrollTop = value;
    },
  });

  const scrollToSpy = vi.fn(({ top }) => {
    currentScrollTop = top;
  });
  element.scrollTo = scrollToSpy;

  return {
    setMetrics(next) {
      if (typeof next.scrollHeight === "number") currentScrollHeight = next.scrollHeight;
      if (typeof next.clientHeight === "number") currentClientHeight = next.clientHeight;
      if (typeof next.scrollTop === "number") currentScrollTop = next.scrollTop;
    },
    getScrollTop: () => currentScrollTop,
    scrollToSpy,
  };
}

function getChatHistoryScrollContainer(container) {
  const scroller = container.querySelector("div.h-full.overflow-auto");
  expect(scroller).not.toBeNull();
  return scroller;
}

describe("WorkspaceChatPanel smart auto-scroll and pause-on-scroll-up", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("auto-scrolls near bottom on new/streaming deltas, pauses on wheel-up with a scroll-to-bottom button, resumes on click, and aligns on session switch", async () => {
    const initialMessages = [
      { id: "u1", role: "user", content: "讲一下 RAG", meta: "10:00" },
      { id: "a1", role: "assistant", content: "RAG 是检索增强生成", meta: "10:00", streamingStatus: "running" },
    ];
    const { container, rerender } = render(
      <WorkspaceChatPanel {...BASE_PANEL_PROPS} chatMessages={initialMessages} chatPending />,
    );

    const scroller = getChatHistoryScrollContainer(container);
    const metrics = setupScrollMetrics(scroller, {
      scrollHeight: 1000,
      clientHeight: 400,
      scrollTop: 580, // distance = 20px <= 64px
    });

    // Wait for initial session alignment frame to settle, then establish near-bottom baseline.
    await waitFor(() => {
      expect(metrics.getScrollTop()).toBe(1000);
    });
    metrics.setMetrics({ scrollTop: 580 });
    fireEvent.scroll(scroller);
    expect(screen.queryByRole("button", { name: "回到底部" })).not.toBeInTheDocument();

    // Streaming delta grows scrollHeight while near bottom -> auto-scrolls to bottom.
    metrics.setMetrics({ scrollHeight: 1200 });
    rerender(
      <WorkspaceChatPanel
        {...BASE_PANEL_PROPS}
        chatMessages={[
          initialMessages[0],
          { ...initialMessages[1], content: "RAG 是检索增强生成，包含检索和生成两阶段。" },
        ]}
        chatPending
      />,
    );
    await waitFor(() => {
      expect(metrics.getScrollTop()).toBe(1200);
    });
    expect(screen.queryByRole("button", { name: "回到底部" })).not.toBeInTheDocument();

    // User wheels up and scrolls away from bottom (> 64px) -> pauses auto-scroll & shows button.
    fireEvent.wheel(scroller, { deltaY: -120 });
    metrics.setMetrics({ scrollTop: 300 });
    fireEvent.scroll(scroller);
    expect(screen.getByRole("button", { name: "回到底部" })).toBeInTheDocument();

    // Subsequent streaming delta must NOT snap user back to bottom while paused.
    metrics.setMetrics({ scrollHeight: 1500 });
    rerender(
      <WorkspaceChatPanel
        {...BASE_PANEL_PROPS}
        chatMessages={[
          initialMessages[0],
          { ...initialMessages[1], content: "RAG 是检索增强生成，包含检索和生成两阶段，可以显著降低幻觉。" },
        ]}
        chatPending
      />,
    );
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(metrics.getScrollTop()).toBe(300);
    expect(screen.getByRole("button", { name: "回到底部" })).toBeInTheDocument();

    // Clicking "回到底部" smooth-scrolls to bottom and resumes auto-scroll for later chunks.
    fireEvent.click(screen.getByRole("button", { name: "回到底部" }));
    expect(metrics.scrollToSpy).toHaveBeenCalledWith({ top: 1500, behavior: "smooth" });
    // Simulate browser settling at the bottom after smooth scroll.
    metrics.setMetrics({ scrollTop: 1100 });
    fireEvent.scroll(scroller);
    await waitFor(() => {
      expect(screen.queryByRole("button", { name: "回到底部" })).not.toBeInTheDocument();
    });

    metrics.setMetrics({ scrollHeight: 1750 });
    rerender(
      <WorkspaceChatPanel
        {...BASE_PANEL_PROPS}
        chatMessages={[
          initialMessages[0],
          { ...initialMessages[1], content: "RAG 最终结论。", streamingStatus: "completed" },
        ]}
        chatPending={false}
      />,
    );
    await waitFor(() => {
      expect(metrics.getScrollTop()).toBe(1750);
    });

    // Scroll up again, then switch activeSessionId -> resets to bottom and hides button.
    fireEvent.wheel(scroller, { deltaY: -120 });
    metrics.setMetrics({ scrollTop: 200 });
    fireEvent.scroll(scroller);
    expect(screen.getByRole("button", { name: "回到底部" })).toBeInTheDocument();

    metrics.setMetrics({ scrollHeight: 900 });
    rerender(
      <WorkspaceChatPanel
        {...BASE_PANEL_PROPS}
        activeSessionId="video|series-1|video-1::2"
        chatMessages={[
          { id: "u-s2", role: "user", content: "另一个话题", meta: "09:00" },
          { id: "a-s2", role: "assistant", content: "历史回复", meta: "09:01" },
        ]}
        chatPending={false}
      />,
    );
    await waitFor(() => {
      expect(metrics.getScrollTop()).toBe(900);
    });
    await waitFor(() => {
      expect(screen.queryByRole("button", { name: "回到底部" })).not.toBeInTheDocument();
    });
  });
});

describe("WorkspaceChatPanel trace cards, prompts, and contextUsage", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("hides engineering jargon (图节点, stage.nodeId, raw toolName) while preserving status indicators and seek-reference action", () => {
    const onOpenSeekReference = vi.fn();
    const messages = [
      {
        id: "thought-running",
        role: "assistant",
        kind: "thought-trace",
        content: "执行中",
        meta: "助手 • 图节点执行中",
        thoughtTrace: {
          status: "running",
          summary: "",
          durationMs: 420,
          stages: [
            {
              id: "s1",
              nodeId: "build_video_context",
              label: "build_video_context",
              status: "completed",
              durationMs: 120,
            },
            {
              id: "s2",
              nodeId: "plan_and_execute_video_actions",
              label: "plan_and_execute_video_actions",
              status: "running",
              durationMs: null,
            },
          ],
        },
      },
      {
        id: "thought-failed",
        role: "assistant",
        kind: "thought-trace",
        content: "执行失败",
        meta: "助手 • 执行失败",
        thoughtTrace: {
          status: "failed",
          summary: "请求超时",
          stages: [{ id: "sf1", nodeId: "answer", label: "answer", status: "failed", durationMs: 300 }],
        },
      },
      {
        id: "thought-cancelled",
        role: "assistant",
        kind: "thought-trace",
        content: "已中断",
        meta: "助手 • 已中断",
        thoughtTrace: {
          status: "cancelled",
          summary: "已取消",
          stages: [{ id: "sc1", nodeId: "retrieve_evidence", label: "retrieve_evidence", status: "cancelled" }],
        },
      },
      {
        id: "tool-running",
        role: "assistant",
        kind: "tool-trace",
        content: "正在调用 1 个工具",
        meta: "助手 • 工具链",
        toolTrace: {
          status: "running",
          steps: [{ id: "t1", toolName: "video_seek", label: "video_seek", status: "running" }],
        },
      },
      {
        id: "tool-failed",
        role: "assistant",
        kind: "tool-trace",
        content: "工具调用失败",
        meta: "助手 • 工具链失败",
        toolTrace: {
          status: "failed",
          steps: [{ id: "t2", toolName: "open_notes", label: "open_notes", status: "failed" }],
        },
      },
      {
        id: "tool-cancelled",
        role: "assistant",
        kind: "tool-trace",
        content: "工具调用已中断",
        meta: "助手 • 工具链已中断",
        toolTrace: {
          status: "cancelled",
          steps: [{ id: "t3", toolName: "unknown_custom_tool", label: "unknown_custom_tool", status: "cancelled" }],
        },
      },
      {
        id: "seek-1",
        role: "assistant",
        kind: "seek-reference",
        content: "已找到相关视频片段",
        meta: "助手 • 证据定位",
        seekReference: {
          seconds: 75,
          endSeconds: 95,
          chapterTitle: "RAG 检索流程",
          query: "RAG",
          matchedText: "本段重点讲解 RAG 检索与重排过程。",
        },
      },
    ];

    const { container } = render(
      <WorkspaceChatPanel
        {...BASE_PANEL_PROPS}
        chatMessages={messages}
        onOpenSeekReference={onOpenSeekReference}
      />,
    );

    const text = container.textContent ?? "";
    expect(text).not.toContain("图节点");
    expect(text).not.toContain("工具链");
    expect(text).not.toContain("build_video_context");
    expect(text).not.toContain("plan_and_execute_video_actions");
    expect(text).not.toContain("retrieve_evidence");
    expect(text).not.toContain("video_seek");
    expect(text).not.toContain("open_notes");
    expect(text).not.toContain("unknown_custom_tool");

    // Friendly Chinese labels and clear running/failed/cancelled badges are present.
    expect(text).toContain("读取视频内容");
    expect(text).toContain("规划并执行操作");
    expect(text).toContain("正在定位视频片段");
    expect(text).toContain("打开笔记失败");
    expect(text).toContain("执行操作");
    expect(screen.getAllByText("进行中").length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText("执行中").length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText("失败").length).toBeGreaterThanOrEqual(2);
    expect(screen.getAllByText("已中断").length).toBeGreaterThanOrEqual(2);

    // Seek reference jump button works while collapsed and expands matched snippet on toggle.
    const seekButton = screen.getByRole("button", { name: "跳到视频定位" });
    fireEvent.click(seekButton);
    expect(onOpenSeekReference).toHaveBeenCalledTimes(1);
    expect(onOpenSeekReference).toHaveBeenCalledWith(expect.objectContaining({ seconds: 75, endSeconds: 95 }));

    expect(screen.queryByText("本段重点讲解 RAG 检索与重排过程。")).not.toBeInTheDocument();
    const expandButton = screen.getByRole("button", { name: /已定位 .*RAG 检索流程/ });
    fireEvent.click(expandButton);
    expect(screen.getByText("本段重点讲解 RAG 检索与重排过程。")).toBeInTheDocument();
  });

  it("switches suggested prompts between video and series scopes without overpromising unsupported capabilities", () => {
    const onDraftChange = vi.fn();
    const { rerender } = render(
      <WorkspaceChatPanel
        {...BASE_PANEL_PROPS}
        selectedContextType="video"
        chatMessages={[]}
        onDraftChange={onDraftChange}
      />,
    );

    expect(screen.getByText("总结核心结论")).toBeInTheDocument();
    expect(screen.getByText("定位视频片段")).toBeInTheDocument();
    expect(screen.getByText("打开笔记面板")).toBeInTheDocument();
    expect(screen.queryByText("提取系列主题")).not.toBeInTheDocument();
    expect(document.body.textContent ?? "").not.toContain("自动帮你写笔记");

    fireEvent.click(screen.getByRole("button", { name: /打开笔记面板/ }));
    expect(onDraftChange).toHaveBeenCalledWith("帮我打开笔记面板，方便我整理这个视频的要点");

    rerender(
      <WorkspaceChatPanel
        {...BASE_PANEL_PROPS}
        selectedContextType="series"
        chatMessages={[]}
        onDraftChange={onDraftChange}
      />,
    );

    expect(screen.getByText("提取系列主题")).toBeInTheDocument();
    expect(screen.getByText("梳理学习顺序")).toBeInTheDocument();
    expect(screen.queryByText("打开笔记面板")).not.toBeInTheDocument();
  });

  it("renders contextUsage for zero, sub-1%, normal, warning, and blocking levels and hides it cleanly when absent", () => {
    const { rerender } = render(
      <WorkspaceChatPanel {...BASE_PANEL_PROPS} contextUsage={null} />,
    );
    expect(screen.queryByText(/上下文 /)).not.toBeInTheDocument();

    rerender(
      <WorkspaceChatPanel
        {...BASE_PANEL_PROPS}
        contextUsage={{
          usagePercent: 0,
          estimatedTotalTokens: 0,
          windowTokens: 1_000_000,
          level: "normal",
        }}
      />,
    );
    const zeroBadge = screen.getByText("上下文 0%");
    expect(zeroBadge).toHaveAttribute("title", expect.stringContaining("上下文占用 0%"));

    rerender(
      <WorkspaceChatPanel
        {...BASE_PANEL_PROPS}
        contextUsage={{
          usagePercent: 0.35,
          estimatedTotalTokens: 3500,
          windowTokens: 1_000_000,
          level: "normal",
        }}
      />,
    );
    const subOneBadge = screen.getByText("上下文 <1%");
    expect(subOneBadge).toHaveAttribute("data-context-usage-level", "normal");
    expect(subOneBadge).toHaveAttribute("title", expect.stringContaining("上下文占用 <1%"));
    expect(subOneBadge).toHaveAttribute("title", expect.stringContaining("3.5k / 1.0M tokens"));

    rerender(
      <WorkspaceChatPanel
        {...BASE_PANEL_PROPS}
        contextUsage={{
          usagePercent: 0,
          estimatedTotalTokens: 40,
          windowTokens: 1_000_000,
          level: "normal",
        }}
      />,
    );
    expect(screen.getByText("上下文 <1%")).toBeInTheDocument();

    rerender(
      <WorkspaceChatPanel
        {...BASE_PANEL_PROPS}
        contextUsage={{
          usagePercent: 24.4,
          estimatedTotalTokens: 31200,
          windowTokens: 128000,
          level: "normal",
        }}
      />,
    );
    const normalBadge = screen.getByText("上下文 24%");
    expect(normalBadge).toHaveAttribute("data-context-usage-level", "normal");
    expect(normalBadge).toHaveAttribute("title", expect.stringContaining("31.2k / 128.0k tokens"));

    rerender(
      <WorkspaceChatPanel
        {...BASE_PANEL_PROPS}
        contextUsage={{
          usagePercent: 78,
          estimatedTotalTokens: 100000,
          windowTokens: 128000,
          level: "warning",
        }}
        contextUsageLoading
      />,
    );
    const warningBadge = screen.getByText("上下文 78%");
    expect(warningBadge).toHaveAttribute("data-context-usage-level", "warning");
    expect(warningBadge.className).toContain("text-warning");
    expect(warningBadge.className).toContain("opacity-65");

    rerender(
      <WorkspaceChatPanel
        {...BASE_PANEL_PROPS}
        contextUsage={{
          usagePercent: 96,
          estimatedTotalTokens: 123000,
          windowTokens: 128000,
          level: "blocking",
        }}
      />,
    );
    const blockingBadge = screen.getByText("上下文 96%");
    expect(blockingBadge).toHaveAttribute("data-context-usage-level", "blocking");
    expect(blockingBadge.className).toContain("text-danger");
    expect(blockingBadge).toHaveAttribute("title", expect.stringContaining("接近上下文上限"));
  });
});

describe("ChatDrawer non-modal behavior, topbar session actions, fullWidth overflow, and Escape layering", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("renders non-modally without a fullscreen click-to-close backdrop and exposes direct session controls with proper disabled states", async () => {
    const onClose = vi.fn();
    const onStartNewChat = vi.fn();
    const onSelectChatSession = vi.fn();
    let resolveClear;
    const onClearChat = vi.fn(
      () =>
        new Promise((resolve) => {
          resolveClear = resolve;
        }),
    );
    const onWorkspaceClick = vi.fn();

    const { container, rerender } = render(
      <div>
        <button type="button" onClick={onWorkspaceClick}>
          主工作区按钮
        </button>
        <ChatDrawer
          isOpen
          onClose={onClose}
          width={480}
          onWidthChange={vi.fn()}
          {...BASE_PANEL_PROPS}
          chatSessions={[{ id: "video|series-1|video-1", title: "话题一" }]}
          activeSessionId="video|series-1|video-1"
          chatMessages={[{ id: "assistant-welcome", role: "assistant", content: "欢迎" }]}
          chatPending={false}
          onStartNewChat={onStartNewChat}
          onSelectChatSession={onSelectChatSession}
          onClearChat={onClearChat}
        />
      </div>,
    );

    const dialog = screen.getByRole("dialog", { name: "分析助手" });
    expect(dialog).toHaveAttribute("aria-modal", "false");
    // Must sit below the top WorkspaceToolbar so toolbar controls remain accessible.
    expect(dialog.className).toContain("top-14");
    expect(dialog.className).toContain("md:top-[68px]");
    // Must not render a fullscreen fixed inset-0 backdrop that blocks main workspace clicks.
    expect(container.querySelector(".fixed.inset-0")).toBeNull();

    // Clicking outside workspace element works normally and never closes the drawer.
    fireEvent.click(screen.getByRole("button", { name: "主工作区按钮" }));
    expect(onWorkspaceClick).toHaveBeenCalledTimes(1);
    expect(onClose).not.toHaveBeenCalled();

    // Topbar exposes 新建对话, 清空当前对话, and 切换话题 trigger directly.
    const newChatBtn = screen.getByRole("button", { name: "新建对话" });
    const clearBtn = screen.getByRole("button", { name: "清空当前对话" });
    const switchTrigger = screen.getByRole("button", { name: "展开对话管理" });
    expect(newChatBtn).toBeEnabled();
    // Single empty session (welcome-only, not pending) disables clear button.
    expect(clearBtn).toBeDisabled();

    fireEvent.click(newChatBtn);
    expect(onStartNewChat).toHaveBeenCalledTimes(1);

    // Open session switcher popover: Escape should close popover first without closing ChatDrawer.
    fireEvent.click(switchTrigger);
    expect(screen.getByRole("listbox", { name: "切换对话" })).toBeInTheDocument();
    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() => {
      expect(screen.queryByRole("listbox", { name: "切换对话" })).not.toBeInTheDocument();
    });
    expect(onClose).not.toHaveBeenCalled();

    // Next Escape closes the drawer itself.
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);

    // Rerender with real messages -> clear button becomes enabled, disables while clearing, and re-enables after.
    rerender(
      <div>
        <button type="button" onClick={onWorkspaceClick}>
          主工作区按钮
        </button>
        <ChatDrawer
          isOpen
          onClose={onClose}
          width={480}
          onWidthChange={vi.fn()}
          {...BASE_PANEL_PROPS}
          chatSessions={[
            { id: "video|series-1|video-1", title: "话题一" },
            { id: "video|series-1|video-1::2", title: "话题二" },
          ]}
          activeSessionId="video|series-1|video-1"
          chatMessages={[
            { id: "u1", role: "user", content: "测试问题", meta: "10:00" },
          ]}
          chatPending={false}
          onStartNewChat={onStartNewChat}
          onSelectChatSession={onSelectChatSession}
          onClearChat={onClearChat}
        />
      </div>,
    );

    const enabledClearBtn = screen.getByRole("button", { name: "清空当前对话" });
    expect(enabledClearBtn).toBeEnabled();
    fireEvent.click(enabledClearBtn);
    expect(onClearChat).toHaveBeenCalledTimes(1);
    expect(enabledClearBtn).toBeDisabled();

    // Double-click during loading must not re-invoke onClearChat.
    fireEvent.click(enabledClearBtn);
    expect(onClearChat).toHaveBeenCalledTimes(1);

    await act(async () => {
      resolveClear();
    });
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "清空当前对话" })).toBeEnabled();
    });
  });

  it("applies fullWidth overflow protection and respects escapeDisabled", () => {
    const onClose = vi.fn();
    render(
      <ChatDrawer
        isOpen
        fullWidth
        escapeDisabled
        onClose={onClose}
        width={9999}
        onWidthChange={vi.fn()}
        {...BASE_PANEL_PROPS}
      />,
    );

    const dialog = screen.getByRole("dialog", { name: "分析助手" });
    expect(dialog).toHaveAttribute("aria-modal", "true");
    expect(dialog.className).toContain("inset-0");
    expect(dialog.className).toContain("max-w-full");
    expect(dialog.style.width).toBe("100%");
    expect(dialog.style.maxWidth).toBe("100vw");
    expect(screen.queryByRole("separator")).not.toBeInTheDocument();

    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClose).not.toHaveBeenCalled();
  });

  it("re-exports WorkspaceChatSessionManager from WorkspaceChatPanel and disables clear when activeSessionId is missing", () => {
    const onClearChat = vi.fn();
    render(
      <WorkspaceChatSessionManager
        chatSessions={[]}
        activeSessionId={null}
        onClearChat={onClearChat}
        onStartNewChat={vi.fn()}
      />,
    );

    const clearBtn = screen.getByRole("button", { name: "清空当前对话" });
    expect(clearBtn).toBeDisabled();
    fireEvent.click(clearBtn);
    expect(onClearChat).not.toHaveBeenCalled();
  });

  it("allows courseware slide arrow navigation when non-modal ChatDrawer is open, suppresses when focused inside drawer or modal, and keeps Escape closing drawer first", async () => {
    const onCloseDrawer = vi.fn();
    const deck = {
      slides: [
        { id: "s1", ordinal: 1, start_seconds: 10, end_seconds: 25, image_url: "/slide-1.png", chapter_title: "第一页幻灯片" },
        { id: "s2", ordinal: 2, start_seconds: 25, end_seconds: 40, image_url: "/slide-2.png", chapter_title: "第二页幻灯片" },
      ],
    };
    const testHost = {
      api: {
        fetchJson: vi.fn(async () => deck),
        resourceUrl: (url) => url,
        dispose: vi.fn(),
      },
      storage: {
        getItem: () => null,
        setItem: () => {},
        removeItem: () => {},
      },
      features: {},
    };

    const { rerender } = render(
      <WorkspaceProvider host={testHost}>
        <div>
          <WorkspaceCoursewareView
            seriesId="series-1"
            videoId="video-1"
            tools={{ courseware: { available: true, generated: true, status: "ready" } }}
            onGenerate={vi.fn()}
            onSeek={vi.fn()}
          />
          <ChatDrawer
            isOpen
            onClose={onCloseDrawer}
            width={480}
            onWidthChange={vi.fn()}
            {...BASE_PANEL_PROPS}
          />
        </div>
      </WorkspaceProvider>,
    );

    await screen.findByText("共 2 页课件");
    // Open slide 1 in big-slide reading view.
    fireEvent.click(screen.getByAltText("课件第 1 页").closest("button"));
    expect(screen.getByText(/当前第 1 页/)).toBeInTheDocument();

    // Focus is outside the non-modal drawer -> ArrowRight flips to slide 2.
    fireEvent.keyDown(document.body, { key: "ArrowRight" });
    expect(screen.getByText(/当前第 2 页/)).toBeInTheDocument();

    // Focus inside the drawer composer -> ArrowLeft must NOT flip back to slide 1.
    const composer = screen.getByPlaceholderText("向 AI 助手提问或下达指令...");
    composer.focus();
    fireEvent.keyDown(composer, { key: "ArrowLeft" });
    expect(screen.getByText(/当前第 2 页/)).toBeInTheDocument();

    // Escape still closes ChatDrawer first without closing the courseware big-slide view.
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onCloseDrawer).toHaveBeenCalledTimes(1);
    expect(screen.getByText(/当前第 2 页/)).toBeInTheDocument();

    // Modal ChatDrawer (fullWidth, aria-modal="true") suppresses arrow keys even from document.body.
    rerender(
      <WorkspaceProvider host={testHost}>
        <div>
          <WorkspaceCoursewareView
            seriesId="series-1"
            videoId="video-1"
            tools={{ courseware: { available: true, generated: true, status: "ready" } }}
            onGenerate={vi.fn()}
            onSeek={vi.fn()}
          />
          <ChatDrawer
            isOpen
            fullWidth
            onClose={onCloseDrawer}
            width={480}
            onWidthChange={vi.fn()}
            {...BASE_PANEL_PROPS}
          />
        </div>
      </WorkspaceProvider>,
    );
    fireEvent.keyDown(document.body, { key: "ArrowLeft" });
    expect(screen.getByText(/当前第 2 页/)).toBeInTheDocument();
  });
});
