import { useEffect, useMemo, useRef, useState } from "react";
import { desktopBridge as defaultDesktopBridge, filterSupportedMediaPaths } from "../../desktop/desktopBridge";
import { WorkspaceImportModal } from "./WorkspaceImportModal";

const DOWNLOAD_TOAST_TIMEOUT_MS = 8000;
const ACTIONS_NOT_READY_MESSAGE = "导入操作尚未就绪";
const UNSUPPORTED_DROP_MESSAGE = "拖入的文件不包含支持的音视频格式";

const toastStyle = {
  position: "fixed",
  right: "1.5rem",
  bottom: "1.5rem",
  zIndex: 2147483000,
  width: "20rem",
  maxWidth: "calc(100vw - 3rem)",
  display: "flex",
  flexDirection: "column",
  gap: "0.6rem",
  padding: "0.9rem 1rem",
  borderRadius: "1rem",
  border: "1px solid rgba(148, 163, 184, 0.4)",
  background: "rgba(15, 23, 42, 0.96)",
  color: "#f8fafc",
  boxShadow: "0 18px 40px rgba(15, 23, 42, 0.35)",
  fontSize: "0.8125rem",
  lineHeight: 1.45,
  textAlign: "left",
};

const toastTitleStyle = {
  margin: 0,
  fontWeight: 700,
  overflow: "hidden",
  textOverflow: "ellipsis",
  whiteSpace: "nowrap",
};

const toastSubtitleStyle = {
  margin: "0.15rem 0 0",
  fontSize: "0.75rem",
  opacity: 0.75,
  wordBreak: "break-all",
};

const toastDismissStyle = {
  flexShrink: 0,
  width: "1.5rem",
  height: "1.5rem",
  display: "inline-flex",
  alignItems: "center",
  justifyContent: "center",
  borderRadius: "999px",
  border: "none",
  background: "transparent",
  color: "rgba(248, 250, 252, 0.7)",
  fontSize: "1rem",
  lineHeight: 1,
  cursor: "pointer",
};

const toastActionStyle = {
  alignSelf: "flex-start",
  padding: "0.4rem 0.75rem",
  borderRadius: "0.75rem",
  border: "1px solid rgba(148, 163, 184, 0.45)",
  background: "rgba(148, 163, 184, 0.16)",
  color: "#f8fafc",
  fontSize: "0.75rem",
  fontWeight: 700,
  cursor: "pointer",
};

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
    const [importRequest, setImportRequest] = useState(null);
    const [downloadToast, setDownloadToast] = useState(null);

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

    useEffect(() => {
      if (typeof desktopBridge?.isDesktop !== "function" || !desktopBridge.isDesktop()) {
        return undefined;
      }
      let disposed = false;

      // Shared by live drops and the cold-start pull below, so both paths
      // inspect the paths, open the modal and prefill it identically.
      const handleFileDrop = async (payload) => {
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
        {importRequest ? (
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
        ) : null}
        {downloadToast ? (
          <div role="status" style={toastStyle}>
            <div style={{ display: "flex", alignItems: "flex-start", gap: "0.5rem" }}>
              <div style={{ minWidth: 0, flex: 1 }}>
                <p style={toastTitleStyle}>{`已导出 ${downloadToast.name || "文件"}`}</p>
                <p style={toastSubtitleStyle}>{downloadToast.dir || downloadToast.path || ""}</p>
              </div>
              <button
                type="button"
                onClick={dismissDownloadToast}
                aria-label="关闭导出提示"
                title="关闭"
                style={toastDismissStyle}
              >
                ×
              </button>
            </div>
            <button type="button" onClick={revealDownloadedFile} style={toastActionStyle}>
              打开所在文件夹
            </button>
          </div>
        ) : null}
      </>
    );
  };
}
