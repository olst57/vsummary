import { useEffect, useId, useMemo, useRef, useState } from "react";
import { AlertCircle, FileText, LoaderCircle, PencilLine, RefreshCw, Save } from "lucide-react";

import { WorkspaceMarkdownMessage } from "../shared/WorkspaceMarkdownMessage";
import { WorkspaceStateBlock } from "../shared/WorkspaceStateBlock";
import { WorkspaceAiSummaryTemplateMenu } from "../shared/WorkspaceAiSummaryTemplateMenu";
import { findContentScrollContainer, WorkspaceContentOutline } from "../shared/WorkspaceContentOutline";
import { buildMarkdownOutline } from "../../model/markdownOutline";
import { getAiSummaryTemplate } from "../../model/aiSummaryTemplates";

export function WorkspaceAiSummaryView({
  aiSummary,
  loading,
  generating,
  generationProgress = null,
  canGenerate = true,
  canEdit = true,
  defaultTemplate = "general",
  selectedTemplate = null,
  onSelectedTemplateChange = null,
  onGenerate,
  // Hosts that discard the source video after processing (Cloud) cannot rewrite a finished summary.
  canRegenerate = true,
  onUpdate,
  noteImageContext,
  onSeek,
  onOpenCitationReference,
  onOpenTranscriptAtTime,
}) {
  const [editing, setEditing] = useState(false);
  const [title, setTitle] = useState("");
  const [content, setContent] = useState("");
  const editBaselineRef = useRef(null);
  const appliedTemplate = getAiSummaryTemplate(aiSummary?.template || defaultTemplate || "general").id;
  const [manualTemplate, setManualTemplate] = useState(null);
  const isControlledTemplate = typeof onSelectedTemplateChange === "function";
  const explicitTemplate = isControlledTemplate ? selectedTemplate : manualTemplate;
  const template = getAiSummaryTemplate(explicitTemplate ?? appliedTemplate).id;

  useEffect(() => {
    setManualTemplate(null);
  }, [appliedTemplate]);

  function handleTemplateChange(nextTemplate) {
    const normalized = getAiSummaryTemplate(nextTemplate).id;
    if (isControlledTemplate) {
      if (normalized === appliedTemplate) {
        onSelectedTemplateChange(null);
      } else {
        onSelectedTemplateChange(normalized);
      }
      return;
    }
    setManualTemplate(normalized === appliedTemplate ? null : normalized);
  }

  const outlinePrefix = `ai-summary-outline-${useId().replace(/:/g, "")}`;
  const outline = useMemo(
    () => buildMarkdownOutline(aiSummary?.content, outlinePrefix),
    [aiSummary?.content, outlinePrefix],
  );
  const [activeOutlineId, setActiveOutlineId] = useState(null);

  useEffect(() => {
    setActiveOutlineId(outline.items[0]?.id ?? null);
  }, [outline.items]);

  useEffect(() => {
    if (editing || !outline.items.length || typeof IntersectionObserver === "undefined") {
      return undefined;
    }
    const firstHeading = document.getElementById(outline.items[0].id);
    const observer = new IntersectionObserver((entries) => {
      const visible = entries
        .filter((entry) => entry.isIntersecting)
        .sort((left, right) => left.boundingClientRect.top - right.boundingClientRect.top)[0];
      if (visible?.target.id) {
        setActiveOutlineId(visible.target.id);
      }
    }, { root: findContentScrollContainer(firstHeading), rootMargin: "-12% 0px -72% 0px" });
    outline.items.forEach((item) => {
      const heading = document.getElementById(item.id);
      if (heading) observer.observe(heading);
    });
    return () => observer.disconnect();
  }, [outline.items, editing]);

  function startEditing() {
    if (!aiSummary || generating || loading) return;
    editBaselineRef.current = {
      updatedAt: aiSummary.updatedAt ?? null,
      title: aiSummary.title,
      content: aiSummary.content,
    };
    setTitle(aiSummary.title);
    setContent(aiSummary.content);
    setEditing(true);
  }

  function reloadLatestIntoEditor() {
    if (!aiSummary) return;
    editBaselineRef.current = {
      updatedAt: aiSummary.updatedAt ?? null,
      title: aiSummary.title,
      content: aiSummary.content,
    };
    setTitle(aiSummary.title);
    setContent(aiSummary.content);
  }

  async function save() {
    if (!title.trim() || !content.trim() || loading || generating) return;
    const saved = await onUpdate?.({ title: title.trim(), content: content.trim() });
    if (saved === false) return;
    editBaselineRef.current = null;
    setEditing(false);
  }

  function selectOutlineItem(id) {
    setActiveOutlineId(id);
    document.getElementById(id)?.scrollIntoView?.({ behavior: "smooth", block: "start" });
  }

  const hasExternalUpdateWhileEditing = Boolean(
    editing
    && aiSummary
    && editBaselineRef.current
    && (
      (aiSummary.updatedAt && editBaselineRef.current.updatedAt && aiSummary.updatedAt !== editBaselineRef.current.updatedAt)
      || aiSummary.title !== editBaselineRef.current.title
      || aiSummary.content !== editBaselineRef.current.content
    ),
  );

  if (loading && !aiSummary) {
    return <WorkspaceStateBlock title="载入 AI 概括" description="正在读取当前视频的 AI 概括。" loading />;
  }

  if (!aiSummary) {
    const blockedByTranscript = !canGenerate && !generating;
    return (
      <WorkspaceStateBlock
        title={blockedByTranscript ? "尚未生成转写" : "尚未生成 AI 概括"}
        description={
          blockedByTranscript
            ? "请先完成视频转写或生成，再生成 AI 概括。"
            : (generating && generationProgress?.detail)
              ? generationProgress.detail
              : "生成完整概括，含画面截图与时间点。"
        }
        actionLabel={generating ? "正在生成" : "生成 AI 概括"}
        actionIcon={generating ? <LoaderCircle size={16} className="animate-spin" /> : <FileText size={16} />}
        actionDisabled={generating || !canGenerate}
        onAction={() => onGenerate?.(explicitTemplate ?? null)}
      >
        {canGenerate ? (
          <div className="inline-flex items-center justify-center">
            <WorkspaceAiSummaryTemplateMenu
              value={template}
              onChange={handleTemplateChange}
              disabled={generating}
              placement="bottom"
              variant="pill"
              prefixLabel="风格："
              ariaLabel="AI 概括风格"
            />
          </div>
        ) : null}
      </WorkspaceStateBlock>
    );
  }

  const generatingTemplateMeta = generationProgress?.template
    ? getAiSummaryTemplate(generationProgress.template)
    : null;
  const hasPendingTemplateChange = template !== appliedTemplate;
  const controlsDisabled = generating || Boolean(loading) || !canGenerate;
  const regenerateTitle = !canGenerate
    ? "需先生成转写后才能重新生成 AI 概括"
    : generating
      ? "正在重新生成 AI 概括"
      : "重新生成 AI 概括";
  const progressPercent = typeof generationProgress?.progress === "number" && Number.isFinite(generationProgress.progress)
    ? Math.max(0, Math.min(100, Math.round(generationProgress.progress)))
    : null;

  return (
    <div className="flex h-full flex-col gap-4 animate-in fade-in slide-in-from-right-4 duration-300">
      {/* The panel header already names the tool; the heading stays for screen readers only. */}
      <div className="-mb-2 flex items-center justify-end gap-3 px-2">
        <h2 className="sr-only">AI 概括</h2>
        <div className="flex shrink-0 items-center gap-1.5">
          {editing ? (
            <>
              <button
                type="button"
                onClick={() => {
                  editBaselineRef.current = null;
                  setEditing(false);
                }}
                className="rounded-full border border-line px-3 py-1.5 text-xs font-bold text-subtle hover:bg-muted"
              >
                取消
              </button>
              <button
                type="button"
                onClick={save}
                disabled={Boolean(loading) || Boolean(generating) || !title.trim() || !content.trim()}
                className="inline-flex items-center gap-1.5 rounded-full bg-inverse px-3 py-1.5 text-xs font-bold text-on-inverse disabled:cursor-not-allowed disabled:opacity-50"
              >
                <Save size={14} />保存
              </button>
            </>
          ) : (
            <>
              {canEdit ? (
                <button
                  type="button"
                  onClick={startEditing}
                  disabled={Boolean(generating) || Boolean(loading)}
                  className="flex h-8 w-8 items-center justify-center rounded-full text-subtle transition-colors hover:bg-soft hover:text-strong disabled:cursor-not-allowed disabled:opacity-45 disabled:hover:bg-transparent disabled:hover:text-subtle"
                  title={generating ? "正在重新生成，暂不可编辑" : "编辑 AI 概括"}
                  aria-label="编辑 AI 概括"
                >
                  <PencilLine size={15} />
                </button>
              ) : null}
              {canRegenerate ? (
                <div
                  className={`inline-flex items-center rounded-full border bg-surface shadow-xs transition-colors ${
                    hasPendingTemplateChange && !controlsDisabled
                      ? "border-accent/45 ring-1 ring-accent/20"
                      : "border-line/90"
                  }`}
                >
                  <WorkspaceAiSummaryTemplateMenu
                    value={template}
                    appliedValue={appliedTemplate}
                    onChange={handleTemplateChange}
                    disabled={controlsDisabled}
                    placement="bottom"
                    variant="split"
                    ariaLabel="AI 概括风格"
                  />
                  <span className="h-4 w-px bg-line/80" aria-hidden="true" />
                  <button
                    type="button"
                    onClick={() => onGenerate?.(template)}
                    disabled={controlsDisabled}
                    className={
                      hasPendingTemplateChange && !controlsDisabled
                        ? "inline-flex h-8 items-center justify-center gap-1.5 rounded-r-full bg-accent px-2.5 text-xs font-semibold text-on-accent transition-colors hover:bg-accent/90 disabled:cursor-not-allowed disabled:opacity-50"
                        : "inline-flex h-8 w-8 items-center justify-center rounded-r-full text-accent transition-colors hover:bg-accent/10 disabled:cursor-not-allowed disabled:opacity-50"
                    }
                    title={regenerateTitle}
                    aria-label="重新生成 AI 概括"
                  >
                    {generating ? (
                      <LoaderCircle size={14} className="animate-spin" />
                    ) : (
                      <>
                        <RefreshCw size={hasPendingTemplateChange && !controlsDisabled ? 13 : 14} />
                        {hasPendingTemplateChange && !controlsDisabled ? (
                          <span className="whitespace-nowrap">重新生成</span>
                        ) : null}
                      </>
                    )}
                  </button>
                </div>
              ) : null}
            </>
          )}
        </div>
      </div>

      {generating ? (
        <div
          role="status"
          aria-live="polite"
          className="mx-2 rounded-2xl border border-accent/25 bg-accent/6 px-3.5 py-2.5 text-xs text-body"
        >
          <div className="flex items-center justify-between gap-3">
            <div className="flex min-w-0 items-center gap-2">
              <LoaderCircle size={14} className="shrink-0 animate-spin text-accent" aria-hidden="true" />
              <span className="font-semibold text-strong">
                {generatingTemplateMeta
                  ? `正在按「${generatingTemplateMeta.label}」风格重新生成 AI 概括`
                  : "正在重新生成 AI 概括"}
              </span>
              {generationProgress?.detail ? (
                <span className="truncate text-subtle">· {generationProgress.detail}</span>
              ) : null}
            </div>
            {progressPercent != null ? (
              <span className="shrink-0 font-mono text-[11px] font-semibold text-accent tabular-nums">
                {progressPercent}%
              </span>
            ) : null}
          </div>
          {progressPercent != null && progressPercent > 0 ? (
            <div className="mt-2 h-1 w-full overflow-hidden rounded-full bg-accent/15">
              <div
                className="h-full rounded-full bg-accent transition-[width] duration-300"
                style={{ width: `${progressPercent}%` }}
              />
            </div>
          ) : null}
        </div>
      ) : null}

      {editing ? (
        <article className="rounded-3xl border border-line/80 bg-surface p-6 shadow-sm">
          {generating ? (
            <div
              role="alert"
              className="mb-4 flex items-center gap-2 rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-800 dark:text-amber-200"
            >
              <AlertCircle size={14} className="shrink-0" aria-hidden="true" />
              <span>后台正在重新生成 AI 概括，生成完成前暂不可保存编辑。</span>
            </div>
          ) : hasExternalUpdateWhileEditing ? (
            <div
              role="alert"
              className="mb-4 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-800 dark:text-amber-200"
            >
              <span className="flex items-center gap-2">
                <AlertCircle size={14} className="shrink-0" aria-hidden="true" />
                <span>AI 概括已在后台更新，直接保存将覆盖最新内容。</span>
              </span>
              <button
                type="button"
                onClick={reloadLatestIntoEditor}
                className="rounded-lg border border-amber-500/40 bg-surface px-2.5 py-1 text-xs font-semibold text-strong transition-colors hover:bg-soft"
              >
                载入最新内容
              </button>
            </div>
          ) : null}
          <div className="flex flex-col gap-4">
            <input value={title} onChange={(event) => setTitle(event.target.value)} className="w-full rounded-xl border border-line bg-muted px-4 py-3 text-lg font-bold text-strong outline-none focus:border-accent" />
            <textarea value={content} onChange={(event) => setContent(event.target.value)} className="min-h-[360px] w-full resize-y rounded-xl border border-line bg-muted px-4 py-3 text-sm leading-relaxed text-strong outline-none focus:border-accent" />
          </div>
        </article>
      ) : (
        <WorkspaceContentOutline
          label="概括目录"
          items={outline.items}
          activeItemId={activeOutlineId}
          onSelect={selectOutlineItem}
        >
          <article className="px-2">
            <h1 className="text-2xl font-bold leading-snug text-strong">{aiSummary.title}</h1>
            <div className="my-5 border-t border-line-soft" />
            <div className="markdown-body text-sm text-body"><WorkspaceMarkdownMessage content={aiSummary.content} citations={aiSummary.citations} headingIds={outline.headingIds} noteImageContext={noteImageContext} onSeek={onSeek} onOpenCitationReference={onOpenCitationReference} onOpenTranscriptAtTime={onOpenTranscriptAtTime} /></div>
          </article>
        </WorkspaceContentOutline>
      )}
    </div>
  );
}
