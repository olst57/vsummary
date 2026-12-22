import { Suspense, lazy, useEffect, useMemo, useRef, useState } from "react";
import { CheckCircle2, FolderOpen, FolderUp, X } from "lucide-react";
import { isChunkLoadError, WorkspaceErrorBoundary } from "@alpha03123/vsummary-workspace-ui";
import { desktopBridge as defaultDesktopBridge, filterSupportedMediaPaths } from "../../desktop/desktopBridge";
import { createDragOverlayTracker } from "../../desktop/dragOverlayState";

const WorkspaceImportModal = lazy(() => import("./WorkspaceImportModal").then((module) => ({ default: module.WorkspaceImportModal })));

const DOWNLOAD_TOAST_TIMEOUT_MS = 8000;
const ACTIONS_NOT_READY_MESSAGE = "导入操作尚未就绪";
const UNSUPPORTED_DROP_MESSAGE = "拖入的文件不包含支持的音视频格式";

/**
 * Stacking order for the two surfaces this module owns: the drag hint
 * (`z-[2147482000]`) sits *below* the export toast (`z-[2147483000]`) so a
 * finished export is never hidden by a hint. Both stay at the very top of the
 * page stack, above every workspace panel.
 */

function splitPathSegments(path) {
  return typeof path === "string" ? path.split(/[\\/]+/).filter(Boolean) : [];
}

function baseNameOf(path) {
  const segments = splitPathSegments(path);
  return segments.length ? segments[segments.length - 1] : "";
}

function stripExtension(name) {
  const index = name.lastIndexOf(".");
  return index > 0 ? name.slice(0, index) : name;
}

function sameParentDirectory(paths) {
  const parents = paths.map((path) => {
    const segments = splitPathSegments(path);
    segments.pop();
    return segments.join("/").toLowerCase();
  });
  return parents.every((parent) => parent === parents[0]);
}

/** Drag-and-drop default series name: shared parent folder, else the first file. */
function deriveInitialSeriesTitle(paths) {
  if (!Array.isArray(paths) || !paths.length) {
    return "";
  }
  if (paths.length > 1 && sameParentDirectory(paths)) {
    const segments = splitPathSegments(paths[0]);
    segments.pop();
    if (segments.length) {
      return segments[segments.length - 1];
    }
  }
  return stripExtension(baseNameOf(paths[0]));
}

/** Smart default: append to the selected real series, otherwise create a series. */
function buildImportRequest(state, mediaPaths, inspection, requestId = 0) {
  const series = Array.isArray(state?.library?.series) ? state.library.series : [];
  const selectedSeriesId = state?.selectedSeriesId ?? null;
  const selectedSeries = series.find((item) => item?.id === selectedSeriesId) ?? null;
  const appendToSeries = Boolean(selectedSeries) && state?.selectedContextType !== "playground";
  const sourcePaths = Array.isArray(inspection?.sourcePaths) && inspection.sourcePaths.length
    ? inspection.sourcePaths
    : mediaPaths;
  return {
    requestId,
    mode: appendToSeries ? "series-video" : "series",
    targetSeriesId: appendToSeries ? selectedSeries.id : null,
    targetSeriesTitle: appendToSeries ? (selectedSeries.title ?? "") : "",
    initialSourcePaths: sourcePaths,
    initialHardlinkAvailable: inspection?.hardlinkAvailable !== false,
    initialSeriesTitle: deriveInitialSeriesTitle(sourcePaths),
  };
}

export function createDesktopShellBridgeEffects({ api, actionsRef, desktopBridge = defaultDesktopBridge }) {
  function callAction(name) {
    return (...args) => {
      const actions = actionsRef?.current;
      if (!actions || typeof actions[name] !== "function") {
        throw new Error(ACTIONS_NOT_READY_MESSAGE);
      }
      return actions[name](...args);
    };
  }

  return function DesktopShellBridgeEffects({ state, dispatch }) {
    const stateRef = useRef(state);
    const importRequestIdRef = useRef(0);
    const pendingDropPromiseRef = useRef(null);
    const downloadTimerRef = useRef(null);
    const dragOverlayTrackerRef = useRef(null);
    if (!dragOverlayTrackerRef.current) {
      dragOverlayTrackerRef.current = createDragOverlayTracker();
    }
    const [importRequest, setImportRequest] = useState(null);
    const [downloadToast, setDownloadToast] = useState(null);
    const [dropOverlayActive, setDropOverlayActive] = useState(false);

    useEffect(() => {
      stateRef.current = state;
    }, [state]);

    const importCallbacks = useMemo(() => ({
      onResolveSeries: callAction("onResolveLinkedSeries"),
      onResolveVideo: (provider, url, targetSeriesId) => (
        targetSeriesId
          ? callAction("onResolveSeriesVideo")(provider, url, targetSeriesId)
          : callAction("onResolvePlaygroundVideo")(provider, url)
      ),
      onInitExternalCookie: callAction("onInitExternalCookie"),
      onLoadChaoxingStatus: callAction("onLoadChaoxingStatus"),
      onInitChaoxing: callAction("onInitChaoxing"),
      onCancelChaoxingInit: callAction("onCancelChaoxingInit"),
      onCancelChaoxingImport: callAction("onCancelChaoxingImport"),
      onLoadChaoxingCourses: callAction("onLoadChaoxingCourses"),
      onImportChaoxingCourse: callAction("onImportChaoxingCourse"),
      onSelectLocalMedia: callAction("onSelectLocalMedia"),
      onImportLocalSeries: callAction("onImportLocalSeries"),
      onImportSeriesVideos: callAction("onImportSeriesVideos"),
      onImportLocalPlaygroundVideos: callAction("onImportLocalPlaygroundVideos"),
    }), [actionsRef]);

    /**
     * Drop hint only: observe the drag session, never consume it.
     *
     * These listeners only read state — they never cancel or stop a drag, so
     * WebView2 keeps handing the real drop to the shell, which is what raises
     * `vsummary:file-drop` (live) and buffers `ConsumePendingFileDrop` (cold
     * start). The overlay itself is `pointer-events-none`, so it can never
     * become a drop target.
     */
    useEffect(() => {
      if (typeof desktopBridge?.isDesktop !== "function" || !desktopBridge.isDesktop()) {
        return undefined;
      }
      if (typeof window === "undefined") {
        return undefined;
      }
      const tracker = dragOverlayTrackerRef.current;
      const sync = () => setDropOverlayActive(tracker.isActive());
      // WebView2/Chromium are inconsistent about `relatedTarget` on dragleave;
      // a pointer outside the viewport is a reliable second signal.
      const pointerLeftViewport = (event) => {
        if (typeof event?.clientX !== "number" || typeof event?.clientY !== "number") {
          return false;
        }
        return event.clientX <= 0
          || event.clientY <= 0
          || event.clientX >= window.innerWidth
          || event.clientY >= window.innerHeight;
      };

      const handleDragEnter = (event) => {
        tracker.enter(event?.dataTransfer);
        sync();
      };
      const handleDragLeave = (event) => {
        // A leave with no `relatedTarget` (or with the pointer past the window
        // edge) means nothing is hovering any more: zero the count instead of
        // trusting one decrement.
        if (!event?.relatedTarget || pointerLeftViewport(event)) {
          tracker.reset();
          sync();
          return;
        }
        tracker.leave();
        sync();
      };
      const handleDrop = () => {
        tracker.drop();
        sync();
      };
      const handleDragEnd = () => {
        tracker.drop();
        sync();
      };
      const handleWindowBlur = () => {
        tracker.blur();
        sync();
      };

      window.addEventListener("dragenter", handleDragEnter, false);
      window.addEventListener("dragleave", handleDragLeave, false);
      window.addEventListener("drop", handleDrop, false);
      window.addEventListener("dragend", handleDragEnd, false);
      window.addEventListener("blur", handleWindowBlur, false);

      return () => {
        window.removeEventListener("dragenter", handleDragEnter, false);
        window.removeEventListener("dragleave", handleDragLeave, false);
        window.removeEventListener("drop", handleDrop, false);
        window.removeEventListener("dragend", handleDragEnd, false);
        window.removeEventListener("blur", handleWindowBlur, false);
        tracker.reset();
        setDropOverlayActive(false);
      };
    }, [desktopBridge]);

    useEffect(() => {
      if (typeof desktopBridge?.isDesktop !== "function" || !desktopBridge.isDesktop()) {
        return undefined;
      }
      let disposed = false;

      // Shared by live drops and the cold-start pull below, so both paths
      // inspect the paths, open the modal and prefill it identically.
      const handleFileDrop = async (payload) => {
        dragOverlayTrackerRef.current?.drop();
        setDropOverlayActive(false);
        const mediaPaths = filterSupportedMediaPaths(payload?.paths);
        if (!mediaPaths.length) {
          if (!disposed) {
            dispatch({ type: "load_failed", message: UNSUPPORTED_DROP_MESSAGE });
          }
          return;
        }
        const requestId = importRequestIdRef.current + 1;
        importRequestIdRef.current = requestId;
        let inspection;
        try {
          inspection = await api.inspectLocalMediaPaths(mediaPaths);
        } catch (error) {
          if (!disposed && requestId === importRequestIdRef.current) {
            dispatch({
              type: "load_failed",
              message: error instanceof Error ? error.message : "读取拖入媒体的存储信息失败",
            });
          }
          return;
        }
        if (disposed || requestId !== importRequestIdRef.current) {
          return;
        }
        setImportRequest(buildImportRequest(stateRef.current, mediaPaths, inspection, requestId));
      };

      const unsubscribe = desktopBridge.onFileDrop((payload) => {
        void handleFileDrop(payload);
      });

      // Cold-start handshake: the shell buffers a drop (or a second launch)
      // that arrived before this listener existed. Pull it once, right after
      // subscribing. The promise is kept across StrictMode's mount/unmount
      // cycle so the buffered batch is consumed and handled exactly once.
      if (!pendingDropPromiseRef.current) {
        pendingDropPromiseRef.current = typeof desktopBridge.consumePendingFileDrop === "function"
          ? desktopBridge.consumePendingFileDrop()
          : Promise.resolve(null);
      }
      Promise.resolve(pendingDropPromiseRef.current)
        .then((pendingPayload) => {
          if (disposed || !pendingPayload || !Array.isArray(pendingPayload.paths) || !pendingPayload.paths.length) {
            return;
          }
          return handleFileDrop(pendingPayload);
        })
        .catch(() => {});

      return () => {
        disposed = true;
        unsubscribe?.();
      };
    }, [api, desktopBridge, dispatch]);

    useEffect(() => {
      if (typeof desktopBridge?.isDesktop !== "function" || !desktopBridge.isDesktop()) {
        return undefined;
      }
      const clearTimer = () => {
        if (downloadTimerRef.current != null) {
          window.clearTimeout(downloadTimerRef.current);
          downloadTimerRef.current = null;
        }
      };
      const unsubscribe = desktopBridge.onDownloadSaved((saved) => {
        setDownloadToast(saved);
        clearTimer();
        downloadTimerRef.current = window.setTimeout(() => {
          downloadTimerRef.current = null;
          setDownloadToast(null);
        }, DOWNLOAD_TOAST_TIMEOUT_MS);
        if (typeof desktopBridge.isWindowInactive === "function" && desktopBridge.isWindowInactive()) {
          void desktopBridge.notify("导出完成", saved.name);
        }
      });
      return () => {
        clearTimer();
        unsubscribe?.();
      };
    }, [desktopBridge]);

    function dismissDownloadToast() {
      if (downloadTimerRef.current != null) {
        window.clearTimeout(downloadTimerRef.current);
        downloadTimerRef.current = null;
      }
      setDownloadToast(null);
    }

    function closeImportRequest() {
      importRequestIdRef.current += 1;
      setImportRequest(null);
    }

    function revealDownloadedFile() {
      const target = downloadToast?.path;
      void desktopBridge.revealInFolder(target);
      dismissDownloadToast();
    }

    return (
      <>
        {dropOverlayActive ? (
          <div
            aria-hidden="true"
            data-testid="desktop-drop-overlay"
            className="desktop-drop-overlay pointer-events-none fixed inset-0 z-[2147482000] flex items-center justify-center p-6"
          >
            <div className="pointer-events-none flex max-w-md flex-col items-center gap-2.5 rounded-[1.25rem] border-2 border-dashed border-accent/60 bg-raised/95 px-10 py-8 text-center shadow-2xl">
              <span className="flex h-11 w-11 items-center justify-center rounded-2xl border border-accent/25 bg-accent/10 text-accent">
                <FolderUp size={22} aria-hidden="true" />
              </span>
              <p className="text-sm font-bold text-strong">松开即可导入本地音视频</p>
              <p className="text-xs font-medium text-subtle">
                支持 MP4 / MKV / MOV / WebM / MP3 等常见格式，导入后可选择存储方式。
              </p>
            </div>
          </div>
        ) : null}
        {importRequest ? (
          <WorkspaceErrorBoundary
            label="导入面板"
            resetKeys={[importRequest.requestId]}
            fallback={({ error, reset }) => (
              <DesktopImportErrorFallback
                error={error}
                onRetry={reset}
                onClose={closeImportRequest}
              />
            )}
          >
            <Suspense
              fallback={
                <div role="status" className="fixed inset-0 z-[65] flex items-center justify-center bg-black/40 p-4 text-sm font-medium text-white">
                  正在加载导入…
                </div>
              }
            >
              <WorkspaceImportModal
                key={importRequest.requestId}
                mode={importRequest.mode}
                targetSeriesId={importRequest.targetSeriesId}
                targetSeriesTitle={importRequest.targetSeriesTitle}
                initialSourcePaths={importRequest.initialSourcePaths}
                initialHardlinkAvailable={importRequest.initialHardlinkAvailable}
                initialSeriesTitle={importRequest.initialSeriesTitle}
                onClose={closeImportRequest}
                {...importCallbacks}
              />
            </Suspense>
          </WorkspaceErrorBoundary>
        ) : null}
        {downloadToast ? (
          <div
            role="status"
            aria-live="polite"
            data-testid="desktop-download-toast"
            className="desktop-toast-card workspace-elevated-panel fixed right-6 bottom-6 z-[2147483000] flex w-80 max-w-[calc(100vw-3rem)] flex-col gap-2.5 rounded-2xl border border-line bg-raised p-4 text-left text-[13px] leading-relaxed text-strong shadow-2xl"
          >
            <div className="flex items-start gap-2.5">
              <CheckCircle2 size={16} className="mt-0.5 shrink-0 text-success" aria-hidden="true" />
              <div className="min-w-0 flex-1">
                <p className="truncate font-bold text-strong">{`已导出 ${downloadToast.name || "文件"}`}</p>
                <p className="mt-0.5 break-all text-xs text-subtle">
                  {downloadToast.dir || downloadToast.path || ""}
                </p>
              </div>
              <button
                type="button"
                onClick={dismissDownloadToast}
                aria-label="关闭导出提示"
                title="关闭"
                className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-subtle transition-colors hover:bg-soft hover:text-strong focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40"
              >
                <X size={14} aria-hidden="true" />
              </button>
            </div>
            <button
              type="button"
              onClick={revealDownloadedFile}
              className="inline-flex w-fit items-center gap-1.5 rounded-xl border border-line bg-soft px-3 py-1.5 text-xs font-bold text-body transition-colors hover:border-accent/40 hover:text-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40"
            >
              <FolderOpen size={14} aria-hidden="true" />
              打开所在文件夹
            </button>
          </div>
        ) : null}
      </>
    );
  };
}

function DesktopImportErrorFallback({ error, onRetry, onClose }) {
  const chunkError = isChunkLoadError(error);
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

  return (
    <div
      data-testid="desktop-import-error-overlay"
      className="fixed inset-0 z-[65] flex items-center justify-center bg-black/40 p-4 backdrop-blur-sm"
      onClick={(event) => {
        if (event.target === event.currentTarget) {
          onClose?.();
        }
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="导入面板加载失败"
        onClick={(event) => event.stopPropagation()}
        className="workspace-panel w-full max-w-md rounded-3xl border border-line bg-surface p-6 text-left shadow-2xl"
      >
        <div role="alert" className="text-sm text-body">
          <p className="text-base font-semibold text-strong">导入面板加载失败</p>
          <p className="mt-1 text-xs leading-relaxed text-subtle">
            {chunkError ? "资源文件加载失败，可能是网络中断或应用已更新。" : "导入弹窗渲染时发生错误，可以重试或关闭。"}
          </p>
          <div className="mt-4 flex flex-wrap gap-2">
            {chunkError ? (
              <button
                type="button"
                onClick={() => window.location.reload()}
                className="rounded-lg bg-accent px-3 py-1.5 text-xs font-semibold text-on-accent transition-colors hover:bg-accent/90"
              >
                刷新页面
              </button>
            ) : (
              <button
                type="button"
                onClick={onRetry}
                className="rounded-lg border border-line px-3 py-1.5 text-xs font-semibold text-strong transition-colors hover:bg-soft"
              >
                重试
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg border border-line px-3 py-1.5 text-xs font-semibold text-subtle transition-colors hover:bg-soft hover:text-strong"
            >
              关闭
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
