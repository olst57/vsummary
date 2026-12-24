import { render } from "@src/testing/renderWorkspace";
import { screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { safeHttpUrl } from "@src/local-features/workspace/ui/ApplicationUpdatePanel";
import { SystemTab } from "@src/local-features/workspace/ui/settings/SystemTab";

function renderSystemTab(applicationUpdate) {
  return render(
    <SystemTab
      applicationUpdate={applicationUpdate}
      restartCountdown={null}
      onCheckUpdate={vi.fn()}
      onRequestUpdateConfirm={vi.fn()}
      onSelectLegacyMigrationSource={vi.fn()}
      onInspectLegacyMigration={vi.fn()}
      onCreateLegacyMigrationRun={vi.fn()}
      onStartLegacyMigrationRun={vi.fn()}
      onLoadLegacyMigrationRun={vi.fn()}
      onLoadLatestLegacyMigrationRun={vi.fn().mockResolvedValue(null)}
      onCancelLegacyMigrationRun={vi.fn()}
    />,
  );
}

describe("SystemTab update links", () => {
  it("accepts only http(s) URLs", () => {
    expect(safeHttpUrl("https://downloads.example.com/app.zip")).toBe(
      "https://downloads.example.com/app.zip",
    );
    expect(safeHttpUrl("http://downloads.example.com/app.zip")).toBe(
      "http://downloads.example.com/app.zip",
    );
    expect(safeHttpUrl("javascript:alert(1)")).toBeNull();
    expect(safeHttpUrl("data:text/html,hi")).toBeNull();
    expect(safeHttpUrl("file:///C:/setup.exe")).toBeNull();
    expect(safeHttpUrl("")).toBeNull();
    expect(safeHttpUrl(null)).toBeNull();
  });

  it("omits an incremental full-package link when the URL is not http(s)", () => {
    renderSystemTab({
      status: "available",
      detail: "",
      data: {
        latestVersion: "v1.2.3",
        canApply: true,
        requiresFullPackage: false,
        fullPackageUrl: "javascript:alert(1)",
      },
    });

    expect(screen.getByRole("button", { name: "立即更新" })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "或下载完整安装包" })).not.toBeInTheDocument();
  });

  it("only renders the full-package download link for valid http(s) URLs", () => {
    const base = {
      status: "available",
      detail: "需要完整安装包",
      data: { latestVersion: "v2.0.0", canApply: false, requiresFullPackage: true },
    };

    const invalidView = renderSystemTab({
      ...base,
      data: { ...base.data, fullPackageUrl: "data:text/html,boom" },
    });
    expect(screen.queryByRole("link", { name: /下载完整包/ })).not.toBeInTheDocument();
    invalidView.unmount();

    renderSystemTab({
      ...base,
      data: { ...base.data, fullPackageUrl: "https://downloads.example.com/app-2.0.0.zip" },
    });
    expect(screen.getByRole("link", { name: /下载完整包/ })).toHaveAttribute(
      "href",
      "https://downloads.example.com/app-2.0.0.zip",
    );
  });
});
