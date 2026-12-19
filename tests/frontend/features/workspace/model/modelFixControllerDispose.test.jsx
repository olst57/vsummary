import { renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { useWorkspaceController } from "@workspace/workspace/model/useWorkspaceController";

const runtime = vi.hoisted(() => ({ current: null }));
vi.mock("@workspace/runtime/WorkspaceProvider", () => ({
  useWorkspaceRuntime: () => runtime.current,
}));

beforeEach(() => {
  window.localStorage.clear();
  runtime.current = null;
});

describe("workspace controller content action cleanup", () => {
  it("disposes durable content subscriptions when the controller unmounts", () => {
    const dispose = vi.fn();
    runtime.current = {
      host: { storage: window.localStorage },
      api: { getVideoPreviewUrl: vi.fn(), loadWorkspaceLibrary: vi.fn() },
      useDataEffects: () => {},
      createContentActions: vi.fn(() => ({ dispose })),
    };

    const { result, unmount } = renderHook(() => useWorkspaceController());
    expect(dispose).not.toHaveBeenCalled();
    expect(result.current.disposeContentActions).toBe(dispose);

    unmount();

    expect(dispose).toHaveBeenCalledTimes(1);
  });
});
