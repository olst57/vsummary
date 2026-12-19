import { useEffect, useRef, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { ChevronDown, ChevronRight, Download, Sparkles } from "lucide-react";
import { useOutsidePointerUp } from "../../../shared/lib/useOutsidePointerUp";
import { MOTION_TRANSITIONS } from "./motionTokens";
import { WorkspaceBackButton } from "./WorkspaceBackButton";

export function WorkspaceToolHeader({ meta, onBack, backLabel = "全部工具", exportActions = [], badge = null, aiGenerated = false }) {
  return (
    <div className="relative flex flex-wrap items-start justify-between gap-x-4 gap-y-2 @[480px]:gap-y-3">
      <div className="min-w-[min(11rem,100%)] flex-1">
        {/* Breadcrumb parent above the title: 全部工具 › <tool>. */}
        <div className="mb-1 flex items-center gap-0.5">
          <WorkspaceBackButton onClick={onBack} label={backLabel} variant="crumb" />
          <ChevronRight size={14} className="shrink-0 text-faint" aria-hidden="true" />
        </div>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <h1 className="text-xl font-bold leading-snug text-strong @[480px]:text-2xl">{meta?.label}</h1>
          {/* Generated content is labelled as such (AI 生成合成内容标识办法). */}
          {aiGenerated ? (
            <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-accent/10 px-2 py-0.5 text-xs font-semibold text-accent">
              <Sparkles size={12} aria-hidden="true" /> AI 生成
            </span>
          ) : null}
          {badge ? (
            <span className="inline-flex shrink-0 items-center rounded-full border border-line bg-soft/80 px-2.5 py-0.5 text-xs font-semibold text-subtle">
              {badge}
            </span>
          ) : null}
        </div>
        {meta?.description ? (
          <p className="mt-1 text-sm text-subtle @[480px]:mt-2">{meta.description}</p>
        ) : null}
      </div>
      <div className="ml-auto flex max-w-full shrink-0 flex-wrap items-center justify-end gap-x-2 gap-y-1">
        {exportActions.length ? <WorkspaceExportMenu exportActions={exportActions} /> : null}
      </div>
    </div>
  );
}

export function WorkspaceExportMenu({ exportActions, buttonLabel = "导出" }) {
  const [open, setOpen] = useState(false);
  const menuRef = useRef(null);
  const triggerRef = useRef(null);
  const enabledActions = exportActions.filter((action) => action.enabled);
  const disabledReason = exportActions.find((action) => !action.enabled)?.disabledReason ?? "当前内容不可导出";
  const disabled = enabledActions.length === 0;
  const className = "inline-flex h-7 shrink-0 items-center gap-2 whitespace-nowrap rounded-xl px-2 text-xs font-medium transition";

  useOutsidePointerUp(open, [menuRef], () => setOpen(false));

  useEffect(() => {
    if (!open) return undefined;
    const closeOnEscape = (event) => {
      if (event.key !== "Escape" || event.defaultPrevented) {
        return;
      }
      // The menu floats above the workspace: consume Escape so lower window
      // listeners (e.g. ChatDrawer) do not also close, and return focus to the
      // button that opened it.
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
      triggerRef.current?.focus?.();
    };
    document.addEventListener("keydown", closeOnEscape);
    return () => document.removeEventListener("keydown", closeOnEscape);
  }, [open]);

  function closeAfterSelection() {
    setOpen(false);
    triggerRef.current?.focus?.();
  }

  if (disabled) {
    return (
      <button
        type="button"
        disabled
        title={disabledReason}
        aria-haspopup="menu"
        aria-expanded={false}
        className={`${className} cursor-not-allowed text-faint opacity-50`}
      >
        <Download size={14} aria-hidden="true" />
        {buttonLabel}
        <ChevronDown size={13} aria-hidden="true" />
      </button>
    );
  }

  return (
    <div ref={menuRef} className="relative shrink-0">
      <button
        ref={triggerRef}
        type="button"
        onClick={() => setOpen((value) => !value)}
        aria-expanded={open}
        aria-haspopup="menu"
        className={`${className} text-subtle hover:bg-soft hover:text-strong`}
      >
        <Download size={14} aria-hidden="true" />
        {buttonLabel}
        <ChevronDown size={13} aria-hidden="true" className={`transition-transform duration-150 ${open ? "rotate-180" : ""}`} />
      </button>
      <AnimatePresence>
        {open ? (
          <motion.div
            key="workspace-export-menu"
            role="menu"
            initial={{ opacity: 0, y: -6, scale: 0.96 }}
            animate={{ opacity: 1, y: 0, scale: 1, transition: MOTION_TRANSITIONS.popoverEnter }}
            exit={{ opacity: 0, y: -4, scale: 0.97, transition: MOTION_TRANSITIONS.popoverExit }}
            className="workspace-elevated-panel absolute right-0 z-30 mt-2 w-44 origin-top-right overflow-hidden rounded-2xl border p-1 shadow-xl"
          >
            {exportActions.map((action) => action.enabled ? (
              <a
                key={action.href}
                href={action.href}
                download
                role="menuitem"
                onClick={closeAfterSelection}
                className="flex items-center gap-2 rounded-xl px-3 py-2 text-sm font-semibold text-body transition hover:bg-soft hover:text-strong"
              >
                <Download size={15} aria-hidden="true" />
                {action.label ?? "导出 MD"}
              </a>
            ) : (
              <button
                key={action.href}
                type="button"
                disabled
                role="menuitem"
                title={action.disabledReason ?? "当前内容不可导出"}
                className="flex w-full cursor-not-allowed items-center gap-2 rounded-xl px-3 py-2 text-left text-sm font-semibold text-faint opacity-60"
              >
                <Download size={15} aria-hidden="true" />
                {action.label ?? "导出 MD"}
              </button>
            ))}
          </motion.div>
        ) : null}
      </AnimatePresence>
    </div>
  );
}
