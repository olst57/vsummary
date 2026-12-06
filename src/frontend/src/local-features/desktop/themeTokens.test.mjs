import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const frontendRoot = fileURLToPath(new URL("../../../", import.meta.url));
const workspaceRoot = join(frontendRoot, "packages", "workspace-ui");
const workspaceSrc = join(workspaceRoot, "src");
const workspaceCssPath = join(workspaceSrc, "styles.css");
const localCssPath = join(frontendRoot, "src", "styles.css");
const packageJsonPath = join(workspaceRoot, "package.json");

const workspaceCss = readFileSync(workspaceCssPath, "utf8");
const localCss = readFileSync(localCssPath, "utf8");
const manifest = JSON.parse(readFileSync(packageJsonPath, "utf8"));

function selectorBody(source, pattern, label) {
  const match = pattern.exec(source);
  assert.ok(match, `${label} block not found`);
  const open = source.indexOf("{", match.index);
  const close = source.indexOf("}", open);
  assert.ok(open !== -1 && close !== -1, `${label} block is malformed`);
  return source.slice(open + 1, close);
}

function parseVariables(body) {
  const variables = new Map();
  const pattern = /--([a-z0-9-]+)\s*:\s*([^;]+);/gi;
  for (const match of body.matchAll(pattern)) {
    const value = match[2]
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .trim()
      .replace(/\s+/g, " ");
    variables.set(match[1], value);
  }
  return variables;
}

const light = parseVariables(selectorBody(workspaceCss, /^\s*:root\s*\{/m, ":root"));
const dark = parseVariables(selectorBody(workspaceCss, /\.dark\s*\{/, ".dark"));

const expectedTokens = {
  light: {
    canvas: "241 245 249",
    surface: "255 255 255",
    muted: "250 250 249",
    raised: "255 255 255",
    soft: "245 245 244",
    strong: "28 25 23",
    body: "68 64 60",
    subtle: "87 83 78",
    faint: "113 106 101",
    line: "231 229 228",
    "line-strong": "214 211 209",
    "workspace-accent-color": "79 70 229",
    "on-accent": "255 255 255",
    "color-danger": "208 35 48",
    "color-warning": "180 83 9",
    "color-success": "4 120 87",
  },
  dark: {
    canvas: "25 29 28",
    surface: "32 37 35",
    muted: "28 32 31",
    raised: "41 48 45",
    soft: "43 50 47",
    strong: "232 230 222",
    body: "222 220 211",
    subtle: "183 185 177",
    faint: "149 154 146",
    line: "51 58 55",
    "line-strong": "67 75 71",
    "workspace-accent-color": "226 196 111",
    "on-accent": "30 28 20",
    "color-danger": "227 154 147",
    "color-warning": "224 174 121",
    "color-success": "159 198 162",
  },
};

function channels(value, label) {
  const parts = value.split(" ").map(Number);
  assert.equal(parts.length, 3, `${label} must be three RGB channels`);
  for (const part of parts) {
    assert.ok(Number.isInteger(part) && part >= 0 && part <= 255, `${label} has an invalid channel: ${value}`);
  }
  return parts;
}

function relativeLuminance(rgb) {
  const [r, g, b] = rgb.map((channel) => {
    const normalized = channel / 255;
    return normalized <= 0.03928
      ? normalized / 12.92
      : ((normalized + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrastRatio(foreground, background) {
  const first = relativeLuminance(foreground);
  const second = relativeLuminance(background);
  const lighter = Math.max(first, second);
  const darker = Math.min(first, second);
  return (lighter + 0.05) / (darker + 0.05);
}

function themePairs(variables) {
  const pair = (foreground, background) => ({
    foreground,
    background,
    fg: channels(variables.get(foreground), `${foreground} value`),
    bg: channels(variables.get(background), `${background} value`),
  });
  const pairs = [
    pair("on-accent", "workspace-accent-color"),
    ...["strong", "body", "subtle", "faint"].flatMap((token) => [
      pair(token, "surface"),
      pair(token, "canvas"),
    ]),
    ...["danger", "warning", "success"].flatMap((token) => [
      pair(`color-${token}`, `color-${token}-bg`),
      pair(`color-${token}`, "surface"),
    ]),
  ];
  return pairs;
}

test("workspace-ui light and dark tokens match the frozen contract", () => {
  for (const [theme, expected] of Object.entries(expectedTokens)) {
    const actual = theme === "light" ? light : dark;
    for (const [token, value] of Object.entries(expected)) {
      assert.equal(actual.get(token), value, `${theme} --${token} drifted from the contract`);
    }
  }
});

test("contract foreground/background pairs meet WCAG 2.1 AA", () => {
  for (const [theme, variables] of [["light", light], ["dark", dark]]) {
    for (const { foreground, background, fg, bg } of themePairs(variables)) {
      const ratio = contrastRatio(fg, bg);
      assert.ok(
        ratio >= 4.5,
        `${theme}: --${foreground} on --${background} is ${ratio.toFixed(2)}:1, expected >= 4.5:1`,
      );
    }
  }
});

test("both stylesheets support reduced motion and avoid Tailwind v4 directives", () => {
  for (const [label, source] of [
    ["packages/workspace-ui/src/styles.css", workspaceCss],
    ["src/frontend/src/styles.css", localCss],
  ]) {
    assert.match(source, /@media\s*\(prefers-reduced-motion:\s*reduce\)/, `${label} lacks a reduced-motion block`);
    assert.doesNotMatch(source, /@theme\b/, `${label} must not use the Tailwind v4 @theme directive`);
    assert.doesNotMatch(
      source,
      /@import\s+(?:url\()?\s*["']tailwindcss["']/,
      `${label} must not import the Tailwind v4 package stylesheet`,
    );
  }
});

const changedJsx = [
  "workspace/ui/WorkspaceToolbar.jsx",
  "workspace/ui/shared/WorkspaceToolHeader.jsx",
  "workspace/ui/WorkspaceFinishedToast.jsx",
  "workspace/ui/WorkspaceLibraryHomePane.jsx",
].map((file) => join(workspaceSrc, file));

function importSpecifiers(source) {
  const specifiers = new Set();
  for (const pattern of [
    /import\s+(?:[^'"]*?\bfrom\s+)?["']([^"']+)["']/g,
    /export\s+[^'"]*?\bfrom\s+["']([^"']+)["']/g,
    /\bimport\s*\(\s*["']([^"']+)["']\s*\)/g,
  ]) {
    for (const match of source.matchAll(pattern)) specifiers.add(match[1]);
  }
  return [...specifiers];
}

function dependencyName(specifier) {
  return specifier.startsWith("@")
    ? specifier.split("/").slice(0, 2).join("/")
    : specifier.split("/")[0];
}

test("changed workspace-ui JSX stays inside the package and declares bare imports", () => {
  const allowedDependencies = new Set([
    ...Object.keys(manifest.dependencies ?? {}),
    ...Object.keys(manifest.peerDependencies ?? {}),
    ...Object.keys(manifest.devDependencies ?? {}),
  ]);

  for (const file of changedJsx) {
    const source = readFileSync(file, "utf8");
    for (const specifier of importSpecifiers(source)) {
      if (specifier.startsWith(".")) {
        const resolved = resolve(dirname(file), specifier);
        const escaped = relative(workspaceRoot, resolved);
        assert.ok(
          !isAbsolute(escaped) && !escaped.startsWith(".."),
          `${file} imports outside the workspace-ui package: ${specifier}`,
        );
        continue;
      }
      const dependency = dependencyName(specifier);
      assert.ok(
        allowedDependencies.has(dependency),
        `${file} imports undeclared dependency: ${specifier}`,
      );
    }
  }
});
