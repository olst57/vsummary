import { afterEach, describe, expect, it, vi } from "vitest";

import {
  WORKSPACE_LAYOUT_STORAGE_KEY,
  getStudioPanelIds,
  loadWorkspaceLayout,
  persistWorkspaceLayout,
  removeStudioPanel,
  splitStudioPanel,
} from "@workspace/workspace/ui/workspaceLayout";

const originalMatchMedia = window.matchMedia;
const LAYOUT_KEY = `${WORKSPACE_LAYOUT_STORAGE_KEY}:video`;

function createMemoryStorage(initial = {}) {
  const store = new Map(Object.entries(initial));
  return {
    getItem: (key) => (store.has(key) ? store.get(key) : null),
    setItem: (key, value) => {
      store.set(key, String(value));
    },
    removeItem: (key) => {
      store.delete(key);
    },
  };
}

function setNarrowViewport(matches) {
  window.matchMedia = vi.fn((query) => ({
    matches,
    media: query,
    onchange: null,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    addListener: vi.fn(),
    removeListener: vi.fn(),
    dispatchEvent: vi.fn(),
  }));
}

function defaultLegacyShape(overrides = {}) {
  return {
    version: 3,
    sidebarWidth: 320,
    playerWidth: 424,
    playerWidthCustomized: false,
    playerVisible: true,
    rememberedContentDualPane: null,
    studioLayout: {
      type: "split",
      direction: "row",
      children: ["preview::default", "ai-summary::default"],
    },
    panelTools: {},
    chatDrawerWidth: 480,
    ...overrides,
  };
}

afterEach(() => {
  window.localStorage.clear();
  if (originalMatchMedia === undefined) {
    delete window.matchMedia;
  } else {
    window.matchMedia = originalMatchMedia;
  }
});

describe("workspace layout", () => {
  it("supports a vertical split inside a horizontal layout", () => {
    const initial = {
      type: "split",
      direction: "row",
      children: ["preview::default", "overview::default"],
    };

    const layout = splitStudioPanel(initial, "preview::default", "mindmap::default", "column");

    expect(layout).toEqual({
      type: "split",
      direction: "row",
      children: [
        {
          type: "split",
          direction: "column",
          children: ["preview::default", "mindmap::default"],
        },
        "overview::default",
      ],
    });
    expect(getStudioPanelIds(layout)).toEqual([
      "preview::default",
      "mindmap::default",
      "overview::default",
    ]);
  });

  it("collapses redundant split containers when a panel closes", () => {
    const layout = {
      type: "split",
      direction: "row",
      children: [
        {
          type: "split",
          direction: "column",
          children: ["mindmap::default", "notes::default"],
        },
        "preview::default",
      ],
    };

    expect(removeStudioPanel(layout, "notes::default", "video", {})).toEqual({
      type: "split",
      direction: "row",
      children: ["mindmap::default", "preview::default"],
    });
  });
});

describe("workspace layout legacy-default guards and persistence", () => {
  it("never resets an explicit hidden player, customized width, or remembered content pair on narrow viewports", () => {
    setNarrowViewport(true);
    const cases = [
      {
        name: "playerVisible=false",
        overrides: { playerVisible: false },
        assertLoaded: (loaded) => {
          expect(loaded.playerVisible).toBe(false);
        },
      },
      {
        name: "playerWidthCustomized=true",
        overrides: { playerWidth: 480, playerWidthCustomized: true },
        assertLoaded: (loaded) => {
          expect(loaded.playerWidth).toBe(480);
          expect(loaded.playerWidthCustomized).toBe(true);
        },
      },
      {
        name: "rememberedContentDualPane",
        overrides: {
          rememberedContentDualPane: { tools: ["ai-summary", "notes"], splitPercentages: [55, 45] },
        },
        assertLoaded: (loaded) => {
          expect(loaded.rememberedContentDualPane).toEqual({
            tools: ["ai-summary", "notes"],
            splitPercentages: [55, 45],
          });
        },
      },
    ];

    for (const testCase of cases) {
      window.localStorage.clear();
      window.localStorage.setItem(LAYOUT_KEY, JSON.stringify(defaultLegacyShape(testCase.overrides)));
      const loaded = loadWorkspaceLayout("video", window.localStorage);
      expect(loaded.sidebarWidth).toBe(320);
      expect(getStudioPanelIds(loaded.studioLayout)).toEqual(["preview::default", "ai-summary::default"]);
      testCase.assertLoaded(loaded);
    }
  });

  it("still replaces a genuinely untouched default layout on a narrow viewport", () => {
    setNarrowViewport(true);
    window.localStorage.setItem(LAYOUT_KEY, JSON.stringify(defaultLegacyShape({ sidebarWidth: 303 })));
    const loaded = loadWorkspaceLayout("video", window.localStorage);
    expect(getStudioPanelIds(loaded.studioLayout)).toEqual(["ai-summary::default"]);
    expect(loaded.sidebarWidth).toBe(303);
    expect(loaded.playerVisible).toBe(true);
  });

  it("keeps the anchored preview layout for on-demand video defaults on narrow viewports", () => {
    setNarrowViewport(true);
    const onDemand = loadWorkspaceLayout("video", window.localStorage, { defaultPlayerVisible: false });
    expect(onDemand.playerVisible).toBe(false);
    expect(onDemand.playerVisibleExplicit).toBe(false);
    expect(getStudioPanelIds(onDemand.studioLayout)).toEqual(["preview::default", "ai-summary::default"]);

    const standard = loadWorkspaceLayout("video", window.localStorage);
    expect(standard.playerVisible).toBe(true);
    expect(getStudioPanelIds(standard.studioLayout)).toEqual(["ai-summary::default"]);
  });

  it("does not treat a pre-marker default layout as an explicit visible player under on-demand", () => {
    window.localStorage.setItem(LAYOUT_KEY, JSON.stringify(defaultLegacyShape()));
    const loaded = loadWorkspaceLayout("video", window.localStorage, { defaultPlayerVisible: false });
    expect(loaded.playerVisible).toBe(false);
    expect(loaded.playerVisibleExplicit).toBe(false);
    expect(getStudioPanelIds(loaded.studioLayout)).toEqual(["preview::default", "ai-summary::default"]);

    window.localStorage.setItem(LAYOUT_KEY, JSON.stringify(defaultLegacyShape({ playerVisibleExplicit: true })));
    const shown = loadWorkspaceLayout("video", window.localStorage, { defaultPlayerVisible: false });
    expect(shown.playerVisible).toBe(true);
    expect(shown.playerVisibleExplicit).toBe(true);
  });

  it("persists layout JSON and swallows storage write failures", () => {
    const storage = createMemoryStorage();
    const layout = { version: 3, sidebarWidth: 333 };
    persistWorkspaceLayout(layout, "video", storage);
    expect(JSON.parse(storage.getItem(LAYOUT_KEY))).toEqual(layout);

    const throwingStorage = {
      setItem: vi.fn(() => {
        throw new Error("QuotaExceededError");
      }),
    };
    expect(() => persistWorkspaceLayout(layout, "video", throwingStorage)).not.toThrow();
    expect(throwingStorage.setItem).toHaveBeenCalledTimes(1);
    expect(() => persistWorkspaceLayout(layout, "video", null)).not.toThrow();

    const failingRead = {
      getItem: () => {
        throw new Error("storage denied");
      },
    };
    const fallback = loadWorkspaceLayout("video", failingRead, { defaultPlayerVisible: false });
    expect(fallback.playerVisible).toBe(false);
    expect(getStudioPanelIds(fallback.studioLayout)).toEqual(["preview::default", "ai-summary::default"]);
  });
});
