import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { WorkspaceProvider } from "@alpha03123/vsummary-workspace-ui";
import { LocalVersionBadge } from "../../src/frontend/src/local-features/workspace/ui/LocalVersionBadge";

function desktopBridge(version) {
  return {
    isDesktop: vi.fn(() => true),
    getRuntimeInfo: vi.fn(async () => (version === undefined ? null : { version })),
  };
}

describe("LocalVersionBadge", () => {
  it("renders nothing while the update status is loading", () => {
    const api = { loadApplicationUpdateStatus: vi.fn(() => new Promise(() => {})) };
    const { container } = render(<LocalVersionBadge api={api} bridge={desktopBridge("v0.6.3")} />);

    expect(container).toBeEmptyDOMElement();
  });

  it("falls back to the desktop version when the update check rejects", async () => {
    const api = {
      loadApplicationUpdateStatus: vi.fn(() => Promise.reject(new Error("HTTP 503"))),
    };
    const bridge = desktopBridge("v0.6.3");
    render(<LocalVersionBadge api={api} bridge={bridge} />);

    expect(await screen.findByText("v0.6.3")).toBeInTheDocument();
    expect(screen.queryByText("Source")).not.toBeInTheDocument();
    expect(screen.getByTitle("无法检查更新，当前版本 v0.6.3")).toBeInTheDocument();
    expect(bridge.getRuntimeInfo).toHaveBeenCalledTimes(1);
  });

  it("handles a synchronous API failure without an unhandled rejection", async () => {
    const api = {
      loadApplicationUpdateStatus: vi.fn(() => {
        throw new Error("boom");
      }),
    };
    const bridge = desktopBridge("v0.6.3");
    render(<LocalVersionBadge api={api} bridge={bridge} />);

    expect(await screen.findByText("v0.6.3")).toBeInTheDocument();
  });

  it("renders nothing after a failure outside the desktop shell", async () => {
    const api = {
      loadApplicationUpdateStatus: vi.fn(() => Promise.reject(new Error("offline"))),
    };
    const bridge = { isDesktop: vi.fn(() => false), getRuntimeInfo: vi.fn() };
    const { container } = render(<LocalVersionBadge api={api} bridge={bridge} />);

    await waitFor(() => expect(bridge.isDesktop).toHaveBeenCalled());
    expect(bridge.getRuntimeInfo).not.toHaveBeenCalled();
    expect(container).toBeEmptyDOMElement();
  });

  it("renders nothing when the desktop shell has no version", async () => {
    const api = {
      loadApplicationUpdateStatus: vi.fn(() => Promise.reject(new Error("offline"))),
    };
    const bridge = desktopBridge(undefined);
    const { container } = render(<LocalVersionBadge api={api} bridge={bridge} />);

    await waitFor(() => expect(bridge.getRuntimeInfo).toHaveBeenCalled());
    expect(container).toBeEmptyDOMElement();
  });

  it("keeps Source for a genuine source installation", async () => {
    const api = {
      loadApplicationUpdateStatus: vi.fn(async () => ({
        installationKind: "source",
        currentVersion: "0.0.0",
        updateAvailable: false,
      })),
    };
    render(<LocalVersionBadge api={api} bridge={desktopBridge("v0.6.3")} />);

    expect(await screen.findByText("Source")).toBeInTheDocument();
    expect(screen.getByTitle("当前为源码运行模式，不参与版本更新检查")).toBeInTheDocument();
  });

  it("shows the running Pack version when no update is available", async () => {
    const api = {
      loadApplicationUpdateStatus: vi.fn(async () => ({
        installationKind: "pack",
        currentVersion: "v0.6.3",
        updateAvailable: false,
      })),
    };
    render(<LocalVersionBadge api={api} bridge={desktopBridge("v0.6.3")} />);

    expect(await screen.findByText("v0.6.3")).toBeInTheDocument();
    expect(screen.getByTitle("当前已是最新版本 v0.6.3")).toBeInTheDocument();
  });

  it("offers the update action when one is available", async () => {
    const api = {
      loadApplicationUpdateStatus: vi.fn(async () => ({
        installationKind: "pack",
        currentVersion: "v0.6.3",
        updateAvailable: true,
      })),
    };
    render(<LocalVersionBadge api={api} bridge={desktopBridge("v0.6.3")} />);

    const button = await screen.findByRole("button", { name: /发现新版本/ });
    expect(button).toHaveTextContent("v0.6.3");
  });

  it("portals UpdateNotice to document.body above ChatDrawer (z-[55]) and dismisses cleanly on Escape", () => {
    const originalInnerWidth = window.innerWidth;
    Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: 1280 });
    const rectSpy = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function () {
      if (this.getAttribute?.("aria-label") === "版本更新提示") {
        return { top: 0, bottom: 120, left: 0, right: 256, width: 256, height: 120, x: 0, y: 0, toJSON: () => {} };
      }
      return { top: 16, bottom: 44, left: 1020, right: 1100, width: 80, height: 28, x: 1020, y: 16, toJSON: () => {} };
    });

    try {
      const storeMap = new Map();
      const onOpenUpdate = vi.fn();
      const windowEscapeSpy = vi.fn();
      window.addEventListener("keydown", windowEscapeSpy);

      const snapshot = {
        status: "available",
        detail: "有新版本",
        data: {
          currentVersion: "v0.6.6",
          latestVersion: "v0.7.0",
          requiresFullPackage: false,
        },
      };
      const host = {
        api: { fetchJson: vi.fn(), resourceUrl: (url) => url, dispose: vi.fn() },
        storage: {
          getItem: (key) => storeMap.get(key) ?? null,
          setItem: (key, value) => storeMap.set(key, String(value)),
          removeItem: (key) => storeMap.delete(key),
        },
        features: {},
        applicationUpdate: {
          subscribe: () => () => {},
          getSnapshot: () => snapshot,
        },
      };

      const { container } = render(
        <WorkspaceProvider host={host}>
          <header className="sticky top-0 z-20">
            <LocalVersionBadge settingsOpen={false} onOpenUpdate={onOpenUpdate} />
          </header>
        </WorkspaceProvider>,
      );

      const notice = screen.getByRole("complementary", { name: "版本更新提示" });
      expect(notice).toBeInTheDocument();
      // Escapes header (z-20) via portal into document.body with z-[55] > ChatDrawer (z-40).
      expect(container.contains(notice)).toBe(false);
      expect(document.body.contains(notice)).toBe(true);
      expect(notice.className).toContain("fixed");
      expect(notice.className).toContain("z-[55]");
      // Anchored 14px below the badge bottom (44 + 14 = 58px) and clamped inside viewport.
      expect(notice.style.top).toBe("58px");
      expect(notice.style.left).toBe("864px");

      // Escape dismisses UpdateNotice and stops propagation before reaching window listeners (e.g. ChatDrawer).
      fireEvent.keyDown(document, { key: "Escape" });
      expect(screen.queryByRole("complementary", { name: "版本更新提示" })).not.toBeInTheDocument();
      expect(windowEscapeSpy).not.toHaveBeenCalled();

      window.removeEventListener("keydown", windowEscapeSpy);
    } finally {
      rectSpy.mockRestore();
      Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: originalInnerWidth });
    }
  });
});
