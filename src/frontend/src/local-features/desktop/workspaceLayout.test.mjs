import test from "node:test";
import assert from "node:assert/strict";

import {
  WORKSPACE_LAYOUT_LIMITS,
  WORKSPACE_LAYOUT_STORAGE_KEY,
  clampPlayerWidth,
  createB1DefaultLayout,
  createFocusSinglePaneLayout,
  createPureContentDualPaneLayout,
  detectActiveLayoutPreset,
  extractContentDualPaneSnapshot,
  getB1AnchoredParts,
  isB1DualPaneLayout,
  loadWorkspaceLayout,
  migrateLegacyWorkspaceLayout,
  resolveEffectivePlayerWidth,
} from "../../../packages/workspace-ui/src/workspace/ui/workspaceLayout.js";

function createMemoryStorage(initial = {}) {
  const store = new Map(Object.entries(initial));
  return {
    getItem(key) {
      return store.has(key) ? store.get(key) : null;
    },
    setItem(key, value) {
      store.set(key, String(value));
    },
  };
}

test("frozen geometry limits remain intact alongside B1 limits", () => {
  assert.equal(WORKSPACE_LAYOUT_LIMITS.sidebarDefaultWidth, 320);
  assert.equal(WORKSPACE_LAYOUT_LIMITS.sidebarMinWidth, 260);
  assert.equal(WORKSPACE_LAYOUT_LIMITS.panelMinWidth, 320);
  assert.equal(WORKSPACE_LAYOUT_LIMITS.playerDefaultWidth, 424);
  assert.equal(WORKSPACE_LAYOUT_LIMITS.playerCompactWidth, 360);
  assert.equal(WORKSPACE_LAYOUT_LIMITS.playerMinWidth, 340);
  assert.equal(WORKSPACE_LAYOUT_LIMITS.playerMaxWidth, 560);
  assert.equal(WORKSPACE_LAYOUT_LIMITS.b1ContentMinWidth, 420);
  assert.equal(WORKSPACE_LAYOUT_LIMITS.b1DualPaneMinMainWidth, 760);
});

test("clampPlayerWidth enforces [340, min(max(560, 65% mainWidth), mainWidth - 420)]", () => {
  assert.equal(clampPlayerWidth({ proposedWidth: 514, mainWidth: 1094 }), 514);
  assert.equal(clampPlayerWidth({ proposedWidth: 200, mainWidth: 1094 }), 340);
  assert.equal(clampPlayerWidth({ proposedWidth: 700, mainWidth: 1094 }), 674);
  assert.equal(clampPlayerWidth({ proposedWidth: 900, mainWidth: 1414 }), 900);
  assert.equal(clampPlayerWidth({ proposedWidth: 1100, mainWidth: 1414 }), 919);
  assert.equal(clampPlayerWidth({ proposedWidth: 550, mainWidth: 934 }), 514);
  assert.equal(clampPlayerWidth({ proposedWidth: 400, mainWidth: 760 }), 340);
  assert.equal(clampPlayerWidth({ proposedWidth: Number.NaN, mainWidth: 1094 }), 424);
});

test("resolveEffectivePlayerWidth centers near 47% when uncustomized and preserves customized widths", () => {
  assert.equal(
    resolveEffectivePlayerWidth({ playerWidth: 424, playerWidthCustomized: false, mainWidth: 1094 }),
    514,
  );
  assert.equal(
    resolveEffectivePlayerWidth({ playerWidth: 424, playerWidthCustomized: false, mainWidth: 934 }),
    439,
  );
  assert.equal(
    resolveEffectivePlayerWidth({ playerWidth: 424, playerWidthCustomized: false, mainWidth: 1414 }),
    665,
  );
  assert.equal(
    resolveEffectivePlayerWidth({ playerWidth: 424, playerWidthCustomized: false, mainWidth: 998 }),
    469,
  );
  assert.equal(
    resolveEffectivePlayerWidth({ playerWidth: 424, playerWidthCustomized: false, mainWidth: 2200 }),
    860,
  );
  assert.equal(
    resolveEffectivePlayerWidth({ playerWidth: 480, playerWidthCustomized: true, mainWidth: 934 }),
    480,
  );
  assert.equal(
    resolveEffectivePlayerWidth({ playerWidth: 740, playerWidthCustomized: true, mainWidth: 1414 }),
    740,
  );
  assert.equal(
    resolveEffectivePlayerWidth({ playerWidth: 540, playerWidthCustomized: true, mainWidth: 934 }),
    514,
  );
});

test("isB1DualPaneLayout only accepts two-leaf horizontal row with preview left and non-preview right", () => {
  const b1 = { type: "split", direction: "row", children: ["preview::default", "ai-summary::default"] };
  assert.equal(isB1DualPaneLayout(b1, {}, "video", true), true);
  assert.equal(isB1DualPaneLayout(b1, { "ai-summary::default": "mindmap" }, "video", true), true);
  assert.equal(isB1DualPaneLayout(b1, { "ai-summary::default": "studio" }, "video", true), true);
  assert.equal(isB1DualPaneLayout(b1, { "ai-summary::default": "preview" }, "video", true), false);
  assert.equal(isB1DualPaneLayout(b1, { "preview::default": "overview" }, "video", true), false);
  assert.equal(isB1DualPaneLayout(b1, {}, "series", true), false);
  assert.equal(isB1DualPaneLayout(b1, {}, "video", false), false);
  assert.equal(
    isB1DualPaneLayout({ type: "split", direction: "column", children: ["preview::default", "ai-summary::default"] }, {}, "video", true),
    false,
  );
  assert.equal(
    isB1DualPaneLayout({ type: "split", direction: "row", children: ["preview::default", "ai-summary::default", "notes::default"] }, {}, "video", true),
    false,
  );
  assert.equal(
    isB1DualPaneLayout({ type: "split", direction: "row", children: ["preview::default", { type: "split", direction: "column", children: ["ai-summary::default", "notes::default"] }] }, {}, "video", true),
    false,
  );
  const anchoredMulti = getB1AnchoredParts(
    { type: "split", direction: "row", children: ["preview::default", { type: "split", direction: "row", children: ["ai-summary::default", "notes::default"] }] },
    {},
    "video",
    true,
  );
  assert.equal(anchoredMulti?.leftPanelId, "preview::default");
  assert.equal(anchoredMulti?.isDualPane, false);
  assert.equal(anchoredMulti?.primaryRightPanelId, "ai-summary::default");
  assert.equal(
    getB1AnchoredParts(
      { type: "split", direction: "row", children: ["preview::default", "ai-summary::default", "notes::default"] },
      {},
      "video",
      true,
    ),
    null,
  );
});

test("loadWorkspaceLayout returns v3 B1 defaults when storage is empty or corrupted", () => {
  const emptyStorage = createMemoryStorage();
  const emptyLoaded = loadWorkspaceLayout("video", emptyStorage);
  assert.equal(emptyLoaded.version, 3);
  assert.equal(emptyLoaded.sidebarWidth, 320);
  assert.equal(emptyLoaded.playerWidth, 424);
  assert.equal(emptyLoaded.playerWidthCustomized, false);
  assert.equal(isB1DualPaneLayout(emptyLoaded.studioLayout, emptyLoaded.panelTools, "video", true), true);

  const corruptStorage = createMemoryStorage({
    [`${WORKSPACE_LAYOUT_STORAGE_KEY}:video`]: "{broken json",
  });
  const corruptLoaded = loadWorkspaceLayout("video", corruptStorage);
  assert.equal(corruptLoaded.version, 3);
  assert.deepEqual(corruptLoaded.studioLayout, emptyLoaded.studioLayout);
});

test("migrates v2 untouched legacy defaults (studio::default and preview+studio) to v3 B1 while keeping sidebarWidth", () => {
  const storage1 = createMemoryStorage({
    [`${WORKSPACE_LAYOUT_STORAGE_KEY}:video`]: JSON.stringify({
      version: 2,
      sidebarWidth: 292,
      chatDrawerWidth: 520,
      studioLayout: "studio::default",
      panelTools: {},
    }),
  });
  const migrated1 = loadWorkspaceLayout("video", storage1);
  assert.equal(migrated1.version, 3);
  assert.equal(migrated1.sidebarWidth, 292);
  assert.equal(migrated1.chatDrawerWidth, 520);
  assert.equal(migrated1.playerWidth, 424);
  assert.equal(migrated1.playerWidthCustomized, false);
  assert.deepEqual(migrated1.studioLayout, {
    type: "split",
    direction: "row",
    children: ["preview::default", "ai-summary::default"],
  });

  const storage2 = createMemoryStorage({
    [`${WORKSPACE_LAYOUT_STORAGE_KEY}:video`]: JSON.stringify({
      version: 2,
      sidebarWidth: 360,
      studioPanels: ["preview::default", "studio::default"],
    }),
  });
  const migrated2 = loadWorkspaceLayout("video", storage2);
  assert.equal(migrated2.version, 3);
  assert.equal(migrated2.sidebarWidth, 360);
  assert.deepEqual(migrated2.studioLayout, {
    type: "split",
    direction: "row",
    children: ["preview::default", "ai-summary::default"],
  });
});

test("migrates v2 preview+studio with custom splitPercentages without discarding split ratio", () => {
  const storage = createMemoryStorage({
    [`${WORKSPACE_LAYOUT_STORAGE_KEY}:video`]: JSON.stringify({
      version: 2,
      sidebarWidth: 320,
      studioLayout: {
        type: "split",
        direction: "row",
        children: ["preview::default", "studio::default"],
        splitPercentages: [35, 65],
      },
      panelTools: {},
    }),
  });
  const migrated = loadWorkspaceLayout("video", storage);
  assert.equal(migrated.version, 3);
  assert.equal(migrated.playerWidthCustomized, true);
  assert.deepEqual(migrated.studioLayout.splitPercentages, [35, 65]);
  assert.equal(migrated.panelTools["studio::default"], "ai-summary");
  assert.equal(isB1DualPaneLayout(migrated.studioLayout, migrated.panelTools, "video", true), true);
});

test("migrates v2 custom multi-panel containing studio with conflict fallback (ai-summary -> overview -> notes)", () => {
  const storage = createMemoryStorage({
    [`${WORKSPACE_LAYOUT_STORAGE_KEY}:video`]: JSON.stringify({
      version: 2,
      sidebarWidth: 340,
      studioLayout: {
        type: "split",
        direction: "row",
        children: ["preview::default", "ai-summary::default", "studio::extra"],
        splitPercentages: [30, 40, 30],
      },
      panelTools: {},
    }),
  });
  const migrated = loadWorkspaceLayout("video", storage);
  assert.equal(migrated.version, 3);
  assert.equal(migrated.sidebarWidth, 340);
  assert.deepEqual(migrated.studioLayout.splitPercentages, [30, 40, 30]);
  assert.equal(migrated.panelTools["studio::extra"], "overview");

  const bothUsed = migrateLegacyWorkspaceLayout({
    version: 2,
    studioLayout: {
      type: "split",
      direction: "row",
      children: ["ai-summary::1", "overview::1", "mindmap::1"],
    },
    panelTools: { "mindmap::1": "studio" },
  }, "video");
  assert.equal(bothUsed.panelTools["mindmap::1"], "notes");
});

test("migrates v2 custom multi-panel without studio and v2 series scope layouts", () => {
  const customVideo = loadWorkspaceLayout("video", createMemoryStorage({
    [`${WORKSPACE_LAYOUT_STORAGE_KEY}:video`]: JSON.stringify({
      version: 2,
      sidebarWidth: 310,
      studioLayout: {
        type: "split",
        direction: "row",
        children: ["preview::default", "overview::default", "notes::default"],
        splitPercentages: [40, 35, 25],
      },
      panelTools: {},
    }),
  }));
  assert.equal(customVideo.version, 3);
  assert.deepEqual(customVideo.studioLayout.children, ["preview::default", "overview::default", "notes::default"]);
  assert.deepEqual(customVideo.studioLayout.splitPercentages, [40, 35, 25]);

  const seriesLegacy = loadWorkspaceLayout("series", createMemoryStorage({
    [`${WORKSPACE_LAYOUT_STORAGE_KEY}:series`]: JSON.stringify({
      version: 2,
      sidebarWidth: 300,
      studioLayout: "ai-chat::default",
    }),
  }));
  assert.equal(seriesLegacy.version, 3);
  assert.equal(seriesLegacy.sidebarWidth, 300);
  assert.equal(seriesLegacy.studioLayout, "series-overview::default");

  const seriesCustom = loadWorkspaceLayout("series", createMemoryStorage({
    [`${WORKSPACE_LAYOUT_STORAGE_KEY}:series`]: JSON.stringify({
      version: 2,
      studioLayout: {
        type: "split",
        direction: "row",
        children: ["series-overview::default", "studio::extra"],
        splitPercentages: [60, 40],
      },
    }),
  }));
  assert.equal(seriesCustom.version, 3);
  assert.equal(seriesCustom.panelTools["studio::extra"], "series-notes");
  assert.deepEqual(seriesCustom.studioLayout.splitPercentages, [60, 40]);
});

test("v3 layout keeps user-selected studio tool grid intact on reload", () => {
  const storage = createMemoryStorage({
    [`${WORKSPACE_LAYOUT_STORAGE_KEY}:video`]: JSON.stringify({
      version: 3,
      sidebarWidth: 320,
      playerWidth: 450,
      playerWidthCustomized: true,
      studioLayout: {
        type: "split",
        direction: "row",
        children: ["preview::default", "ai-summary::default"],
      },
      panelTools: { "ai-summary::default": "studio" },
    }),
  });
  const loaded = loadWorkspaceLayout("video", storage);
  assert.equal(loaded.version, 3);
  assert.equal(loaded.playerWidth, 450);
  assert.equal(loaded.playerWidthCustomized, true);
  assert.equal(loaded.panelTools["ai-summary::default"], "studio");
});

test("createB1DefaultLayout resets to B1 defaults while preserving sidebar and chat drawer widths", () => {
  const reset = createB1DefaultLayout({ sidebarWidth: 290, chatDrawerWidth: 510 });
  assert.equal(reset.version, 3);
  assert.equal(reset.sidebarWidth, 290);
  assert.equal(reset.chatDrawerWidth, 510);
  assert.equal(reset.playerWidth, 424);
  assert.equal(reset.playerWidthCustomized, false);
  assert.deepEqual(reset.studioLayout, {
    type: "split",
    direction: "row",
    children: ["preview::default", "ai-summary::default"],
  });
  assert.equal(reset.playerVisible, true);
});

test("orthogonal playerVisible and pure-content dual-pane presets preserve anchored preview and remembered pair", () => {
  const initial = createB1DefaultLayout({ sidebarWidth: 300, chatDrawerWidth: 480 });
  assert.equal(detectActiveLayoutPreset(initial, "video", true), "media-dual");

  const pureDual = createPureContentDualPaneLayout(initial, { tools: ["ai-summary", "notes"], splitPercentages: [55, 45] });
  assert.equal(pureDual.playerVisible, false);
  assert.equal(detectActiveLayoutPreset(pureDual, "video", true), "content-dual");
  assert.equal(getB1AnchoredParts(pureDual.studioLayout, pureDual.panelTools, "video", true)?.leftPanelId, "preview::default");
  assert.deepEqual(extractContentDualPaneSnapshot(pureDual.studioLayout, pureDual.panelTools, "video", true), {
    tools: ["ai-summary", "notes"],
    splitPercentages: [55, 45],
  });

  // Losslessly toggling playerVisible ON turns pure-content dual-pane into 3-pane custom without changing right subtree
  const tempThreePane = { ...pureDual, playerVisible: true };
  assert.equal(detectActiveLayoutPreset(tempThreePane, "video", true), "custom");
  const backToPureDual = { ...tempThreePane, playerVisible: false };
  assert.equal(detectActiveLayoutPreset(backToPureDual, "video", true), "content-dual");
  assert.deepEqual(extractContentDualPaneSnapshot(backToPureDual.studioLayout, backToPureDual.panelTools, "video", true), {
    tools: ["ai-summary", "notes"],
    splitPercentages: [55, 45],
  });

  const focusSingle = createFocusSinglePaneLayout(pureDual, { toolId: "mindmap" });
  assert.equal(focusSingle.playerVisible, false);
  assert.equal(detectActiveLayoutPreset(focusSingle, "video", true), "focus-single");
  assert.deepEqual(focusSingle.rememberedContentDualPane, {
    tools: ["ai-summary", "notes"],
    splitPercentages: [55, 45],
  });

  // Switching back to pure-content dual-pane without explicit tools restores remembered pair & ratio
  const restoredDual = createPureContentDualPaneLayout(focusSingle);
  assert.deepEqual(extractContentDualPaneSnapshot(restoredDual.studioLayout, restoredDual.panelTools, "video", true), {
    tools: ["ai-summary", "notes"],
    splitPercentages: [55, 45],
  });

  // Persisting and reloading pure-content dual-pane keeps both content panels and playerVisible=false intact
  const reloadStorage = createMemoryStorage({
    [`${WORKSPACE_LAYOUT_STORAGE_KEY}:video`]: JSON.stringify(restoredDual),
  });
  const reloadedDual = loadWorkspaceLayout("video", reloadStorage);
  assert.equal(reloadedDual.playerVisible, false);
  assert.equal(detectActiveLayoutPreset(reloadedDual, "video", true), "content-dual");
  assert.deepEqual(extractContentDualPaneSnapshot(reloadedDual.studioLayout, reloadedDual.panelTools, "video", true), {
    tools: ["ai-summary", "notes"],
    splitPercentages: [55, 45],
  });
});
