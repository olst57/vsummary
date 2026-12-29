import {
  WorkspaceAdvancedSettings,
  WorkspaceSegmentedControl,
  WorkspaceSettingRow,
  WorkspaceTextInput,
  WorkspaceToggleSwitch,
} from "@alpha03123/vsummary-workspace-ui";
import { ANSWER_DETAIL_OPTIONS, REASONING_EFFORT_OPTIONS } from "./settingsConfig";
import { JumpLink, SectionLabel, StatusPill } from "./settingsUi";

export function RagAdvancedSection({
  ui,
  ragModels = [],
  runtimeCapabilities = null,
  fastembedAvailable,
  gpuEmbeddingAvailable,
  unavailableReason,
  onChangeSetting,
  onNavigate,
  showHardware = false,
  showEvidence = true,
}) {
  const reranker = ragModels.find((model) => model.key === "reranker") ?? null;
  const embeddingModel = ragModels.find((model) => model.key === "embedding") ?? null;
  const rerankActive =
    ui.ragRerankEnabled &&
    (ui.ragRerankProvider !== "fastembed" ||
      (Boolean(reranker?.downloaded) && fastembedAvailable));
  const embeddingCloud = ui.ragEmbeddingProvider === "openai_compatible";
  const embeddingReady = embeddingCloud
    ? Boolean(
        ui.ragEmbeddingEndpoint?.trim() &&
          ui.ragEmbeddingModel?.trim() &&
          (ui.hasRagEmbeddingApiKey || ui.ragEmbeddingApiKeyMasked),
      )
    : Boolean(embeddingModel?.downloaded && fastembedAvailable);
  const embeddingSummary = embeddingCloud
    ? `云端 ${ui.ragEmbeddingModel || "未配置"}`
    : `本地 ${embeddingModel?.downloaded ? "模型已就绪" : "模型未下载"}`;
  const rerankSummary = rerankActive
    ? ui.ragRerankProvider === "fastembed"
      ? "本地重排已启用"
      : "云端重排已启用"
    : ui.ragRerankEnabled
      ? "重排待配置"
      : "重排未启用";
  const hits = Number(ui.ragMaxHits) || 1;
  const usesLocalFastembed =
    ui.ragEmbeddingProvider === "fastembed" ||
    (ui.ragRerankEnabled && ui.ragRerankProvider === "fastembed");
  const showHardwareRow = showHardware && usesLocalFastembed;
  const effectiveCapabilities = runtimeCapabilities ?? ui.runtimeCapabilities ?? null;
  const hasNvidiaGpuWithoutOrtGpu =
    !gpuEmbeddingAvailable &&
    (effectiveCapabilities?.accelerator === "nvidia" ||
      effectiveCapabilities?.nvidiaCudaAvailable === true);

  if (!showHardwareRow && !showEvidence) return null;

  return (
    <WorkspaceAdvancedSettings>
      {showHardwareRow ? (
        <WorkspaceSettingRow
          title="检索与重排硬件引擎"
          description={`同时控制本地 FastEmbed 向量检索与 BGE 重排的硬件计算引擎（CPU / GPU / 自动）。${
            gpuEmbeddingAvailable
              ? "当前已启用 NVIDIA CUDA GPU 加速。"
              : `（${unavailableReason || "当前环境未检测到可用 GPU 运行时，GPU 选项不可用。"}）`
          }`}
        >
          <div className="flex flex-col items-start gap-2 sm:items-end">
            <WorkspaceSegmentedControl
              value={ui.ragEmbeddingDevice}
              ariaLabel="检索与重排硬件引擎"
              options={[
                { id: "cpu", label: "CPU" },
                {
                  id: "gpu",
                  label: "GPU",
                  disabled: !gpuEmbeddingAvailable,
                  disabledReason: unavailableReason,
                },
                { id: "auto", label: "自动" },
              ]}
              onChange={(nextValue) => onChangeSetting("ragEmbeddingDevice", nextValue)}
            />
            {hasNvidiaGpuWithoutOrtGpu && typeof onNavigate === "function" ? (
              <JumpLink onClick={() => onNavigate("runtime")}>
                前往安装 GPU 检索扩展
              </JumpLink>
            ) : null}
          </div>
        </WorkspaceSettingRow>
      ) : null}

      {showEvidence ? (
        <WorkspaceSettingRow
          title="RAG 证据数量"
          description={
            rerankActive
              ? `参考资料的引用数量。将从初步检索到的 ${hits * 4} 条候选段落中，精选最相关的 ${hits} 条作为回答依据。`
              : `参考资料的引用数量。当前直接从检索结果中选取 ${hits} 条作为回答依据。`
          }
        >
          <div className="flex w-full flex-col gap-2 sm:w-[340px]">
            <WorkspaceTextInput
              value={String(ui.ragMaxHits)}
              aria-label="RAG 证据数量"
              onChange={(nextValue) =>
                onChangeSetting("ragMaxHits", Number.parseInt(nextValue, 10) || 1)
              }
              placeholder="5"
              className="w-full"
              type="number"
            />
            <div className="flex flex-wrap items-center gap-2 text-[11px]">
              <StatusPill tone={embeddingReady ? "success" : "warning"}>
                向量：{embeddingReady ? "就绪" : "待配置"}
              </StatusPill>
              <StatusPill tone={rerankActive ? "success" : "subtle"}>
                重排：{rerankActive ? "已启用" : ui.ragRerankEnabled ? "待配置" : "未启用"}
              </StatusPill>
              {typeof onNavigate === "function" ? (
                <JumpLink onClick={() => onNavigate("providers", "rag")}>
                  前往向量与重排
                </JumpLink>
              ) : null}
            </div>
            <p className="text-[11px] text-subtle">
              {embeddingSummary} · {rerankSummary}
            </p>
          </div>
        </WorkspaceSettingRow>
      ) : null}
    </WorkspaceAdvancedSettings>
  );
}

export function ChatTab({
  ui,
  ragModels,
  fastembedAvailable,
  gpuEmbeddingAvailable,
  unavailableReason,
  onChangeSetting,
  onNavigate,
}) {
  return (
    <>
      <SectionLabel>对话行为</SectionLabel>
      <WorkspaceSettingRow title="回复长度" description="控制回答详略。">
        <WorkspaceSegmentedControl
          value={ui.answerDetailLevel}
          ariaLabel="回复长度"
          options={ANSWER_DETAIL_OPTIONS}
          onChange={(nextValue) => onChangeSetting("answerDetailLevel", nextValue)}
        />
      </WorkspaceSettingRow>

      <SectionLabel className="pt-2">推理与联网</SectionLabel>
      <WorkspaceSettingRow
        title="对话思考强度"
        description="仅控制 AI 助手对话的思考深度（不影响视频总结与内容生成；日常建议「无」或「低」）。"
      >
        <WorkspaceSegmentedControl
          value={ui.reasoningEffort}
          ariaLabel="对话思考强度"
          options={REASONING_EFFORT_OPTIONS}
          onChange={(nextValue) => onChangeSetting("reasoningEffort", nextValue)}
        />
      </WorkspaceSettingRow>

      <WorkspaceSettingRow
        title="联网搜索"
        description="开启后，AI 助手仅在本地内容缺失或你明确要求联网时才会使用联网搜索。需要当前模型或供应商支持联网搜索。"
      >
        <WorkspaceToggleSwitch
          checked={ui.webSearchEnabled}
          onChange={(value) => onChangeSetting("webSearchEnabled", value)}
          ariaLabel="联网搜索"
        />
      </WorkspaceSettingRow>

      <SectionLabel className="pt-2">上下文与偏好</SectionLabel>
      <WorkspaceSettingRow title="上下文大小" description="控制模型单次可用的上下文预算。">
        <WorkspaceTextInput
          value={String(ui.windowTokens)}
          aria-label="上下文大小（tokens）"
          onChange={(nextValue) =>
            onChangeSetting("windowTokens", Number.parseInt(nextValue, 10) || 1)
          }
          placeholder="1000000"
          className="w-full sm:w-[180px]"
          type="number"
        />
      </WorkspaceSettingRow>

      <WorkspaceSettingRow
        title="对话偏好"
        description="只影响 AI 对话的回答方式。"
        contentClassName="2xl:flex-1"
      >
        <textarea
          value={ui.talkCustomPrompt}
          aria-label="对话偏好"
          onChange={(event) => onChangeSetting("talkCustomPrompt", event.target.value)}
          placeholder="如：回答时先给结论，再用表格对比关键概念。"
          rows={5}
          className="block w-full min-w-0 resize-y rounded-xl border border-line bg-surface px-4 py-2.5 text-sm leading-6 text-strong outline-none focus:border-accent"
        />
      </WorkspaceSettingRow>

      <RagAdvancedSection
        ui={ui}
        ragModels={ragModels}
        fastembedAvailable={fastembedAvailable}
        gpuEmbeddingAvailable={gpuEmbeddingAvailable}
        unavailableReason={unavailableReason}
        onChangeSetting={onChangeSetting}
        onNavigate={onNavigate}
        showHardware={false}
        showEvidence
      />
    </>
  );
}
