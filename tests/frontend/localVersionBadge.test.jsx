import { describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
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
});
