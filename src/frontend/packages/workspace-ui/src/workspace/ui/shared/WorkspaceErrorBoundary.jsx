import { Component } from "react";

export function isChunkLoadError(error) {
  let current = error;
  for (let depth = 0; depth < 4 && current; depth += 1) {
    const message = String(current?.message ?? current ?? "");
    if (/dynamically imported module|Loading chunk|Importing a module script failed|error loading dynamically/i.test(message)) {
      return true;
    }
    current = current?.cause;
  }
  return false;
}

/**
 * Catches render errors and lazy-chunk load failures so one broken view does
 * not blank the whole page.
 *
 * - `resetKeys`: when any value changes (shallow compare) the boundary resets,
 *   e.g. pass the active panel/tool key so switching away recovers.
 * - `fallback`: optional render prop `({ error, reset }) => node`.
 * - `variant`: "page" renders a full-screen recovery screen with a reload
 *   button; "inline" (default) renders a compact card with a retry button.
 */
export class WorkspaceErrorBoundary extends Component {
  constructor(props) {
    super(props);
    this.state = { error: null };
    this.reset = this.reset.bind(this);
  }

  static getDerivedStateFromError(error) {
    return { error };
  }

  componentDidCatch(error, info) {
    this.props.onError?.(error, info);
    if (typeof console !== "undefined") {
      console.error("[WorkspaceErrorBoundary]", error, info?.componentStack ?? "");
    }
  }

  componentDidUpdate(prevProps) {
    if (this.state.error === null) return;
    if (resetKeysChanged(prevProps.resetKeys, this.props.resetKeys)) {
      this.reset();
    }
  }

  reset() {
    this.props.onReset?.();
    this.setState({ error: null });
  }

  render() {
    const { error } = this.state;
    if (error === null) return this.props.children;
    if (typeof this.props.fallback === "function") {
      return this.props.fallback({ error, reset: this.reset });
    }
    if (this.props.fallback !== undefined) return this.props.fallback;
    return this.props.variant === "page"
      ? <PageErrorFallback error={error} onRetry={this.reset} />
      : <InlineErrorFallback error={error} onRetry={this.reset} label={this.props.label} />;
  }
}

function resetKeysChanged(prev = [], next = []) {
  if (prev.length !== next.length) return true;
  return prev.some((value, index) => !Object.is(value, next[index]));
}

function reloadPage() {
  if (typeof window !== "undefined") window.location.reload();
}

function InlineErrorFallback({ error, onRetry, label }) {
  const chunkError = isChunkLoadError(error);
  return (
    <div role="alert" className="m-4 rounded-lg border border-danger-border bg-danger-subtle p-4 text-sm text-body">
      <p className="font-medium text-strong">
        {label ? `${label}加载失败` : "这部分内容加载失败"}
      </p>
      <p className="mt-1 text-subtle">
        {chunkError ? "资源文件加载失败，可能是网络中断或应用已更新。" : "渲染时发生错误，可以重试或刷新页面。"}
      </p>
      <div className="mt-3 flex gap-2">
        <button type="button" onClick={chunkError ? reloadPage : onRetry} className="rounded-md border border-line px-3 py-1 text-xs font-medium text-strong hover:bg-soft">
          {chunkError ? "刷新页面" : "重试"}
        </button>
      </div>
    </div>
  );
}

function PageErrorFallback({ error, onRetry }) {
  return (
    <div role="alert" className="flex min-h-screen w-full items-center justify-center bg-surface p-6 text-body">
      <div className="max-w-md rounded-xl border border-line bg-surface p-6 shadow-sm">
        <h1 className="text-base font-semibold text-strong">页面出现错误</h1>
        <p className="mt-2 text-sm text-subtle">
          {isChunkLoadError(error) ? "资源文件加载失败，可能是网络中断或应用已更新。" : "应用遇到意外错误。你可以重试，或刷新页面恢复。"}
        </p>
        <pre className="mt-3 max-h-32 overflow-auto whitespace-pre-wrap break-all rounded-md bg-soft p-2 text-xs text-subtle">
          {String(error?.message ?? error)}
        </pre>
        <div className="mt-4 flex gap-2">
          <button type="button" onClick={onRetry} className="rounded-md border border-line px-3 py-1.5 text-sm font-medium text-strong hover:bg-soft">
            重试
          </button>
          <button type="button" onClick={reloadPage} className="rounded-md bg-accent px-3 py-1.5 text-sm font-medium text-on-accent hover:opacity-90">
            刷新页面
          </button>
        </div>
      </div>
    </div>
  );
}
