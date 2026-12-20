import {useWorkspaceRuntime} from "../../runtime/WorkspaceProvider";
import { lazy, Suspense, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { AlertTriangle, Captions, LoaderCircle, MonitorPlay, RefreshCw, X } from "lucide-react";
import { formatTimestamp } from "../../shared/lib/time";
import { SERIES_TOOL_TILES, TOOL_TILES } from "./workspaceToolMeta";
import { WorkspaceLibraryPanel } from "./WorkspaceLibraryPanel";
import { WorkspaceVideoScopePane } from "./WorkspaceVideoScopePane";
import { WorkspaceToolbar } from "./WorkspaceToolbar";
import { WorkspaceFinishedToast } from "./WorkspaceFinishedToast";
import { snapPlaybackRate, useVideoProgress } from "./workspacePlaybackPreferences";
import { buildVideoKey } from "../model/workspaceControllerUtils";
import { WorkspacePlayerColumn } from "./WorkspacePlayerColumn";
import { WorkspaceB1SplitView } from "./WorkspaceB1SplitView";
import { WorkspaceCommandPalette } from "./WorkspaceCommandPalette";
import { WorkspaceChatPanel, WorkspaceChatSessionManager } from "./WorkspaceChatPanel";
import { ChatDrawer } from "./ChatDrawer";

import { WorkspaceConfirmDialog } from "./shared/WorkspaceConfirmDialog";
import { WorkspaceRenameDialog } from "./shared/WorkspaceRenameDialog";
import { motion, AnimatePresence, MotionConfig } from "framer-motion";
import { useElementWidth } from "../../shared/lib/useElementWidth";
import { useFocusTrap } from "../../shared/lib/useFocusTrap";
import { isImeComposing } from "../../shared/lib/isImeComposing";
import { isChunkLoadError, WorkspaceErrorBoundary } from "./shared/WorkspaceErrorBoundary";
import { matchesNarrowViewport, useNarrowViewport } from "../../shared/lib/useNarrowViewport";
import { WorkspaceStateBlock } from "./shared/WorkspaceStateBlock";
import { WorkspaceBackButton } from "./shared/WorkspaceBackButton";
import { WorkspacePanelToolBar } from "./shared/WorkspacePanelToolBar";
import {
  GPU_MOTION_CHANGE_EVENT,
  GPU_MOTION_STORAGE_KEY,
  readGpuMotionPreference,
  shouldUseGpuMotion,
} from "./shared/motionTokens";
import { WorkspaceExportMenu } from "./shared/WorkspaceToolHeader";
import {
  WorkspaceNativeSubtitleSettings,
  loadSubtitleStylePreference,
  persistSubtitleStylePreference,
  useSubtitleEnabledPreference,
} from "./WorkspaceNativeSubtitleSettings";
import { clampChatDrawerWidth, clampPlayerWidth, clampSidebarWidth, createB1DefaultLayout, createFocusSinglePaneLayout, createPanelId, createPureContentDualPaneLayout, detectActiveLayoutPreset, extractContentDualPaneSnapshot, getB1AnchoredParts, getPanelType, getStudioPanelIds, isB1DualPaneLayout, isPanelAllowedForScope, loadWorkspaceLayout, persistWorkspaceLayout, removeStudioPanel, resolveEffectivePlayerWidth, splitStudioPanel, STUDIO_PANEL_TYPES, WORKSPACE_LAYOUT_LIMITS } from "./workspaceLayout";
import { buildWorkspaceToolExportActions } from "./workspaceToolExports";
import { isPlaygroundSeries } from "../model/workspaceControllerConstants";

const PLAYER_PLAYBACK_RATE_KEY = "video-include.player-playback-rate";
const LAYOUT_PERSIST_DEBOUNCE_MS = 250;

function readPreferenceValue(storage, key) {
  const target = storage ?? (typeof window !== "undefined" ? window.localStorage : null);
  try {
    return target?.getItem?.(key) ?? null;
  } catch {
    return null;
  }
}

function writePreferenceValue(storage, key, value) {
  const target = storage ?? (typeof window !== "undefined" ? window.localStorage : null);
  try {
    target?.setItem?.(key, String(value));
  } catch {
    // Ignore storage quota or restricted-mode errors.
  }
}

function loadSavedPlaybackRate(storage) {
  const raw = Number(readPreferenceValue(storage, PLAYER_PLAYBACK_RATE_KEY));
  if (Number.isFinite(raw) && raw >= 0.25 && raw <= 4) {
    return snapPlaybackRate(raw);
  }
  return 1;
}

const WorkspaceLibraryHomePane = lazy(() =>
  import("./WorkspaceLibraryHomePane").then((module) => ({
    default: module.WorkspaceLibraryHomePane,
  })),
);


const WorkspaceGenerationOverlay = lazy(() =>
  import("./WorkspaceGenerationOverlayLazy").then((module) => ({
    default: module.WorkspaceGenerationOverlay,
  })),
);

const WorkspaceStudioPanels = lazy(() =>
  import("./WorkspaceStudioPanels").then((module) => ({
    default: module.WorkspaceStudioPanels,
  })),
);

export function WorkspacePage({ page, panels = {}, toolbarExtras = null, toolbarTrailing = null, toolbarButtons, brand, sidebarHeader = null, sidebarFooter = null, onboardingExtra: hostOnboardingExtra = null, statusBar = null }) {
  const {Settings: SettingsPanel, Usage: UsagePanel, Import: ImportPanel} = panels;
  const {api,host}=useWorkspaceRuntime();
  const mediaPreviewEnabled = host.features?.mediaPreview !== false;
  // "on-demand": keeps the anchored preview pane mounted but starts with it hidden until opened.
  const mediaPreviewOnDemand = host.features?.mediaPreview === "on-demand";
  // Hosts that need the controller (Local's setup banner) render it; others pass static onboarding.extra.
  const onboardingExtra = hostOnboardingExtra ?? host.onboarding?.extra ?? null;
  const { shell, chat, generation, actions } = page;
  const visibleError = shell.state.error || generation.videoDownloadError;
  const {
    state,
    ui,
    library,
    tools,
    summary,
    mindmap,
    seriesMindmap,
    seriesMindmapAvailable,
    seriesOverviewSummariesByVideoId,
    knowledgeCards,
    knowledgeCardsGenerating,
    knowledgeCardsFeedback,
    notes,
    activeSeries,
    selectedVideo,
    selectedNode,
    previewUrl,
    playerSeekRequest,
    citationFocus,
    selectedContextType,
  } = shell;
  const isNarrow = useNarrowViewport();
  // Phones show one pane at a time, and compact desktops (< 1080px) start collapsed so the
  // player + content split has room; crossing 1080px downward collapses automatically without
  // blocking manual expansion between 768px and 1079px.
  const [isSidebarOpen, setIsSidebarOpen] = useState(() => (
    typeof window !== "undefined" ? window.innerWidth >= 1080 : !matchesNarrowViewport()
  ));
  const [gpuMotionEnabled, setGpuMotionEnabled] = useState(() => (
    readGpuMotionPreference(state.preferenceStorage)
  ));
  useEffect(() => {
    setGpuMotionEnabled(readGpuMotionPreference(state.preferenceStorage));
  }, [state.preferenceStorage]);
  useEffect(() => {
    if (typeof window === "undefined") {
      return undefined;
    }
    const handleCustomChange = (event) => {
      if (typeof event?.detail?.enabled === "boolean") {
        setGpuMotionEnabled(event.detail.enabled);
      } else {
        setGpuMotionEnabled(readGpuMotionPreference(state.preferenceStorage));
      }
    };
    const handleStorageChange = (event) => {
      if (!event?.key || event.key === GPU_MOTION_STORAGE_KEY) {
        setGpuMotionEnabled(readGpuMotionPreference(state.preferenceStorage));
      }
    };
    window.addEventListener(GPU_MOTION_CHANGE_EVENT, handleCustomChange);
    window.addEventListener("storage", handleStorageChange);
    return () => {
      window.removeEventListener(GPU_MOTION_CHANGE_EVENT, handleCustomChange);
      window.removeEventListener("storage", handleStorageChange);
    };
  }, [state.preferenceStorage]);
  const useGpuMotion = shouldUseGpuMotion({ enabled: gpuMotionEnabled });
  const [sidebarTransitionPhase, setSidebarTransitionPhase] = useState("idle");
  const prevDesktopSidebarOpenRef = useRef(isSidebarOpen);
  useLayoutEffect(() => {
    if (isNarrow || !activeSeries || !useGpuMotion) {
      prevDesktopSidebarOpenRef.current = isSidebarOpen;
      setSidebarTransitionPhase("idle");
      return undefined;
    }
    if (prevDesktopSidebarOpenRef.current === isSidebarOpen) {
      return undefined;
    }
    prevDesktopSidebarOpenRef.current = isSidebarOpen;
    setSidebarTransitionPhase(isSidebarOpen ? "opening" : "closing");
    const timer = window.setTimeout(() => {
      setSidebarTransitionPhase("idle");
    }, 190);
    return () => window.clearTimeout(timer);
  }, [isSidebarOpen, isNarrow, activeSeries, useGpuMotion]);
  const prevViewportWidthRef = useRef(typeof window !== "undefined" ? window.innerWidth : 1440);
  useEffect(() => {
    if (typeof window === "undefined") {
      return undefined;
    }
    const handleResize = () => {
      const nextWidth = window.innerWidth;
      const prevWidth = prevViewportWidthRef.current;
      prevViewportWidthRef.current = nextWidth;
      if (prevWidth >= 1080 && nextWidth < 1080) {
        setIsSidebarOpen(false);
      }
    };
    window.addEventListener("resize", handleResize);
    return () => window.removeEventListener("resize", handleResize);
  }, []);
  useEffect(() => {
    if (isNarrow && selectedVideo) setIsSidebarOpen(false);
  }, [isNarrow, selectedVideo?.id]);
  const studioScope = selectedContextType === "series" ? "series" : "video";
  const [layoutsByScope, setLayoutsByScope] = useState(() => ({
    // On-demand hosts keep the anchored preview pane but start with it hidden; an explicit
    // show/hide choice is persisted in the layout so it survives reloads.
    video: loadWorkspaceLayout("video", state.preferenceStorage, { defaultPlayerVisible: !mediaPreviewOnDemand }),
    series: loadWorkspaceLayout("series", state.preferenceStorage),
  }));
  const savedLayout = layoutsByScope[studioScope];
  const layout = mediaPreviewEnabled
    ? savedLayout
    : {
      ...savedLayout,
      panelTools: {
        ...savedLayout.panelTools,
        ...Object.fromEntries(getStudioPanelIds(savedLayout.studioLayout)
          .filter((id) => (savedLayout.panelTools[id] ?? getPanelType(id)) === "preview")
          .map((id) => [id, "overview"])),
      },
    };
  const setLayout = (updater) => setLayoutsByScope((current) => ({
    ...current,
    [studioScope]: typeof updater === "function" ? updater(current[studioScope]) : updater,
  }));
  const [focusedPanel, setFocusedPanel] = useState("preview::default");
  const [importModalState, setImportModalState] = useState(null);
  // A host can resume an import the user started before signing in (Cloud keeps the pasted link).
  useEffect(() => {
    const pending = host.takePendingImport?.();
    if (pending) setImportModalState(pending);
  }, [host]);
  const linkStart = host.onboarding?.linkStart ? {
    onStart: (url) => setImportModalState({ mode: "link", url, autoStart: true }),
    onUpload: () => setImportModalState({ mode: "series", kind: "upload" }),
    onUploadFiles: (files) => setImportModalState({ mode: "series", kind: "upload", files }),
    hint: host.onboarding.hint ?? null,
    extra: onboardingExtra,
  } : null;
  const [pendingDelete, setPendingDelete] = useState(null);
  const [deletePending, setDeletePending] = useState(false);
  const [pendingRename, setPendingRename] = useState(null);
  const [renamePending, setRenamePending] = useState(false);
  const [commandPaletteOpen, setCommandPaletteOpen] = useState(false);
  const [b1ActivePane, setB1ActivePane] = useState("content");
  const [playbackTime, setPlaybackTime] = useState(null);
  const [previewPlaying, setPreviewPlaying] = useState(false);
  const prevPreviewPlayingRef = useRef(false);
  const [previewPlaybackRate, setPreviewPlaybackRate] = useState(() => loadSavedPlaybackRate(state.preferenceStorage));
  const [previewSubtitlesEnabled, updatePreviewSubtitlesEnabled] = useSubtitleEnabledPreference(state.preferenceStorage);
  const [previewSubtitleStyle, setPreviewSubtitleStyleState] = useState(() =>
    loadSubtitleStylePreference(state.preferenceStorage),
  );
  const setPreviewSubtitleStyle = (next) => {
    setPreviewSubtitleStyleState((current) => {
      const resolved = typeof next === "function" ? next(current) : next;
      persistSubtitleStylePreference(resolved, state.preferenceStorage);
      return resolved;
    });
  };
  const [followOverviewPlayback, setFollowOverviewPlayback] = useState(false);
  const [citationLocateToast, setCitationLocateToast] = useState(null);
  const [chatDraft, setChatDraft] = useState("");
  const containerRef = useRef(null);
  const mainAreaRef = useRef(null);
  const settingsModalRef = useRef(null);
  const usageModalRef = useRef(null);
  const mainWidth = useElementWidth(mainAreaRef);
  const containerWidth = useElementWidth(containerRef);
  const resizeCleanupRef = useRef(null);
  const latestLayoutsRef = useRef(layoutsByScope);
  latestLayoutsRef.current = layoutsByScope;
  const lastPersistedLayoutsRef = useRef({ video: null, series: null });
  const persistTimerRef = useRef(null);
  const preferenceStorageRef = useRef(state.preferenceStorage);
  preferenceStorageRef.current = state.preferenceStorage;
  const seekRequestRef = useRef({ request: null, enriched: null, sequence: 0 });
  if (!playerSeekRequest) {
    if (seekRequestRef.current.request !== null) {
      seekRequestRef.current = { request: null, enriched: null, sequence: seekRequestRef.current.sequence };
    }
  } else if (seekRequestRef.current.request !== playerSeekRequest) {
    const sequence = seekRequestRef.current.sequence + 1;
    seekRequestRef.current = {
      request: playerSeekRequest,
      sequence,
      enriched: {
        ...playerSeekRequest,
        requestId: `${playerSeekRequest.requestId ?? playerSeekRequest.seconds ?? "seek"}::${sequence}`,
      },
    };
  }
  const activeSeekRequest = playerSeekRequest && seekRequestRef.current.request === playerSeekRequest
    ? seekRequestRef.current.enriched
    : playerSeekRequest;
  const playerSeekKey = activeSeekRequest?.requestId ?? null;
  const lastOverviewFocusSeekKeyRef = useRef(null);
  const lastOverviewSeekRawIdRef = useRef(null);
  const playerToggleStateRef = useRef({ enabled: false, toggle: null });
  // Engage focus trap on open modals so keyboard users stay inside
  // (WCAG 2.4.3 Focus Order) and focus returns to the trigger on close.
  // The Control Center is a tall, multi-tab panel, not a single text-entry
  // form: focusing its first input on open scrolls short viewports past the
  // "快速配置与健康检查" heading and leaves the base-URL field in a blur-save
  // state that used to overwrite a typed API key. Park focus on the dialog
  // surface instead; the trap still keeps Tab inside.
  useFocusTrap(settingsModalRef, state.settingsPanelOpen, {
    focusFirstField: false,
    initialFocusSelector: '[role="dialog"]',
  });
  useFocusTrap(usageModalRef, state.usagePageOpen, { focusFirstField: false });
  // Any top-level surface owns the screen. While one is open the workspace
  // shell underneath must be inert (unclickable, unfocusable, unannounced) and
  // any save/test error banner moves to the top layer so a validation failure
  // triggered inside Settings/Usage/Import is still visible and dismissible.
  const anyModalOpen = state.settingsPanelOpen
    || state.usagePageOpen
    || Boolean(importModalState)
    || pendingDelete != null
    || pendingRename != null
    || commandPaletteOpen;
  useEffect(() => {
    if (typeof window === "undefined") {
      return undefined;
    }
    const handleGlobalKeyDown = (event) => {
      if (isImeComposing(event)) {
        return;
      }
      if ((event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === "k") {
        const otherModalOpen = state.settingsPanelOpen
          || state.usagePageOpen
          || Boolean(importModalState)
          || pendingDelete != null
          || pendingRename != null;
        if (otherModalOpen) {
          return;
        }
        event.preventDefault();
        setCommandPaletteOpen((open) => !open);
      }
    };
    window.addEventListener("keydown", handleGlobalKeyDown);
    return () => window.removeEventListener("keydown", handleGlobalKeyDown);
  }, [state.settingsPanelOpen, state.usagePageOpen, importModalState, pendingDelete, pendingRename]);
  const isPlaygroundHome = isPlaygroundSeries(activeSeries) && !selectedVideo;
  const b1Anchored = isPlaygroundHome
    ? null
    : getB1AnchoredParts(
      layout.studioLayout,
      layout.panelTools,
      studioScope,
      mediaPreviewEnabled,
    );
  const b1Active = Boolean(b1Anchored?.isDualPane);
  const b1LeftPanelId = b1Anchored?.leftPanelId ?? null;
  const b1RightPanelId = b1Anchored?.primaryRightPanelId ?? null;
  const b1RightToolId = b1RightPanelId
    ? (layout.panelTools[b1RightPanelId] ?? getPanelType(b1RightPanelId))
    : null;
  const b1InitialSplitRatio = (
    b1Anchored
    && Array.isArray(layout.studioLayout?.splitPercentages)
    && layout.studioLayout.splitPercentages.length === 2
  )
    ? layout.studioLayout.splitPercentages[0] / 100
    : null;
  const playerVisible = studioScope === "video" && mediaPreviewEnabled
    ? layout.playerVisible !== false
    : true;
  const effectiveMainWidth = mainWidth ?? (typeof window !== "undefined" ? window.innerWidth : 1094);
  const isSinglePaneViewport = isNarrow || effectiveMainWidth < WORKSPACE_LAYOUT_LIMITS.b1DualPaneMinMainWidth;
  const studioPanelIds = getStudioPanelIds(layout.studioLayout);
  const hasPreviewPanel = studioPanelIds.some(
    (panelId) => (layout.panelTools[panelId] ?? getPanelType(panelId)) === "preview",
  );
  const isPlayerPaneShown = studioScope === "video" && mediaPreviewEnabled
    ? (b1Anchored
      ? (isSinglePaneViewport ? (playerVisible && b1ActivePane === "player") : playerVisible)
      : hasPreviewPanel)
    : false;
  const activeLayoutPreset = detectActiveLayoutPreset(layout, studioScope, mediaPreviewEnabled);
  const activeContentDualSnapshot = extractContentDualPaneSnapshot(
    layout.studioLayout,
    layout.panelTools,
    studioScope,
    mediaPreviewEnabled,
  );
  const activeContentDualTools = activeContentDualSnapshot?.tools ?? null;
  const focusedTargetPanelId = (() => {
    const rightIds = b1Anchored
      ? getStudioPanelIds(b1Anchored.rightSubtree)
      : getStudioPanelIds(layout.studioLayout);
    if (focusedPanel && rightIds.includes(focusedPanel)) {
      return focusedPanel;
    }
    return rightIds[rightIds.length - 1] ?? null;
  })();
  const focusedTargetToolId = focusedTargetPanelId
    ? (layout.panelTools[focusedTargetPanelId] ?? getPanelType(focusedTargetPanelId))
    : null;
  const focusedPanelLabel = focusedTargetToolId
    ? (TOOL_TILES[focusedTargetToolId]?.label ?? SERIES_TOOL_TILES[focusedTargetToolId]?.label ?? (focusedTargetToolId === "studio" ? "全部工具" : ""))
    : "";
  const canResetB1Layout = studioScope === "video" && mediaPreviewEnabled && (
    !b1Active
    || !isPlayerPaneShown
    || layout.playerWidthCustomized
    || (b1RightToolId != null && b1RightToolId !== "ai-summary")
  );
  const chatScopeActive = selectedContextType === "series" || selectedContextType === "video";
  const hasRightPane = Boolean(activeSeries);
  const sidebarContainerWidth = containerWidth ?? (typeof window !== "undefined" ? window.innerWidth : 0);
  const sidebarMaxWidth = Math.max(
    layout.sidebarWidth,
    WORKSPACE_LAYOUT_LIMITS.sidebarMinWidth,
    sidebarContainerWidth - (hasRightPane
      ? WORKSPACE_LAYOUT_LIMITS.panelMinWidth
      : WORKSPACE_LAYOUT_LIMITS.contentMinWidth),
  );
  const currentAsrModel = generation.fasterWhisperModels?.find((model) => model.id === ui.asrModelQuality) ?? null;
  const summaryLocked = selectedContextType === "series"
    ? !(activeSeries?.videos ?? []).some((video) => video.processed)
    : selectedContextType === "video" && selectedVideo?.processed !== true;
  const chatPanelProps = {
    workspaceTitle: library?.workspace?.title,
    activeSeries,
    selectedVideo,
    selectedContextType,
    tools,
    chatMessages: chat.messages,
    chatSessions: chat.sessions,
    activeSessionId: chat.activeSessionId,
    chatPending: chat.pending,
    summaryLocked,
    contextUsage: chat.contextUsage,
    contextUsageLoading: chat.contextUsageLoading,
    ragModels: generation.ragModels,
    knowledgeMemorySnapshot: state.knowledgeMemorySnapshot,
    draft: chatDraft,
    onDraftChange: (nextDraft) => {
      setChatDraft(nextDraft);
    },
    onSelectChatSession: chat.selectChatSession,
    onStartNewChat: chat.startNewChat,
    onOpenSeekReference: chat.openSeekReference,
    onOpenCitationReference: openChatCitationReference,
    onOpenSettings: () => actions.openSettingsPanel("runtime"),
    onSubmitChat: chat.submit,
    onCancelChat: chat.cancel,
  };

  function flushLayoutPersistence() {
    if (typeof window !== "undefined" && persistTimerRef.current != null) {
      window.clearTimeout(persistTimerRef.current);
      persistTimerRef.current = null;
    }
    const latest = latestLayoutsRef.current;
    const persisted = lastPersistedLayoutsRef.current;
    const storage = preferenceStorageRef.current;
    if (persisted.video !== latest.video) {
      persistWorkspaceLayout(latest.video, "video", storage);
      persisted.video = latest.video;
    }
    if (persisted.series !== latest.series) {
      persistWorkspaceLayout(latest.series, "series", storage);
      persisted.series = latest.series;
    }
  }

  useEffect(() => {
    if (typeof window === "undefined") {
      flushLayoutPersistence();
      return undefined;
    }
    if (persistTimerRef.current != null) {
      window.clearTimeout(persistTimerRef.current);
    }
    persistTimerRef.current = window.setTimeout(() => {
      persistTimerRef.current = null;
      flushLayoutPersistence();
    }, LAYOUT_PERSIST_DEBOUNCE_MS);
    return undefined;
  }, [layoutsByScope]);

  useEffect(() => {
    if (typeof window === "undefined") {
      return undefined;
    }
    const handleFlush = () => flushLayoutPersistence();
    window.addEventListener("pagehide", handleFlush);
    window.addEventListener("beforeunload", handleFlush);
    return () => {
      window.removeEventListener("pagehide", handleFlush);
      window.removeEventListener("beforeunload", handleFlush);
      flushLayoutPersistence();
    };
  }, []);

  useEffect(() => () => {
    resizeCleanupRef.current?.();
    resizeCleanupRef.current = null;
  }, []);

  const selectedVideoKey = activeSeries && selectedVideo
    ? buildVideoKey(activeSeries.id, selectedVideo.id)
    : null;
  const { resumeSeconds, saveProgress, clearProgress } = useVideoProgress(
    selectedVideoKey,
    state.preferenceStorage,
  );

  useEffect(() => {
    const startedPlaying = previewPlaying && !prevPreviewPlayingRef.current;
    prevPreviewPlayingRef.current = previewPlaying;
    if (startedPlaying) {
      setIsSidebarOpen(false);
    }
  }, [previewPlaying]);

  useEffect(() => {
    setPlaybackTime(null);
    setPreviewPlaying(false);
    setFollowOverviewPlayback(false);
    setCitationLocateToast(null);
  }, [selectedVideoKey]);

  useEffect(() => {
    if (isPlayerPaneShown) {
      setCitationLocateToast(null);
    }
  }, [isPlayerPaneShown]);

  useEffect(() => {
    if (!citationLocateToast) {
      return undefined;
    }
    const timer = window.setTimeout(() => {
      setCitationLocateToast(null);
    }, 6000);
    return () => window.clearTimeout(timer);
  }, [citationLocateToast]);

  // A seek that asks to be seen (a study-plan segment, Ctrl+K chapter jump, or explicit "展开看画面")
  // reveals the player. Normal citation/timestamp seeks while the player is not currently visible use
  // smart non-disruptive locate: scroll/highlight an open 逐字稿 pane and surface a lightweight toast.
  useEffect(() => {
    if (!playerSeekRequest || studioScope !== "video") return;
    if (!mediaPreviewEnabled) {
      if (Number.isFinite(playerSeekRequest.seconds)) {
        actions?.focusOverviewAtTime?.(playerSeekRequest.seconds);
      }
      return;
    }
    if (!isPlayerPaneShown) {
      if (playerSeekRequest.reveal) {
        revealAnchoredPlayer();
        return;
      }
      if (Number.isFinite(playerSeekRequest.seconds)) {
        const rightIds = b1Anchored
          ? getStudioPanelIds(b1Anchored.rightSubtree)
          : studioPanelIds;
        const hasOverviewPane = rightIds.some((id) => (
          (layout.panelTools[id] ?? getPanelType(id)) === "overview"
        ));
        const rawRequestId = playerSeekRequest.requestId ?? null;
        const citationMatchesRequest = rawRequestId !== null && citationFocus?.requestId === rawRequestId;
        const repeatedRawRequest = rawRequestId !== null && lastOverviewSeekRawIdRef.current === rawRequestId;
        const alreadyFocusedThisRequest = lastOverviewFocusSeekKeyRef.current === playerSeekKey;
        if (
          hasOverviewPane
          && !alreadyFocusedThisRequest
          && !(citationMatchesRequest && !repeatedRawRequest)
        ) {
          lastOverviewFocusSeekKeyRef.current = playerSeekKey;
          actions?.focusOverviewAtTime?.(playerSeekRequest.seconds);
        }
        lastOverviewSeekRawIdRef.current = rawRequestId ?? playerSeekKey;
        setCitationLocateToast({
          requestId: playerSeekKey,
          seconds: playerSeekRequest.seconds,
          endSeconds: Number.isFinite(playerSeekRequest.endSeconds) ? playerSeekRequest.endSeconds : playerSeekRequest.seconds,
          chapterTitle: playerSeekRequest.chapterTitle ?? "",
          hasOverviewPane,
        });
      }
      return;
    }
    if (hasPreviewPanel) return;
    if (playerSeekRequest.reveal) {
      revealAnchoredPlayer();
    } else if (Number.isFinite(playerSeekRequest.seconds)) {
      actions?.focusOverviewAtTime?.(playerSeekRequest.seconds);
    }
  }, [playerSeekRequest, studioScope]);

  // Bare "P" toggles the player column in video workspaces (Shift+P remains previous video).
  playerToggleStateRef.current = {
    enabled: (
      typeof window !== "undefined"
      && !anyModalOpen
      && Boolean(activeSeries)
      && !isPlaygroundHome
      && studioScope === "video"
      && mediaPreviewEnabled
    ),
    toggle: togglePlayerVisible,
  };
  useEffect(() => {
    if (typeof window === "undefined") {
      return undefined;
    }
    const handlePlayerToggleKeyDown = (event) => {
      const toggleState = playerToggleStateRef.current;
      if (!toggleState?.enabled) return;
      if (isImeComposing(event)) return;
      if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
      if (String(event.key ?? "").toLowerCase() !== "p") return;
      const target = event.target;
      if (
        target instanceof HTMLElement
        && (
          target.tagName === "INPUT"
          || target.tagName === "TEXTAREA"
          || target.tagName === "SELECT"
          || target.isContentEditable
          || target.closest('[contenteditable="true"], [role="textbox"], [role="dialog"], [role="menu"], video')
        )
      ) {
        return;
      }
      event.preventDefault();
      toggleState.toggle?.();
    };
    window.addEventListener("keydown", handlePlayerToggleKeyDown);
    return () => window.removeEventListener("keydown", handlePlayerToggleKeyDown);
  }, []);

  function updatePreviewPlaybackRate(nextRate) {
    const numeric = Number(nextRate);
    if (!Number.isFinite(numeric) || numeric < 0.25 || numeric > 4) {
      return;
    }
    const snapped = snapPlaybackRate(numeric);
    setPreviewPlaybackRate(snapped);
    writePreferenceValue(state.preferenceStorage, PLAYER_PLAYBACK_RATE_KEY, snapped);
  }

  function beginResize(startEvent) {
    startEvent.preventDefault();
    startEvent.stopPropagation();

    const container = containerRef.current;
    if (!container) {
      return;
    }

    // Starting a new drag must not leak the previous drag's listeners or body styles.
    resizeCleanupRef.current?.();
    resizeCleanupRef.current = null;

    const startX = startEvent.clientX;
    const startSidebarWidth = layout.sidebarWidth;
    const containerWidth = container.getBoundingClientRect().width;

    function handlePointerMove(event) {
      const deltaX = event.clientX - startX;
      setLayout((current) => ({
        ...current,
        sidebarWidth: clampSidebarWidth({
          proposedWidth: startSidebarWidth + deltaX,
          containerWidth,
          hasRightPane,
        }),
      }));
    }

    function cleanupResize() {
      window.removeEventListener("pointermove", handlePointerMove);
      window.removeEventListener("pointerup", cleanupResize);
      window.removeEventListener("pointercancel", cleanupResize);
      window.removeEventListener("blur", cleanupResize);
      document.body.style.cursor = "";
      document.body.style.userSelect = "";
      if (resizeCleanupRef.current === cleanupResize) {
        resizeCleanupRef.current = null;
      }
    }

    resizeCleanupRef.current = cleanupResize;

    document.body.style.cursor = "col-resize";
    document.body.style.userSelect = "none";
    window.addEventListener("pointermove", handlePointerMove);
    window.addEventListener("pointerup", cleanupResize);
    window.addEventListener("pointercancel", cleanupResize);
    window.addEventListener("blur", cleanupResize);
  }

  function handleSidebarResizeKeyDown(event) {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") {
      return;
    }
    event.preventDefault();
    event.stopPropagation();

    const container = containerRef.current;
    if (!container) {
      return;
    }

    const step = event.shiftKey ? 64 : 16;
    const delta = event.key === "ArrowLeft" ? -step : step;

    setLayout((current) => ({
      ...current,
      sidebarWidth: clampSidebarWidth({
        proposedWidth: current.sidebarWidth + delta,
        containerWidth: container.getBoundingClientRect().width,
        hasRightPane,
      }),
    }));
  }

  function openStudioPanel(toolId, direction = "row", targetPanelId = focusedPanel) {
    if ((!mediaPreviewEnabled && toolId === 'preview') || !STUDIO_PANEL_TYPES.has(toolId) || !isPanelAllowedForScope(toolId, studioScope)) {
      return;
    }
    if (toolId === "preview") {
      revealAnchoredPlayer({ focusPreview: true });
      return;
    }
    const existingPanel = toolId === "studio" ? null : getStudioPanelIds(layout.studioLayout).find((panelId) => (
      (layout.panelTools[panelId] ?? getPanelType(panelId)) === toolId
    ));
    if (existingPanel) {
      setFocusedPanel(existingPanel);
      return;
    }
    const panelId = createPanelId(toolId);
    setLayout((current) => {
      // Keep the left player column anchored inside WorkspaceB1SplitView when splitting panels
      // on the right so the <video> instance never unmounts or reloads during panel splits.
      const anchored = getB1AnchoredParts(current.studioLayout, current.panelTools, studioScope, mediaPreviewEnabled);
      if (anchored && toolId !== "preview") {
        const rightIds = getStudioPanelIds(anchored.rightSubtree);
        const resolvedRightTarget = (targetPanelId && rightIds.includes(targetPanelId))
          ? targetPanelId
          : (rightIds[rightIds.length - 1] ?? null);
        const nextRightSubtree = resolvedRightTarget
          ? splitStudioPanel(anchored.rightSubtree, resolvedRightTarget, panelId, direction)
          : panelId;
        const { splitPercentages, ...restRoot } = current.studioLayout;
        return {
          ...current,
          studioLayout: {
            ...restRoot,
            children: [anchored.leftPanelId, nextRightSubtree],
          },
          panelTools: { ...current.panelTools, [panelId]: toolId },
        };
      }
      const baseStudioLayout = current.studioLayout;
      const studioIds = getStudioPanelIds(baseStudioLayout);
      const resolvedTargetPanelId = (targetPanelId && studioIds.includes(targetPanelId))
        ? targetPanelId
        : (studioIds[studioIds.length - 1] ?? null);
      return {
        ...current,
        studioLayout: baseStudioLayout && resolvedTargetPanelId
          ? splitStudioPanel(baseStudioLayout, resolvedTargetPanelId, panelId, direction)
          : panelId,
        panelTools: { ...current.panelTools, [panelId]: toolId },
      };
    });
    setFocusedPanel(panelId);
  }

  // From a video's study plan: switch to the series scope and open the course plan panel there.
  const [pendingSeriesTool, setPendingSeriesTool] = useState(null);
  function openSeriesStudyPlan() {
    setPendingSeriesTool("series-study-plan");
    actions.selectSeriesContext();
  }
  useEffect(() => {
    if (!pendingSeriesTool || studioScope !== "series") return;
    setPendingSeriesTool(null);
    openStudioPanel(pendingSeriesTool, "row", getStudioPanelIds(layout.studioLayout)[0] ?? null);
  }, [pendingSeriesTool, studioScope]);

  // From a series view ("进入视频概括" / "进入视频笔记"): select the video, then show the tool once the
  // video scope is active. Setting it right away does nothing — the series scope rejects video tools.
  const [pendingVideoTool, setPendingVideoTool] = useState(null);
  function openVideoTool(seriesId, videoId, toolId) {
    setPendingVideoTool({ videoId, toolId });
    actions.selectVideo(seriesId, videoId);
  }
  useEffect(() => {
    if (!pendingVideoTool || studioScope !== "video" || selectedVideo?.id !== pendingVideoTool.videoId) return;
    setPendingVideoTool(null);
    const existing = getStudioPanelIds(layout.studioLayout).find((panelId) => (layout.panelTools[panelId] ?? getPanelType(panelId)) === pendingVideoTool.toolId);
    if (existing) {
      setFocusedPanel(existing);
    } else if (isB1DualPaneLayout(layout.studioLayout, layout.panelTools, studioScope, mediaPreviewEnabled)) {
      setPanelTool(layout.studioLayout.children[1], pendingVideoTool.toolId);
    } else {
      openStudioPanel(pendingVideoTool.toolId, "row", getStudioPanelIds(layout.studioLayout)[0] ?? null);
    }
  }, [pendingVideoTool, studioScope, selectedVideo?.id]);

  function openChatCitationReference(reference) {
    chat.openCitationReference(reference);
  }

  function setPanelTool(panelId, toolId) {
    if (toolId === "preview") {
      // Preview is the anchored player column; never convert a content panel into a second preview.
      if (mediaPreviewEnabled && studioScope === "video") {
        revealAnchoredPlayer({ focusPreview: true });
      }
      return;
    }
    if (!STUDIO_PANEL_TYPES.has(toolId) || !isPanelAllowedForScope(toolId, studioScope)) return;
    setLayout((current) => {
      const nextPanelTools = { ...current.panelTools, [panelId]: toolId };
      const dualSnapshot = extractContentDualPaneSnapshot(current.studioLayout, nextPanelTools, studioScope, mediaPreviewEnabled);
      return {
        ...current,
        panelTools: nextPanelTools,
        ...(dualSnapshot ? { rememberedContentDualPane: dualSnapshot } : {}),
      };
    });
    setFocusedPanel(panelId);
  }

  function syncMosaicToB1(current, nextStudioLayout, nextPanelTools) {
    const wasB1 = isB1DualPaneLayout(current.studioLayout, current.panelTools, studioScope, mediaPreviewEnabled);
    const nowB1 = isB1DualPaneLayout(nextStudioLayout, nextPanelTools, studioScope, mediaPreviewEnabled);
    if (
      !wasB1
      && nowB1
      && nextStudioLayout
      && typeof nextStudioLayout === "object"
      && Array.isArray(nextStudioLayout.splitPercentages)
      && nextStudioLayout.splitPercentages.length === 2
    ) {
      const effectiveMain = mainWidth ?? 1094;
      const syncedPlayerWidth = clampPlayerWidth({
        proposedWidth: (effectiveMain * nextStudioLayout.splitPercentages[0]) / 100,
        mainWidth: effectiveMain,
      });
      const { splitPercentages, ...cleanStudioLayout } = nextStudioLayout;
      return {
        playerWidth: syncedPlayerWidth,
        playerWidthCustomized: true,
        studioLayout: cleanStudioLayout,
      };
    }
    return {
      playerWidth: current.playerWidth,
      playerWidthCustomized: current.playerWidthCustomized,
      studioLayout: nextStudioLayout,
    };
  }

  function closeStudioPanel(panelId) {
    setLayout((current) => {
      const panelTools = { ...current.panelTools };
      delete panelTools[panelId];
      const nextStudioLayout = removeStudioPanel(current.studioLayout, panelId, studioScope, panelTools);
      const synced = syncMosaicToB1(current, nextStudioLayout, panelTools);
      return {
        ...current,
        ...synced,
        panelTools,
      };
    });
    setFocusedPanel((current) => current === panelId ? null : current);
  }

  function handleMosaicLayoutChange(nextStudioLayout) {
    setLayout((current) => {
      const synced = syncMosaicToB1(current, nextStudioLayout, current.panelTools);
      return {
        ...current,
        ...synced,
      };
    });
  }

  function handleB1RightMosaicLayoutChange(nextRightSubtree) {
    if (!nextRightSubtree) {
      return;
    }
    setLayout((current) => {
      const anchored = getB1AnchoredParts(current.studioLayout, current.panelTools, studioScope, mediaPreviewEnabled);
      if (!anchored) {
        return current;
      }
      const nextStudioLayout = {
        type: "split",
        direction: "row",
        children: [anchored.leftPanelId, nextRightSubtree],
      };
      const dualSnapshot = extractContentDualPaneSnapshot(nextStudioLayout, current.panelTools, studioScope, mediaPreviewEnabled);
      return {
        ...current,
        studioLayout: nextStudioLayout,
        ...(dualSnapshot ? { rememberedContentDualPane: dualSnapshot } : {}),
      };
    });
  }

  function findPreviewPanelId(targetLayout) {
    const panelTools = targetLayout?.panelTools ?? {};
    return getStudioPanelIds(targetLayout?.studioLayout).find(
      (id) => (panelTools[id] ?? getPanelType(id)) === "preview",
    ) ?? null;
  }

  function ensurePreviewAnchoredLayout(current, anchorPreviewId = null) {
    const anchored = getB1AnchoredParts(current.studioLayout, current.panelTools, studioScope, mediaPreviewEnabled);
    if (anchored) {
      return current.playerVisible === true && current.playerVisibleExplicit === true
        ? current
        : { ...current, playerVisible: true, playerVisibleExplicit: true };
    }
    const currentIds = getStudioPanelIds(current.studioLayout);
    const hasPreview = currentIds.some((id) => (current.panelTools[id] ?? getPanelType(id)) === "preview");
    if (hasPreview) {
      return current.playerVisible === true && current.playerVisibleExplicit === true
        ? current
        : { ...current, playerVisible: true, playerVisibleExplicit: true };
    }
    if (!current.studioLayout) {
      const fallback = createB1DefaultLayout(current);
      return {
        ...current,
        playerVisible: true,
        playerVisibleExplicit: true,
        studioLayout: fallback.studioLayout,
        panelTools: fallback.panelTools,
      };
    }
    // Choose an unused id so an old non-preview "preview::default" panel cannot shadow the anchor.
    const previewPanelId = anchorPreviewId
      ?? (currentIds.includes("preview::default") ? createPanelId("preview") : "preview::default");
    return {
      ...current,
      playerVisible: true,
      playerVisibleExplicit: true,
      studioLayout: { type: "split", direction: "row", children: [previewPanelId, current.studioLayout] },
      panelTools: { ...current.panelTools, [previewPanelId]: "preview" },
    };
  }

  function revealAnchoredPlayer({ focusPreview = false } = {}) {
    if (studioScope !== "video" || !mediaPreviewEnabled) {
      return;
    }
    setCitationLocateToast(null);
    if (isSinglePaneViewport) {
      setB1ActivePane("player");
    }
    if (
      b1Anchored
      && !b1Anchored.isDualPane
      && isSidebarOpen
      && typeof window !== "undefined"
      && window.innerWidth < 1220
    ) {
      setIsSidebarOpen(false);
    }
    const existingPreviewId = b1Anchored?.leftPanelId ?? findPreviewPanelId(layout);
    const currentPanelIds = getStudioPanelIds(layout?.studioLayout);
    const anchorPreviewId = !existingPreviewId && currentPanelIds.includes("preview::default")
      ? createPanelId("preview")
      : null;
    setLayout((current) => ensurePreviewAnchoredLayout(current, anchorPreviewId));
    if (focusPreview) {
      const focusTargetId = existingPreviewId ?? anchorPreviewId ?? "preview::default";
      setFocusedPanel(focusTargetId);
    }
  }

  function togglePlayerVisible() {
    if (studioScope !== "video" || !mediaPreviewEnabled) {
      return;
    }
    const nextShown = !isPlayerPaneShown;
    setCitationLocateToast(null);
    if (nextShown) {
      revealAnchoredPlayer({ focusPreview: false });
      return;
    }
    if (b1Anchored && isSinglePaneViewport) {
      // On single-pane viewports, switching back to content should not clobber persisted desktop playerVisible.
      setB1ActivePane("content");
      return;
    }
    setLayout((current) => {
      const anchored = getB1AnchoredParts(current.studioLayout, current.panelTools, studioScope, mediaPreviewEnabled);
      if (anchored) {
        return { ...current, playerVisible: false, playerVisibleExplicit: true };
      }
      const previewIds = getStudioPanelIds(current.studioLayout).filter(
        (id) => (current.panelTools[id] ?? getPanelType(id)) === "preview",
      );
      if (previewIds.length === 0) {
        return { ...current, playerVisible: false, playerVisibleExplicit: true };
      }
      let nextStudioLayout = current.studioLayout;
      const nextPanelTools = { ...current.panelTools };
      for (const id of previewIds) {
        delete nextPanelTools[id];
        nextStudioLayout = removeStudioPanel(nextStudioLayout, id, studioScope, nextPanelTools);
      }
      return {
        ...current,
        studioLayout: nextStudioLayout,
        panelTools: nextPanelTools,
        playerVisible: false,
        playerVisibleExplicit: true,
      };
    });
  }

  function selectLayoutPreset(presetId, options = {}) {
    if (studioScope !== "video" || !mediaPreviewEnabled) {
      return;
    }
    setCitationLocateToast(null);
    if (presetId === "media-dual") {
      if (isSinglePaneViewport) {
        setB1ActivePane("player");
      }
      setLayout((current) => {
        const anchored = getB1AnchoredParts(current.studioLayout, current.panelTools, studioScope, mediaPreviewEnabled);
        if (anchored?.isDualPane) {
          return {
            ...current,
            playerVisible: true,
            playerVisibleExplicit: true,
          };
        }
        const preferredTool = (
          focusedTargetToolId
          && focusedTargetToolId !== "preview"
          && isPanelAllowedForScope(focusedTargetToolId, "video")
        )
          ? focusedTargetToolId
          : "ai-summary";
        const contentPanelId = "ai-summary::default";
        return {
          ...current,
          playerVisible: true,
          playerVisibleExplicit: true,
          studioLayout: {
            type: "split",
            direction: "row",
            children: ["preview::default", contentPanelId],
          },
          panelTools: preferredTool === "ai-summary" ? {} : { [contentPanelId]: preferredTool },
        };
      });
      setFocusedPanel("ai-summary::default");
      return;
    }
    if (presetId === "content-dual") {
      const nextDualLayout = createPureContentDualPaneLayout(layout, options);
      const nextRightIds = getStudioPanelIds(nextDualLayout.studioLayout).filter((id) => id !== "preview::default");
      setLayout((current) => ({
        ...createPureContentDualPaneLayout(current, options),
        playerVisibleExplicit: true,
      }));
      setFocusedPanel(nextRightIds[0] ?? null);
      return;
    }
    if (presetId === "focus-single") {
      const preferredTool = (
        focusedTargetToolId
        && focusedTargetToolId !== "preview"
        && isPanelAllowedForScope(focusedTargetToolId, "video")
      )
        ? focusedTargetToolId
        : (b1RightToolId && b1RightToolId !== "preview" ? b1RightToolId : "ai-summary");
      setLayout((current) => ({
        ...createFocusSinglePaneLayout(current, { toolId: preferredTool }),
        playerVisibleExplicit: true,
      }));
      setFocusedPanel("ai-summary::default");
    }
  }

  function switchToOverviewForCitation(toastInfo) {
    if (!toastInfo) return;
    const targetIds = b1Anchored
      ? getStudioPanelIds(b1Anchored.rightSubtree)
      : getStudioPanelIds(layout?.studioLayout);
    const panelTools = layout?.panelTools ?? {};
    const contentIds = targetIds.filter((id) => (panelTools[id] ?? getPanelType(id)) !== "preview");
    const targetPanelId = contentIds.length > 1
      ? contentIds[contentIds.length - 1]
      : (contentIds[0] ?? null);
    if (targetPanelId) {
      setPanelTool(targetPanelId, "overview");
    }
    if (Number.isFinite(toastInfo.seconds)) {
      actions?.focusOverviewAtTime?.(toastInfo.seconds);
    }
    setCitationLocateToast((current) => (
      current ? { ...current, hasOverviewPane: true } : null
    ));
  }

  function revealPlayerForCitation(toastInfo) {
    if (!toastInfo) return;
    revealAnchoredPlayer();
    if (Number.isFinite(toastInfo.seconds)) {
      shell?.player?.seekToTime?.({
        seconds: toastInfo.seconds,
        endSeconds: toastInfo.endSeconds,
        chapterTitle: toastInfo.chapterTitle,
        reveal: true,
      });
    }
  }

  function updatePlayerWidth(nextWidth, liveMainWidth = null) {
    setLayout((current) => {
      const nextStudioLayout = (
        current.studioLayout
        && typeof current.studioLayout === "object"
        && "splitPercentages" in current.studioLayout
      )
        ? (({ splitPercentages, ...rest }) => rest)(current.studioLayout)
        : current.studioLayout;
      const effectiveMainWidth = Number.isFinite(liveMainWidth) && liveMainWidth > 0
        ? liveMainWidth
        : (mainAreaRef.current?.getBoundingClientRect().width || mainWidth || 1094);
      return {
        ...current,
        playerWidth: clampPlayerWidth({
          proposedWidth: nextWidth,
          mainWidth: effectiveMainWidth,
        }),
        playerWidthCustomized: true,
        studioLayout: nextStudioLayout,
      };
    });
  }

  function adoptLegacySplitRatio(convertedWidth) {
    setLayout((current) => {
      const nextStudioLayout = (
        current.studioLayout
        && typeof current.studioLayout === "object"
        && "splitPercentages" in current.studioLayout
      )
        ? (({ splitPercentages, ...rest }) => rest)(current.studioLayout)
        : current.studioLayout;
      return {
        ...current,
        playerWidth: convertedWidth,
        playerWidthCustomized: true,
        studioLayout: nextStudioLayout,
      };
    });
  }

  function resetPlayerWidth() {
    setLayout((current) => ({
      ...current,
      playerWidth: WORKSPACE_LAYOUT_LIMITS.playerDefaultWidth,
      playerWidthCustomized: false,
    }));
  }

  function resetToB1Layout() {
    setLayout((current) => ({
      ...createB1DefaultLayout(current),
      playerVisibleExplicit: true,
    }));
    if (isSinglePaneViewport) {
      setB1ActivePane("player");
    }
    setFocusedPanel("preview::default");
  }

  function followInOverview(panelId) {
    setPanelTool(panelId, "overview");
    setFollowOverviewPlayback(true);
    actions.focusOverviewAtTime(Number.isFinite(playbackTime) ? playbackTime : 0);
  }

  function updateChatDrawerWidth(proposedWidth) {
    setLayout((current) => ({
      ...current,
      chatDrawerWidth: clampChatDrawerWidth({ proposedWidth, viewportWidth: window.innerWidth }),
    }));
  }

  function renderB1PlayerPane(panelId, singlePaneExtra = null, paneVisible = playerVisible) {
    const previewExportActions = selectedVideo
      ? buildWorkspaceToolExportActions({
        resourceUrl: api.resourceUrl,
        allowedExports: host.exportOptions,
        activeSeries,
        notes,
        summary,
        toolId: "preview",
        selectedVideo,
        tools,
      })
      : [];
    const rawPreviewSource = tools?.preview?.previewUrl ?? previewUrl;
    const videoSource = rawPreviewSource ? api.resourceUrl(rawPreviewSource) : undefined;
    const seriesVideos = Array.isArray(activeSeries?.videos) ? activeSeries.videos : [];
    const activeVideoIndex = selectedVideo
      ? seriesVideos.findIndex((video) => video.id === selectedVideo.id)
      : -1;
    const prevSeriesVideo = activeVideoIndex > 0 ? seriesVideos[activeVideoIndex - 1] : null;
    const nextSeriesVideo = activeVideoIndex >= 0 && activeVideoIndex < seriesVideos.length - 1
      ? seriesVideos[activeVideoIndex + 1]
      : null;
    return (
      <div className="flex h-full min-h-0 flex-col">
        {singlePaneExtra?.compactSinglePane ? (
          <WorkspacePanelToolBar
            scope={studioScope}
            toolId={singlePaneExtra.rightToolId}
            onSelectTool={(nextTool) => setPanelTool(singlePaneExtra.rightPanelId, nextTool)}
            tools={tools}
            activeSeries={activeSeries}
            selectedVideo={selectedVideo}
            mediaPreviewEnabled={mediaPreviewEnabled}
            previewPlaying={previewPlaying}
            followOverviewPlayback={followOverviewPlayback}
            onFollowOverviewPlaybackChange={setFollowOverviewPlayback}
            onFollowInOverview={() => followInOverview(singlePaneExtra.rightPanelId)}
            narrow={isNarrow}
            compactSinglePane
            activePane={singlePaneExtra.activePane}
            onSwitchPane={singlePaneExtra.onSwitchPane}
          />
        ) : null}
        <div className="min-h-0 flex-1 overflow-hidden">
          <WorkspacePlayerColumn
            seriesId={state.selectedSeriesId}
            videoId={state.selectedVideoId}
            selectedVideo={selectedVideo}
            videoSource={videoSource}
            subtitleSource={tools?.preview?.subtitleUrl ?? null}
            playerSeekRequest={activeSeekRequest}
            preferenceStorage={state.preferenceStorage}
            resumeSeconds={resumeSeconds}
            playbackTime={playbackTime}
            onTimeUpdate={(seconds) => {
              setPlaybackTime(seconds);
              saveProgress(seconds);
            }}
            onPlaybackEnded={clearProgress}
            onPlaybackStateChange={setPreviewPlaying}
            playbackRate={previewPlaybackRate}
            onPlaybackRateChange={updatePreviewPlaybackRate}
            prevVideo={prevSeriesVideo}
            nextVideo={nextSeriesVideo}
            onSelectPrevVideo={prevSeriesVideo && activeSeries ? () => actions.selectVideo(activeSeries.id, prevSeriesVideo.id) : null}
            onSelectNextVideo={nextSeriesVideo && activeSeries ? () => actions.selectVideo(activeSeries.id, nextSeriesVideo.id) : null}
            subtitlesEnabled={previewSubtitlesEnabled}
            onSubtitlesEnabledChange={updatePreviewSubtitlesEnabled}
            subtitleStyle={previewSubtitleStyle}
            onSubtitleStyleChange={setPreviewSubtitleStyle}
            followOverviewPlayback={followOverviewPlayback}
            onFollowOverviewPlaybackChange={setFollowOverviewPlayback}
            hostRenderVideoPlayer={typeof host.renderVideoPlayer === "function" ? host.renderVideoPlayer : null}
            openUsagePage={actions.openUsagePage}
            exportActions={previewExportActions}
            summary={summary}
            summaryLoading={state.summaryLoading}
            onSeek={(request) => shell?.player?.seekToTime?.(request)}
            canGenerateSummary={Boolean(selectedVideo && !(selectedVideo.isLinked || selectedVideo.status === "linked") && selectedVideo.status !== "source_missing")}
            isGeneratingSummary={generation.isGeneratingSummary}
            onGenerateSummary={() => actions.generateVideo?.()}
            knowledgeCardCount={Array.isArray(shell.knowledgeCards?.cards) ? shell.knowledgeCards.cards.length : 0}
            noteCount={Array.isArray(shell.notes?.notes) ? shell.notes.notes.length : 0}
            renderKnowledgeCards={() => (
              <WorkspaceVideoScopePane
                page={page}
                panelToolId="knowledge-cards"
                embeddedInStudioPanel
                showPanelToolBar={false}
                playbackTime={playbackTime}
                followOverviewPlayback={followOverviewPlayback}
                onFollowOverviewPlaybackChange={setFollowOverviewPlayback}
              />
            )}
            renderNotes={() => (
              <WorkspaceVideoScopePane
                page={page}
                panelToolId="notes"
                embeddedInStudioPanel
                showPanelToolBar={false}
                playbackTime={playbackTime}
                followOverviewPlayback={followOverviewPlayback}
                onFollowOverviewPlaybackChange={setFollowOverviewPlayback}
              />
            )}
            shortcutsEnabled={!anyModalOpen}
            anyModalOpen={anyModalOpen}
            playerVisible={paneVisible}
          />
        </div>
      </div>
    );
  }

  function selectToolFromPalette(toolId) {
    if (toolId === "preview") {
      revealAnchoredPlayer({ focusPreview: true });
      return;
    }
    if (b1Active && b1RightPanelId) {
      setPanelTool(b1RightPanelId, toolId);
      if (isSinglePaneViewport) {
        setB1ActivePane("content");
      }
      return;
    }
    const existing = getStudioPanelIds(layout.studioLayout).find((id) => (
      (layout.panelTools[id] ?? getPanelType(id)) === toolId
    ));
    if (existing) {
      setFocusedPanel(existing);
      return;
    }
    const targetId = getStudioPanelIds(layout.studioLayout).find((id) => (
      (layout.panelTools[id] ?? getPanelType(id)) !== "preview"
    )) ?? getStudioPanelIds(layout.studioLayout)[0] ?? null;
    if (targetId) {
      setPanelTool(targetId, toolId);
    } else {
      openStudioPanel(toolId, "row", null);
    }
  }

  function renderContentPane(panelId, fallbackToolId, singlePaneExtra = null) {
    const toolId = layout.panelTools[panelId] ?? fallbackToolId;
    if (toolId === "preview") {
      return renderB1PlayerPane(panelId, singlePaneExtra, true);
    }
    const toolbarProps = {
      mediaPreviewEnabled,
      previewPlaying,
      onFollowInOverview: () => followInOverview(panelId),
      narrow: isNarrow,
      compactSinglePane: Boolean(singlePaneExtra?.compactSinglePane),
      activePane: singlePaneExtra?.activePane ?? "content",
      onSwitchPane: singlePaneExtra?.onSwitchPane ?? null,
    };
    if (toolId === "ai-chat") {
      const showChatToolBar = b1Active || Boolean(singlePaneExtra?.compactSinglePane);
      if (!showChatToolBar) {
        return <WorkspaceChatPanel {...chatPanelProps} />;
      }
      return (
        <div className="flex h-full min-h-0 flex-col">
          <WorkspacePanelToolBar
            scope={studioScope}
            toolId={toolId}
            onSelectTool={(nextTool) => setPanelTool(panelId, nextTool)}
            tools={tools}
            activeSeries={activeSeries}
            selectedVideo={selectedVideo}
            mediaPreviewEnabled={mediaPreviewEnabled}
            previewPlaying={previewPlaying}
            followOverviewPlayback={followOverviewPlayback}
            onFollowOverviewPlaybackChange={setFollowOverviewPlayback}
            onFollowInOverview={toolbarProps.onFollowInOverview}
            narrow={isNarrow}
            compactSinglePane={toolbarProps.compactSinglePane}
            activePane={toolbarProps.activePane}
            onSwitchPane={toolbarProps.onSwitchPane}
          />
          <div className="min-h-0 flex-1 overflow-hidden">
            <WorkspaceChatPanel {...chatPanelProps} />
          </div>
        </div>
      );
    }
    if (toolId === "series-overview" || toolId === "series-mindmap" || toolId === "series-notes" || toolId === "series-study-plan") {
      return (
        <WorkspaceVideoScopePane
          page={page}
          panelToolId={toolId}
          onPanelSelectTool={(nextTool) => setPanelTool(panelId, nextTool)}
          onOpenVideoTool={openVideoTool}
          embeddedInStudioPanel
          {...toolbarProps}
        />
      );
    }
    return (
      <WorkspaceVideoScopePane
        page={page}
        panelToolId={toolId}
        onPanelSelectTool={(nextTool) => setPanelTool(panelId, nextTool)}
        embeddedInStudioPanel
        onOpenSeriesStudyPlan={openSeriesStudyPlan}
        playbackTime={playbackTime}
        followOverviewPlayback={followOverviewPlayback}
        onFollowOverviewPlaybackChange={setFollowOverviewPlayback}
        {...toolbarProps}
      />
    );
  }

  function renderStudioPanel(panelId, fallbackToolId) {
    return renderContentPane(panelId, fallbackToolId);
  }

  function renderPanelActions(panelId, toolId) {
    // 播放列内置字幕设置与视频导出，内容工具面板内置 WorkspacePanelToolBar（含导出菜单），
    // Mosaic 标题栏不再重复渲染这些操作。
    return null;
  }

  function renderPanelTrailingActions(panelId, toolId) {
    if (toolId === "ai-chat") {
      return (
        <WorkspaceChatSessionManager
          chatSessions={chat.sessions}
          activeSessionId={chat.activeSessionId}
          onSelectChatSession={chat.selectChatSession}
          onStartNewChat={chat.startNewChat}
        />
      );
    }
    if (toolId !== "preview") {
      return null;
    }
    return (
      <AnimatePresence initial={false}>
        {previewPlaying && tools?.overview?.generated === true ? (
          <motion.div
            initial={{ opacity: 0, x: 6, scale: 0.96 }}
            animate={{ opacity: 1, x: 0, scale: 1 }}
            exit={{ opacity: 0, x: 6, scale: 0.96 }}
            transition={{ duration: 0.18, ease: "easeOut" }}
          >
            <button
              type="button"
              onClick={() => {
                const contentPanel = getStudioPanelIds(layout.studioLayout).find((id) => (
                  (layout.panelTools[id] ?? getPanelType(id)) !== "preview"
                ));
                if (contentPanel) {
                  setPanelTool(contentPanel, "overview");
                  setFollowOverviewPlayback(true);
                }
                actions.focusOverviewAtTime(Number.isFinite(playbackTime) ? playbackTime : 0);
              }}
              className="inline-flex h-7 items-center gap-1.5 rounded-lg px-2 text-xs font-semibold text-accent transition-colors hover:bg-accent/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40 dark:hover:bg-accent/15"
            >
              <Captions size={14} aria-hidden="true" />
              查看当前逐字稿
            </button>
          </motion.div>
        ) : null}
      </AnimatePresence>
    );
  }

  function renderPanelLeadingActions(panelId, toolId) {
    if (toolId !== "ai-chat") {
      return null;
    }
    // AI 对话面板未内嵌 WorkspacePanelToolBar，保留返回全部工具面包屑。
    return <WorkspaceBackButton onClick={() => setPanelTool(panelId, "studio")} variant={isNarrow ? "panel" : "crumb"} />;
  }

  if (state.loading && !summary) {
    const waitingForBackend = !state.backendReady;
    return (
      <div className="flex h-dvh w-full items-center justify-center bg-transparent">
        <div className="workspace-panel max-w-md rounded-3xl border p-8 text-center">
          <h1 className="mb-3 text-2xl font-bold text-strong">
            {waitingForBackend ? "正在启动服务..." : "正在载入知识工作台"}
          </h1>
          <p className="text-subtle">
            {waitingForBackend
              ? "正在等待后端服务响应，请稍等...."
              : "正在扫描 `videos/` 目录并构建当前工作区。"}
          </p>
        </div>
      </div>
    );
  }

  return (
    <MotionConfig reducedMotion={useGpuMotion ? "user" : "always"}>
    <div ref={containerRef} data-gpu-motion={useGpuMotion ? "on" : "off"} inert={anyModalOpen ? true : undefined} aria-hidden={anyModalOpen ? "true" : undefined} className="relative flex h-dvh w-full overflow-hidden gap-0 md:p-3 text-strong transition-colors">
      {/* Shared outer frame: full-bleed on narrow viewports, single split card from md up. */}
      <div className={`workspace-panel relative flex flex-1 min-w-0 min-h-0 overflow-hidden border-0 rounded-none md:rounded-4xl md:border ${
        activeSeries
          ? (!isNarrow && isSidebarOpen
            ? "md:grid md:grid-cols-[auto_auto_minmax(0,1fr)] md:grid-rows-[minmax(0,1fr)_auto]"
            : (!isNarrow && sidebarTransitionPhase === "closing"
              ? "md:grid md:grid-cols-[minmax(0,1fr)] md:grid-rows-[minmax(0,1fr)_auto]"
              : "md:grid md:grid-cols-[auto_minmax(0,1fr)] md:grid-rows-[minmax(0,1fr)_auto]"))
          : "md:grid md:grid-cols-[minmax(0,1fr)] md:grid-rows-[minmax(0,1fr)_auto]"
      }`}>
      {/* Left Sidebar: the open series' videos. The home page is a full-width grid of series instead. */}
      {activeSeries ? (<>
      <aside
        data-sidebar-phase={sidebarTransitionPhase}
        style={
          !isNarrow
            ? { width: (isSidebarOpen || sidebarTransitionPhase === "closing") ? `${layout.sidebarWidth}px` : "0px" }
            : undefined
        }
        className={`shrink-0 min-h-0 flex flex-col border-0 overflow-hidden bg-surface ${
          isNarrow
            ? `absolute inset-0 z-40 w-full transition-transform duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none ${isSidebarOpen ? "translate-x-0" : "-translate-x-full pointer-events-none"}`
            : sidebarTransitionPhase === "closing"
              ? "pointer-events-none absolute inset-y-0 left-0 z-30 md:bg-surface shadow-xl md:border-r md:border-line dark:md:border-line-strong workspace-sidebar-closing"
              : `relative z-10 md:bg-transparent transition-[border-color,background-color] duration-200 ${
                  isSidebarOpen
                    ? `opacity-100 md:border-r md:border-line dark:md:border-line-strong ${sidebarTransitionPhase === "opening" ? "workspace-sidebar-opening" : ""}`
                    : "w-0 opacity-0 md:border-r-0 m-0"
                }`
        }`}
        inert={!isSidebarOpen ? true : undefined}
        aria-hidden={!isSidebarOpen ? "true" : undefined}
      >
        <div
          style={!isNarrow ? { width: `${layout.sidebarWidth}px` } : undefined}
          className="flex h-full min-h-0 w-full shrink-0 flex-col"
        >
        {isNarrow ? (
          <button
            type="button"
            onClick={() => setIsSidebarOpen(false)}
            aria-label="收起列表"
            className="absolute right-3 top-3 z-20 inline-flex h-9 w-9 items-center justify-center rounded-full text-faint hover:bg-soft"
          >
            <X size={18} />
          </button>
        ) : null}
        {sidebarHeader && <div className="shrink-0">{sidebarHeader}</div>}
        <div className="min-h-0 flex flex-1 flex-col">
          {(
            <WorkspaceLibraryPanel
              activeSeries={activeSeries}
              preferenceStorage={state.preferenceStorage}
              indexSnapshot={state.knowledgeMemorySnapshot}
              selectedContextType={selectedContextType}
              selectedVideo={selectedVideo}
              isGeneratingSelectedVideo={generation.isGeneratingSummary}
              isGeneratingSeries={generation.isGeneratingSeries}
              seriesGenerationQueue={generation.seriesGenerationQueue}
              downloadingVideoKey={generation.downloadingVideoKey}
              onEnterLibraryHome={actions.enterLibraryHome}
              onSelectSeriesContext={() => {
                actions.selectSeriesContext();
                if (isNarrow) setIsSidebarOpen(false);
              }}
              onSelectVideo={actions.selectVideo}
              onGenerateVideo={actions.generateVideo}
              onProcessLinkedVideo={actions.processLinkedVideo}
              processingMode={shell.processingMode}
              onChangeProcessingMode={host.features?.sourceRegeneration === false ? null : actions.changeProcessingMode}
              allowSourceRegeneration={host.features?.sourceRegeneration !== false}
              summaryStyleInFooter={host.features?.summaryStyleAtConfirmation !== true}
              onRelinkVideo={actions.relinkVideo}
              onGenerateSeries={actions.generateSeries}
              onGenerateSelectedVideos={(videoIds) => actions.generateSeries?.({ videoIds })}
              onCancelGeneration={host.features?.generationCancellation === false ? null : actions.cancelGeneration}
              onDownloadVideo={actions.downloadVideo}
              onAddPlaygroundVideo={() => setImportModalState({ mode: "playground" })}
              onAddSeriesVideo={() => {
                if (!activeSeries) {
                  return;
                }
                setImportModalState({
                  mode: "series-video",
                  targetSeriesId: activeSeries.id,
                  targetSeriesTitle: activeSeries.title,
                });
              }}
              onDeleteSeries={actions.deleteSeries}
              onRequestRenameSeries={() => {
                if (activeSeries) {
                  setPendingRename({ kind: "series", title: activeSeries.title, entityLabel: "系列名称" });
                }
              }}
              onRequestDeleteSeries={() => {
                if (!activeSeries) {
                  return;
                }
                setPendingDelete({
                  kind: "series",
                  title: "删除整个系列？",
                  description: `将删除“${activeSeries.title}”及其所有视频与产物。该操作不可撤销。`,
                });
              }}
              onRequestDeleteCurrentVideo={() => {
                if (!selectedVideo) {
                  return;
                }
                setPendingDelete({
                  kind: "video",
                  title: "删除当前视频？",
                  description: `将删除“${selectedVideo.title}”及其相关产物。该操作不可撤销。`,
                });
              }}
              onRequestBulkDelete={(videoIds) => {
                const targets = Array.isArray(videoIds) ? [...new Set(videoIds)] : [];
                if (targets.length === 0) {
                  return;
                }
                setPendingDelete({
                  kind: "videos",
                  videoIds: targets,
                  title: `删除 ${targets.length} 个视频？`,
                  description: "将删除所选视频及其相关产物。该操作不可撤销。",
                });
              }}
              onRequestRenameCurrentVideo={() => {
                if (selectedVideo) {
                  setPendingRename({ kind: "video", title: selectedVideo.title, entityLabel: "视频名称" });
                }
              }}
              downloadProgress={generation.videoDownloadProgress}
              downloadError={generation.videoDownloadError}
              downloadErrorKey={generation.videoDownloadErrorKey}
              currentAsrModel={currentAsrModel}
              ragModels={generation.ragModels}
              onOpenSettings={() => actions.openSettingsPanel("runtime")}
            />
          )}
        </div>
        {sidebarFooter && <div className="shrink-0 border-t border-line/70 px-4 py-3">{sidebarFooter}</div>}
        </div>
      </aside>
      {!isNarrow && isSidebarOpen ? (
        <div
          role="separator"
          tabIndex={0}
          aria-orientation="vertical"
          aria-label="调整来源列表宽度"
          aria-valuenow={layout.sidebarWidth}
          aria-valuemin={WORKSPACE_LAYOUT_LIMITS.sidebarMinWidth}
          aria-valuemax={sidebarMaxWidth}
          onPointerDown={beginResize}
          onKeyDown={handleSidebarResizeKeyDown}
          className="group relative z-30 hidden w-0 shrink-0 cursor-col-resize touch-none outline-none md:block"
        >
          <div className="absolute inset-y-0 -left-[2px] w-2.5 cursor-col-resize touch-none" />
          <div className="pointer-events-none absolute inset-y-0 -left-[1px] w-[2px] bg-transparent transition-colors group-hover:bg-accent group-focus-visible:bg-accent" />
        </div>
      ) : null}
      </>) : null}

      {/* Main Studio Area */}
      <main className={`flex-1 min-w-0 min-h-0 flex flex-col relative border-0 overflow-hidden bg-transparent z-10 ${
        !isNarrow && sidebarTransitionPhase === "closing"
          ? "workspace-main-nudge-left"
          : !isNarrow && sidebarTransitionPhase === "opening"
            ? "workspace-main-nudge-right"
            : ""
      }`}>
        <WorkspaceToolbar
          brand={brand}
          toolbarExtras={toolbarExtras}
          toolbarTrailing={toolbarTrailing}
          toolbarButtons={toolbarButtons}
          anyModalOpen={anyModalOpen}
          settingsOpen={state.settingsPanelOpen}
          activeSeries={activeSeries}
          activeVideo={selectedContextType === "video" ? selectedVideo : null}
          showScopeSummary={Boolean(activeSeries && !isPlaygroundHome && !isSidebarOpen)}
          onEnterLibraryHome={actions.enterLibraryHome}
          onToggleSettingsPanel={SettingsPanel ? actions.toggleSettingsPanel : null}
          onOpenUsagePage={UsagePanel ? actions.openUsagePage : null}
          onOpenUpdate={() => actions.openSettingsPanel("system")}
          isSidebarOpen={isSidebarOpen}
          onToggleSidebar={activeSeries ? () => setIsSidebarOpen(!isSidebarOpen) : null}
          onToggleChatDrawer={chatScopeActive ? chat.toggleDrawer : null}
          chatDrawerOpen={chatScopeActive && chat.drawerOpen}
          onOpenCommandPalette={() => setCommandPaletteOpen(true)}
          playerVisible={isPlayerPaneShown}
          onTogglePlayer={activeSeries && !isPlaygroundHome && studioScope === "video" && mediaPreviewEnabled
            ? togglePlayerVisible
            : null}
          activeLayoutPreset={activeLayoutPreset}
          activeContentDualTools={activeContentDualTools}
          onSelectLayoutPreset={activeSeries && !isPlaygroundHome && studioScope === "video" && mediaPreviewEnabled && !isNarrow
            ? selectLayoutPreset
            : null}
          focusedPanelLabel={focusedPanelLabel}
          onSplitPanel={activeSeries && !isPlaygroundHome && !isNarrow
            ? (direction) => openStudioPanel("studio", direction, focusedPanel)
            : null}
          onResetLayout={activeSeries && !isPlaygroundHome && studioScope === "video" && mediaPreviewEnabled
            ? resetToB1Layout
            : null}
          canResetLayout={Boolean(activeSeries && !isPlaygroundHome && canResetB1Layout)}
        />

        {visibleError && !anyModalOpen && (
          <WorkspaceErrorBanner
            message={visibleError}
            onDismiss={typeof actions.clearError === "function" ? actions.clearError : null}
          />
        )}

        <div ref={mainAreaRef} className="flex-1 min-h-0 relative overflow-hidden bg-transparent">
          {/* Floats over the content: as an in-flow bar it pushed the panels down every time indexing ran. */}
          <WorkspaceKnowledgeMemoryStatusBar
            snapshot={state.knowledgeMemorySnapshot}
            hasGeneratedContent={Boolean(library?.series?.some((series) => series.videos?.some((video) => video.processed)))}
            alignRight={Boolean(b1Anchored)}
          />
          {!activeSeries ? (
            <AnimatePresence mode="wait">
              <WorkspaceErrorBoundary label="工作区首页" resetKeys={[library?.workspace?.title ?? null]}>
                <Suspense fallback={<WorkspaceSidePaneLoadingState title="正在载入工作区首页" />}>
                  <WorkspaceLibraryHomePane
                    library={library}
                    liveJobs={state.workspaceActiveJobs}
                    liveJobsConnected={Boolean(state.workspaceEventsConnected)}
                    onSelectSeries={(seriesId) => {
                      actions.selectSeries(seriesId);
                      if (isNarrow) setIsSidebarOpen(false);
                    }}
                    onAddSeries={() => setImportModalState({ mode: "series" })}
                    onRefreshLibrary={actions.refreshLibrary}
                    onRequestBulkDelete={(seriesIds) => {
                      if (seriesIds.length === 0) {
                        return;
                      }
                      setPendingDelete({
                        kind: "series-batch",
                        seriesIds,
                        title: `删除 ${seriesIds.length} 个系列？`,
                        description: "将删除所选系列、其中的全部视频及产物。该操作不可撤销。",
                      });
                    }}
                    linkStart={linkStart}
                    onboardingExtra={onboardingExtra}
                    showPlayground={host.features?.playground !== false}
                    inboxComingSoon={host.features?.bilibiliExtension === "coming-soon"}
                    inboxInstallUrl={host.features?.bilibiliExtension?.installUrl ?? null}
                  />
                </Suspense>
              </WorkspaceErrorBoundary>
            </AnimatePresence>
          ) : isPlaygroundHome ? (
            <div className="flex h-full items-center justify-center p-8"><WorkspaceStateBlock title="选择一个视频开始分析" dashed /></div>
          ) : b1Anchored ? (
            <WorkspaceB1SplitView
              leftPanelId={b1LeftPanelId}
              rightPanelId={b1RightPanelId}
              rightToolId={b1RightToolId}
              playerWidth={layout.playerWidth}
              playerWidthCustomized={layout.playerWidthCustomized}
              playerVisible={playerVisible}
              onEnsurePlayerVisible={revealAnchoredPlayer}
              initialSplitRatio={b1InitialSplitRatio}
              onPlayerWidthChange={updatePlayerWidth}
              onAdoptSplitRatio={adoptLegacySplitRatio}
              onResetPlayerWidth={resetPlayerWidth}
              renderPlayerPane={renderB1PlayerPane}
              renderContentPane={renderContentPane}
              renderCustomContentPane={b1Anchored.isDualPane ? null : () => (
                <WorkspaceErrorBoundary
                  label="多面板视图"
                  resetKey={`${selectedContextType}:${activeSeries?.id ?? ""}:${selectedVideo?.id ?? ""}`}
                >
                  <Suspense fallback={<div className="flex h-full items-center justify-center p-8 text-xs text-muted">加载工作区面板中…</div>}>
                    <WorkspaceStudioPanels
                      narrow={isNarrow}
                      layout={b1Anchored.rightSubtree}
                      panelTools={layout.panelTools}
                      focusedPanel={focusedPanel}
                      onFocus={setFocusedPanel}
                      onClose={closeStudioPanel}
                      onSplit={(panelId, direction) => openStudioPanel("studio", direction, panelId)}
                      onAddPanel={() => openStudioPanel("studio", "row", null)}
                      onLayoutChange={handleB1RightMosaicLayoutChange}
                      renderPanel={renderStudioPanel}
                      renderPanelActions={renderPanelActions}
                      renderPanelLeadingActions={renderPanelLeadingActions}
                      renderPanelTrailingActions={renderPanelTrailingActions}
                    />
                  </Suspense>
                </WorkspaceErrorBoundary>
              )}
              narrow={isNarrow}
              revealSeekRequestKey={playerSeekRequest?.reveal ? (activeSeekRequest?.requestId ?? playerSeekKey) : null}
              activePane={b1ActivePane}
              onActivePaneChange={setB1ActivePane}
            />
          ) : (
            <WorkspaceErrorBoundary
              label="多面板视图"
              resetKey={`${selectedContextType}:${activeSeries?.id ?? ""}:${selectedVideo?.id ?? ""}`}
            >
              <Suspense fallback={<div className="flex h-full items-center justify-center p-8 text-xs text-muted">加载工作区面板中…</div>}>
                <WorkspaceStudioPanels
                  narrow={isNarrow}
                  layout={layout.studioLayout}
                  panelTools={layout.panelTools}
                  focusedPanel={focusedPanel}
                  onFocus={setFocusedPanel}
                  onClose={closeStudioPanel}
                  onSplit={(panelId, direction) => openStudioPanel("studio", direction, panelId)}
                  onAddPanel={() => openStudioPanel("studio", "row", null)}
                  onLayoutChange={handleMosaicLayoutChange}
                  renderPanel={renderStudioPanel}
                  renderPanelActions={renderPanelActions}
                  renderPanelLeadingActions={renderPanelLeadingActions}
                  renderPanelTrailingActions={renderPanelTrailingActions}
                />
              </Suspense>
            </WorkspaceErrorBoundary>
          )}

          {activeSeries && !isPlaygroundSeries(activeSeries) ? (
            <WorkspaceFinishedToast
              series={activeSeries}
              currentVideoId={selectedContextType === "video" ? selectedVideo?.id : null}
              onOpenVideo={(seriesId, videoId) => {
                actions.selectVideo(seriesId, videoId);
                if (isNarrow) setIsSidebarOpen(false);
              }}
            />
          ) : null}

          <AnimatePresence>
            {citationLocateToast && !isPlayerPaneShown ? (
              <motion.div
                key="citation-locate-toast"
                role="status"
                aria-live="polite"
                data-testid="citation-locate-toast"
                initial={{ opacity: 0, y: 12, scale: 0.97 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                exit={{ opacity: 0, y: 8, scale: 0.97 }}
                transition={{ duration: 0.18 }}
                className="workspace-elevated-panel absolute bottom-4 left-1/2 z-40 flex max-w-[calc(100%-24px)] -translate-x-1/2 flex-wrap items-center gap-2 rounded-full border border-line bg-surface/95 px-3.5 py-2 text-xs text-body shadow-xl backdrop-blur-md"
              >
                <Captions size={14} className="shrink-0 text-accent" aria-hidden="true" />
                <span className="font-medium text-strong">
                  {citationLocateToast.hasOverviewPane
                    ? `已定位至逐字稿 ${formatTimestamp(citationLocateToast.seconds)}`
                    : `引用 ${formatTimestamp(citationLocateToast.seconds)} 待定位`}
                </span>
                {!citationLocateToast.hasOverviewPane ? (
                  <button
                    type="button"
                    onClick={() => switchToOverviewForCitation(citationLocateToast)}
                    className="inline-flex items-center gap-1 rounded-full border border-accent/30 bg-accent/10 px-2.5 py-1 text-[11px] font-semibold text-accent transition-colors hover:bg-accent/15 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40"
                  >
                    切至逐字稿定位
                  </button>
                ) : null}
                <button
                  type="button"
                  onClick={() => revealPlayerForCitation(citationLocateToast)}
                  className="inline-flex items-center gap-1 rounded-full border border-line bg-muted px-2.5 py-1 text-[11px] font-semibold text-subtle transition-colors hover:border-accent/40 hover:text-strong focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40"
                >
                  <MonitorPlay size={12} aria-hidden="true" />
                  展开看画面
                </button>
                <button
                  type="button"
                  onClick={() => setCitationLocateToast(null)}
                  aria-label="关闭定位提示"
                  className="inline-flex h-5 w-5 items-center justify-center rounded-full text-faint transition-colors hover:bg-soft hover:text-strong"
                >
                  <X size={12} aria-hidden="true" />
                </button>
              </motion.div>
            ) : null}
          </AnimatePresence>

          <AnimatePresence>
            {generation.notice && !generation.showOverlay ? (
              <motion.div
                role="status"
                aria-live="polite"
                data-testid="generation-degraded-toast"
                initial={{ opacity: 0, y: -12 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -12 }}
                transition={{ duration: 0.2 }}
                className="workspace-panel absolute inset-x-3 top-3 z-40 mx-auto flex max-w-xl items-start gap-2.5 rounded-2xl border border-warning-border bg-warning-subtle px-4 py-3 text-warning shadow-lg"
              >
                <AlertTriangle size={16} className="mt-0.5 shrink-0" aria-hidden="true" />
                <p className="min-w-0 flex-1 text-xs leading-relaxed font-medium">
                  {generation.notice.message}
                </p>
                <button
                  type="button"
                  onClick={() => actions.dismissGenerationNotice?.()}
                  aria-label="关闭降档提示"
                  className="-mr-1 inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-lg text-warning/80 transition-colors hover:bg-warning/15 hover:text-warning"
                >
                  <X size={14} aria-hidden="true" />
                </button>
              </motion.div>
            ) : null}
          </AnimatePresence>

          {/* Loading Overlay when generating AI Summary */}
          <AnimatePresence>
            {activeSeries && generation.showOverlay && generation.snapshot && (
              <WorkspaceErrorBoundary
                label="生成进度"
                resetKeys={[generation.snapshot?.status ?? null, generation.showOverlay]}
              >
                <Suspense fallback={null}>
                  <WorkspaceGenerationOverlay
                    generationProgress={generation.progress}
                    generationSnapshot={generation.snapshot}
                    mode={shell.processingMode}
                    title={shell.processingMode === "transcript" ? "正在获取字幕" : generation.isGeneratingSeries ? "正在处理整个系列" : "正在生成 AI 概括"}
                    onCancel={host.features?.generationCancellation === false ? null : actions.cancelGeneration}
                    cancelLabel={generation.isGeneratingSeries ? "取消整个系列" : "取消本次生成"}
                  />
                </Suspense>
              </WorkspaceErrorBoundary>
            )}
          </AnimatePresence>
        </div>

        {/* Settings Overlay */}
        {SettingsPanel ? createPortal(
          <AnimatePresence>
            {state.settingsPanelOpen && (
              <motion.div
                ref={settingsModalRef}
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                transition={{ duration: 0.2 }}
                onKeyDown={(event) => {
                  if (event.key === "Escape" && !event.defaultPrevented) {
                    event.preventDefault();
                    event.stopPropagation();
                    actions?.closeSettingsPanel?.();
                  }
                }}
                className="fixed inset-0 z-[60] bg-black/20 backdrop-blur-md flex justify-center items-center p-4 md:p-8"
              >
                <WorkspaceErrorBoundary
                  label="设置面板"
                  resetKeys={[state.settingsPanelOpen, state.settingsPanelInitialTab]}
                  fallback={({ error, reset }) => (
                    <WorkspacePanelErrorFallback
                      label="设置面板"
                      error={error}
                      reset={reset}
                      onClose={() => actions?.closeSettingsPanel?.()}
                    />
                  )}
                >
                  <Suspense fallback={<WorkspaceModalLoadingState title="正在载入设置面板" />}>
                    <SettingsPanel page={page} />
                  </Suspense>
                </WorkspaceErrorBoundary>
              </motion.div>
            )}
          </AnimatePresence>,
          document.body,
        ) : null}

        {/* Usage Overlay */}
        {UsagePanel ? createPortal(
          <AnimatePresence>
            {state.usagePageOpen && (
              <motion.div
                ref={usageModalRef}
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                transition={{ duration: 0.2 }}
                onKeyDown={(event) => {
                  if (event.key === "Escape" && !event.defaultPrevented) {
                    event.preventDefault();
                    event.stopPropagation();
                    actions?.closeUsagePage?.();
                  }
                }}
                className="fixed inset-0 z-[60] bg-black/20 backdrop-blur-md flex justify-center items-center p-4 md:p-8"
              >
                <WorkspaceErrorBoundary
                  label="用量统计"
                  resetKeys={[state.usagePageOpen]}
                  fallback={({ error, reset }) => (
                    <WorkspacePanelErrorFallback
                      label="用量统计"
                      error={error}
                      reset={reset}
                      onClose={() => actions?.closeUsagePage?.()}
                    />
                  )}
                >
                  <Suspense fallback={<WorkspaceModalLoadingState title="正在载入用量统计" />}>
                    <UsagePanel page={page} />
                  </Suspense>
                </WorkspaceErrorBoundary>
              </motion.div>
            )}
          </AnimatePresence>,
          document.body,
        ) : null}
      </main>
      {statusBar ? (
        <div className="hidden shrink-0 md:col-span-full md:block">
          {typeof statusBar === "function"
            ? statusBar({ openCommandPalette: () => setCommandPaletteOpen(true) })
            : statusBar}
        </div>
      ) : null}
      </div>

      {chatScopeActive ? <ChatDrawer
        isOpen={chat.drawerOpen}
        escapeDisabled={anyModalOpen}
        onClose={chat.closeDrawer}
        width={layout.chatDrawerWidth}
        onWidthChange={updateChatDrawerWidth}
        {...chatPanelProps}
      /> : null}

      {visibleError && anyModalOpen ? createPortal(
        <WorkspaceErrorBanner
          floating
          message={visibleError}
          onDismiss={typeof actions.clearError === "function" ? actions.clearError : null}
        />,
        document.body,
      ) : null}

      {importModalState && ImportPanel && (
        <WorkspaceErrorBoundary
          label="导入面板"
          resetKeys={[importModalState]}
          fallback={({ error, reset }) => (
            <WorkspacePanelErrorFallback
              label="导入面板"
              error={error}
              reset={reset}
              onClose={() => setImportModalState(null)}
              overlay
            />
          )}
        >
          <Suspense
            fallback={createPortal(
              <div
                role="status"
                className="fixed inset-0 z-[65] flex items-center justify-center bg-black/40 p-4 backdrop-blur-sm"
              >
                <WorkspaceModalLoadingState title="正在载入导入面板" />
              </div>,
              document.body,
            )}
          >
            <ImportPanel request={importModalState} page={page} onClose={() => setImportModalState(null)} />
          </Suspense>
        </WorkspaceErrorBoundary>
      )}

      <WorkspaceConfirmDialog
        open={pendingDelete != null}
        title={pendingDelete?.title ?? ""}
        description={pendingDelete?.description ?? ""}
        confirmLabel="确认删除"
        destructive
        pending={deletePending}
        onCancel={() => {
          if (!deletePending) {
            setPendingDelete(null);
          }
        }}
        onConfirm={async () => {
          if (!pendingDelete || deletePending) {
            return;
          }
          setDeletePending(true);
          try {
            if (pendingDelete.kind === "series") {
              await actions.deleteSeries?.();
            } else if (pendingDelete.kind === "video") {
              await actions.deleteCurrentVideo?.();
            } else if (pendingDelete.kind === "videos") {
              await actions.deleteVideos?.(pendingDelete.videoIds);
            } else if (pendingDelete.kind === "series-batch") {
              await actions.deleteSeriesByIds?.(pendingDelete.seriesIds);
            }
            setPendingDelete(null);
          } finally {
            setDeletePending(false);
          }
        }}
      />
      <WorkspaceRenameDialog
        open={pendingRename != null}
        entityLabel={pendingRename?.entityLabel ?? ""}
        initialTitle={pendingRename?.title ?? ""}
        pending={renamePending}
        onCancel={() => {
          if (!renamePending) setPendingRename(null);
        }}
        onConfirm={async (title) => {
          if (!pendingRename || renamePending) return;
          setRenamePending(true);
          try {
            if (pendingRename.kind === "series") {
              await actions.renameSeries?.(title);
            } else {
              await actions.renameCurrentVideo?.(title);
            }
            setPendingRename(null);
          } finally {
            setRenamePending(false);
          }
        }}
      />
      <WorkspaceCommandPalette
        open={commandPaletteOpen}
        onClose={() => setCommandPaletteOpen(false)}
        page={page}
        studioScope={studioScope}
        mediaPreviewEnabled={mediaPreviewEnabled}
        isSidebarOpen={isSidebarOpen}
        onToggleSidebar={activeSeries ? () => setIsSidebarOpen((open) => !open) : null}
        onSelectTool={selectToolFromPalette}
        onSeekChapter={(chapter) => shell?.player?.seekToTime?.({
          seconds: chapter.start_seconds,
          endSeconds: chapter.end_seconds,
          chapterTitle: chapter.title,
          reveal: true,
        })}
        onResetB1Layout={resetToB1Layout}
      />
    </div>
    </MotionConfig>
  );
}

function WorkspacePanelErrorFallback({ label, error, reset, onClose, overlay = false }) {
  const cardRef = useRef(null);
  const chunkError = isChunkLoadError(error);
  const errorMessage = error ? String(error.message ?? error) : "";

  useEffect(() => {
    cardRef.current?.focus?.();
  }, []);

  useEffect(() => {
    if (typeof window === "undefined") {
      return undefined;
    }
    const handleKeyDown = (event) => {
      if (event.key !== "Escape" || event.defaultPrevented) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      onClose?.();
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [onClose]);

  const card = (
    <div
      ref={cardRef}
      role="dialog"
      aria-modal="true"
      aria-label={`${label}加载失败`}
      tabIndex={-1}
      data-testid="workspace-panel-error"
      onClick={(event) => event.stopPropagation()}
      className="workspace-panel w-full max-w-md rounded-3xl border border-line bg-surface p-6 text-left shadow-2xl outline-none"
    >
      <div role="alert" className="flex items-start gap-3 text-sm text-body">
        <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-danger-subtle text-danger">
          <AlertTriangle size={18} aria-hidden="true" />
        </span>
        <div className="min-w-0 flex-1">
          <p className="text-base font-semibold text-strong">{label}加载失败</p>
          <p className="mt-1 text-xs leading-relaxed text-subtle">
            {chunkError
              ? "资源文件加载失败，可能是网络中断或应用已更新。"
              : "面板渲染时发生错误，可以重试或关闭此面板。"}
          </p>
          {errorMessage ? (
            <pre className="mt-2 max-h-24 overflow-auto whitespace-pre-wrap break-all rounded-lg bg-soft p-2 text-[11px] text-subtle">
              {errorMessage}
            </pre>
          ) : null}
          <div className="mt-4 flex flex-wrap gap-2">
            {chunkError ? (
              <button
                type="button"
                onClick={() => window.location.reload()}
                className="rounded-lg bg-accent px-3 py-1.5 text-xs font-semibold text-on-accent transition-colors hover:bg-accent/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40"
              >
                刷新页面
              </button>
            ) : (
              <button
                type="button"
                onClick={() => reset?.()}
                className="rounded-lg border border-line px-3 py-1.5 text-xs font-semibold text-strong transition-colors hover:bg-soft focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40"
              >
                重试
              </button>
            )}
            <button
              type="button"
              onClick={() => onClose?.()}
              className="rounded-lg border border-line px-3 py-1.5 text-xs font-semibold text-subtle transition-colors hover:bg-soft hover:text-strong focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40"
            >
              关闭
            </button>
          </div>
        </div>
      </div>
    </div>
  );

  if (overlay) {
    return createPortal(
      <div
        data-testid="workspace-panel-error-overlay"
        className="fixed inset-0 z-[65] flex items-center justify-center bg-black/40 p-4 backdrop-blur-sm"
        onClick={(event) => {
          if (event.target === event.currentTarget) onClose?.();
        }}
      >
        {card}
      </div>,
      document.body,
    );
  }

  return (
    <div
      data-testid="workspace-panel-error-overlay"
      className="absolute inset-0 flex items-center justify-center p-4 md:p-8"
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose?.();
      }}
    >
      {card}
    </div>
  );
}

function WorkspaceErrorBanner({ message, onDismiss = null, floating = false }) {
  return (
    <div
      role="alert"
      className={floating
        ? "fixed left-1/2 top-4 z-[90] flex w-[min(40rem,calc(100vw-2rem))] -translate-x-1/2 items-start justify-between gap-4 rounded-xl border border-danger/40 bg-danger-subtle px-4 py-3 text-sm text-danger shadow-2xl"
        : "mx-6 mt-3 flex items-start justify-between gap-4 rounded-xl border border-danger/40 bg-danger-subtle px-4 py-3 text-sm text-danger flex-shrink-0 relative z-20"}
    >
      <div className="min-w-0 flex-1 break-words">
        {message}
      </div>
      {onDismiss ? (
        <button
          type="button"
          onClick={onDismiss}
          className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-danger-muted transition-colors hover:bg-danger-subtle hover:text-danger"
          title="关闭错误提示"
          aria-label="关闭错误提示"
        >
          <X size={16} />
        </button>
      ) : null}
    </div>
  );
}

function WorkspaceKnowledgeMemoryStatusBar({ snapshot, hasGeneratedContent, alignRight = false }) {
  const { api } = useWorkspaceRuntime();
  const [dismissedSnapshotKey, setDismissedSnapshotKey] = useState(null);
  const [rebuildPending, setRebuildPending] = useState(false);
  const [rebuildError, setRebuildError] = useState(null);
  useEffect(() => {
    if (snapshot?.status === "running" || snapshot?.indexState === "ready") setRebuildPending(false);
  }, [snapshot]);
  const isRunning = snapshot?.status === "running";
  // Nothing generated means nothing to search yet: a "missing index" then is not the user's problem.
  if (!snapshot || (snapshot.indexState === "ready" && !isRunning) || (!hasGeneratedContent && !isRunning)) {
    return null;
  }
  const snapshotKey = `${snapshot.indexState}:${snapshot.status}:${snapshot.requestedRevision}:${snapshot.sequence ?? 0}`;
  if (dismissedSnapshotKey === snapshotKey) {
    return null;
  }
  const isFailed = snapshot.status === "failed" || snapshot.indexState === "failed";
  const progressText = isRunning && typeof snapshot.progress === "number" ? ` · ${Math.round(snapshot.progress)}%` : "";
  const message = isRunning
    ? `正在更新检索${progressText}`
    : isFailed
      ? `检索更新失败${rebuildError ?? snapshot.indexError ?? snapshot.error ? `：${rebuildError ?? snapshot.indexError ?? snapshot.error}` : ""}`
      : snapshot.indexState === "unknown"
        ? "暂时无法确认检索状态"
        : "有新内容还没加入检索，AI 对话可能找不到它们";
  const canRebuild = !isRunning && snapshot.indexState !== "unknown";
  const rebuildIndex = async () => {
    setRebuildPending(true);
    setRebuildError(null);
    try {
      await api.fetchJson("/api/workspace/index/refresh", { method: "POST" });
    } catch (error) {
      setRebuildPending(false);
      setRebuildError(error instanceof Error ? error.message : "提交失败");
    }
  };

  return (
    <div role="status" className={`absolute bottom-4 ${alignRight ? "right-4" : "left-4"} z-30 flex max-w-[min(32rem,calc(100%-2rem))] items-center gap-2.5 rounded-xl border px-3 py-2 text-xs shadow-lg ${isFailed ? "border-danger/40 bg-danger-subtle text-danger" : "border-line bg-surface text-subtle"}`}>
      {isRunning ? (
        <LoaderCircle size={14} className="shrink-0 animate-spin text-accent" />
      ) : (
        <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${isFailed ? "bg-danger" : "bg-warning"}`} />
      )}
      <p className="min-w-0 flex-1 break-words">{message}</p>
      {canRebuild ? (
        <button type="button" onClick={rebuildIndex} disabled={rebuildPending}
          className="inline-flex shrink-0 items-center gap-1 rounded-lg px-2 py-1 font-semibold text-accent hover:bg-accent/10 disabled:opacity-50">
          <RefreshCw size={12} className={rebuildPending ? "animate-spin" : ""} />
          {isFailed ? "重试" : "更新"}
        </button>
      ) : null}
      <button
        type="button"
        onClick={() => setDismissedSnapshotKey(snapshotKey)}
        className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md opacity-60 transition-colors hover:bg-black/5 hover:opacity-100 dark:hover:bg-soft"
        aria-label="关闭提示"
      >
        <X size={14} />
      </button>
    </div>
  );
}

function WorkspaceSidePaneLoadingState({ title }) {
  return (
    <section className="flex-1 min-w-[320px] h-full overflow-y-auto relative z-10 border-l border-line/80 transition-all">
      <div className="flex h-full items-center justify-center p-8">
        <WorkspaceStateBlock title={title} loading />
      </div>
    </section>
  );
}

function WorkspaceModalLoadingState({ title = "正在载入面板" }) {
  return (
    <div className="workspace-panel flex w-full max-w-xl items-center justify-center rounded-4xl border p-10">
      <WorkspaceStateBlock
        title={title}
        loading
      />
    </div>
  );
}
