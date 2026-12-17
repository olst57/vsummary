import { createPortal } from "react-dom";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { MoreHorizontal } from "lucide-react";

import { useOutsidePointerUp } from "../../../shared/lib/useOutsidePointerUp";
import { MOTION_TRANSITIONS } from "./motionTokens";

/** A shared overflow menu that escapes scroll containers through a portal. */
export function WorkspaceOverflowMenu({
  open,
  onOpenChange,
  disabled = false,
  label = "更多操作",
  placement = "top",
  menuClassName = "min-w-[148px]",
  triggerContent = null,
  triggerClassName = "inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-xl text-faint transition-colors hover:bg-soft hover:text-body disabled:cursor-not-allowed disabled:opacity-50",
  children,
}) {
  const triggerRef = useRef(null);
  const menuRef = useRef(null);
  const [position, setPosition] = useState(null);

  const updatePosition = () => {
    const bounds = triggerRef.current?.getBoundingClientRect();
    const menuBounds = menuRef.current?.getBoundingClientRect();
    if (!bounds || !menuBounds) {
      return;
    }
    setPosition({
      left: Math.max(16, Math.min(bounds.right - menuBounds.width,
        window.innerWidth - menuBounds.width - 16)),
      vertical: placement === "top"
        ? { bottom: window.innerHeight - bounds.top + 8 }
        : { top: bounds.bottom + 8 },
    });
  };

  useLayoutEffect(() => {
    if (!open) {
      return undefined;
    }
    updatePosition();
    window.addEventListener("resize", updatePosition);
    window.addEventListener("scroll", updatePosition, true);
    return () => {
      window.removeEventListener("resize", updatePosition);
      window.removeEventListener("scroll", updatePosition, true);
    };
  }, [open, placement]);

  useOutsidePointerUp(open, [triggerRef, menuRef], () => onOpenChange(false));

  useEffect(() => {
    if (!open) {
      return undefined;
    }
    const closeOnEscape = (event) => {
      if (event.key !== "Escape" || event.defaultPrevented) {
        return;
      }
      // This menu floats above the workspace and drawer: consume Escape so
      // lower window listeners (e.g. ChatDrawer) do not also close, and return
      // focus to the button that opened the menu.
      event.preventDefault();
      event.stopPropagation();
      onOpenChange(false);
      triggerRef.current?.focus?.();
    };
    document.addEventListener("keydown", closeOnEscape);
    return () => document.removeEventListener("keydown", closeOnEscape);
  }, [open, onOpenChange]);

  const yOffset = placement === "top" ? 6 : -6;
  const originClass = placement === "top" ? "origin-bottom-right" : "origin-top-right";

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        disabled={disabled}
        onClick={() => onOpenChange(!open)}
        className={triggerClassName}
        title={label}
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={open}
      >
        {triggerContent ?? <MoreHorizontal size={18} />}
      </button>
      {typeof document !== "undefined" ? createPortal(
        <AnimatePresence onExitComplete={() => setPosition(null)}>
          {open ? (
            <motion.div
              key="workspace-overflow-menu"
              ref={menuRef}
              initial={{ opacity: 0, y: yOffset, scale: 0.96 }}
              animate={position
                ? { opacity: 1, y: 0, scale: 1, transition: MOTION_TRANSITIONS.popoverEnter }
                : { opacity: 0, y: yOffset, scale: 0.96 }}
              exit={{ opacity: 0, y: placement === "top" ? 4 : -4, scale: 0.97, transition: MOTION_TRANSITIONS.popoverExit }}
              className={`fixed z-[70] ${originClass} ${menuClassName} rounded-2xl border border-line bg-surface p-1 shadow-xl`}
              style={{
                left: position?.left,
                ...position?.vertical,
                maxWidth: "calc(100vw - 32px)",
                visibility: position ? "visible" : "hidden",
              }}
            >
              {children}
            </motion.div>
          ) : null}
        </AnimatePresence>,
        document.body,
      ) : null}
    </>
  );
}
