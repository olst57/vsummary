import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@src/local-features/workspace/localHost", () => ({
  createLocalHost: () => ({ api: { dispose: vi.fn() }, storage: window.localStorage }),
}));

vi.mock("@alpha03123/vsummary-workspace-ui", async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    WorkspaceProvider: ({ children }) => <div data-testid="workspace-provider">{children}</div>,
    WorkspaceApplication: () => <div>工作区已恢复</div>,
  };
});

// Simulate a lazy chunk request that rejects (the module factory throws on import).
vi.mock("@src/local-features/examples/ExamplePage", () => {
  throw new Error("Failed to fetch dynamically imported module: http://localhost/assets/ExamplePage.js");
});

import { App } from "@src/App";

beforeEach(() => {
  window.history.replaceState(null, "", "/#/examples/demo");
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
  window.history.replaceState(null, "", "/");
});

describe("App example chunk failure", () => {
  it("explains the chunk load failure and offers reload, retry and back actions", async () => {
    const reloadPage = vi.fn();
    render(<App reloadPage={reloadPage} />);

    const dialog = await screen.findByRole("dialog", { name: "示例加载失败" });
    expect(dialog).toHaveTextContent("示例资源加载失败");
    expect(screen.getByRole("button", { name: "返回" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "重试" })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "刷新页面" }));
    expect(reloadPage).toHaveBeenCalledTimes(1);
  });

  it("retries the rejected import on 重试 without leaving the fallback", async () => {
    const reloadPage = vi.fn();
    render(<App reloadPage={reloadPage} />);

    await screen.findByRole("dialog", { name: "示例加载失败" });
    fireEvent.click(screen.getByRole("button", { name: "重试" }));

    // The chunk is still unavailable, so the boundary re-catches with the same recovery UI.
    expect(await screen.findByRole("dialog", { name: "示例加载失败" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "刷新页面" })).toBeInTheDocument();
  });

  it("closes the example chunk failure dialog on Escape", async () => {
    render(<App reloadPage={vi.fn()} />);

    const dialog = await screen.findByRole("dialog", { name: "示例加载失败" });
    fireEvent.keyDown(dialog, { key: "Escape" });

    await waitFor(() => {
      expect(screen.queryByRole("dialog", { name: "示例加载失败" })).not.toBeInTheDocument();
    });
    expect(window.location.hash).toBe("");
  });
});
