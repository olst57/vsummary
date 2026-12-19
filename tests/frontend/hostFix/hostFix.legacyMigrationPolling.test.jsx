import { render } from "@src/testing/renderWorkspace";
import { act, fireEvent, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { WorkspaceLegacyMigrationPanel } from "@src/local-features/workspace/ui/WorkspaceLegacyMigrationPanel";

const preview = {
  source_root: "E:\\old-vsummary",
  series: [{ name: "演示系列", mode: "copy", effective_mode: "copy", media: [{}], external: [] }],
  total_videos: 1,
  copy_bytes: 1024,
  target_free_bytes: 1024 * 1024,
  data: [],
  warnings: [],
};

async function flush() {
  await act(async () => {
    for (let index = 0; index < 8; index += 1) {
      await Promise.resolve();
    }
  });
}

afterEach(() => {
  vi.useRealTimers();
});

describe("WorkspaceLegacyMigrationPanel polling", () => {
  it("waits for each poll to settle before scheduling the next and stops on a terminal status", async () => {
    vi.useFakeTimers();
    let resolveFirstPoll;
    const firstPoll = new Promise((resolve) => {
      resolveFirstPoll = resolve;
    });
    const onLoadRun = vi
      .fn()
      .mockReturnValueOnce(firstPoll)
      .mockResolvedValueOnce({
        id: "run-1",
        status: "completed",
        total_videos: 1,
        verified_videos: 1,
        removed_videos: 0,
      });
    const onCreateRun = vi.fn().mockResolvedValue({ id: "run-1", status: "ready" });
    const onStartRun = vi.fn().mockResolvedValue({
      id: "run-1",
      status: "running",
      total_videos: 1,
      verified_videos: 0,
      removed_videos: 0,
    });

    render(
      <WorkspaceLegacyMigrationPanel
        onSelectSource={vi.fn().mockResolvedValue({ path: "E:\\old-vsummary" })}
        onInspect={vi.fn().mockResolvedValue(preview)}
        onCreateRun={onCreateRun}
        onStartRun={onStartRun}
        onLoadRun={onLoadRun}
        onLoadLatestRun={vi.fn().mockResolvedValue(null)}
        onCancelRun={vi.fn()}
      />,
    );
    await flush();

    fireEvent.click(screen.getByRole("button", { name: "选择旧版目录" }));
    await flush();
    expect(screen.getByText("演示系列")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: /我了解/ }));
    fireEvent.click(screen.getByRole("button", { name: "开始迁移" }));
    await flush();

    expect(screen.getByText("迁移状态：迁移中")).toBeTruthy();
    expect(onLoadRun).not.toHaveBeenCalled();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(800);
    });
    expect(onLoadRun).toHaveBeenCalledTimes(1);

    // The previous poll has not settled, so no overlapping poll may start.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2400);
    });
    expect(onLoadRun).toHaveBeenCalledTimes(1);

    await act(async () => {
      resolveFirstPoll({
        id: "run-1",
        status: "running",
        total_videos: 1,
        verified_videos: 0,
        removed_videos: 0,
      });
      await Promise.resolve();
      await Promise.resolve();
    });

    // Still running: the next poll is scheduled only after the previous settled.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(799);
    });
    expect(onLoadRun).toHaveBeenCalledTimes(1);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(onLoadRun).toHaveBeenCalledTimes(2);

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(screen.getByText("迁移状态：已完成")).toBeTruthy();

    // Terminal status: polling stops.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000);
    });
    expect(onLoadRun).toHaveBeenCalledTimes(2);
  });
});
