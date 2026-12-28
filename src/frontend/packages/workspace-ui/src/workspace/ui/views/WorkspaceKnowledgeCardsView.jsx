import { BrainCircuit, RefreshCw } from "lucide-react";
import ReactMarkdown, { defaultUrlTransform } from "react-markdown";
import remarkGfm from "remark-gfm";

import { CopyToClipboardButton } from "../shared/CopyToClipboardButton";
import { WorkspaceFeedbackBanner } from "../shared/WorkspaceFeedbackBanner";
import { WorkspaceStateBlock } from "../shared/WorkspaceStateBlock";
import { WorkspaceGenerationStatus } from "../shared/WorkspaceGenerationStatus";

const CARD_DETAILS_REMARK_PLUGINS = [remarkGfm];
const CARD_DETAILS_MARKDOWN_COMPONENTS = {
  p: ({ node: _node, ...props }) => <p {...props} className="my-1 break-words first:mt-0 last:mb-0" />,
  ul: ({ node: _node, ...props }) => <ul {...props} className="my-1 list-disc space-y-0.5 pl-4 break-words" />,
  ol: ({ node: _node, ...props }) => <ol {...props} className="my-1 list-decimal space-y-0.5 pl-4 break-words" />,
  li: ({ node: _node, ...props }) => <li {...props} className="break-words" />,
  strong: ({ node: _node, ...props }) => <strong {...props} className="font-semibold text-strong" />,
  blockquote: ({ node: _node, ...props }) => (
    <blockquote {...props} className="my-1.5 border-l-2 border-accent/40 pl-2.5 text-subtle break-words" />
  ),
  h1: ({ node: _node, ...props }) => <h4 {...props} className="my-1 text-[13px] font-semibold text-strong break-words" />,
  h2: ({ node: _node, ...props }) => <h4 {...props} className="my-1 text-[13px] font-semibold text-strong break-words" />,
  h3: ({ node: _node, ...props }) => <h4 {...props} className="my-1 text-[13px] font-semibold text-strong break-words" />,
  h4: ({ node: _node, ...props }) => <h4 {...props} className="my-1 text-[13px] font-semibold text-strong break-words" />,
  a: ({ node: _node, ...props }) => (
    <a
      {...props}
      target="_blank"
      rel="noopener noreferrer"
      className="break-all text-accent underline underline-offset-2 hover:opacity-80"
    />
  ),
  table: ({ node: _node, ...props }) => (
    <div className="my-1.5 max-w-full overflow-x-auto rounded-lg border border-line/70">
      <table {...props} className="w-full border-collapse text-left text-[12px]" />
    </div>
  ),
  thead: ({ node: _node, ...props }) => <thead {...props} className="bg-soft/80 text-strong" />,
  th: ({ node: _node, ...props }) => (
    <th {...props} className="border-b border-line/70 px-2.5 py-1.5 font-semibold whitespace-nowrap" />
  ),
  td: ({ node: _node, ...props }) => (
    <td {...props} className="border-b border-line/50 px-2.5 py-1.5 align-top" />
  ),
  pre: ({ node: _node, ...props }) => (
    <pre
      {...props}
      className="my-1.5 max-w-full overflow-x-auto rounded-lg border border-line/70 bg-soft/80 p-2 font-mono text-[12px] leading-relaxed"
    />
  ),
  code: ({ node: _node, className, children, ...props }) => {
    const isBlock = Boolean(className) || String(children ?? "").includes("\n");
    if (isBlock) {
      return (
        <code {...props} className={className ? `${className} font-mono text-[12px]` : "font-mono text-[12px]"}>
          {children}
        </code>
      );
    }
    return (
      <code {...props} className="break-all rounded bg-soft px-1 py-0.5 font-mono text-[12px] text-strong">
        {children}
      </code>
    );
  },
};

const KNOWLEDGE_CARD_KIND_LABELS = {
  concept: "概念",
  method: "方法",
  insight: "观点",
};

function flattenMarkdownSingleLine(value) {
  return typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "";
}

export function formatKnowledgeCardKind(kind) {
  const cleaned = flattenMarkdownSingleLine(kind);
  if (!cleaned) {
    return "";
  }
  return KNOWLEDGE_CARD_KIND_LABELS[cleaned.toLowerCase()] ?? cleaned;
}

export function buildCardMarkdown(card) {
  const lines = [];

  lines.push(`## ${flattenMarkdownSingleLine(card?.title)}`);
  lines.push("");

  const meta = [];
  const kind = formatKnowledgeCardKind(card?.kind);
  if (kind) {
    meta.push(`- 类型：${kind}`);
  }
  if (Array.isArray(card?.tags) && card.tags.length) {
    const validTags = card.tags.map((t) => flattenMarkdownSingleLine(t)).filter(Boolean);
    if (validTags.length) meta.push(`- 标签：${validTags.join("、")}`);
  }
  if (Array.isArray(card?.keywords) && card.keywords.length) {
    const validKeywords = card.keywords.map((k) => flattenMarkdownSingleLine(k)).filter(Boolean);
    if (validKeywords.length) meta.push(`- 关键词：${validKeywords.join("、")}`);
  }
  if (meta.length) {
    lines.push(...meta);
    lines.push("");
  }

  if (typeof card?.summary === "string" && card.summary.trim()) {
    lines.push("### 摘要");
    lines.push(card.summary.trim());
    lines.push("");
  }

  if (typeof card?.details === "string" && card.details.trim()) {
    lines.push("### 详情");
    lines.push(card.details.trim());
  }

  while (lines.length && lines[lines.length - 1] === "") {
    lines.pop();
  }

  return lines.join("\n");
}

export function WorkspaceKnowledgeCardsView({
  tools,
  toolsLoading = false,
  knowledgeCards,
  knowledgeCardsLoadError = "",
  knowledgeCardsGenerating,
  knowledgeCardsGenerationProgress,
  knowledgeCardsFeedback,
  knowledgeCardsLoading,
  onGenerateKnowledgeCards,
  onRetryLoadKnowledgeCards = null,
  onClearKnowledgeCardsFeedback,
}) {
  const hasKnowledgeCards = Boolean(knowledgeCards?.cards?.length);
  const cardsTool = tools?.knowledgeCards ?? null;
  const isGenerating = Boolean(knowledgeCardsGenerating || cardsTool?.status === "running");

  if (isGenerating) {
    return (
      <WorkspaceStateBlock
        title="正在生成知识卡片"
      >
        <WorkspaceGenerationStatus snapshot={knowledgeCardsGenerationProgress} label="正在提炼知识卡片" />
      </WorkspaceStateBlock>
    );
  }

  if (!tools && toolsLoading) {
    return (
      <WorkspaceStateBlock
        title="载入知识卡片"
        description="正在读取知识卡片状态。"
        loading
      />
    );
  }

  if (!cardsTool?.generated && !cardsTool?.available) {
    return (
      <WorkspaceStateBlock
        title="需要先生成 AI 概括"
        description="知识卡片从 AI 概括里提炼，请先生成 AI 概括。"
      />
    );
  }

  if (!cardsTool?.generated) {
    return (
      <WorkspaceStateBlock
        title="知识卡片尚未生成"
        description="将视频要点整理为知识卡片。"
      >
        <button
          type="button"
          onClick={onGenerateKnowledgeCards}
          className="inline-flex items-center gap-2 rounded-2xl bg-inverse px-5 py-3 text-sm font-semibold text-on-accent transition hover:bg-accent"
        >
          <BrainCircuit size={16} strokeWidth={2.2} />
          生成知识卡片
        </button>
      </WorkspaceStateBlock>
    );
  }

  if (knowledgeCardsLoading) {
    return (
      <WorkspaceStateBlock
        title="载入知识卡片"
        description="正在读取已生成的知识卡片。"
        loading
      />
    );
  }

  if (knowledgeCardsLoadError && !hasKnowledgeCards) {
    return (
      <div className="flex flex-col gap-4">
        <WorkspaceFeedbackBanner feedback={knowledgeCardsFeedback} onDismiss={onClearKnowledgeCardsFeedback} />
        <WorkspaceStateBlock
          title="知识卡片加载失败"
          description={knowledgeCardsLoadError}
        >
          <div className="flex flex-wrap items-center justify-center gap-2">
            {typeof onRetryLoadKnowledgeCards === "function" ? (
              <button
                type="button"
                onClick={onRetryLoadKnowledgeCards}
                className="inline-flex items-center gap-2 rounded-xl bg-inverse px-4 py-2.5 text-sm font-semibold text-on-accent transition hover:bg-accent"
              >
                <RefreshCw size={16} strokeWidth={2.2} />
                重试加载
              </button>
            ) : null}
            {cardsTool?.available ? (
              <button
                type="button"
                onClick={onGenerateKnowledgeCards}
                className="inline-flex items-center gap-2 rounded-xl border border-accent/30 bg-accent/8 px-4 py-2.5 text-sm font-semibold text-accent transition-colors hover:bg-accent/14"
              >
                <RefreshCw size={16} strokeWidth={2.2} />
                重新生成知识卡片
              </button>
            ) : null}
          </div>
        </WorkspaceStateBlock>
      </div>
    );
  }

  if (!hasKnowledgeCards) {
    return (
      <div className="flex flex-col gap-4">
        <WorkspaceFeedbackBanner feedback={knowledgeCardsFeedback} onDismiss={onClearKnowledgeCardsFeedback} />
        <WorkspaceStateBlock
          title="还没有可展示的卡片"
          description="未提炼出足够的要点，可重新生成。"
        >
          <button
            type="button"
            onClick={onGenerateKnowledgeCards}
            className="inline-flex items-center gap-2 rounded-xl border border-accent/30 bg-accent/8 px-4 py-2.5 text-sm font-semibold text-accent transition-colors hover:bg-accent/14"
          >
            <RefreshCw size={16} strokeWidth={2.2} />
            重新生成知识卡片
          </button>
        </WorkspaceStateBlock>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-2.5">
      <WorkspaceFeedbackBanner feedback={knowledgeCardsFeedback} onDismiss={onClearKnowledgeCardsFeedback} />
      <div className="flex justify-end">
        <button
          type="button"
          onClick={onGenerateKnowledgeCards}
          className="inline-flex items-center gap-1.5 rounded-lg border border-line bg-surface px-2.5 py-1.5 text-xs font-semibold text-subtle transition-colors hover:border-accent/30 hover:bg-accent/8 hover:text-accent"
        >
          <RefreshCw size={13} strokeWidth={2.2} />
          重新生成知识卡片
        </button>
      </div>
      <div data-testid="knowledge-cards-list" className="flex min-w-0 flex-col gap-2.5">
        {knowledgeCards.cards.map((card) => {
          const kindLabel = formatKnowledgeCardKind(card.kind);
          return (
            <article
              key={card.id}
              className="workspace-elevated-panel w-full min-w-0 overflow-hidden rounded-2xl border px-4 py-3 transition-colors hover:border-line-strong"
            >
              <div className="flex min-w-0 items-center justify-between gap-2.5">
                <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
                  {kindLabel ? (
                    <span className="shrink-0 rounded-md border border-accent/25 bg-accent/10 px-1.5 py-0.5 text-[11px] font-semibold text-accent">
                      {kindLabel}
                    </span>
                  ) : null}
                  <h3 className="min-w-0 break-words text-sm font-bold leading-snug text-strong">{card.title}</h3>
                </div>
                <CopyToClipboardButton text={buildCardMarkdown(card)} iconSize={12} className="shrink-0" />
              </div>
              {card.summary ? (
                <p className="mt-1.5 whitespace-pre-line break-words text-[13px] leading-relaxed text-subtle">{card.summary}</p>
              ) : null}
              {card.details ? (
                <div className="mt-1 min-w-0 max-w-full break-words text-[13px] leading-relaxed text-body">
                  <ReactMarkdown
                    urlTransform={defaultUrlTransform}
                    remarkPlugins={CARD_DETAILS_REMARK_PLUGINS}
                    components={CARD_DETAILS_MARKDOWN_COMPONENTS}
                  >
                    {card.details}
                  </ReactMarkdown>
                </div>
              ) : null}
              {card.tags?.length ? (
                <div className="mt-2 flex flex-wrap items-center gap-1.5">
                  {card.tags.map((tag) => (
                    <span
                      key={`${card.id}-${tag}`}
                      className="max-w-full break-words rounded-full border border-line/70 bg-soft/80 px-2 py-0.5 text-[11px] font-medium text-subtle"
                    >
                      {tag}
                    </span>
                  ))}
                </div>
              ) : null}
            </article>
          );
        })}
      </div>
    </div>
  );
}
