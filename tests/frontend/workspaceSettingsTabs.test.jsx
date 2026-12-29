import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import { WorkspaceSettingsPanel } from "../../src/frontend/src/local-features/workspace/ui/WorkspaceSettingsPanel";
import { normalizeUiSettings } from "../../src/frontend/src/local-features/workspace/model/localUiNormalizer";
import {
  resolveSettingsTabTarget,
  targetForHealthItem,
} from "../../src/frontend/src/local-features/workspace/ui/settings/settingsConfig";

const baseUi = normalizeUiSettings({
  llmProvider: "openai",
  openaiBaseUrl: "https://api.example.com/v1",
  openaiModel: "gpt-4o-mini",
  hasOpenaiApiKey: true,
  openaiApiKeyMasked: "gpt-****abcd",
  asrProvider: "faster_whisper",
  asrModelQuality: "medium",
  reasoningEffort: "none",
});

const readyModels = {
  fasterWhisperModels: [{ id: "medium", label: "Medium", downloaded: true }],
  ragModels: [{ key: "embedding", label: "bge", downloaded: true }],
};

const originalScrollTo = Element.prototype.scrollTo;
beforeAll(() => {
  Element.prototype.scrollTo = function scrollTo() {};
});
afterAll(() => {
  Element.prototype.scrollTo = originalScrollTo;
});

function renderPanel({ initialTab, uiOverrides = {}, props = {} } = {}) {
  function Harness() {
    const [ui, setUi] = useState(() => normalizeUiSettings({ ...baseUi, ...uiOverrides }));
    return (
      <WorkspaceSettingsPanel
        ui={ui}
        initialTab={initialTab}
        onChangeSetting={(key, value) => setUi((prev) => normalizeUiSettings({ ...prev, [key]: value }))}
        onClose={vi.fn()}
        onLoadLatestLegacyMigrationRun={() => Promise.resolve(null)}
        {...readyModels}
        {...props}
      />
    );
  }
  render(<Harness />);
}

describe("Control Center Plan A tablist accessibility & legacy aliases", () => {
  it("exposes APG vertical tab/tabpanel semantics with 7 Plan A tabs and a single roving tab stop", () => {
    renderPanel({ initialTab: "general" });

    const tablist = screen.getByRole("tablist", { name: "控制中心分区" });
    expect(tablist).toHaveAttribute("aria-orientation", "vertical");

    const general = screen.getByRole("tab", { name: "常规" });
    expect(general).toHaveAttribute("id", "settings-tab-general");
    expect(general).toHaveAttribute("aria-controls", "settings-tabpanel-general");
    expect(general).toHaveAttribute("tabindex", "0");

    const setup = screen.getByRole("tab", { name: /快速配置/ });
    expect(setup).toHaveAttribute("id", "settings-tab-setup");
    expect(setup).toHaveAttribute("aria-controls", "settings-tabpanel-setup");
    expect(setup).toHaveAttribute("tabindex", "-1");

    const panel = screen.getByRole("tabpanel");
    expect(panel).toHaveAttribute("id", "settings-tabpanel-general");
    expect(panel).toHaveAttribute("aria-labelledby", "settings-tab-general");

    // WorkspaceSegmentedControl exposes aria-pressed
    expect(screen.getByRole("button", { name: "浅色" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: "深色" })).toHaveAttribute("aria-pressed", "false");
  });

  it("moves and activates Plan A tabs with ArrowDown/ArrowUp/Home/End", () => {
    renderPanel({ initialTab: "general" });
    const general = screen.getByRole("tab", { name: "常规" });
    general.focus();

    fireEvent.keyDown(general, { key: "ArrowDown" });
    const summary = screen.getByRole("tab", { name: "总结与生成" });
    expect(summary).toHaveAttribute("aria-selected", "true");
    expect(summary).toHaveAttribute("tabindex", "0");
    expect(summary).toHaveFocus();
    expect(screen.getByRole("tabpanel")).toHaveAttribute("id", "settings-tabpanel-summary");
    expect(screen.getByRole("tabpanel")).toHaveAttribute("aria-labelledby", "settings-tab-summary");

    fireEvent.keyDown(summary, { key: "End" });
    const system = screen.getByRole("tab", { name: "数据与更新" });
    expect(system).toHaveAttribute("aria-selected", "true");
    expect(system).toHaveFocus();

    fireEvent.keyDown(system, { key: "Home" });
    const setup = screen.getByRole("tab", { name: /快速配置/ });
    expect(setup).toHaveAttribute("aria-selected", "true");
    expect(setup).toHaveFocus();

    fireEvent.keyDown(setup, { key: "ArrowUp" });
    expect(screen.getByRole("tab", { name: "数据与更新" })).toHaveFocus();
  });

  it("supports horizontal keyboard navigation in ProvidersTab sub-tablist", () => {
    renderPanel({ initialTab: "providers#llm" });

    const subTablist = screen.getByRole("tablist", { name: "模型与服务子分区" });
    expect(subTablist).toHaveAttribute("aria-orientation", "horizontal");

    const llmTab = screen.getByRole("tab", { name: /大模型/ });
    llmTab.focus();
    expect(llmTab).toHaveAttribute("aria-selected", "true");

    fireEvent.keyDown(llmTab, { key: "ArrowRight" });
    const asrTab = screen.getByRole("tab", { name: /语音转写/ });
    expect(asrTab).toHaveAttribute("aria-selected", "true");
    expect(asrTab).toHaveFocus();

    fireEvent.keyDown(asrTab, { key: "End" });
    const ragTab = screen.getByRole("tab", { name: /向量与重排/ });
    expect(ragTab).toHaveAttribute("aria-selected", "true");
    expect(ragTab).toHaveFocus();
  });

  it("ignores unrelated keys so typing is not hijacked", () => {
    renderPanel({ initialTab: "general" });
    const general = screen.getByRole("tab", { name: "常规" });
    general.focus();

    fireEvent.keyDown(general, { key: "Enter" });
    expect(general).toHaveAttribute("aria-selected", "true");
    expect(general).toHaveFocus();
  });

  it("resolves every legacy deep-link alias to its Plan A destination", () => {
    expect(resolveSettingsTabTarget("ai")).toEqual({ tab: "summary" });
    expect(resolveSettingsTabTarget("keys")).toEqual({ tab: "providers", section: "llm" });
    expect(resolveSettingsTabTarget("asr")).toEqual({ tab: "providers", section: "asr" });
    expect(resolveSettingsTabTarget("rag")).toEqual({ tab: "providers", section: "rag" });
    expect(resolveSettingsTabTarget("network")).toEqual({ tab: "runtime" });
    expect(resolveSettingsTabTarget("update")).toEqual({ tab: "system" });
    expect(resolveSettingsTabTarget("misc")).toEqual({ tab: "general" });
    expect(resolveSettingsTabTarget("providers#asr")).toEqual({ tab: "providers", section: "asr" });
  });
});

describe("Control Center ASR save wiring & model options", () => {
  const aliyunUi = {
    asrProvider: "aliyun_bailian",
    asrBaseUrl: "https://dashscope.aliyuncs.com",
    asrCloudModel: "paraformer-v2",
    hasAsrApiKey: false,
    asrApiKeyMasked: "",
  };

  it("treats base-URL blur/Enter as an implicit save", () => {
    const onSaveAsrSettings = vi.fn();
    renderPanel({
      initialTab: "providers#asr",
      uiOverrides: aliyunUi,
      props: { onSaveAsrSettings },
    });

    const baseUrl = screen.getByPlaceholderText("https://dashscope.aliyuncs.com");
    fireEvent.blur(baseUrl);
    expect(onSaveAsrSettings).toHaveBeenLastCalledWith({ includeAsrApiKey: false });

    fireEvent.keyDown(baseUrl, { key: "Enter" });
    expect(onSaveAsrSettings).toHaveBeenLastCalledWith({ includeAsrApiKey: false });
    expect(onSaveAsrSettings).toHaveBeenCalledTimes(2);
  });

  it("treats the ASR key Enter and 保存 button as explicit saves and offers paraformer-8k-v2", () => {
    const onSaveAsrSettings = vi.fn();
    renderPanel({
      initialTab: "providers#asr",
      uiOverrides: aliyunUi,
      props: { onSaveAsrSettings },
    });

    const modelSelect = screen.getByLabelText("阿里云百炼 ASR 模型");
    expect(screen.getByRole("option", { name: /paraformer-v2/ })).toBeInTheDocument();
    expect(screen.getByRole("option", { name: /paraformer-8k-v2/ })).toBeInTheDocument();
    fireEvent.change(modelSelect, { target: { value: "paraformer-8k-v2" } });
    expect(modelSelect).toHaveValue("paraformer-8k-v2");

    const keyInput = screen.getByPlaceholderText("填写 DASHSCOPE_API_KEY");
    fireEvent.keyDown(keyInput, { key: "Enter" });
    expect(onSaveAsrSettings).toHaveBeenLastCalledWith({ includeAsrApiKey: true });

    fireEvent.click(screen.getByRole("button", { name: "保存" }));
    expect(onSaveAsrSettings).toHaveBeenLastCalledWith({ includeAsrApiKey: true });
    expect(onSaveAsrSettings).toHaveBeenCalledTimes(2);
  });
});

describe("Control Center cloud RAG, option coverage, and runtime status UI", () => {
  it("fills cloud embedding presets, supports detectedDimensions backfill, and wires test/save actions", async () => {
    const onTestRagEmbeddingConnection = vi.fn().mockResolvedValue({
      ok: true,
      message: "云端 Embedding 连接成功（输出维度：1024）",
      detectedDimensions: 1024,
    });
    const onSaveRagSettings = vi.fn().mockResolvedValue({ ok: true });
    renderPanel({
      initialTab: "providers#rag",
      uiOverrides: {
        ragEmbeddingProvider: "openai_compatible",
        ragEmbeddingEndpoint: "",
        ragEmbeddingModel: "",
        ragEmbeddingDimensions: null,
      },
      props: {
        onTestRagEmbeddingConnection,
        onSaveRagSettings,
      },
    });

    fireEvent.click(screen.getByRole("button", { name: "硅基流动 (bge-m3)" }));
    expect(screen.getByDisplayValue("https://api.siliconflow.cn/v1/embeddings")).toBeInTheDocument();
    expect(screen.getByDisplayValue("BAAI/bge-m3")).toBeInTheDocument();
    expect(screen.getByPlaceholderText("留空使用模型默认维度")).toHaveValue(null);

    fireEvent.click(screen.getByRole("button", { name: "测试 Embedding 连接" }));
    await waitFor(() => {
      expect(screen.getByText("云端 Embedding 连接成功（输出维度：1024）")).toBeInTheDocument();
    });
    expect(onTestRagEmbeddingConnection).toHaveBeenCalledTimes(1);

    // One-click dimension backfill
    const backfillBtn = screen.getByRole("button", { name: "一键回填维度（1024）" });
    fireEvent.click(backfillBtn);
    expect(screen.getByPlaceholderText("留空使用模型默认维度")).toHaveValue(1024);

    fireEvent.click(screen.getByRole("button", { name: "保存向量配置" }));
    await waitFor(() => {
      expect(screen.getByText(/云端向量配置已保存/)).toBeInTheDocument();
    });
    expect(onSaveRagSettings).toHaveBeenCalledWith({
      includeRagEmbeddingApiKey: true,
      includeRagRerankApiKey: false,
    });

    // Rerank toggle row uses stacked layout (never 2xl:flex-row overlap)
    const rerankTitle = screen.getByText("开启 RAG 重排序模型");
    const rerankRow = rerankTitle.closest(".rounded-2xl");
    expect(rerankRow.className).toContain("flex-col");
    expect(rerankRow.className).not.toContain("2xl:flex-row");
  });

  it("exposes study_plan and independent generationReasoningEffort in SummaryTab, chat reasoningEffort and webSearch in ChatTab, and keyless local providers in LlmSection", () => {
    renderPanel({ initialTab: "summary" });
    const studyPlanBtn = screen.getByRole("button", { name: "学习计划" });
    expect(studyPlanBtn).toBeInTheDocument();
    fireEvent.click(studyPlanBtn);
    expect(studyPlanBtn).toHaveAttribute("aria-pressed", "true");

    const genEffortGroup = screen.getByRole("group", { name: "内容生成思考强度" });
    expect(genEffortGroup.className).toContain("flex");
    expect(genEffortGroup.className).not.toContain("grid-cols-4");
    expect(within(genEffortGroup).getAllByRole("button")).toHaveLength(4);
    expect(within(genEffortGroup).queryByRole("button", { name: "跟随全局" })).toBeNull();
    expect(within(genEffortGroup).getByRole("button", { name: "无" })).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(within(genEffortGroup).getByRole("button", { name: "低" }));
    expect(within(genEffortGroup).getByRole("button", { name: "低" })).toHaveAttribute("aria-pressed", "true");

    fireEvent.click(screen.getByRole("tab", { name: "对话" }));
    const chatEffortGroup = screen.getByRole("group", { name: "对话思考强度" });
    expect(within(chatEffortGroup).getAllByRole("button")).toHaveLength(4);
    expect(within(chatEffortGroup).getByRole("button", { name: "无" })).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(within(chatEffortGroup).getByRole("button", { name: "中" }));
    expect(within(chatEffortGroup).getByRole("button", { name: "中" })).toHaveAttribute("aria-pressed", "true");
    const webSearchToggle = screen.getByRole("button", { name: "联网搜索" });
    expect(webSearchToggle).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(webSearchToggle);
    expect(webSearchToggle).toHaveAttribute("aria-pressed", "true");

    fireEvent.click(screen.getByRole("tab", { name: "模型与服务" }));
    expect(screen.queryByRole("group", { name: "思考强度" })).toBeNull();
    expect(screen.queryByRole("group", { name: "对话思考强度" })).toBeNull();
    expect(screen.queryByRole("button", { name: "联网搜索" })).toBeNull();
    const providerTrigger = screen.getByRole("button", { name: "模型协议" });
    fireEvent.click(providerTrigger);
    expect(screen.getByRole("option", { name: /hosted_vllm/ })).toBeInTheDocument();
    expect(screen.getByRole("option", { name: /xinference/ })).toBeInTheDocument();
    expect(screen.getByRole("option", { name: /oobabooga/ })).toBeInTheDocument();

    // WorkspaceProviderSelect built-in Escape closes the listbox
    fireEvent.keyDown(providerTrigger, { key: "Escape" });
    expect(screen.queryByRole("listbox", { name: "模型协议" })).not.toBeInTheDocument();
  });

  it("keeps SetupTab chat vs generation reasoning advisories isolated for one-click downgrade and tab navigation", () => {
    const onChangeSetting = vi.fn();
    renderPanel({
      initialTab: "setup",
      uiOverrides: {
        reasoningEffort: "high",
        generationReasoningEffort: "high",
      },
      props: { onChangeSetting },
    });

    const chatCard = screen.getByText("对话思考强度").closest(".rounded-2xl");
    const genCard = screen.getByText("内容生成思考强度").closest(".rounded-2xl");
    expect(chatCard).not.toBeNull();
    expect(genCard).not.toBeNull();

    // Downgrading chat reasoning does not touch generation reasoning.
    fireEvent.click(within(chatCard).getByRole("button", { name: "一键设为「低」" }));
    expect(onChangeSetting).toHaveBeenCalledWith("reasoningEffort", "low");
    expect(onChangeSetting).not.toHaveBeenCalledWith("generationReasoningEffort", expect.anything());

    onChangeSetting.mockClear();
    // Downgrading generation reasoning does not touch chat reasoning.
    fireEvent.click(within(genCard).getByRole("button", { name: "设为「无」" }));
    expect(onChangeSetting).toHaveBeenCalledWith("generationReasoningEffort", "none");
    expect(onChangeSetting).not.toHaveBeenCalledWith("reasoningEffort", expect.anything());

    // Jump links and health target mapper route each advisory to its dedicated tab.
    expect(targetForHealthItem({ id: "reasoning_effort" })).toEqual({ tab: "chat" });
    expect(targetForHealthItem({ id: "generation_reasoning_effort" })).toEqual({ tab: "summary" });

    fireEvent.click(within(chatCard).getByRole("button", { name: /前往对话设置/ }));
    expect(screen.getByRole("tab", { name: "对话" })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("group", { name: "对话思考强度" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "联网搜索" })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("tab", { name: /快速配置/ }));
    const genCardAgain = screen.getByText("内容生成思考强度").closest(".rounded-2xl");
    fireEvent.click(within(genCardAgain).getByRole("button", { name: /前往总结与生成/ }));
    expect(screen.getByRole("tab", { name: "总结与生成" })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("group", { name: "内容生成思考强度" })).toBeInTheDocument();
  });

  it("shows calm cloud-lite runtime overview with Phase 2 previews and collapsible read-only models", () => {
    renderPanel({
      initialTab: "runtime",
      uiOverrides: {
        runtimeCapabilities: {
          platform: "windows",
          accelerator: "nvidia",
          fasterWhisperAvailable: false,
          gpuEmbeddingAvailable: false,
          fastembedAvailable: false,
          onnxruntimeAvailable: false,
          unavailableReason: "cloud-lite",
        },
      },
      props: {
        ragModels: [{ key: "embedding", label: "bge-small-zh-v1.5", downloaded: false, status: "idle" }],
      },
    });

    expect(screen.getByText("本地推理运行环境总览")).toBeInTheDocument();
    expect(screen.getByText("Faster-Whisper CPU 推理（ctranslate2）")).toBeInTheDocument();
    const previewSummary = screen.getByText("离线模型资产（只读预览）");
    expect(previewSummary).toBeInTheDocument();
    expect(screen.getAllByText("当前包不可用").length).toBeGreaterThan(0);

    fireEvent.click(previewSummary);
    expect(screen.getByRole("button", { name: /改用云端转写/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /改用云端向量与重排/ })).toBeInTheDocument();
  });

  it("checks application update strictly once on mount even when parent re-renders with new callbacks", () => {
    const firstCheck = vi.fn().mockResolvedValue({
      installationKind: "source",
      currentVersion: "v.Source",
      updateAvailable: false,
      message: "源码运行",
    });
    const secondCheck = vi.fn().mockResolvedValue({
      installationKind: "source",
      currentVersion: "v.Source",
      updateAvailable: false,
      message: "源码运行",
    });

    const { rerender } = render(
      <WorkspaceSettingsPanel
        ui={baseUi}
        initialTab="general"
        fasterWhisperModels={readyModels.fasterWhisperModels}
        ragModels={readyModels.ragModels}
        onChangeSetting={vi.fn()}
        onCheckApplicationUpdate={firstCheck}
        onClose={vi.fn()}
      />,
    );

    expect(firstCheck).toHaveBeenCalledTimes(1);

    rerender(
      <WorkspaceSettingsPanel
        ui={{ ...baseUi, theme: "dark" }}
        initialTab="general"
        fasterWhisperModels={readyModels.fasterWhisperModels}
        ragModels={readyModels.ragModels}
        onChangeSetting={vi.fn()}
        onCheckApplicationUpdate={secondCheck}
        onClose={vi.fn()}
      />,
    );

    expect(firstCheck).toHaveBeenCalledTimes(1);
    expect(secondCheck).not.toHaveBeenCalled();
  });

  it("wires Phase 2 runtime addon install, SSE progress, restart banner, and two-step uninstall", async () => {
    let progressListener = null;
    const onLoadRuntimeAddons = vi
      .fn()
      .mockResolvedValueOnce({
        pythonAbi: "cp311-win_amd64",
        addonsDir: "D:\\VSummary\\addons\\cp311-win_amd64",
        manifestSource: "remote",
        manifestError: null,
        restartRequired: false,
        pendingDelete: [],
        addons: [
          {
            id: "rag-cpu",
            name: "本地知识检索运行时 (CPU)",
            description: "FastEmbed 向量化与 BGE 重排",
            version: "1.0.0",
            installedVersion: null,
            accelerator: "cpu",
            minDriver: null,
            sizeBytes: 85_000_000,
            provides: ["fastembed", "onnxruntime"],
            conflicts: [],
            installed: false,
            active: false,
            builtin: false,
            pendingDelete: false,
            restartRequired: false,
            downloadAvailable: true,
            hardwareSupported: true,
            hardwareReason: null,
            recommended: true,
            taskStatus: "idle",
            taskStage: null,
            progress: null,
            detail: null,
            error: null,
          },
          {
            id: "asr-gpu-cu12",
            name: "本地语音转写加速运行时 (NVIDIA CUDA 12)",
            description: "Faster-Whisper NVIDIA GPU 加速",
            version: "1.0.0",
            installedVersion: null,
            accelerator: "nvidia",
            minDriver: "525.60",
            sizeBytes: 460_000_000,
            provides: ["faster_whisper", "nvidia.cublas"],
            conflicts: ["asr-cpu"],
            installed: false,
            active: false,
            builtin: false,
            pendingDelete: false,
            restartRequired: false,
            downloadAvailable: true,
            hardwareSupported: false,
            hardwareReason: "未检测到可用 NVIDIA 显卡或 CUDA 驱动。",
            recommended: false,
            taskStatus: "idle",
            taskStage: null,
            progress: null,
            detail: null,
            error: null,
          },
        ],
      })
      .mockResolvedValue({
        pythonAbi: "cp311-win_amd64",
        addonsDir: "D:\\VSummary\\addons\\cp311-win_amd64",
        manifestSource: "remote",
        manifestError: null,
        restartRequired: true,
        pendingDelete: [],
        addons: [
          {
            id: "rag-cpu",
            name: "本地知识检索运行时 (CPU)",
            description: "FastEmbed 向量化与 BGE 重排",
            version: "1.0.0",
            installedVersion: "1.0.0",
            accelerator: "cpu",
            minDriver: null,
            sizeBytes: 85_000_000,
            provides: ["fastembed", "onnxruntime"],
            conflicts: [],
            installed: true,
            active: false,
            builtin: false,
            pendingDelete: false,
            restartRequired: true,
            downloadAvailable: true,
            hardwareSupported: true,
            hardwareReason: null,
            recommended: false,
            taskStatus: "completed",
            taskStage: "completed",
            progress: 100,
            detail: "安装完成",
            error: null,
          },
        ],
      });

    const onInstallRuntimeAddon = vi.fn().mockResolvedValue({ addon_id: "rag-cpu", status: "running" });
    const onCancelRuntimeAddonInstall = vi.fn().mockResolvedValue({ addon_id: "rag-cpu", status: "cancelling" });
    const onUninstallRuntimeAddon = vi.fn().mockResolvedValue({
      addon_id: "rag-cpu",
      uninstalled: true,
      pending_delete: false,
      restart_required: false,
      message: "已卸载并清理磁盘空间。",
    });
    const onSubscribeRuntimeAddonProgress = vi.fn((_addonId, listener) => {
      progressListener = listener;
      return vi.fn();
    });
    const onRestartRuntimeBackend = vi.fn().mockResolvedValue({ ok: true, supported: true });

    renderPanel({
      initialTab: "runtime",
      uiOverrides: {
        runtimeCapabilities: {
          platform: "windows",
          accelerator: "unknown",
          fasterWhisperAvailable: false,
          gpuEmbeddingAvailable: false,
          fastembedAvailable: false,
          onnxruntimeAvailable: false,
          unavailableReason: "cloud-lite",
        },
      },
      props: {
        onLoadRuntimeAddons,
        onInstallRuntimeAddon,
        onCancelRuntimeAddonInstall,
        onUninstallRuntimeAddon,
        onSubscribeRuntimeAddonProgress,
        onRestartRuntimeBackend,
      },
    });

    expect(await screen.findByText("cp311-win_amd64")).toBeInTheDocument();
    expect(screen.getByText("未检测到可用 NVIDIA 显卡或 CUDA 驱动。")).toBeInTheDocument();

    const installButtons = screen.getAllByRole("button", { name: "一键安装" });
    expect(installButtons[0]).toBeEnabled();
    expect(installButtons[1]).toBeDisabled();

    fireEvent.click(installButtons[0]);
    expect(onInstallRuntimeAddon).toHaveBeenCalledWith("rag-cpu");

    await waitFor(() => {
      expect(onSubscribeRuntimeAddonProgress).toHaveBeenCalledWith("rag-cpu", expect.any(Function));
    });

    act(() => {
      progressListener({ status: "running", stage: "download", progress: 45, detail: "正在下载… 38.0 / 85.0 MB" });
    });
    expect(screen.getByText("45%")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "取消下载" })).toBeInTheDocument();

    act(() => {
      progressListener({ status: "completed", stage: "completed", progress: 100, detail: "安装完成" });
    });

    expect(await screen.findByText(/运行环境已变更/)).toBeInTheDocument();
    expect(screen.getByText("待重启生效")).toBeInTheDocument();

    // Two-step uninstall
    fireEvent.click(screen.getByRole("button", { name: "卸载" }));
    fireEvent.click(screen.getByRole("button", { name: "确认卸载" }));
    await waitFor(() => {
      expect(onUninstallRuntimeAddon).toHaveBeenCalledWith("rag-cpu");
    });
  });

  it("shows hardware engine for local BGE reranker with cloud embedding and links NVIDIA users to runtime tab", () => {
    renderPanel({
      initialTab: "providers#rag",
      uiOverrides: {
        ragEmbeddingProvider: "openai_compatible",
        ragRerankEnabled: true,
        ragRerankProvider: "fastembed",
        ragEmbeddingDevice: "cpu",
        runtimeCapabilities: {
          platform: "windows",
          accelerator: "nvidia",
          nvidiaCudaAvailable: true,
          fasterWhisperAvailable: true,
          gpuEmbeddingAvailable: false,
          fastembedAvailable: true,
          onnxruntimeAvailable: true,
          unavailableReason: "已检测到 NVIDIA 显卡，但当前 ONNX 运行时为 CPU 版本。",
        },
      },
    });

    // Open advanced settings inside providers#rag
    fireEvent.click(screen.getByText("高级设置"));
    expect(screen.getByText("检索与重排硬件引擎")).toBeInTheDocument();
    const installLink = screen.getByRole("button", { name: /前往安装 GPU 检索扩展/ });
    expect(installLink).toBeInTheDocument();

    fireEvent.click(installLink);
    expect(screen.getByRole("heading", { name: "本地环境与模型" })).toBeInTheDocument();
  });

  it("shows concise GPU pills for FastEmbed and Whisper and CUDA 就绪 for ONNX on GPU runtime", () => {
    renderPanel({
      initialTab: "runtime",
      uiOverrides: {
        runtimeCapabilities: {
          platform: "windows",
          accelerator: "nvidia",
          nvidiaCudaAvailable: true,
          fasterWhisperAvailable: true,
          gpuEmbeddingAvailable: true,
          fastembedAvailable: true,
          onnxruntimeAvailable: true,
          unavailableReason: "",
        },
      },
    });

    const fastembedTitle = screen.getByText("本地检索 · FastEmbed");
    const whisperTitle = screen.getByText("本地转写 · Whisper");
    expect(fastembedTitle).toHaveClass("min-w-0", "truncate");
    expect(whisperTitle).toHaveClass("min-w-0", "truncate");

    expect(fastembedTitle.nextElementSibling).toHaveTextContent("GPU");
    expect(fastembedTitle.nextElementSibling).toHaveClass("shrink-0");
    expect(whisperTitle.nextElementSibling).toHaveTextContent("GPU");
    expect(whisperTitle.nextElementSibling).toHaveClass("shrink-0");
    expect(screen.getByText("CUDA 就绪")).toBeInTheDocument();
    expect(screen.getByText("支持本地 GPU 向量化与 BGE 重排")).toBeInTheDocument();
    expect(screen.getByText("支持本地 GPU Faster-Whisper 语音转写")).toBeInTheDocument();
  });

  it("shows CPU pills for FastEmbed and Whisper when CPU runtimes are active even on NVIDIA hardware", async () => {
    const onLoadRuntimeAddons = vi.fn().mockResolvedValue({
      pythonAbi: "cp311-win_amd64",
      restartRequired: false,
      addons: [
        {
          id: "rag-cpu",
          name: "本地知识检索运行时 (CPU)",
          accelerator: "cpu",
          installed: true,
          active: true,
          builtin: false,
          hardwareSupported: true,
          downloadAvailable: true,
        },
        {
          id: "asr-cpu",
          name: "本地语音转写运行时 (CPU)",
          accelerator: "cpu",
          installed: true,
          active: true,
          builtin: false,
          hardwareSupported: true,
          downloadAvailable: true,
        },
        {
          id: "asr-gpu-cu12",
          name: "本地语音转写加速运行时 (NVIDIA CUDA 12)",
          accelerator: "nvidia",
          installed: false,
          active: false,
          builtin: false,
          hardwareSupported: true,
          downloadAvailable: true,
        },
      ],
    });

    renderPanel({
      initialTab: "runtime",
      props: {
        onLoadRuntimeAddons,
      },
      uiOverrides: {
        runtimeCapabilities: {
          platform: "windows",
          accelerator: "nvidia",
          nvidiaCudaAvailable: true,
          fasterWhisperAvailable: true,
          gpuEmbeddingAvailable: false,
          fastembedAvailable: true,
          onnxruntimeAvailable: true,
          unavailableReason: "",
        },
      },
    });

    await waitFor(() => {
      expect(screen.getByText("本地转写 · Whisper").nextElementSibling).toHaveTextContent("CPU");
    });

    expect(screen.getByText("本地检索 · FastEmbed").nextElementSibling).toHaveTextContent("CPU");
    expect(screen.getByText("支持本地 CPU 向量化与 BGE 重排")).toBeInTheDocument();
    expect(screen.getByText("支持本地 CPU Faster-Whisper 语音转写")).toBeInTheDocument();
  });

  it("highlights Cloud Fast mode (never disabled Hybrid mode) on Cloud-Lite first run", () => {
    renderPanel({
      initialTab: "setup",
      uiOverrides: {
        asrProvider: "aliyun_bailian",
        ragEmbeddingProvider: "fastembed",
        runtimeCapabilities: {
          platform: "windows",
          accelerator: "unknown",
          fasterWhisperAvailable: false,
          gpuEmbeddingAvailable: false,
          fastembedAvailable: false,
          onnxruntimeAvailable: false,
          unavailableReason: "cloud-lite",
        },
      },
    });

    const cloudButton = screen.getByRole("button", { name: /云端极速模式/ });
    const hybridButton = screen.getByRole("button", { name: /混合模式（CPU 检索）/ });
    const localButton = screen.getByRole("button", { name: /全本地加速/ });

    expect(cloudButton).toHaveAttribute("aria-pressed", "true");
    expect(cloudButton).toHaveClass("border-accent");
    expect(hybridButton).toBeDisabled();
    expect(hybridButton).toHaveAttribute("aria-pressed", "false");
    expect(hybridButton).not.toHaveClass("border-accent");
    expect(localButton).toBeDisabled();
    expect(localButton).toHaveAttribute("aria-pressed", "false");
  });

  it("shows quick test button for ready Aliyun Bailian ASR card on SetupTab and displays test result", async () => {
    const onTestAsrConnection = vi.fn().mockResolvedValue({
      ok: true,
      message: "阿里云百炼语音转写连接正常",
    });

    renderPanel({
      initialTab: "setup",
      props: {
        onTestProviderConnection: vi.fn().mockResolvedValue({ ok: true, message: "LLM OK" }),
        onTestAsrConnection,
        onTestRagEmbeddingConnection: vi.fn().mockResolvedValue({ ok: true, message: "RAG OK" }),
      },
      uiOverrides: {
        asrProvider: "aliyun_bailian",
        asrCloudModel: "paraformer-v2",
        hasAsrApiKey: true,
        asrApiKeyMasked: "sk-****1234",
        ragEmbeddingProvider: "openai_compatible",
        ragEmbeddingEndpoint: "https://api.example.com/v1",
        ragEmbeddingModel: "BAAI/bge-m3",
        ragEmbeddingDimensions: 1024,
        hasRagEmbeddingApiKey: true,
      },
    });

    const asrTestButton = screen.getByRole("button", { name: "测试 语音转写（阿里云百炼）" });
    expect(asrTestButton).toHaveTextContent("测试");

    fireEvent.click(asrTestButton);
    expect(onTestAsrConnection).toHaveBeenCalledTimes(1);
    expect(await screen.findByText("阿里云百炼语音转写连接正常")).toBeInTheDocument();
  });
});
