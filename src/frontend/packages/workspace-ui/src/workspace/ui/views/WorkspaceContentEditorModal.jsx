import { useEffect, useRef, useState } from "react";
import { Captions, FileText, LoaderCircle, RotateCcw, Save, X } from "lucide-react";

export function WorkspaceContentEditorModal({
  onClose,
  onLoadSummaryMarkdown,
  onLoadTranscriptMarkdown,
  onUpdateSummary,
  onUpdateTranscript,
}) {
  const [tab, setTab] = useState("summary");
  const [summaryMarkdown, setSummaryMarkdown] = useState("");
  const [initialSummaryMarkdown, setInitialSummaryMarkdown] = useState("");
  const [loadingSummary, setLoadingSummary] = useState(true);
  const [summaryLoaded, setSummaryLoaded] = useState(false);
  const [summaryLoadFailed, setSummaryLoadFailed] = useState(false);
  const [summaryLoadError, setSummaryLoadError] = useState("");
  const [transcriptMarkdown, setTranscriptMarkdown] = useState("");
  const [initialTranscriptMarkdown, setInitialTranscriptMarkdown] = useState("");
  const [loadingTranscript, setLoadingTranscript] = useState(false);
  const [transcriptLoaded, setTranscriptLoaded] = useState(false);
  const [transcriptLoadFailed, setTranscriptLoadFailed] = useState(false);
  const [transcriptLoadError, setTranscriptLoadError] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [confirmDiscardOpen, setConfirmDiscardOpen] = useState(false);
  const backdropPointerDownRef = useRef(false);
  const isMountedRef = useRef(true);
  const summaryLoadRequestRef = useRef(0);
  const transcriptLoadRequestRef = useRef(0);
  const onLoadSummaryMarkdownRef = useRef(onLoadSummaryMarkdown);
  onLoadSummaryMarkdownRef.current = onLoadSummaryMarkdown;
  const onLoadTranscriptMarkdownRef = useRef(onLoadTranscriptMarkdown);
  onLoadTranscriptMarkdownRef.current = onLoadTranscriptMarkdown;

  const isSummaryDirty = summaryLoaded && !summaryLoadFailed && summaryMarkdown !== initialSummaryMarkdown;
  const isTranscriptDirty = transcriptLoaded && !transcriptLoadFailed && transcriptMarkdown !== initialTranscriptMarkdown;
  const hasUnsavedChanges = isSummaryDirty || isTranscriptDirty;
  const showDiscardConfirm = confirmDiscardOpen && hasUnsavedChanges;

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  async function loadSummary() {
    const requestId = summaryLoadRequestRef.current + 1;
    summaryLoadRequestRef.current = requestId;
    setLoadingSummary(true);
    setSummaryLoadFailed(false);
    setSummaryLoadError("");
    setError("");
    try {
      const markdown = await onLoadSummaryMarkdownRef.current();
      if (!isMountedRef.current || summaryLoadRequestRef.current !== requestId) return;
      const text = typeof markdown === "string" ? markdown : "";
      setSummaryMarkdown(text);
      setInitialSummaryMarkdown(text);
      setSummaryLoaded(true);
      setSummaryLoadFailed(false);
      setSummaryLoadError("");
    } catch (loadError) {
      if (!isMountedRef.current || summaryLoadRequestRef.current !== requestId) return;
      setSummaryLoaded(false);
      setSummaryLoadFailed(true);
      setSummaryLoadError(loadError instanceof Error ? loadError.message : "概括读取失败");
    } finally {
      if (isMountedRef.current && summaryLoadRequestRef.current === requestId) {
        setLoadingSummary(false);
      }
    }
  }

  async function loadTranscript() {
    const requestId = transcriptLoadRequestRef.current + 1;
    transcriptLoadRequestRef.current = requestId;
    setLoadingTranscript(true);
    setTranscriptLoadFailed(false);
    setTranscriptLoadError("");
    setError("");
    try {
      const markdown = await onLoadTranscriptMarkdownRef.current();
      if (!isMountedRef.current || transcriptLoadRequestRef.current !== requestId) return;
      const text = typeof markdown === "string" ? markdown : "";
      setTranscriptMarkdown(text);
      setInitialTranscriptMarkdown(text);
      setTranscriptLoaded(true);
      setTranscriptLoadFailed(false);
      setTranscriptLoadError("");
    } catch (loadError) {
      if (!isMountedRef.current || transcriptLoadRequestRef.current !== requestId) return;
      setTranscriptLoaded(false);
      setTranscriptLoadFailed(true);
      setTranscriptLoadError(loadError instanceof Error ? loadError.message : "转写读取失败");
    } finally {
      if (isMountedRef.current && transcriptLoadRequestRef.current === requestId) {
        setLoadingTranscript(false);
      }
    }
  }

  function requestClose() {
    if (saving) return;
    if (hasUnsavedChanges) {
      setConfirmDiscardOpen(true);
      return;
    }
    onClose();
  }

  useEffect(() => {
    const onKeyDown = (event) => {
      if (event.key !== "Escape" || event.defaultPrevented || saving) {
        return;
      }
      event.preventDefault();
      if (showDiscardConfirm) {
        setConfirmDiscardOpen(false);
        return;
      }
      if (hasUnsavedChanges) {
        setConfirmDiscardOpen(true);
        return;
      }
      onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [hasUnsavedChanges, onClose, saving, showDiscardConfirm]);

  useEffect(() => {
    void loadSummary();
  }, []);

  function showSummary() {
    setTab("summary");
    setError("");
  }

  async function showTranscript() {
    setTab("transcript");
    setError("");
    if (transcriptLoaded || loadingTranscript) {
      return;
    }
    await loadTranscript();
  }

  async function saveSummary() {
    if (saving || loadingSummary || summaryLoadFailed || !summaryMarkdown.trim()) {
      return;
    }
    setSaving(true);
    setError("");
    setNotice("");
    setConfirmDiscardOpen(false);
    try {
      await onUpdateSummary(summaryMarkdown);
      if (!isMountedRef.current) return;
      setInitialSummaryMarkdown(summaryMarkdown);
      if (isTranscriptDirty) {
        setNotice("概括已保存，转写标签页仍有未保存的修改。");
      } else {
        onClose();
      }
    } catch (saveError) {
      if (!isMountedRef.current) return;
      setError(saveError instanceof Error ? saveError.message : "概括保存失败");
    } finally {
      if (isMountedRef.current) {
        setSaving(false);
      }
    }
  }

  async function saveTranscript() {
    if (saving || loadingTranscript || transcriptLoadFailed || !transcriptMarkdown.trim()) {
      return;
    }
    setSaving(true);
    setError("");
    setNotice("");
    setConfirmDiscardOpen(false);
    try {
      await onUpdateTranscript(transcriptMarkdown);
      if (!isMountedRef.current) return;
      setInitialTranscriptMarkdown(transcriptMarkdown);
      if (isSummaryDirty) {
        setNotice("转写已保存，概括标签页仍有未保存的修改。");
      } else {
        onClose();
      }
    } catch (saveError) {
      if (!isMountedRef.current) return;
      setError(saveError instanceof Error ? saveError.message : "转写保存失败");
    } finally {
      if (isMountedRef.current) {
        setSaving(false);
      }
    }
  }

  const activeTabLoading = tab === "summary" ? loadingSummary : loadingTranscript;
  const activeTabLoadFailed = tab === "summary" ? summaryLoadFailed : transcriptLoadFailed;
  const activeValue = tab === "summary" ? summaryMarkdown : transcriptMarkdown;
  const saveDisabled = saving || activeTabLoading || activeTabLoadFailed || !activeValue.trim();

  return (
    <div
      className="fixed inset-0 z-[70] flex items-center justify-center bg-black/45 p-4 backdrop-blur-sm"
      role="presentation"
      onPointerDown={(event) => {
        backdropPointerDownRef.current = event.button === 0 && event.target === event.currentTarget;
      }}
      onPointerUp={(event) => {
        if (backdropPointerDownRef.current && event.target === event.currentTarget) requestClose();
        backdropPointerDownRef.current = false;
      }}
    >
      <section className="workspace-panel flex h-[min(640px,calc(100dvh-2rem))] w-full max-w-2xl flex-col rounded-lg border shadow-2xl" role="dialog" aria-modal="true" aria-labelledby="content-editor-title">
        <header className="flex items-center justify-between gap-4 border-b border-line px-5 py-4">
          <h2 id="content-editor-title" className="text-lg font-bold text-strong">编辑视频内容</h2>
          <button type="button" onClick={requestClose} disabled={saving} aria-label="关闭编辑器" title="关闭" className="inline-flex h-9 w-9 items-center justify-center rounded-lg text-subtle hover:bg-soft disabled:opacity-50"><X size={18} /></button>
        </header>
        <div className="flex border-b border-line px-5">
          <button type="button" onClick={showSummary} className={`inline-flex items-center gap-2 border-b-2 px-3 py-3 text-sm font-semibold ${tab === "summary" ? "border-accent text-accent" : "border-transparent text-faint hover:text-strong"}`}>
            <FileText size={16} />
            概括
            {isSummaryDirty ? <span aria-hidden="true" className="h-1.5 w-1.5 rounded-full bg-accent" /> : null}
          </button>
          <button type="button" onClick={showTranscript} className={`inline-flex items-center gap-2 border-b-2 px-3 py-3 text-sm font-semibold ${tab === "transcript" ? "border-accent text-accent" : "border-transparent text-faint hover:text-strong"}`}>
            <Captions size={16} />
            转写
            {isTranscriptDirty ? <span aria-hidden="true" className="h-1.5 w-1.5 rounded-full bg-accent" /> : null}
          </button>
        </div>
        <div className="min-h-0 flex flex-1 flex-col gap-3 p-4">
          {tab === "summary" && loadingSummary ? (
            <div className="flex flex-1 items-center justify-center text-sm text-faint"><LoaderCircle size={18} className="mr-2 animate-spin" />读取概括...</div>
          ) : null}
          {tab === "summary" && !loadingSummary && summaryLoadFailed ? (
            <div className="flex flex-1 flex-col items-center justify-center gap-3 rounded-md border border-danger-border bg-danger-subtle/50 p-6 text-center">
              <p role="alert" className="text-sm text-danger">{summaryLoadError || "概括读取失败"}</p>
              <button
                type="button"
                onClick={() => void loadSummary()}
                className="inline-flex items-center gap-1.5 rounded-lg border border-line-strong bg-surface px-3.5 py-2 text-sm font-semibold text-strong hover:bg-soft"
              >
                <RotateCcw size={15} />
                重试加载
              </button>
            </div>
          ) : null}
          {tab === "summary" && !loadingSummary && !summaryLoadFailed ? (
            <textarea
              aria-label="概括 Markdown"
              value={summaryMarkdown}
              onChange={(event) => {
                setSummaryMarkdown(event.target.value);
                if (notice) setNotice("");
              }}
              spellCheck={false}
              className="min-h-0 flex-1 resize-none rounded-md border border-line-strong bg-surface p-3 font-mono text-sm leading-6 text-strong outline-none focus:border-accent focus:ring-2 focus:ring-accent/20"
            />
          ) : null}
          {tab === "transcript" && loadingTranscript ? (
            <div className="flex flex-1 items-center justify-center text-sm text-faint"><LoaderCircle size={18} className="mr-2 animate-spin" />读取转写...</div>
          ) : null}
          {tab === "transcript" && !loadingTranscript && transcriptLoadFailed ? (
            <div className="flex flex-1 flex-col items-center justify-center gap-3 rounded-md border border-danger-border bg-danger-subtle/50 p-6 text-center">
              <p role="alert" className="text-sm text-danger">{transcriptLoadError || "转写读取失败"}</p>
              <button
                type="button"
                onClick={() => void loadTranscript()}
                className="inline-flex items-center gap-1.5 rounded-lg border border-line-strong bg-surface px-3.5 py-2 text-sm font-semibold text-strong hover:bg-soft"
              >
                <RotateCcw size={15} />
                重试加载
              </button>
            </div>
          ) : null}
          {tab === "transcript" && !loadingTranscript && !transcriptLoadFailed ? (
            <textarea
              aria-label="转写 Markdown"
              value={transcriptMarkdown}
              onChange={(event) => {
                setTranscriptMarkdown(event.target.value);
                if (notice) setNotice("");
              }}
              spellCheck={false}
              className="min-h-0 flex-1 resize-none rounded-md border border-line-strong bg-surface p-3 font-mono text-sm leading-6 text-strong outline-none focus:border-accent focus:ring-2 focus:ring-accent/20"
            />
          ) : null}
          {notice ? <p role="status" className="rounded-lg border border-line-strong bg-soft px-3 py-2 text-sm text-strong">{notice}</p> : null}
          {error ? <p role="alert" className="rounded-lg border border-danger-border bg-danger-subtle px-3 py-2 text-sm text-danger">{error}</p> : null}
          {showDiscardConfirm ? (
            <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2.5 text-sm text-strong">
              <span>当前有未保存的修改，确定放弃并关闭吗？</span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setConfirmDiscardOpen(false)}
                  className="rounded-md bg-soft px-3 py-1.5 text-xs font-semibold text-body hover:bg-softer"
                >
                  继续编辑
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setConfirmDiscardOpen(false);
                    onClose();
                  }}
                  className="rounded-md bg-danger px-3 py-1.5 text-xs font-semibold text-white hover:opacity-90"
                >
                  放弃修改
                </button>
              </div>
            </div>
          ) : null}
        </div>
        <footer className="flex justify-end gap-3 border-t border-line px-5 py-4">
          <button type="button" onClick={requestClose} disabled={saving} className="rounded-lg bg-soft px-4 py-2 text-sm font-semibold text-body hover:bg-softer disabled:opacity-50">取消</button>
          <button type="button" disabled={saveDisabled} onClick={tab === "summary" ? saveSummary : saveTranscript} className="inline-flex items-center gap-2 rounded-lg bg-accent px-4 py-2 text-sm font-bold text-on-accent hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50"><Save size={16} />{saving ? "保存中..." : "保存"}</button>
        </footer>
      </section>
    </div>
  );
}
