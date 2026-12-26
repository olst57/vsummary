import { useState } from "react";
import {
  BookOpen,
  Check,
  ChevronDown,
  Feather,
  GraduationCap,
  ListChecks,
  Sparkles,
  Users,
  Wrench,
  Zap,
} from "lucide-react";

import { AI_SUMMARY_TEMPLATES, getAiSummaryTemplate } from "../../model/aiSummaryTemplates";
import { WorkspaceOverflowMenu } from "./WorkspaceOverflowMenu";

const TEMPLATE_ICONS = {
  Sparkles,
  Zap,
  BookOpen,
  Wrench,
  GraduationCap,
  Feather,
  ListChecks,
  Users,
};

function handleTemplateGridKeyDown(event) {
  const keys = ["ArrowDown", "ArrowUp", "ArrowLeft", "ArrowRight", "Home", "End"];
  if (!keys.includes(event.key)) {
    return;
  }
  const container = event.currentTarget;
  const options = Array.from(container.querySelectorAll('[role="option"]:not([disabled])'));
  if (!options.length) {
    return;
  }
  const currentIndex = options.indexOf(document.activeElement);
  const cols = window.innerWidth >= 640 ? 2 : 1;
  let nextIndex = currentIndex >= 0 ? currentIndex : 0;

  if (event.key === "Home") {
    nextIndex = 0;
  } else if (event.key === "End") {
    nextIndex = options.length - 1;
  } else if (event.key === "ArrowRight") {
    nextIndex = (nextIndex + 1) % options.length;
  } else if (event.key === "ArrowLeft") {
    nextIndex = (nextIndex - 1 + options.length) % options.length;
  } else if (event.key === "ArrowDown") {
    nextIndex = currentIndex < 0 ? 0 : (currentIndex + cols) % options.length;
  } else if (event.key === "ArrowUp") {
    nextIndex = currentIndex < 0 ? options.length - 1 : (currentIndex - cols + options.length) % options.length;
  }

  event.preventDefault();
  event.stopPropagation();
  options[nextIndex]?.focus?.({ preventScroll: true });
}

/**
 * Unified popover picker for AI summary writing styles.
 *
 * Variants:
 * - "split": left half of the AI Summary toolbar's split style + regenerate pill
 * - "pill": standalone rounded pill trigger (used in AI Summary empty state)
 * - "icon": compact chevron trigger inside the sidebar footer generate button
 */
export function WorkspaceAiSummaryTemplateMenu({
  value,
  appliedValue = null,
  onChange,
  disabled = false,
  placement = "bottom",
  variant = "split",
  ariaLabel = "AI 概括风格",
  prefixLabel = "",
}) {
  const [open, setOpen] = useState(false);
  const selectedTemplate = getAiSummaryTemplate(value);
  const appliedTemplate = appliedValue ? getAiSummaryTemplate(appliedValue) : null;
  const hasPendingChange = Boolean(appliedTemplate && appliedTemplate.id !== selectedTemplate.id);
  const SelectedIcon = TEMPLATE_ICONS[selectedTemplate.icon] ?? Sparkles;

  const triggerClassName =
    variant === "icon"
      ? "inline-flex min-h-[42px] shrink-0 items-center gap-1 border-l border-current/20 px-2.5 transition-colors hover:bg-black/5 active:bg-black/10 disabled:cursor-not-allowed disabled:opacity-50 dark:hover:bg-soft dark:active:bg-softer"
      : variant === "pill"
        ? `inline-flex h-8 shrink-0 items-center gap-1.5 rounded-full border bg-surface px-3 text-xs font-medium text-strong transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${
            open ? "border-accent/50 bg-accent/5 text-accent" : "border-line hover:border-line-strong hover:bg-soft/70"
          }`
        : `inline-flex h-8 shrink-0 items-center gap-1.5 rounded-l-full pl-3 pr-2.5 text-xs font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${
            open
              ? "bg-accent/10 text-accent"
              : hasPendingChange
                ? "bg-accent/8 text-accent hover:bg-accent/14"
                : "text-body hover:bg-soft/80 hover:text-strong"
          }`;

  const triggerContent =
    variant === "icon" ? (
      <ChevronDown
        size={16}
        strokeWidth={2.5}
        className={`transition-transform duration-200 ${open ? "rotate-180" : ""}`}
      />
    ) : (
      <>
        <SelectedIcon
          size={13}
          strokeWidth={2.2}
          aria-hidden="true"
          className={`shrink-0 ${open || hasPendingChange ? "text-accent" : "text-accent/80"}`}
        />
        {prefixLabel ? <span className="text-faint">{prefixLabel}</span> : null}
        <span className="whitespace-nowrap font-semibold">{selectedTemplate.label}</span>
        {hasPendingChange ? (
          <span
            className="h-1.5 w-1.5 shrink-0 rounded-full bg-accent"
            aria-hidden="true"
          />
        ) : null}
        <ChevronDown
          size={13}
          strokeWidth={2.2}
          aria-hidden="true"
          className={`shrink-0 text-faint transition-transform duration-150 ${open ? "rotate-180 text-accent" : ""}`}
        />
      </>
    );

  const headerStatusText = appliedTemplate
    ? (hasPendingChange ? `已生成：${appliedTemplate.label}` : `当前已生成：${appliedTemplate.label}`)
    : `当前：${selectedTemplate.label}`;

  return (
    <WorkspaceOverflowMenu
      open={open}
      onOpenChange={setOpen}
      disabled={disabled}
      label={ariaLabel}
      placement={placement}
      hasPopup="listbox"
      menuRole="listbox"
      menuLabel={ariaLabel}
      menuClassName="w-[388px] p-1.5"
      triggerClassName={triggerClassName}
      triggerContent={triggerContent}
    >
      <div className="flex items-center justify-between border-b border-line-soft px-2.5 pb-1.5 pt-1">
        <span className="text-[11px] font-semibold tracking-wide text-faint">概括风格</span>
        <span className="text-[11px] font-medium text-subtle">{headerStatusText}</span>
      </div>
      <div
        className="mt-1.5 grid grid-cols-1 gap-1 sm:grid-cols-2"
        onKeyDown={handleTemplateGridKeyDown}
      >
        {AI_SUMMARY_TEMPLATES.map((template) => {
          const selected = template.id === selectedTemplate.id;
          const isApplied = Boolean(appliedTemplate && template.id === appliedTemplate.id);
          const Icon = TEMPLATE_ICONS[template.icon] ?? Sparkles;
          return (
            <button
              key={template.id}
              type="button"
              role="option"
              aria-selected={selected}
              disabled={disabled}
              onClick={() => {
                onChange?.(template.id);
                setOpen(false);
              }}
              className={`group flex w-full items-start gap-2 rounded-xl px-2.5 py-2 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40 ${
                selected
                  ? "bg-accent/10 ring-1 ring-inset ring-accent/25 dark:bg-accent/15"
                  : "hover:bg-soft/80"
              }`}
            >
              <span
                className={`mt-0.5 inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-lg transition-colors ${
                  selected
                    ? "bg-accent/15 text-accent"
                    : "bg-muted text-faint group-hover:bg-surface group-hover:text-body"
                }`}
              >
                <Icon size={13} strokeWidth={2.2} aria-hidden="true" />
              </span>
              <span className="min-w-0 flex-1">
                <span className="flex items-center justify-between gap-1">
                  <span
                    className={`truncate text-xs font-semibold leading-5 ${
                      selected ? "text-accent" : "text-strong"
                    }`}
                  >
                    {template.label}
                  </span>
                  {selected ? (
                    <Check size={13} strokeWidth={2.6} aria-hidden="true" className="shrink-0 text-accent" />
                  ) : isApplied && hasPendingChange ? (
                    <span className="shrink-0 rounded-md bg-muted px-1.5 py-0.5 text-[10px] font-medium leading-none text-subtle">
                      已生成
                    </span>
                  ) : null}
                </span>
                {template.description ? (
                  <span className="block truncate text-[11px] leading-4 text-faint">
                    {template.description}
                  </span>
                ) : null}
              </span>
            </button>
          );
        })}
      </div>
      {variant === "split" && appliedTemplate ? (
        <div className="mt-1.5 border-t border-line-soft px-2.5 pb-0.5 pt-1.5 text-[11px] leading-4">
          {hasPendingChange ? (
            <span className="font-medium text-accent">
              已选「{selectedTemplate.label}」，点击右侧“重新生成”按钮生效
            </span>
          ) : (
            <span className="text-faint">切换风格后，点击右侧刷新按钮重新生成</span>
          )}
        </div>
      ) : null}
    </WorkspaceOverflowMenu>
  );
}
