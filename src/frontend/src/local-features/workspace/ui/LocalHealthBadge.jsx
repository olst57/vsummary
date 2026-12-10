import { AlertTriangle, CheckCircle2, LoaderCircle } from "lucide-react";
import { evaluateLocalSetupHealth } from "../model/localSetupHealth";

/**
 * Compact toolbar pill surfacing local environment readiness (LLM, ASR, RAG, and speed advisories).
 * All four states share the same `h-7` capsule rhythm so the toolbar never jumps
 * when a model download flips the badge from "待配置" to "模型下载中".
 */
const BADGE_STANDARD_CLASS = "inline-flex h-[22px] shrink-0 items-center gap-1 whitespace-nowrap rounded-full px-2 text-[10px] font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 sm:h-7 sm:gap-1.5 sm:px-2.5 sm:text-[11px]";
const BADGE_COMPACT_CLASS = "inline-flex h-[20px] shrink-0 items-center gap-1 whitespace-nowrap rounded-full px-2 text-[10px] font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2";

export function LocalHealthBadge({ state, onOpenSetup, compact = false }) {
  const badgeBaseClass = compact ? BADGE_COMPACT_CLASS : BADGE_STANDARD_CLASS;
  const health = evaluateLocalSetupHealth({
    ui: state.ui,
    fasterWhisperModels: state.fasterWhisperModels,
    modelDownloadsById: state.modelDownloadsById,
    ragModels: state.ragModels,
    fasterWhisperModelsLoading: state.fasterWhisperModelsLoading,
    ragModelsLoading: state.ragModelsLoading,
  });

  if (health.overallStatus === "checking") {
    return null;
  }

  if (health.missingRequiredCount > 0) {
    const missingNames = health.missingRequired.map((item) => item.title).join("、");
    return (
      <button
        type="button"
        onClick={onOpenSetup}
        title={`尚有 ${health.missingRequiredCount} 项必配项未完成：${missingNames}`}
        aria-label={`待配置 ${health.missingRequiredCount} 项必配项，点击打开快速配置`}
        className={`${badgeBaseClass} border border-warning-border bg-warning-subtle text-warning hover:bg-warning-subtle/80 focus-visible:ring-warning/40`}
      >
        <AlertTriangle size={12} aria-hidden="true" />
        <span>待配置 ({health.missingRequiredCount})</span>
      </button>
    );
  }

  if (health.downloadingCount > 0) {
    return (
      <button
        type="button"
        onClick={onOpenSetup}
        title="正在下载必需模型，点击查看进度"
        aria-label="必需模型正在下载中，点击打开快速配置查看进度"
        className={`${badgeBaseClass} border border-accent/30 bg-accent/10 text-accent hover:bg-accent/15 focus-visible:ring-accent/40`}
      >
        <LoaderCircle size={12} className="animate-spin motion-reduce:animate-none" aria-hidden="true" />
        <span>模型下载中</span>
      </button>
    );
  }

  if (health.warningCount > 0) {
    return (
      <button
        type="button"
        onClick={onOpenSetup}
        title={health.advisories.find((a) => a.status === "warning")?.summary || "查看环境健康提示"}
        aria-label="存在性能建议，点击打开快速配置查看详情"
        className={`${badgeBaseClass} border border-warning-border/70 bg-warning-subtle/60 text-warning hover:bg-warning-subtle focus-visible:ring-warning/40`}
      >
        <AlertTriangle size={12} aria-hidden="true" />
        <span>性能提示</span>
      </button>
    );
  }

  return (
    <button
      type="button"
      onClick={onOpenSetup}
      title="所有必配项已就绪，点击查看环境健康状态"
      aria-label="环境已就绪，点击查看环境健康状态"
      className={`${badgeBaseClass} border border-line/80 bg-muted text-subtle hover:border-accent/40 hover:text-strong focus-visible:ring-accent/30`}
    >
      <CheckCircle2 size={12} className="text-success" aria-hidden="true" />
      <span>环境就绪</span>
    </button>
  );
}
