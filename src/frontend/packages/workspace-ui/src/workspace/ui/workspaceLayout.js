import { matchesNarrowViewport } from "../../shared/lib/useNarrowViewport.js";

export const WORKSPACE_LAYOUT_STORAGE_KEY = "video-include.workspace-layout";

export const WORKSPACE_LAYOUT_LIMITS = {
  sidebarDefaultWidth: 320,
  sidebarExpandedWidth: 380,
  sidebarMinWidth: 260,
  panelMinWidth: 320,
  chatDrawerDefaultWidth: 480,
  chatDrawerMinWidth: 360,
  chatDrawerMaxWidth: 960,
  chatDrawerViewportMaxShare: 0.85,
  contentMinWidth: 480,
  playerDefaultWidth: 424,
  playerDefaultRatio: 0.47,
  playerDefaultMaxWidth: 860,
  playerCompactWidth: 360,
  playerMinWidth: 340,
  playerMaxWidth: 560,
  playerMaxShare: 0.65,
  b1ContentMinWidth: 420,
  b1DualPaneMinMainWidth: 760,
  b1CompactMainWidthThreshold: 1020,
};

export const DEFAULT_STUDIO_PANELS = ["preview::default", "ai-summary::default"];
export const DEFAULT_CONTENT_DUAL_TOOLS = ["ai-summary", "overview"];
// The series scope opens on the overview: after an import that is where the generated content is.
// It used to open on an empty chat, so new users never saw their summaries.
export const DEFAULT_SERIES_STUDIO_PANELS = ["series-overview::default"];
const LEGACY_VIDEO_DEFAULTS = [["studio::default"], ["preview::default", "studio::default"], DEFAULT_STUDIO_PANELS];
const LEGACY_SERIES_DEFAULTS = [["ai-chat::default"], ["studio::default"], DEFAULT_SERIES_STUDIO_PANELS];
export const STUDIO_PANEL_TYPES = new Set([
  "studio", "preview", "overview", "ai-summary", "mindmap", "knowledge-cards", "study-plan", "courseware", "notes", "ai-chat", "series-overview", "series-mindmap", "series-notes", "series-study-plan",
]);

export function loadWorkspaceLayout(scope = "video", storage = typeof window !== "undefined" ? window.localStorage : null, options = {}) {
  const defaultOptions = { defaultPlayerVisible: options?.defaultPlayerVisible !== false };
  const defaults = createDefaultWorkspaceLayout(scope, defaultOptions);
  if (!storage) {
    return defaults;
  }

  try {
    const raw = storage.getItem(`${WORKSPACE_LAYOUT_STORAGE_KEY}:${scope}`);
    if (!raw) {
      return defaults;
    }
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return defaults;
    }
    const migrated = migrateLegacyWorkspaceLayout(parsed, scope, defaultOptions);
    // A layout that is still exactly an old default was never customised, so swap it for the
    // current default (phones: one pane; series: the overview). Custom arrangements are kept.
    if ((matchesNarrowViewport() || scope === "series") && isLegacyDefaultLayout(migrated, scope)) {
      return {
        ...defaults,
        sidebarWidth: normalizeDimension(migrated?.sidebarWidth, defaults.sidebarWidth),
        chatDrawerWidth: normalizeDimension(migrated?.chatDrawerWidth, defaults.chatDrawerWidth),
      };
    }
    return normalizeWorkspaceLayout(migrated, scope, defaultOptions);
  } catch {
    return defaults;
  }
}

export function persistWorkspaceLayout(layout, scope = "video", storage = typeof window !== "undefined" ? window.localStorage : null) {
  if (!storage) {
    return;
  }
  try {
    storage.setItem(`${WORKSPACE_LAYOUT_STORAGE_KEY}:${scope}`, JSON.stringify(layout));
  } catch {
    // Persistence is best-effort: storage may be disabled, unavailable, or full.
  }
}

export function clampSidebarWidth({ proposedWidth, containerWidth, hasRightPane }) {
  const limits = WORKSPACE_LAYOUT_LIMITS;
  const minimumRemaining = hasRightPane
    ? limits.panelMinWidth
    : limits.contentMinWidth;
  const maxWidth = Math.max(limits.sidebarMinWidth, containerWidth - minimumRemaining);
  return clamp(proposedWidth, limits.sidebarMinWidth, maxWidth);
}

export function getPlayerMaxWidth(mainWidth) {
  const { playerMinWidth, playerMaxWidth, playerMaxShare, b1ContentMinWidth } = WORKSPACE_LAYOUT_LIMITS;
  const safeMainWidth = Number.isFinite(mainWidth) && mainWidth > 0
    ? Math.floor(mainWidth)
    : playerMaxWidth + b1ContentMinWidth;
  const shareCap = Math.max(playerMaxWidth, Math.floor(safeMainWidth * playerMaxShare));
  return Math.max(
    playerMinWidth,
    Math.min(shareCap, safeMainWidth - b1ContentMinWidth),
  );
}

export function clampPlayerWidth({ proposedWidth, mainWidth }) {
  const { playerDefaultWidth, playerMinWidth } = WORKSPACE_LAYOUT_LIMITS;
  const maxWidth = getPlayerMaxWidth(mainWidth);
  const safeProposed = Number.isFinite(proposedWidth) ? proposedWidth : playerDefaultWidth;
  return clamp(safeProposed, playerMinWidth, maxWidth);
}

export function resolveEffectivePlayerWidth({ playerWidth, playerWidthCustomized, mainWidth }) {
  const { playerDefaultWidth, playerDefaultRatio, playerDefaultMaxWidth } = WORKSPACE_LAYOUT_LIMITS;
  if (!playerWidthCustomized && Number.isFinite(mainWidth) && mainWidth > 0) {
    const balancedDefault = Math.min(playerDefaultMaxWidth, Math.round(mainWidth * playerDefaultRatio));
    return clampPlayerWidth({ proposedWidth: balancedDefault, mainWidth });
  }
  const baseWidth = Number.isFinite(playerWidth) ? playerWidth : playerDefaultWidth;
  return clampPlayerWidth({ proposedWidth: baseWidth, mainWidth });
}

export function getB1AnchoredParts(studioLayout, panelTools = {}, scope = "video", mediaPreviewEnabled = true) {
  if (scope !== "video" || !mediaPreviewEnabled) return null;
  if (!studioLayout || typeof studioLayout !== "object") return null;
  if (studioLayout.type !== "split" || studioLayout.direction !== "row") return null;
  if (!Array.isArray(studioLayout.children) || studioLayout.children.length !== 2) return null;
  const [leftId, rightSubtree] = studioLayout.children;
  if (typeof leftId !== "string" || !rightSubtree) return null;
  const leftTool = panelTools?.[leftId] ?? getPanelType(leftId);
  if (leftTool !== "preview") return null;

  const rightPanelIds = getStudioPanelIds(rightSubtree);
  if (rightPanelIds.length === 0) return null;
  const allRightValid = rightPanelIds.every((id) => {
    const tool = panelTools?.[id] ?? getPanelType(id);
    return tool !== "preview" && isPanelAllowedForScope(tool, "video");
  });
  if (!allRightValid) return null;

  return {
    leftPanelId: leftId,
    rightSubtree,
    isDualPane: typeof rightSubtree === "string",
    primaryRightPanelId: typeof rightSubtree === "string" ? rightSubtree : rightPanelIds[0],
  };
}

export function isB1DualPaneLayout(studioLayout, panelTools = {}, scope = "video", mediaPreviewEnabled = true) {
  const anchored = getB1AnchoredParts(studioLayout, panelTools, scope, mediaPreviewEnabled);
  return Boolean(anchored?.isDualPane);
}

export function createB1DefaultLayout(prevLayout = null) {
  return {
    version: 3,
    sidebarWidth: prevLayout?.sidebarWidth ?? WORKSPACE_LAYOUT_LIMITS.sidebarDefaultWidth,
    playerWidth: WORKSPACE_LAYOUT_LIMITS.playerDefaultWidth,
    playerWidthCustomized: false,
    playerVisible: true,
    playerVisibleExplicit: false,
    rememberedContentDualPane: normalizeRememberedContentDualPane(prevLayout?.rememberedContentDualPane),
    studioLayout: createBalancedStudioLayout(DEFAULT_STUDIO_PANELS),
    panelTools: {},
    chatDrawerWidth: prevLayout?.chatDrawerWidth ?? WORKSPACE_LAYOUT_LIMITS.chatDrawerDefaultWidth,
  };
}

export function createPureContentDualPaneLayout(prevLayout = null, options = {}) {
  const remembered = normalizeRememberedContentDualPane(prevLayout?.rememberedContentDualPane);
  const rawTools = Array.isArray(options.tools) && options.tools.length === 2
    ? options.tools
    : (remembered?.tools ?? DEFAULT_CONTENT_DUAL_TOOLS);
  const resolvedTools = rawTools.map((tool, index) => (
    typeof tool === "string" && tool !== "preview" && isPanelAllowedForScope(tool, "video")
      ? tool
      : DEFAULT_CONTENT_DUAL_TOOLS[index]
  ));
  const splitPercentages = normalizeSplitPercentages(
    options.splitPercentages ?? (Array.isArray(options.tools) ? null : remembered?.splitPercentages),
    2,
  );
  const leftContentId = `${resolvedTools[0]}::dual-left`;
  const rightContentId = `${resolvedTools[1]}::dual-right`;
  const playerVisible = typeof options.playerVisible === "boolean" ? options.playerVisible : false;
  const playerVisibleExplicit = typeof options.playerVisibleExplicit === "boolean" ? options.playerVisibleExplicit : false;
  return {
    version: 3,
    sidebarWidth: prevLayout?.sidebarWidth ?? WORKSPACE_LAYOUT_LIMITS.sidebarDefaultWidth,
    playerWidth: normalizePlayerWidth(prevLayout?.playerWidth, WORKSPACE_LAYOUT_LIMITS.playerDefaultWidth),
    playerWidthCustomized: Boolean(prevLayout?.playerWidthCustomized),
    playerVisible,
    playerVisibleExplicit,
    rememberedContentDualPane: {
      tools: resolvedTools,
      ...(splitPercentages ? { splitPercentages } : {}),
    },
    studioLayout: {
      type: "split",
      direction: "row",
      children: [
        "preview::default",
        {
          type: "split",
          direction: "row",
          children: [leftContentId, rightContentId],
          ...(splitPercentages ? { splitPercentages } : {}),
        },
      ],
    },
    panelTools: {
      [leftContentId]: resolvedTools[0],
      [rightContentId]: resolvedTools[1],
    },
    chatDrawerWidth: prevLayout?.chatDrawerWidth ?? WORKSPACE_LAYOUT_LIMITS.chatDrawerDefaultWidth,
  };
}

export function createFocusSinglePaneLayout(prevLayout = null, options = {}) {
  const toolId = (
    typeof options.toolId === "string"
    && options.toolId !== "preview"
    && isPanelAllowedForScope(options.toolId, "video")
  )
    ? options.toolId
    : "ai-summary";
  const contentPanelId = "ai-summary::default";
  const playerVisible = typeof options.playerVisible === "boolean" ? options.playerVisible : false;
  const playerVisibleExplicit = typeof options.playerVisibleExplicit === "boolean" ? options.playerVisibleExplicit : false;
  return {
    version: 3,
    sidebarWidth: prevLayout?.sidebarWidth ?? WORKSPACE_LAYOUT_LIMITS.sidebarDefaultWidth,
    playerWidth: normalizePlayerWidth(prevLayout?.playerWidth, WORKSPACE_LAYOUT_LIMITS.playerDefaultWidth),
    playerWidthCustomized: Boolean(prevLayout?.playerWidthCustomized),
    playerVisible,
    playerVisibleExplicit,
    rememberedContentDualPane: normalizeRememberedContentDualPane(prevLayout?.rememberedContentDualPane),
    studioLayout: createBalancedStudioLayout(["preview::default", contentPanelId]),
    panelTools: toolId === "ai-summary" ? {} : { [contentPanelId]: toolId },
    chatDrawerWidth: prevLayout?.chatDrawerWidth ?? WORKSPACE_LAYOUT_LIMITS.chatDrawerDefaultWidth,
  };
}

export function extractContentDualPaneSnapshot(studioLayout, panelTools = {}, scope = "video", mediaPreviewEnabled = true) {
  const anchored = getB1AnchoredParts(studioLayout, panelTools, scope, mediaPreviewEnabled);
  if (!anchored || anchored.isDualPane) {
    return null;
  }
  const right = anchored.rightSubtree;
  if (
    !right
    || typeof right !== "object"
    || right.type !== "split"
    || right.direction !== "row"
    || !Array.isArray(right.children)
    || right.children.length !== 2
    || typeof right.children[0] !== "string"
    || typeof right.children[1] !== "string"
  ) {
    return null;
  }
  const tools = right.children.map((panelId) => panelTools?.[panelId] ?? getPanelType(panelId));
  if (tools.some((tool) => tool === "preview" || !isPanelAllowedForScope(tool, "video"))) {
    return null;
  }
  const splitPercentages = normalizeSplitPercentages(right.splitPercentages, 2);
  return {
    tools,
    ...(splitPercentages ? { splitPercentages } : {}),
  };
}

export function detectActiveLayoutPreset(layout, scope = "video", mediaPreviewEnabled = true) {
  if (!layout || scope !== "video" || !mediaPreviewEnabled) {
    return "custom";
  }
  const anchored = getB1AnchoredParts(layout.studioLayout, layout.panelTools, scope, mediaPreviewEnabled);
  if (!anchored) {
    return "custom";
  }
  if (anchored.isDualPane) {
    return "focus-single";
  }
  if (extractContentDualPaneSnapshot(layout.studioLayout, layout.panelTools, scope, mediaPreviewEnabled)) {
    return "content-dual";
  }
  return "custom";
}

export function migrateLegacyWorkspaceLayout(raw, scope = "video", options = {}) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return raw;
  }
  if (typeof raw.version === "number" && raw.version >= 3) {
    return raw;
  }

  const basePanelTools = normalizePanelTools(raw.panelTools);
  const rawLayout = raw.studioLayout
    ?? (Array.isArray(raw.studioPanels) ? createBalancedStudioLayout(raw.studioPanels) : null);

  if (isLegacyDefaultLayout({ ...raw, studioLayout: rawLayout, panelTools: basePanelTools }, scope)) {
    return {
      ...createDefaultWorkspaceLayout(scope, options),
      sidebarWidth: normalizeDimension(raw.sidebarWidth, WORKSPACE_LAYOUT_LIMITS.sidebarDefaultWidth),
      chatDrawerWidth: normalizeDimension(raw.chatDrawerWidth, WORKSPACE_LAYOUT_LIMITS.chatDrawerDefaultWidth),
    };
  }

  const ids = getStudioPanelIds(rawLayout);
  const usedTools = new Set(ids.map((id) => basePanelTools[id] ?? getPanelType(id)));
  const migratedTools = { ...basePanelTools };

  for (const id of ids) {
    const resolved = migratedTools[id] ?? getPanelType(id);
    if (resolved !== "studio") continue;
    let replacement;
    if (scope === "series") {
      replacement = usedTools.has("series-overview") ? "series-notes" : "series-overview";
    } else if (!usedTools.has("ai-summary")) {
      replacement = "ai-summary";
    } else if (!usedTools.has("overview")) {
      replacement = "overview";
    } else {
      replacement = "notes";
    }
    migratedTools[id] = replacement;
    usedTools.add(replacement);
  }

  const hasCustomSplitOnB1 =
    isB1DualPaneLayout(rawLayout, migratedTools, scope, true)
    && Array.isArray(rawLayout?.splitPercentages)
    && rawLayout.splitPercentages.length === 2;

  return {
    ...raw,
    version: 3,
    playerWidth: WORKSPACE_LAYOUT_LIMITS.playerDefaultWidth,
    playerWidthCustomized: Boolean(raw.playerWidthCustomized || hasCustomSplitOnB1),
    studioLayout: rawLayout,
    panelTools: migratedTools,
  };
}

export function clampChatDrawerWidth({ proposedWidth, viewportWidth }) {
  const limits = WORKSPACE_LAYOUT_LIMITS;
  return clamp(
    proposedWidth,
    limits.chatDrawerMinWidth,
    Math.max(limits.chatDrawerMinWidth, Math.min(limits.chatDrawerMaxWidth, viewportWidth * limits.chatDrawerViewportMaxShare)),
  );
}

export function getStudioPanelIds(layout) {
  if (typeof layout === "string") {
    return [layout];
  }
  if (!layout || typeof layout !== "object") {
    return [];
  }
  if (layout.type === "tabs") {
    return Array.isArray(layout.tabs) ? layout.tabs.filter((panelId) => typeof panelId === "string") : [];
  }
  if (layout.type !== "split" || !Array.isArray(layout.children)) {
    return [];
  }
  return layout.children.flatMap(getStudioPanelIds);
}

export function splitStudioPanel(layout, targetPanelId, newPanelId, direction) {
  if (!isSplitDirection(direction) || !targetPanelId || !newPanelId) {
    return layout;
  }
  return insertPanelAdjacentToTarget(layout, targetPanelId, newPanelId, direction) ?? layout;
}

export function removeStudioPanel(layout, panelId, scope, panelTools) {
  return normalizeStudioLayout(removePanelFromLayout(layout, panelId), scope, panelTools);
}

export function getPanelType(panelId) {
  return typeof panelId === "string" ? panelId.split("::", 1)[0] : "studio";
}

export function createPanelId(type) {
  return `${type}::${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}

export function isPanelAllowedForScope(type, scope) {
  if (scope === "series") {
    return ["studio", "ai-chat", "series-overview", "series-mindmap", "series-notes", "series-study-plan"].includes(type);
  }
  return ["studio", "preview", "overview", "ai-summary", "mindmap", "knowledge-cards", "study-plan", "courseware", "notes", "ai-chat"].includes(type);
}

function isLegacyDefaultLayout(value, scope) {
  if (value?.playerVisible === false || value?.playerVisibleExplicit === true || value?.playerWidthCustomized === true || value?.rememberedContentDualPane != null) {
    return false;
  }
  if (value?.panelTools && Object.keys(value.panelTools).length) {
    return false;
  }
  const layout = value?.studioLayout
    ?? (Array.isArray(value?.studioPanels) ? createBalancedStudioLayout(value.studioPanels) : null);
  if (layout && typeof layout === "object") {
    if (layout.type === "tabs") {
      return false;
    }
    if (layout.type === "split") {
      if (layout.direction !== "row") {
        return false;
      }
      if (Array.isArray(layout.splitPercentages) && layout.splitPercentages.length > 0) {
        return false;
      }
      if (Array.isArray(layout.children) && layout.children.some((child) => typeof child !== "string")) {
        return false;
      }
    }
  }
  const ids = getStudioPanelIds(layout);
  // The series scope has had earlier defaults: chat-only, the tool page, and series-overview.
  // Untouched defaults migrate cleanly while user-arranged splits/percentages are preserved.
  const legacySets = scope === "series" ? LEGACY_SERIES_DEFAULTS : LEGACY_VIDEO_DEFAULTS;
  return legacySets.some((legacy) =>
    ids.length === legacy.length && ids.every((id, index) => id === legacy[index]));
}

function createDefaultWorkspaceLayout(scope, options = {}) {
  // One pane on phones: the split layouts were designed for a desktop-width editor.
  // On-demand hosts are the exception: they keep the anchored preview + content
  // layout so the hidden player column (and its Shift+P/N shortcuts) stays mounted.
  const onDemandVideo = scope === "video" && options.defaultPlayerVisible === false;
  const panels = matchesNarrowViewport() && !onDemandVideo
    ? (scope === "series" ? ["series-overview::default"] : ["ai-summary::default"])
    : (scope === "series" ? DEFAULT_SERIES_STUDIO_PANELS : DEFAULT_STUDIO_PANELS);
  return {
    version: 3,
    sidebarWidth: WORKSPACE_LAYOUT_LIMITS.sidebarDefaultWidth,
    playerWidth: WORKSPACE_LAYOUT_LIMITS.playerDefaultWidth,
    playerWidthCustomized: false,
    playerVisible: scope === "video" ? options.defaultPlayerVisible !== false : true,
    playerVisibleExplicit: false,
    rememberedContentDualPane: null,
    studioLayout: createBalancedStudioLayout(panels),
    panelTools: {},
    chatDrawerWidth: WORKSPACE_LAYOUT_LIMITS.chatDrawerDefaultWidth,
  };
}

function normalizeWorkspaceLayout(value, scope, options = {}) {
  const defaults = createDefaultWorkspaceLayout(scope, options);
  const panelTools = normalizePanelTools(value?.panelTools);
  const legacyPanels = normalizeLegacyPanels(value?.studioPanels, scope, panelTools);
  const studioLayout = normalizeStudioLayout(
    value?.studioLayout ?? createBalancedStudioLayout(legacyPanels),
    scope,
    panelTools,
  ) ?? defaults.studioLayout;
  const panelIds = new Set(getStudioPanelIds(studioLayout));
  const playerVisibleExplicit = scope === "video" && value?.playerVisibleExplicit === true;
  // Layouts persisted before explicit tracking existed always stored playerVisible:true
  // from the default, so on-demand hosts must not treat a stored true (without the
  // explicit marker) as a user request to show the player.
  const playerVisible = scope !== "video"
    ? true
    : value?.playerVisible === false
      ? false
      : playerVisibleExplicit
        ? true
        : options.defaultPlayerVisible !== false;

  return {
    version: 3,
    sidebarWidth: normalizeDimension(value?.sidebarWidth, defaults.sidebarWidth),
    playerWidth: normalizePlayerWidth(value?.playerWidth, defaults.playerWidth),
    playerWidthCustomized: Boolean(value?.playerWidthCustomized),
    playerVisible,
    playerVisibleExplicit,
    rememberedContentDualPane: scope === "video"
      ? normalizeRememberedContentDualPane(value?.rememberedContentDualPane)
      : null,
    studioLayout,
    panelTools: Object.fromEntries(Object.entries(panelTools).filter(([panelId]) => panelIds.has(panelId))),
    chatDrawerWidth: normalizeDimension(value?.chatDrawerWidth, defaults.chatDrawerWidth),
  };
}

function normalizeRememberedContentDualPane(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return null;
  }
  if (!Array.isArray(value.tools) || value.tools.length !== 2) {
    return null;
  }
  const tools = value.tools.filter((tool) => (
    typeof tool === "string" && tool !== "preview" && isPanelAllowedForScope(tool, "video")
  ));
  if (tools.length !== 2) {
    return null;
  }
  const splitPercentages = normalizeSplitPercentages(value.splitPercentages, 2);
  return {
    tools,
    ...(splitPercentages ? { splitPercentages } : {}),
  };
}

function normalizeLegacyPanels(value, scope, panelTools) {
  const defaults = scope === "series" ? DEFAULT_SERIES_STUDIO_PANELS : DEFAULT_STUDIO_PANELS;
  if (!Array.isArray(value)) {
    return defaults;
  }
  const seen = new Set();
  return value.filter((panelId) => {
    if (typeof panelId !== "string" || seen.has(panelId)) {
      return false;
    }
    const toolId = panelTools[panelId] ?? getPanelType(panelId);
    if (!isPanelAllowedForScope(toolId, scope)) {
      return false;
    }
    seen.add(panelId);
    return true;
  });
}

function createBalancedStudioLayout(panels) {
  if (panels.length === 0) {
    return null;
  }
  if (panels.length === 1) {
    return panels[0];
  }
  return {
    type: "split",
    direction: "row",
    children: panels,
  };
}

function normalizeStudioLayout(value, scope, panelTools, seen = new Set()) {
  if (typeof value === "string") {
    const toolId = panelTools[value] ?? getPanelType(value);
    if (!seen.has(value) && isPanelAllowedForScope(toolId, scope)) {
      seen.add(value);
      return value;
    }
    return null;
  }
  if (!value || typeof value !== "object") {
    return null;
  }
  if (value.type === "tabs") {
    const tabs = Array.isArray(value.tabs)
      ? value.tabs.map((panelId) => normalizeStudioLayout(panelId, scope, panelTools, seen)).filter(Boolean)
      : [];
    if (tabs.length === 0) {
      return null;
    }
    if (tabs.length === 1) {
      return tabs[0];
    }
    return {
      type: "tabs",
      tabs,
      activeTabIndex: clampIndex(value.activeTabIndex, tabs.length),
    };
  }
  if (value.type !== "split" || !isSplitDirection(value.direction) || !Array.isArray(value.children)) {
    return null;
  }
  const children = value.children
    .map((child) => normalizeStudioLayout(child, scope, panelTools, seen))
    .filter(Boolean);
  if (children.length === 0) {
    return null;
  }
  if (children.length === 1) {
    return children[0];
  }
  const splitPercentages = normalizeSplitPercentages(value.splitPercentages, children.length);
  return {
    type: "split",
    direction: value.direction,
    children,
    ...(splitPercentages ? { splitPercentages } : {}),
  };
}

function insertPanelAdjacentToTarget(node, targetPanelId, newPanelId, direction) {
  if (typeof node === "string") {
    return node === targetPanelId
      ? createSplit(direction, [node, newPanelId])
      : node;
  }
  if (!node || typeof node !== "object" || node.type === "tabs") {
    return node;
  }
  const directChildIndex = node.children.findIndex((child) => child === targetPanelId);
  if (directChildIndex >= 0 && node.direction === direction) {
    const children = [...node.children];
    children.splice(directChildIndex + 1, 0, newPanelId);
    const splitPercentages = splitPercentageAt(node.splitPercentages, directChildIndex, children.length);
    return { ...node, children, ...(splitPercentages ? { splitPercentages } : {}) };
  }
  return {
    ...node,
    children: node.children.map((child) => insertPanelAdjacentToTarget(child, targetPanelId, newPanelId, direction)),
  };
}

function removePanelFromLayout(node, panelId) {
  if (typeof node === "string") {
    return node === panelId ? null : node;
  }
  if (!node || typeof node !== "object") {
    return null;
  }
  if (node.type === "tabs") {
    const tabs = node.tabs.filter((tab) => tab !== panelId);
    if (tabs.length === 0) {
      return null;
    }
    if (tabs.length === 1) {
      return tabs[0];
    }
    return { ...node, tabs, activeTabIndex: clampIndex(node.activeTabIndex, tabs.length) };
  }
  const children = node.children
    .map((child) => removePanelFromLayout(child, panelId))
    .filter(Boolean);
  if (children.length === 0) {
    return null;
  }
  if (children.length === 1) {
    return children[0];
  }
  const splitPercentages = normalizeSplitPercentages(node.splitPercentages, children.length);
  return { ...node, children, ...(splitPercentages ? { splitPercentages } : {}) };
}

function createSplit(direction, children) {
  return { type: "split", direction, children };
}

function splitPercentageAt(percentages, index, childCount) {
  const existing = normalizeSplitPercentages(percentages, childCount - 1);
  if (!existing) {
    return null;
  }
  const shared = existing[index] / 2;
  const next = [...existing];
  next.splice(index, 1, shared, shared);
  return next;
}

function normalizePanelTools(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return {};
  }
  return Object.fromEntries(
    Object.entries(value).filter(([panel, tool]) => (
      STUDIO_PANEL_TYPES.has(getPanelType(panel))
      && typeof tool === "string"
      && STUDIO_PANEL_TYPES.has(tool)
    )),
  );
}

function normalizeSplitPercentages(value, childCount) {
  if (!Array.isArray(value) || value.length !== childCount || value.some((item) => typeof item !== "number" || !Number.isFinite(item) || item <= 0)) {
    return null;
  }
  const total = value.reduce((sum, item) => sum + item, 0);
  if (total <= 0) {
    return null;
  }
  if (Math.abs(total - 100) < 1e-9) {
    return [...value];
  }
  return value.map((item) => (item / total) * 100);
}

function normalizeDimension(value, fallback) {
  if (typeof value === "number" && Number.isFinite(value) && value > 0) {
    return Math.round(value);
  }
  return fallback;
}

function normalizePlayerWidth(value, fallback) {
  if (typeof value === "number" && Number.isFinite(value) && value > 0) {
    return clamp(value, WORKSPACE_LAYOUT_LIMITS.playerMinWidth, 2400);
  }
  return fallback;
}

function clampIndex(value, length) {
  return typeof value === "number" && Number.isInteger(value)
    ? Math.min(Math.max(value, 0), length - 1)
    : 0;
}

function isSplitDirection(value) {
  return value === "row" || value === "column";
}

function clamp(value, min, max) {
  return Math.min(Math.max(Math.round(value), min), max);
}
