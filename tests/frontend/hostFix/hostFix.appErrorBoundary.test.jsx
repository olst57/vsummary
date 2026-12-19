import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mockState = vi.hoisted(() => ({ appShouldThrow: true, exampleShouldThrow: false }));

vi.mock("@src/local-features/workspace/localHost", () => ({
  createLocalHost: () => ({ api: { dispose: vi.fn() }, storage: window.localStorage }),
}));

vi.mock("@alpha03123/vsummary-workspace-ui", async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    WorkspaceProvider: ({ children }) => <div data-testid="workspace-provider">{children}</div>,
    WorkspaceApplication: () => {
      if (mockState.appShouldThrow) {
        throw new Error("workspace exploded");
      }
      return <div>工作区已恢复</div>;
    },
  };
});

vi.mock("@src/local-features/examples/ExamplePage", () => ({
  default: ({ slug }) => {
    if (mockState.exampleShouldThrow) {
      throw new Error(`example ${slug} exploded`);
    }
    return <div>示例内容 {slug}</div>;
  },
}));

import { App } from "@src/App";

beforeEach(() => {
  mockState.appShouldThrow = true;
  mockState.exampleShouldThrow = false;
  window.history.replaceState(null, "", "/");
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
  window.history.replaceState(null, "", "/");
});

describe("App error boundaries", () => {
  it("shows the full-page error boundary when the workspace app throws and recovers on retry", async () => {
    render(<App />);

    expect(screen.getByRole("alert")).toHaveTextContent("页面出现错误");
    expect(screen.getByText("workspace exploded")).toBeInTheDocument();

    mockState.appShouldThrow = false;
    fireEvent.click(screen.getByRole("button", { name: "重试" }));

    expect(await screen.findByText("工作区已恢复")).toBeInTheDocument();
  });

  it("keeps a back/retry fallback around a broken example and clearing the hash closes it", async () => {
    mockState.appShouldThrow = false;
    mockState.exampleShouldThrow = true;
    window.history.replaceState(null, "", "/#/examples/demo");

    render(<App />);

    const dialog = await screen.findByRole("dialog", { name: "示例加载失败" });
    expect(dialog).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent("示例加载失败");
    expect(screen.getByRole("button", { name: "重试" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "刷新页面" })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "返回" }));

    await waitFor(() => {
      expect(screen.queryByRole("dialog", { name: "示例加载失败" })).not.toBeInTheDocument();
    });
    expect(window.location.hash).toBe("");
    expect(screen.getByText("工作区已恢复")).toBeInTheDocument();
  });

  it("recovers a broken example when 重试 is clicked", async () => {
    mockState.appShouldThrow = false;
    mockState.exampleShouldThrow = true;
    window.history.replaceState(null, "", "/#/examples/demo");

    render(<App />);

    await screen.findByRole("dialog", { name: "示例加载失败" });
    mockState.exampleShouldThrow = false;
    fireEvent.click(screen.getByRole("button", { name: "重试" }));

    expect(await screen.findByText("示例内容 demo")).toBeInTheDocument();
    expect(screen.queryByRole("dialog", { name: "示例加载失败" })).not.toBeInTheDocument();
  });

  it("closes the example error dialog on Escape", async () => {
    mockState.appShouldThrow = false;
    mockState.exampleShouldThrow = true;
    window.history.replaceState(null, "", "/#/examples/demo");

    render(<App />);

    const dialog = await screen.findByRole("dialog", { name: "示例加载失败" });
    fireEvent.keyDown(dialog, { key: "Escape" });

    await waitFor(() => {
      expect(screen.queryByRole("dialog", { name: "示例加载失败" })).not.toBeInTheDocument();
    });
    expect(window.location.hash).toBe("");
    expect(screen.getByText("工作区已恢复")).toBeInTheDocument();
  });
});
