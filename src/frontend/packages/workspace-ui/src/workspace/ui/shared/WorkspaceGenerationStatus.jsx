import { useEffect, useRef, useState } from "react";
import { AlertTriangle, LoaderCircle } from "lucide-react";

export function WorkspaceGenerationStatus({ snapshot, label }) {
  const localStartedAt = useRef(Date.now() / 1000);
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const startedAt = snapshot?.startedAt;
  const snapshotElapsed = snapshot?.elapsedSeconds ?? 0;

  useEffect(() => {
    const updateElapsed = () => {
      const start = Number.isFinite(startedAt) && startedAt > 0 ? startedAt : localStartedAt.current;
      setElapsedSeconds(Math.max(snapshotElapsed, Date.now() / 1000 - start, 0));
    };
    updateElapsed();
    const timer = window.setInterval(updateElapsed, 1000);
    return () => window.clearInterval(timer);
  }, [startedAt, snapshotElapsed]);

  const latestNotice = Array.isArray(snapshot?.notices) && snapshot.notices.length > 0
    ? snapshot.notices[snapshot.notices.length - 1]
    : null;

  return (
    <div className="motion-fade-up mt-6 w-full max-w-2xl">
      <div className="workspace-elevated-panel flex flex-col gap-2.5 rounded-3xl border p-5">
        <div className="flex items-center gap-3">
          <LoaderCircle size={18} strokeWidth={2.2} className="shrink-0 animate-spin text-accent" />
          <p className="text-sm text-subtle">
            {snapshot?.detail || label}
            <span className="mx-2 text-faint">·</span>
            <span className="font-medium text-body">已用 {Math.round(elapsedSeconds)} 秒</span>
          </p>
        </div>
        {latestNotice ? (
          <div
            role="status"
            aria-live="polite"
            data-testid="generation-degraded-notice"
            className="flex items-start gap-2 rounded-xl border border-warning-border bg-warning-subtle px-3 py-2 text-xs leading-relaxed text-warning"
          >
            <AlertTriangle size={14} className="mt-0.5 shrink-0" aria-hidden="true" />
            <span>{latestNotice}</span>
          </div>
        ) : null}
      </div>
    </div>
  );
}
