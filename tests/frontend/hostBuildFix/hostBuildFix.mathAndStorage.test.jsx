import { render } from "@src/testing/renderWorkspace";
import { describe, expect, it, onTestFinished } from "vitest";
import { WorkspaceMarkdownMessage } from "@workspace/workspace/ui/shared/WorkspaceMarkdownMessage";

describe("KaTeX math rendering", () => {
  it("renders inline math through rehype-katex after the host owns the stylesheet", () => {
    const { container } = render(
      <WorkspaceMarkdownMessage content={"质能方程 $E = mc^2$ 结束"} />,
    );

    const katex = container.querySelector(".katex");
    expect(katex).not.toBeNull();
    expect(katex.textContent).toContain("E");
    expect(katex.textContent).toContain("m");
  });
});

describe("test storage cleanup", () => {
  it("clears localStorage and sessionStorage after the test finishes", () => {
    localStorage.setItem("hostBuildFix.carry", "value");
    sessionStorage.setItem("hostBuildFix.carry", "value");
    expect(localStorage.getItem("hostBuildFix.carry")).toBe("value");
    expect(sessionStorage.getItem("hostBuildFix.carry")).toBe("value");

    // Runs after the global afterEach hook, so this checks the cleanup itself
    // even when this test is executed alone or in shuffled order.
    onTestFinished(() => {
      expect(localStorage.getItem("hostBuildFix.carry")).toBeNull();
      expect(sessionStorage.getItem("hostBuildFix.carry")).toBeNull();
    });
  });
});
