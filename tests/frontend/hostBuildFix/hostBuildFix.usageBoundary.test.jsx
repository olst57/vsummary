import { render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@workspace/workspace/ui/WorkspaceUsageAnalytics", () => ({
  WorkspaceUsageAnalytics: ({ range }) => {
    if (range === "7d") {
      throw new Error("Failed to fetch dynamically imported module: WorkspaceUsageAnalytics.js");
    }
    return <div data-testid="usage-analytics-stub">range:{range}</div>;
  },
}));

import { WorkspaceUsagePage } from "@workspace/workspace/ui/WorkspaceUsagePage";

const baseProps = {
  usage: {},
  loading: false,
  error: null,
  onChangeRange: vi.fn(),
  onClose: vi.fn(),
};

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("WorkspaceUsagePage analytics chunk boundary", () => {
  it("keeps the usage modal usable when the analytics chunk fails to load", async () => {
    render(<WorkspaceUsagePage {...baseProps} range="7d" />);

    expect(await screen.findByText("用量统计加载失败")).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent("资源文件加载失败");
    expect(screen.getByRole("button", { name: "刷新页面" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "API 用量统计" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "关闭面板" })).toBeInTheDocument();
  });

  it("resets the analytics boundary when the usage range changes", async () => {
    const { rerender } = render(<WorkspaceUsagePage {...baseProps} range="7d" />);
    expect(await screen.findByText("用量统计加载失败")).toBeInTheDocument();

    rerender(<WorkspaceUsagePage {...baseProps} range="30d" />);

    const analytics = await screen.findByTestId("usage-analytics-stub");
    expect(analytics).toHaveTextContent("range:30d");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });
});
