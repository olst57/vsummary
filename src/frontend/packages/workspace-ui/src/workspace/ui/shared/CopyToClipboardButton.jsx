import { useEffect, useRef, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { Check, Copy } from "lucide-react";

import { copyText } from "./clipboard";
import { MOTION_TRANSITIONS } from "./motionTokens";

const REVERT_DELAY_MS = 1600;

export function CopyToClipboardButton({
  text,
  label = "复制",
  copiedLabel = "已复制",
  iconSize = 14,
  variant = "soft",
  iconOnly = false,
  className = "",
}) {
  const [copied, setCopied] = useState(false);
  const timeoutRef = useRef(null);

  useEffect(
    () => () => {
      if (timeoutRef.current) window.clearTimeout(timeoutRef.current);
    },
    [],
  );

  async function handleClick() {
    try {
      await copyText(text);
      setCopied(true);
      if (timeoutRef.current) window.clearTimeout(timeoutRef.current);
      timeoutRef.current = window.setTimeout(() => setCopied(false), REVERT_DELAY_MS);
    } catch {
      // copyText rejected: leave button in initial state, no toast/log
    }
  }

  const Icon = copied ? Check : Copy;
  const displayLabel = copied ? copiedLabel : label;
  const idleClass = variant === "surface"
    ? "border border-line/80 bg-surface/95 text-subtle shadow-xs hover:border-line-strong hover:bg-surface hover:text-strong"
    : "bg-soft text-subtle hover:bg-softer";
  const layoutClass = iconOnly
    ? "h-7 w-7 justify-center rounded-lg p-0"
    : "gap-1.5 rounded-xl px-2.5 py-1.5 text-xs font-semibold";

  return (
    <button
      type="button"
      onClick={handleClick}
      aria-label={displayLabel}
      title={displayLabel}
      className={`inline-flex items-center transition active:scale-95 ${layoutClass} ${
        copied
          ? "border border-transparent bg-success-subtle text-success"
          : idleClass
      } ${className}`}
    >
      <AnimatePresence mode="wait" initial={false}>
        <motion.span
          key={copied ? "copied" : "copy"}
          initial={{ opacity: 0, scale: 0.72 }}
          animate={{ opacity: 1, scale: 1 }}
          exit={{ opacity: 0, scale: 0.72 }}
          transition={MOTION_TRANSITIONS.micro}
          className="inline-flex shrink-0 items-center justify-center"
        >
          <Icon size={iconSize} strokeWidth={2.2} aria-hidden="true" />
        </motion.span>
      </AnimatePresence>
      <span className={iconOnly ? "sr-only" : undefined} aria-live="polite">{displayLabel}</span>
    </button>
  );
}