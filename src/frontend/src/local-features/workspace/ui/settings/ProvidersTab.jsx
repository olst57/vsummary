import { KeyRound, Layers, Mic } from "lucide-react";
import { describeProviderSection, PROVIDER_SECTION_OPTIONS } from "./settingsConfig";
import { StatusPill } from "./settingsUi";
import { LlmSection } from "./LlmSection";
import { AsrSection } from "./AsrSection";
import { EmbeddingSection, RerankSection } from "./RagSections";
import { RagAdvancedSection } from "./ChatTab";

const SECTION_ICONS = {
  llm: KeyRound,
  asr: Mic,
  rag: Layers,
};

export function ProvidersTab({
  section = "llm",
  onSelectSection,
  setupHealth,
  llmProps,
  asrProps,
  ragProps,
  ragAdvancedProps,
}) {
  const sectionIndex = Math.max(
    0,
    PROVIDER_SECTION_OPTIONS.findIndex((option) => option.id === section),
  );

  const handleTabListKeyDown = (event) => {
    let nextIndex = null;
    if (event.key === "ArrowRight" || event.key === "ArrowDown") {
      nextIndex = (sectionIndex + 1) % PROVIDER_SECTION_OPTIONS.length;
    } else if (event.key === "ArrowLeft" || event.key === "ArrowUp") {
      nextIndex =
        (sectionIndex - 1 + PROVIDER_SECTION_OPTIONS.length) %
        PROVIDER_SECTION_OPTIONS.length;
    } else if (event.key === "Home") {
      nextIndex = 0;
    } else if (event.key === "End") {
      nextIndex = PROVIDER_SECTION_OPTIONS.length - 1;
    }
    if (nextIndex == null) return;
    event.preventDefault();
    event.stopPropagation();
    const nextSection = PROVIDER_SECTION_OPTIONS[nextIndex];
    onSelectSection(nextSection.id);
    event.currentTarget
      .querySelector(`[data-provider-section="${nextSection.id}"]`)
      ?.focus?.();
  };

  return (
    <>
      <div
        role="tablist"
        aria-label="模型与服务子分区"
        aria-orientation="horizontal"
        onKeyDown={handleTabListKeyDown}
        className="grid w-full grid-cols-3 gap-1 rounded-xl bg-soft p-1"
      >
        {PROVIDER_SECTION_OPTIONS.map((option) => {
          const active = option.id === section;
          const status = describeProviderSection(setupHealth, option.id);
          const Icon = SECTION_ICONS[option.id] ?? KeyRound;
          return (
            <button
              key={option.id}
              id={`providers-tab-${option.id}`}
              data-provider-section={option.id}
              type="button"
              role="tab"
              aria-selected={active}
              aria-controls={`providers-panel-${option.id}`}
              tabIndex={active ? 0 : -1}
              title={`${option.label} · ${status.label}`}
              onClick={() => onSelectSection(option.id)}
              className={`flex min-w-0 flex-col items-center gap-1 rounded-lg px-2 py-2 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40 ${
                active ? "bg-surface text-strong shadow-sm" : "text-subtle hover:text-body"
              }`}
            >
              <span className="flex min-w-0 items-center gap-1.5">
                <Icon size={14} aria-hidden="true" />
                <span className="truncate text-xs font-semibold md:text-sm">
                  {option.label}
                </span>
              </span>
              <StatusPill tone={status.tone}>{status.label}</StatusPill>
            </button>
          );
        })}
      </div>

      <div
        role="tabpanel"
        id={`providers-panel-${section}`}
        aria-labelledby={`providers-tab-${section}`}
        tabIndex={0}
        className="flex flex-col gap-6 focus:outline-none focus-visible:ring-2 focus-visible:ring-accent/30"
      >
        {section === "llm" ? <LlmSection {...llmProps} /> : null}
        {section === "asr" ? <AsrSection {...asrProps} /> : null}
        {section === "rag" ? (
          <>
            <EmbeddingSection {...ragProps} />
            <RerankSection {...ragProps} />
            <RagAdvancedSection {...ragAdvancedProps} showHardware showEvidence={false} />
          </>
        ) : null}
      </div>
    </>
  );
}
