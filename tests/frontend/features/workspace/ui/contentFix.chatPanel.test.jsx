import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { WorkspaceChatPanel } from "@workspace/workspace/ui/WorkspaceChatPanel";

const markdownMock = vi.hoisted(() => ({ shouldThrow: false, renders: [] }));

vi.mock("@workspace/workspace/ui/shared/WorkspaceMarkdownMessage", () => ({
  WorkspaceMarkdownMessage: (props) => {
    markdownMock.renders.push(props.content);
    if (markdownMock.shouldThrow) {
      throw new Error("Failed to fetch dynamically imported module");
    }
    return <div data-testid="markdown-ok">{props.content}</div>;
  },
}));

const baseProps = {
  selectedContextType: "video",
  activeSeries: { id: "series-1", title: "课程" },
  selectedVideo: { id: "video-1", title: "第一讲", processed: true },
  onSubmitChat: vi.fn(),
};

function renderPanel(overrides = {}) {
  return render(<WorkspaceChatPanel {...baseProps} {...overrides} />);
}

describe("WorkspaceChatPanel composer IME handling", () => {
  afterEach(() => {
    markdownMock.shouldThrow = false;
    markdownMock.renders = [];
    vi.restoreAllMocks();
  });

  it("does not submit on Enter while an IME composition is in progress", () => {
    const onSubmitChat = vi.fn();
    renderPanel({ onSubmitChat });

    const textarea = screen.getByPlaceholderText("向 AI 助手提问或下达指令...");
    fireEvent.change(textarea, { target: { value: "你好" } });

    fireEvent.keyDown(textarea, { key: "Enter", keyCode: 229 });
    expect(onSubmitChat).not.toHaveBeenCalled();
    expect(textarea).toHaveValue("你好");

    fireEvent.keyDown(textarea, { key: "Enter", isComposing: true });
    expect(onSubmitChat).not.toHaveBeenCalled();

    fireEvent.keyDown(textarea, { key: "Enter", shiftKey: true });
    expect(onSubmitChat).not.toHaveBeenCalled();

    fireEvent.keyDown(textarea, { key: "Enter" });
    expect(onSubmitChat).toHaveBeenCalledWith("你好");
  });
});

describe("WorkspaceChatPanel markdown error boundary", () => {
  afterEach(() => {
    markdownMock.shouldThrow = false;
    markdownMock.renders = [];
    vi.restoreAllMocks();
  });

  it("shows the message plain text when markdown rendering fails and keeps the composer", async () => {
    markdownMock.shouldThrow = true;
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    renderPanel({
      chatMessages: [
        { id: "a1", role: "assistant", content: "**加粗** 纯文本", meta: "刚刚" },
      ],
    });

    await waitFor(() => {
      expect(errorSpy).toHaveBeenCalled();
    });
    expect(screen.getByText("**加粗** 纯文本")).toBeInTheDocument();
    expect(screen.queryByTestId("markdown-ok")).not.toBeInTheDocument();
    expect(screen.getByPlaceholderText("向 AI 助手提问或下达指令...")).toBeInTheDocument();
  });

  it("retries markdown rendering when the streaming status changes", async () => {
    markdownMock.shouldThrow = true;
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const running = { id: "a1", role: "assistant", content: "回答", meta: "刚刚", streamingStatus: "running" };
    const { rerender } = renderPanel({ chatMessages: [running] });

    await waitFor(() => {
      expect(errorSpy).toHaveBeenCalled();
    });
    expect(screen.getByText("回答")).toBeInTheDocument();
    expect(screen.queryByTestId("markdown-ok")).not.toBeInTheDocument();

    markdownMock.shouldThrow = false;
    rerender(<WorkspaceChatPanel {...baseProps} chatMessages={[{ ...running, streamingStatus: "completed" }]} />);

    await waitFor(() => {
      expect(screen.getByTestId("markdown-ok")).toHaveTextContent("回答");
    });
  });

  it("skips re-rendering memoized messages while typing and updates only the changed message", async () => {
    const messages = [
      { id: "u1", role: "user", content: "问题", meta: "10:00" },
      { id: "a1", role: "assistant", content: "回答一", meta: "10:01" },
      { id: "u2", role: "user", content: "追问", meta: "10:02" },
      { id: "a2", role: "assistant", content: "回答二", meta: "10:03" },
    ];
    const { rerender } = renderPanel({ chatMessages: messages });

    await waitFor(() => {
      expect(markdownMock.renders).toEqual(["回答一", "回答二"]);
    });

    const textarea = screen.getByPlaceholderText("向 AI 助手提问或下达指令...");
    fireEvent.change(textarea, { target: { value: "a" } });
    fireEvent.change(textarea, { target: { value: "ab" } });
    expect(markdownMock.renders).toEqual(["回答一", "回答二"]);

    const streaming = [...messages];
    streaming[3] = { ...messages[3], content: "回答二更新", streamingStatus: "running" };
    rerender(<WorkspaceChatPanel {...baseProps} chatMessages={streaming} />);
    await waitFor(() => {
      expect(markdownMock.renders).toEqual(["回答一", "回答二", "回答二更新"]);
    });
  });
});
