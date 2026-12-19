import { render } from "@src/testing/renderWorkspace";
import { act, fireEvent, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import ExamplePage from "@src/local-features/examples/ExamplePage";

function sample(title) {
  return {
    title,
    duration_seconds: 65,
    one_sentence_summary: "一句话概括",
    core_problem: "核心问题",
    key_takeaways: ["要点一"],
    ai_summary: { content: "AI 概括内容", citations: [] },
    chapters: [],
    knowledge_cards: [],
    transcript: [],
    mindmap: null,
  };
}

describe("ExamplePage robustness", () => {
  it("shows a load error and retries when the example loader fails", async () => {
    let attempts = 0;
    const loaders = {
      "./data/demo.json": () => {
        attempts += 1;
        if (attempts === 1) {
          return Promise.reject(new Error("network down"));
        }
        return Promise.resolve({ default: sample("示例重试成功") });
      },
    };

    render(<ExamplePage slug="demo" onClose={vi.fn()} loaders={loaders} />);

    expect(await screen.findByText("示例加载失败")).toBeInTheDocument();
    expect(screen.getByRole("alert")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "重试" }));
    expect(await screen.findByText("示例重试成功")).toBeInTheDocument();
    expect(attempts).toBe(2);
  });

  it("ignores stale loader results after the slug changes", async () => {
    let resolveSlow;
    let resolveFast;
    const loaders = {
      "./data/slow.json": () =>
        new Promise((resolve) => {
          resolveSlow = resolve;
        }),
      "./data/fast.json": () =>
        new Promise((resolve) => {
          resolveFast = resolve;
        }),
    };

    const view = render(<ExamplePage slug="slow" onClose={vi.fn()} loaders={loaders} />);
    expect(resolveSlow).toBeTypeOf("function");

    view.rerender(<ExamplePage slug="fast" onClose={vi.fn()} loaders={loaders} />);
    expect(resolveFast).toBeTypeOf("function");

    await act(async () => {
      resolveFast({ default: sample("快速示例") });
    });
    expect(await screen.findByText("快速示例")).toBeInTheDocument();

    await act(async () => {
      resolveSlow({ default: sample("慢速示例") });
    });
    expect(screen.queryByText("慢速示例")).not.toBeInTheDocument();
    expect(screen.getByText("快速示例")).toBeInTheDocument();
  });

  it("shows the missing state for unknown slugs and still closes on Escape", () => {
    const onClose = vi.fn();
    render(<ExamplePage slug="unknown-slug" onClose={onClose} loaders={{}} />);

    expect(screen.getByText("没有找到这个示例。")).toBeInTheDocument();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
