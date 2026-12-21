import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { AlertTriangle, LoaderCircle, RefreshCw, X } from "lucide-react";
import { useWorkspaceRuntime } from "../../runtime/WorkspaceProvider";
import { isChunkLoadError } from "./shared/WorkspaceErrorBoundary";
import { WorkspaceStateBlock } from "./shared/WorkspaceStateBlock";

export function WorkspacePanelErrorFallback({ label, error, reset, onClose, overlay = false }) {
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

export function WorkspaceErrorBanner({ message, onDismiss = null, floating = false }) {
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

export function WorkspaceKnowledgeMemoryStatusBar({ snapshot, hasGeneratedContent, alignRight = false }) {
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

export function WorkspaceSidePaneLoadingState({ title }) {
  return (
    <section className="flex-1 min-w-[320px] h-full overflow-y-auto relative z-10 border-l border-line/80 transition-all">
      <div className="flex h-full items-center justify-center p-8">
        <WorkspaceStateBlock title={title} loading />
      </div>
    </section>
  );
}

export function WorkspaceModalLoadingState({ title = "正在载入面板" }) {
  return (
    <div className="workspace-panel flex w-full max-w-xl items-center justify-center rounded-4xl border p-10">
      <WorkspaceStateBlock
        title={title}
        loading
      />
    </div>
  );
}
