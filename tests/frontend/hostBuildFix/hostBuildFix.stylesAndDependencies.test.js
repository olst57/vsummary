import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const frontendRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../src/frontend");

function readFrontendFile(relativePath) {
  return readFileSync(path.join(frontendRoot, relativePath), "utf8");
}

function readJson(relativePath) {
  return JSON.parse(readFrontendFile(relativePath));
}

describe("host build style ownership", () => {
  it("keeps KaTeX CSS out of the workspace library stylesheet and imports it from the host", () => {
    const workspaceStyles = readFrontendFile("packages/workspace-ui/src/styles.css");
    expect(workspaceStyles).not.toMatch(/katex/i);
    expect(workspaceStyles).toContain('@import "react-mosaic-component/react-mosaic-component.css";');

    const main = readFrontendFile("src/main.jsx");
    const katexImport = main.indexOf('import "katex/dist/katex.min.css";');
    const workspaceStylesImport = main.indexOf('import "@alpha03123/vsummary-workspace-ui/styles.css";');
    expect(katexImport).toBeGreaterThan(-1);
    expect(workspaceStylesImport).toBeGreaterThan(katexImport);

    const readme = readFrontendFile("packages/workspace-ui/README.md");
    expect(readme).toContain("katex/dist/katex.min.css");
    expect(readme).toMatch(/Hosts that render markdown math must import/i);

    const rootPackage = readJson("package.json");
    const workspacePackage = readJson("packages/workspace-ui/package.json");
    // The host owns the KaTeX stylesheet import and its direct dependency; the
    // library only reaches KaTeX through rehype-katex at runtime.
    expect(rootPackage.dependencies.katex).toBeTruthy();
    expect(workspacePackage.dependencies).not.toHaveProperty("katex");
  });

  it("disables CSS code splitting for the library bundle and keeps lazy imports split", () => {
    const libraryConfig = readFrontendFile("packages/workspace-ui/vite.config.js");
    expect(libraryConfig).toContain("cssCodeSplit:false");

    const workspacePage = readFrontendFile("packages/workspace-ui/src/workspace/ui/WorkspacePage.jsx");
    expect(workspacePage).toContain('import("./WorkspaceGenerationOverlayLazy")');
    expect(workspacePage).not.toContain('import("./WorkspaceGenerationOverlay")');

    const chatPanel = readFrontendFile("packages/workspace-ui/src/workspace/ui/WorkspaceChatPanel.jsx");
    expect(chatPanel).toContain('import("./shared/WorkspaceMarkdownMessageLazy")');
    expect(chatPanel).not.toContain('import("./shared/WorkspaceMarkdownMessage")');

    const index = readFrontendFile("packages/workspace-ui/src/index.jsx");
    expect(index).toMatch(/export \{WorkspaceGenerationOverlay\} from ['"]\.\/workspace\/ui\/WorkspaceGenerationOverlay['"]/);
    expect(index).toMatch(/export \{WorkspaceMarkdownMessage\} from ['"]\.\/workspace\/ui\/shared\/WorkspaceMarkdownMessage['"]/);

    expect(readFrontendFile("packages/workspace-ui/src/workspace/ui/WorkspaceGenerationOverlayLazy.js"))
      .toContain('export { WorkspaceGenerationOverlay } from "./WorkspaceGenerationOverlay";');
    expect(readFrontendFile("packages/workspace-ui/src/workspace/ui/shared/WorkspaceMarkdownMessageLazy.js"))
      .toContain('export { WorkspaceMarkdownMessage } from "./WorkspaceMarkdownMessage";');
  });
});

describe("frontend dependency and test script hygiene", () => {
  const rootPackage = readJson("package.json");
  const workspacePackage = readJson("packages/workspace-ui/package.json");
  const lockfile = readJson("package-lock.json");

  it("runs vitest and node tests from npm test", () => {
    expect(rootPackage.scripts.test).toBe("vitest run && npm run test:node");
    expect(rootPackage.scripts["test:node"]).toBe('node --test "src/local-features/**/*.test.mjs"');
  });

  it("keeps only host-used dependencies at the root and leaves workspace-only ones to the package", () => {
    const hostDependencies = [
      "@alpha03123/vsummary-workspace-ui",
      "framer-motion",
      "katex",
      "lucide-react",
      "react",
      "react-dom",
    ];
    const workspaceOnlyDependencies = [
      "@tanstack/react-virtual",
      "chart.js",
      "d3",
      "markmap-view",
      "mdast-util-to-string",
      "react-chartjs-2",
      "react-markdown",
      "react-mosaic-component",
      "rehype-katex",
      "remark-gfm",
      "remark-math",
      "remark-parse",
      "unified",
    ];

    for (const name of hostDependencies) {
      expect(rootPackage.dependencies, `root dependency ${name}`).toHaveProperty(name);
    }
    for (const name of workspaceOnlyDependencies) {
      expect(rootPackage.dependencies, `root should not duplicate ${name}`).not.toHaveProperty(name);
      expect(workspacePackage.dependencies, `workspace package should own ${name}`).toHaveProperty(name);
      expect(lockfile.packages[`node_modules/${name}`], `${name} remains resolvable in node_modules`).toBeTruthy();
    }

    expect(lockfile.packages[""].dependencies).toEqual(rootPackage.dependencies);
    expect(lockfile.packages["packages/workspace-ui"].dependencies).toEqual(workspacePackage.dependencies);
  });
});
