import { AlertTriangle, ArrowRight, CheckCircle2, Info, LoaderCircle, X } from "lucide-react";

export function PageHeading({ title, subtitle, aside = null }) {
  return (
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div className="min-w-0 flex-1">
        <h3 className="text-2xl font-bold text-strong">{title}</h3>
        {subtitle ? <p className="mt-1.5 text-[13px] text-subtle">{subtitle}</p> : null}
      </div>
      {aside}
    </div>
  );
}

export function SectionLabel({ children, hint = null, className = "" }) {
  return (
    <div className={`flex flex-wrap items-center justify-between gap-2 ${className}`}>
      <h4 className="text-xs font-bold uppercase tracking-wider text-subtle">{children}</h4>
      {hint ? <span className="text-[11px] text-subtle">{hint}</span> : null}
    </div>
  );
}

export function UnsavedBadge({ show = true }) {
  if (!show) return null;
  return (
    <span className="inline-flex items-center gap-1 rounded-full border border-warning-border/70 bg-warning-subtle px-2 py-0.5 text-[10px] font-bold leading-none text-warning">
      <span className="h-1.5 w-1.5 rounded-full bg-warning" aria-hidden="true" />
      未保存更改
    </span>
  );
}

const RESULT_TONES = {
  testing: "border-line bg-muted text-subtle",
  saving: "border-line bg-muted text-subtle",
  success: "border-success-border bg-success-subtle text-success",
  failed: "border-danger-border bg-danger-subtle text-danger",
  warning: "border-warning-border bg-warning-subtle text-warning",
  idle: "border-line bg-muted text-subtle",
};

/**
 * 统一的连接测试 / 保存结果条：全控制中心共用，带「关闭测试结果」X 与焦点归还。
 */
export function TestResultBar({ result, onClose, className = "" }) {
  if (!result?.message) {
    return <div role="status" aria-live="polite" className="sr-only" />;
  }
  const tone = RESULT_TONES[result.status] ?? RESULT_TONES.idle;
  const isBusy = result.status === "testing" || result.status === "saving";

  const handleClose = (event) => {
    const bar = event.currentTarget.closest("[data-test-result]");
    let fallback = null;
    if (bar) {
      const focusables = Array.from(
        document.querySelectorAll(
          'button:not([disabled]),[href],input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])',
        ),
      ).filter((el) => el.offsetParent !== null && !bar.contains(el));
      for (const el of focusables) {
        if (bar.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_PRECEDING) fallback = el;
        else break;
      }
    }
    onClose?.();
    if (fallback) {
      window.requestAnimationFrame(() => {
        if (fallback.isConnected) fallback.focus();
      });
    }
  };

  return (
    <div
      data-test-result="true"
      role="status"
      aria-live="polite"
      className={`flex items-start gap-2 rounded-xl border px-3 py-2 text-xs font-semibold ${tone} ${className}`}
    >
      {isBusy ? (
        <LoaderCircle size={14} className="mt-0.5 shrink-0 animate-spin motion-reduce:animate-none" aria-hidden="true" />
      ) : result.status === "success" ? (
        <CheckCircle2 size={14} className="mt-0.5 shrink-0" aria-hidden="true" />
      ) : result.status === "failed" || result.status === "warning" ? (
        <AlertTriangle size={14} className="mt-0.5 shrink-0" aria-hidden="true" />
      ) : null}
      <span className="min-w-0 flex-1">{result.message}</span>
      {onClose ? (
        <button
          type="button"
          onClick={handleClose}
          className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full opacity-70 transition-colors hover:bg-surface/70 hover:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40"
          title="关闭测试结果"
          aria-label="关闭测试结果"
        >
          <X size={12} aria-hidden="true" />
        </button>
      ) : null}
    </div>
  );
}

const PILL_TONES = {
  success: "bg-success-subtle text-success",
  warning: "bg-warning-subtle text-warning",
  accent: "bg-accent/15 text-accent",
  danger: "bg-danger-subtle text-danger",
  subtle: "bg-soft text-subtle",
};

export function StatusPill({ tone = "subtle", children, className = "" }) {
  return (
    <span className={`inline-flex shrink-0 items-center whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-semibold ${PILL_TONES[tone] ?? PILL_TONES.subtle} ${className}`}>
      {children}
    </span>
  );
}

const CALLOUT_TONES = {
  warning: "border-warning-border/80 bg-warning-subtle/50 text-body",
  danger: "border-danger-border bg-danger-subtle/60 text-body",
  info: "border-accent/30 bg-accent/5 text-body",
  success: "border-success-border bg-success-subtle/60 text-body",
  neutral: "border-line bg-muted/60 text-body",
};

export function Callout({ tone = "neutral", icon = null, children, className = "" }) {
  const Icon = icon ?? (tone === "warning" ? AlertTriangle : tone === "info" ? Info : null);
  return (
    <div className={`flex items-start gap-2.5 rounded-2xl border p-4 text-xs leading-relaxed ${CALLOUT_TONES[tone] ?? CALLOUT_TONES.neutral} ${className}`}>
      {Icon ? (
        <Icon
          size={16}
          className={`mt-0.5 shrink-0 ${
            tone === "warning" ? "text-warning" : tone === "info" ? "text-accent" : "text-subtle"
          }`}
          aria-hidden="true"
        />
      ) : null}
      <div className="min-w-0 flex-1">{children}</div>
    </div>
  );
}

export function JumpLink({ onClick, children, className = "" }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`inline-flex items-center gap-1 text-xs font-semibold text-accent transition-colors hover:text-accent/80 ${className}`}
    >
      <span>{children}</span>
      <ArrowRight size={12} aria-hidden="true" />
    </button>
  );
}
