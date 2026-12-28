import { createPortal } from "react-dom";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import { MoreHorizontal } from "lucide-react";

import { useOutsidePointerUp } from "../../../shared/lib/useOutsidePointerUp";
import { MOTION_TRANSITIONS } from "./motionTokens";

const POPOVER_GAP = 8;
const POPOVER_VIEWPORT_MARGIN = 12;
const POPOVER_MIN_HEIGHT = 120;
const HORIZONTAL_MARGIN = 16;
const FIRST_FOCUSABLE_SELECTOR = [
  '[role="menuitem"]:not([disabled]):not([aria-disabled="true"])',
  '[role="menuitemradio"]:not([disabled]):not([aria-disabled="true"])',
  '[role="menuitemcheckbox"]:not([disabled]):not([aria-disabled="true"])',
  '[role="option"]:not([disabled]):not([aria-disabled="true"])',
  "button:not([disabled])",
  "input:not([disabled])",
  "select:not([disabled])",
  "textarea:not([disabled])",
  "a[href]",
  '[tabindex]:not([tabindex="-1"])',
].join(", ");

const DISMISS_POPOVERS_EVENT = "vsummary:dismiss-popovers";
const CLIPPING_OVERFLOW_VALUES = new Set(["auto", "scroll", "overlay", "hidden", "clip"]);

function isTriggerClippedOutOfView(trigger) {
  if (!trigger || typeof window === "undefined") {
    return false;
  }
  if (typeof trigger.closest === "function" && trigger.closest("[inert]")) {
    return true;
  }
  const bounds = trigger.getBoundingClientRect();
  // In test environments (e.g. jsdom) layout geometry is unmeasured (all zeros);
  // avoid falsely dismissing menus when no real layout box exists.
  if (bounds.width === 0 && bounds.height === 0) {
    return false;
  }
  if (
    bounds.bottom <= 0
    || bounds.top >= window.innerHeight
    || bounds.right <= 0
    || bounds.left >= window.innerWidth
  ) {
    return true;
  }
  let parent = trigger.parentElement;
  while (parent && parent !== document.body && parent !== document.documentElement) {
    const style = window.getComputedStyle(parent);
    const clipsY = CLIPPING_OVERFLOW_VALUES.has(style.overflowY);
    const clipsX = CLIPPING_OVERFLOW_VALUES.has(style.overflowX);
    if (clipsY || clipsX) {
      const clip = parent.getBoundingClientRect();
      const collapsedY = style.height === "0px" || style.maxHeight === "0px";
      const collapsedX = style.width === "0px" || style.maxWidth === "0px";
      if (clipsY && (collapsedY || (clip.height > 0 && (bounds.bottom <= clip.top + 4 || bounds.top >= clip.bottom - 4)))) {
        return true;
      }
      if (clipsX && (collapsedX || (clip.width > 0 && (bounds.right <= clip.left + 4 || bounds.left >= clip.right - 4)))) {
        return true;
      }
    }
    parent = parent.parentElement;
  }
  return false;
}

/** A shared overflow menu that escapes scroll containers through a portal. */
export function WorkspaceOverflowMenu({
  open,
  onOpenChange,
  disabled = false,
  label = "更多操作",
  placement = "top",
  hasPopup = "menu",
  menuRole,
  menuLabel,
  menuClassName = "min-w-[148px]",
  anchorRef = null,
  triggerContent = null,
  triggerClassName = "inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-xl text-faint transition-colors hover:bg-soft hover:text-body disabled:cursor-not-allowed disabled:opacity-50",
  children,
}) {
  const triggerRef = useRef(null);
  const menuRef = useRef(null);
  const [position, setPosition] = useState(null);
  const onOpenChangeRef = useRef(onOpenChange);
  const skipRestoreFocusRef = useRef(false);
  const wasOpenRef = useRef(false);
  const didInitialFocusRef = useRef(false);
  onOpenChangeRef.current = onOpenChange;

  const setOpen = useCallback((next) => {
    onOpenChangeRef.current?.(next);
  }, []);

  const focusTrigger = useCallback(() => {
    const trigger = triggerRef.current;
    if (!trigger || trigger.disabled) {
      return;
    }
    if (typeof trigger.closest === "function" && trigger.closest("[inert]")) {
      return;
    }
    trigger.focus?.({ preventScroll: true });
  }, []);

  const updatePosition = useCallback(() => {
    const trigger = triggerRef.current;
    const anchor = anchorRef?.current ?? trigger;
    if (isTriggerClippedOutOfView(anchor)) {
      skipRestoreFocusRef.current = true;
      setOpen(false);
      return;
    }
    const bounds = anchor?.getBoundingClientRect();
    const menuEl = menuRef.current;
    const menuBounds = menuEl?.getBoundingClientRect();
    if (!bounds || !menuEl || !menuBounds) {
      return;
    }
    // Use unscaled layout dimensions (offsetWidth/offsetHeight) so initial framer-motion
    // scale(0.96) does not under-measure width and shift right-aligned popovers outward.
    const menuWidth = menuEl.offsetWidth || menuBounds.width;
    const menuHeight = menuEl.offsetHeight || menuBounds.height;
    const viewportWidth = window.innerWidth;
    const viewportHeight = window.innerHeight;
    const left = Math.max(
      HORIZONTAL_MARGIN,
      Math.min(
        bounds.right - menuWidth,
        viewportWidth - menuWidth - HORIZONTAL_MARGIN,
      ),
    );
    const spaceBelow = viewportHeight - bounds.bottom - POPOVER_GAP - POPOVER_VIEWPORT_MARGIN;
    const spaceAbove = bounds.top - POPOVER_GAP - POPOVER_VIEWPORT_MARGIN;
    const neededHeight = menuHeight || 0;
    const openUpward = placement === "top"
      ? !(spaceAbove < neededHeight && spaceBelow > spaceAbove)
      : (spaceBelow < neededHeight && spaceAbove > spaceBelow);
    const available = openUpward ? spaceAbove : spaceBelow;
    setPosition({
      left,
      flipped: openUpward,
      vertical: openUpward
        ? { bottom: viewportHeight - bounds.top + POPOVER_GAP }
        : { top: bounds.bottom + POPOVER_GAP },
      maxHeight: Math.max(POPOVER_MIN_HEIGHT, available),
    });
  }, [anchorRef, placement]);

  useLayoutEffect(() => {
    if (!open) {
      return undefined;
    }
    const handleScroll = (event) => {
      if (menuRef.current && event.target instanceof Node && menuRef.current.contains(event.target)) {
        return;
      }
      updatePosition();
    };
    updatePosition();
    window.addEventListener("resize", updatePosition);
    window.addEventListener("scroll", handleScroll, true);
    return () => {
      window.removeEventListener("resize", updatePosition);
      window.removeEventListener("scroll", handleScroll, true);
    };
  }, [open, updatePosition]);

  const outsideRefs = useMemo(() => [triggerRef, menuRef], []);
  const handleOutsidePointerUp = useCallback(() => {
    skipRestoreFocusRef.current = true;
    setOpen(false);
  }, [setOpen]);
  useOutsidePointerUp(open, outsideRefs, handleOutsidePointerUp);

  // Restore focus to the trigger when the menu closes after a keyboard/selection
  // interaction; an outside pointer gesture deliberately keeps focus where the
  // user clicked.
  useLayoutEffect(() => {
    if (open) {
      if (!wasOpenRef.current) {
        skipRestoreFocusRef.current = false;
        didInitialFocusRef.current = false;
      }
      wasOpenRef.current = true;
      return;
    }
    if (!wasOpenRef.current) {
      return;
    }
    wasOpenRef.current = false;
    didInitialFocusRef.current = false;
    const shouldSkipRestore = skipRestoreFocusRef.current;
    skipRestoreFocusRef.current = false;
    if (shouldSkipRestore || typeof document === "undefined") {
      return;
    }
    const activeElement = document.activeElement;
    const menuNode = menuRef.current;
    const focusIsInMenu = Boolean(menuNode && activeElement && menuNode.contains(activeElement));
    if (focusIsInMenu || !activeElement || activeElement === document.body) {
      focusTrigger();
    }
  }, [open, focusTrigger]);

  // Move focus into the menu once it is visible so keyboard users can use its
  // arrow-key navigation (e.g. handleLayoutMenuKeyDown on the toolbar menu).
  useLayoutEffect(() => {
    if (!open || !position || didInitialFocusRef.current) {
      return;
    }
    const menuNode = menuRef.current;
    if (!menuNode) {
      return;
    }
    didInitialFocusRef.current = true;
    const selectedOption = menuNode.querySelector('[role="option"][aria-selected="true"]:not([disabled]):not([aria-disabled="true"])');
    if (selectedOption) {
      selectedOption.scrollIntoView?.({ block: "nearest" });
    }
    const firstFocusable = selectedOption ?? menuNode.querySelector(FIRST_FOCUSABLE_SELECTOR);
    (firstFocusable ?? menuNode).focus?.({ preventScroll: true });
  }, [open, position]);

  useEffect(() => {
    if (!open || typeof window === "undefined") {
      return undefined;
    }
    const dismissOnModalOpen = () => {
      skipRestoreFocusRef.current = true;
      setOpen(false);
    };
    window.addEventListener(DISMISS_POPOVERS_EVENT, dismissOnModalOpen);
    return () => window.removeEventListener(DISMISS_POPOVERS_EVENT, dismissOnModalOpen);
  }, [open, setOpen]);

  useEffect(() => {
    if (disabled && open) {
      setOpen(false);
    }
  }, [disabled, open, setOpen]);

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
      setOpen(false);
      focusTrigger();
    };
    document.addEventListener("keydown", closeOnEscape);
    return () => document.removeEventListener("keydown", closeOnEscape);
  }, [open, setOpen, focusTrigger]);

  const opensUpward = position ? position.flipped : placement === "top";
  const yOffset = opensUpward ? 6 : -6;
  const originClass = opensUpward ? "origin-bottom-right" : "origin-top-right";

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        disabled={disabled}
        onClick={() => setOpen(!open)}
        className={triggerClassName}
        title={label}
        aria-label={label}
        aria-haspopup={hasPopup}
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
              role={menuRole}
              aria-label={menuLabel}
              tabIndex={-1}
              initial={{ opacity: 0, y: yOffset, scale: 0.96 }}
              animate={position
                ? { opacity: 1, y: 0, scale: 1, transition: MOTION_TRANSITIONS.popoverEnter }
                : { opacity: 0, y: yOffset, scale: 0.96 }}
              exit={{ opacity: 0, y: opensUpward ? 4 : -4, scale: 0.97, transition: MOTION_TRANSITIONS.popoverExit }}
              className={`fixed z-[55] ${originClass} ${position?.maxHeight != null ? "overflow-y-auto" : ""} ${menuClassName} rounded-2xl border border-line bg-surface p-1 shadow-xl`}
              style={{
                left: position?.left,
                ...position?.vertical,
                ...(position?.maxHeight != null ? { maxHeight: position.maxHeight } : {}),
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
