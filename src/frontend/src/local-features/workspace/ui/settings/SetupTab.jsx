import { useEffect, useRef, useState } from "react";
import { AlertTriangle, ArrowRight, CheckCircle2, Download, LoaderCircle } from "lucide-react";
import { allowsEmptyLlmApiKey } from "../../model/localSetupHealth";
import { targetForHealthItem } from "./settingsConfig";
import { JumpLink, StatusPill, TestResultBar } from "./settingsUi";

export function SetupTab({
  ui,
  setupHealth,
  runtimeCapabilities,
  fasterWhisperAvailable,
  fastembedAvailable,
  isCloudLiteRuntime,
  activeAsrModelProgress,
  ragModels = [],
  downloadingRagModelKey = null,
  onChangeSetting,
  onChangeSettings,
  onTestProviderConnection,
  onTestAsrConnection,
  onTestRagEmbeddingConnection,
  onSaveRagSettings,
  onDownloadFasterWhisperModel,
  onDownloadRagModel,
  onCancelRagModelDownload,
  onNavigate,
  onCommitFields,
}) {
  const [llmQuickTest, setLlmQuickTest] = useState({ status: "idle", message: "" });
  const [asrQuickTest, setAsrQuickTest] = useState({ status: "idle", message: "" });
  const [ragQuickTest, setRagQuickTest] = useState({ status: "idle", message: "" });
  const [ragDetectedDimensions, setRagDetectedDimensions] = useState(null);
  const [ragDimensionSaving, setRagDimensionSaving] = useState(false);
  const mountedRef = useRef(true);
  const llmTestSeqRef = useRef(0);
  const asrTestSeqRef = useRef(0);
  const ragTestSeqRef = useRef(0);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      llmTestSeqRef.current += 1;
      asrTestSeqRef.current += 1;
      ragTestSeqRef.current += 1;
    };
  }, []);

  const keyOptional = allowsEmptyLlmApiKey(ui.llmProvider, ui.openaiBaseUrl);
  const ragEmbeddingProvider =
    ui.ragEmbeddingProvider === "openai_compatible" ? "openai_compatible" : "fastembed";

  useEffect(() => {
    if (ui.asrProvider !== "aliyun_bailian") {
      asrTestSeqRef.current += 1;
      setAsrQuickTest({ status: "idle", message: "" });
    }
  }, [ui.asrProvider]);

  useEffect(() => {
    if (ragEmbeddingProvider !== "openai_compatible") {
      ragTestSeqRef.current += 1;
      setRagQuickTest({ status: "idle", message: "" });
      setRagDetectedDimensions(null);
    }
  }, [ragEmbeddingProvider]);

  const ragEmbeddingModel = ragModels.find((model) => model.key === "embedding") ?? null;
  const ragEmbeddingDownloading =
    ragEmbeddingModel?.status === "running" ||
    ragEmbeddingModel?.status === "cancelling" ||
    downloadingRagModelKey === "embedding";
  const ragEmbeddingProgress =
    typeof ragEmbeddingModel?.progress === "number"
      ? Math.round(ragEmbeddingModel.progress)
      : null;

  const goToItem = (item) => {
    const target = targetForHealthItem(item, { ui, runtimeCapabilities });
    onNavigate(target.tab, target.section);
  };

  const applySettingsPatch = (patch) => {
    if (typeof onChangeSettings === "function") {
      onChangeSettings(patch);
      return;
    }
    for (const [key, value] of Object.entries(patch)) {
      onChangeSetting?.(key, value);
    }
  };

  const runLlmQuickTest = async () => {
    if (typeof onTestProviderConnection !== "function") return;
    const seq = ++llmTestSeqRef.current;
    setLlmQuickTest({ status: "testing", message: "正在测试模型连接..." });
    const result = await onTestProviderConnection();
    if (!mountedRef.current || seq !== llmTestSeqRef.current) return;
    setLlmQuickTest({
      status: result?.ok ? "success" : "failed",
      message: result?.message ?? "模型连接测试失败",
    });
  };

  const runAsrQuickTest = async () => {
    if (ui.asrProvider !== "aliyun_bailian" || typeof onTestAsrConnection !== "function") {
      return;
    }
    const seq = ++asrTestSeqRef.current;
    setAsrQuickTest({ status: "testing", message: "正在测试 ASR 连接..." });
    try {
      const result = await onTestAsrConnection();
      if (!mountedRef.current || seq !== asrTestSeqRef.current) return;
      setAsrQuickTest({
        status: result?.ok ? "success" : "failed",
        message: result?.message ?? "ASR 连接测试失败",
      });
    } catch (error) {
      if (!mountedRef.current || seq !== asrTestSeqRef.current) return;
      setAsrQuickTest({
        status: "failed",
        message: error instanceof Error ? error.message : "ASR 连接测试失败",
      });
    }
  };

  const runRagQuickTest = async () => {
    if (
      ragEmbeddingProvider !== "openai_compatible" ||
      typeof onTestRagEmbeddingConnection !== "function"
    ) {
      return;
    }
    const seq = ++ragTestSeqRef.current;
    setRagQuickTest({ status: "testing", message: "正在测试云端 Embedding 连接..." });
    setRagDetectedDimensions(null);
    const result = await onTestRagEmbeddingConnection();
    if (!mountedRef.current || seq !== ragTestSeqRef.current) return;
    const dims =
      typeof result?.detectedDimensions === "number" && result.detectedDimensions > 0
        ? result.detectedDimensions
        : null;
    setRagDetectedDimensions(result?.ok ? dims : null);
    setRagQuickTest({
      status: result?.ok ? "success" : "failed",
      message: result?.message ?? "云端 Embedding 测试失败",
    });
  };

  const handleApplyDetectedDimensions = async () => {
    if (ragDetectedDimensions == null || ragDimensionSaving) return;
    onChangeSetting("ragEmbeddingDimensions", ragDetectedDimensions);
    if (typeof onSaveRagSettings !== "function") return;
    setRagDimensionSaving(true);
    try {
      const result = await onSaveRagSettings({
        includeRagEmbeddingApiKey: false,
        includeRagRerankApiKey: false,
        overrides: { ragEmbeddingDimensions: ragDetectedDimensions },
      });
      if (!mountedRef.current) return;
      if (result?.ok) {
        onCommitFields?.(["ragEmbeddingDimensions"], {
          ragEmbeddingDimensions: ragDetectedDimensions,
        });
      }
    } finally {
      if (mountedRef.current) setRagDimensionSaving(false);
    }
  };

  const statusPill = (status) =>
    status === "ready" ? (
      <StatusPill tone="success">已就绪</StatusPill>
    ) : status === "downloading" ? (
      <StatusPill tone="accent">下载中</StatusPill>
    ) : status === "checking" ? (
      <StatusPill tone="accent">检查中</StatusPill>
    ) : (
      <StatusPill tone="warning">必填未完成</StatusPill>
    );

  const percent = Math.round(
    (setupHealth.readyRequiredCount / Math.max(1, setupHealth.totalRequiredCount)) * 100,
  );
  // Cloud-Lite ships with `embedding_provider = "fastembed"` only as an unconfigured
  // placeholder (because empty cloud endpoints fail startup validation). Never highlight
  // a disabled local preset card; treat Cloud Fast mode as the active preset when local
  // FastEmbed is unavailable.
  const cloudPresetActive =
    ui.asrProvider === "aliyun_bailian" &&
    (ragEmbeddingProvider === "openai_compatible" || !fastembedAvailable);
  const hybridPresetActive =
    fastembedAvailable &&
    ui.asrProvider === "aliyun_bailian" &&
    ragEmbeddingProvider === "fastembed";
  const localPresetActive =
    fasterWhisperAvailable &&
    fastembedAvailable &&
    ui.asrProvider === "faster_whisper" &&
    ragEmbeddingProvider === "fastembed";

  return (
    <>
      {/* 健康总览 */}
      <div
        className={`rounded-2xl border p-5 ${
          setupHealth.missingRequiredCount > 0
            ? "border-warning-border bg-warning-subtle/60"
            : setupHealth.downloadingCount > 0
              ? "border-accent/30 bg-accent/5"
              : setupHealth.warningCount > 0
                ? "border-warning-border/70 bg-warning-subtle/40"
                : "border-success-border bg-success-subtle/60"
        }`}
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            {setupHealth.missingRequiredCount > 0 ? (
              <AlertTriangle size={20} className="shrink-0 text-warning" aria-hidden="true" />
            ) : setupHealth.downloadingCount > 0 ? (
              <LoaderCircle
                size={20}
                className="shrink-0 animate-spin text-accent motion-reduce:animate-none"
                aria-hidden="true"
              />
            ) : (
              <CheckCircle2 size={20} className="shrink-0 text-success" aria-hidden="true" />
            )}
            <div>
              <p className="text-sm font-bold text-strong">
                {setupHealth.missingRequiredCount > 0
                  ? `尚有 ${setupHealth.missingRequiredCount} 项必配项待完成`
                  : setupHealth.downloadingCount > 0
                    ? "必需模型正在下载中"
                    : setupHealth.warningCount > 0
                      ? "全部必配项已就绪（有 1 条性能建议）"
                      : "全部必配项已就绪，环境健康"}
              </p>
              <p className="mt-0.5 text-xs text-subtle">
                必配项就绪进度：{setupHealth.readyRequiredCount} / {setupHealth.totalRequiredCount}
              </p>
            </div>
          </div>
          <span className="rounded-full border border-line/70 bg-surface px-3 py-1 text-xs font-bold text-strong">
            {percent}%
          </span>
        </div>
        <div className="mt-3.5 h-2 w-full overflow-hidden rounded-full bg-surface/80">
          <div
            className={`h-full rounded-full transition-all duration-300 ${
              setupHealth.missingRequiredCount > 0 ? "bg-warning" : "bg-success"
            }`}
            style={{ width: `${percent}%` }}
          />
        </div>
      </div>

      {/* 运行模式预设 */}
      <div className="flex flex-col gap-3">
        <div className="flex items-center justify-between gap-2">
          <h4 className="text-xs font-bold uppercase tracking-wider text-subtle">运行模式预设</h4>
          <span className="rounded-full border border-line bg-surface px-2.5 py-0.5 text-[11px] font-semibold text-subtle">
            {isCloudLiteRuntime ? "当前包：云端轻量运行时" : "当前包：完整本地运行时"}
          </span>
        </div>
        <div role="group" aria-label="运行模式预设" className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <button
            type="button"
            aria-pressed={cloudPresetActive}
            onClick={() => {
              applySettingsPatch({
                asrProvider: "aliyun_bailian",
                ragEmbeddingProvider: "openai_compatible",
              });
            }}
            className={`rounded-2xl border p-3.5 text-left transition-colors ${
              cloudPresetActive
                ? "border-accent bg-accent/5"
                : "border-line bg-surface hover:border-accent/50"
            }`}
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-bold text-strong">云端极速模式</span>
              <span className="rounded-full bg-accent/10 px-2 py-0.5 text-[10px] font-bold text-accent">
                推荐
              </span>
            </div>
            <p className="mt-1.5 text-[11px] leading-relaxed text-subtle">
              阿里云百炼转写 + 云端 Embedding，免装本地推理组件，填 Key 即用。
            </p>
          </button>

          <button
            type="button"
            aria-pressed={hybridPresetActive}
            disabled={!fastembedAvailable}
            onClick={() => {
              applySettingsPatch({
                asrProvider: "aliyun_bailian",
                ragEmbeddingProvider: "fastembed",
                ragEmbeddingDevice: "cpu",
              });
            }}
            className={`rounded-2xl border p-3.5 text-left transition-colors disabled:cursor-not-allowed disabled:opacity-60 ${
              hybridPresetActive
                ? "border-accent bg-accent/5"
                : "border-line bg-surface hover:border-accent/50"
            }`}
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-bold text-strong">混合模式（CPU 检索）</span>
              {!fastembedAvailable ? (
                <span className="rounded-full bg-soft px-2 py-0.5 text-[10px] font-semibold text-subtle">
                  未装本地引擎
                </span>
              ) : null}
            </div>
            <p className="mt-1.5 text-[11px] leading-relaxed text-subtle">
              云端语音转写 + 本地 CPU 向量检索，检索免 API 费且无 GPU 冲突。
            </p>
          </button>

          <button
            type="button"
            aria-pressed={localPresetActive}
            disabled={!fasterWhisperAvailable || !fastembedAvailable}
            onClick={() => {
              applySettingsPatch({
                asrProvider: "faster_whisper",
                ragEmbeddingProvider: "fastembed",
              });
            }}
            className={`rounded-2xl border p-3.5 text-left transition-colors disabled:cursor-not-allowed disabled:opacity-60 ${
              localPresetActive
                ? "border-accent bg-accent/5"
                : "border-line bg-surface hover:border-accent/50"
            }`}
          >
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-bold text-strong">全本地加速</span>
              {!fasterWhisperAvailable || !fastembedAvailable ? (
                <span className="rounded-full bg-soft px-2 py-0.5 text-[10px] font-semibold text-subtle">
                  需本地运行时
                </span>
              ) : null}
            </div>
            <p className="mt-1.5 text-[11px] leading-relaxed text-subtle">
              本地 Faster-Whisper + 本地 FastEmbed，适合高配或 NVIDIA 显卡离线使用。
            </p>
          </button>
        </div>
      </div>

      {/* 必填配置项 */}
      <div className="flex flex-col gap-4">
        <h4 className="text-xs font-bold uppercase tracking-wider text-subtle">必填配置项</h4>
        {setupHealth.requiredItems.map((item) => {
          const isReady = item.status === "ready";
          const isDownloading = item.status === "downloading";
          const isChecking = item.status === "checking";
          const asrModelProgress =
            item.id === "asr" && isDownloading && typeof activeAsrModelProgress === "number"
              ? Math.round(activeAsrModelProgress)
              : null;

          // 已就绪项收敛为单行摘要：视觉重心留给未完成项。
          if (isReady) {
            const canQuickTest =
              (item.id === "llm" && typeof onTestProviderConnection === "function") ||
              (item.id === "asr" &&
                ui.asrProvider === "aliyun_bailian" &&
                typeof onTestAsrConnection === "function") ||
              (item.id === "rag" &&
                ragEmbeddingProvider === "openai_compatible" &&
                typeof onTestRagEmbeddingConnection === "function");
            const isQuickTesting =
              item.id === "llm"
                ? llmQuickTest.status === "testing"
                : item.id === "asr"
                  ? asrQuickTest.status === "testing"
                  : ragQuickTest.status === "testing";
            const showLlmBars = item.id === "llm" && Boolean(llmQuickTest.message);
            const showAsrBars =
              item.id === "asr" &&
              ui.asrProvider === "aliyun_bailian" &&
              Boolean(asrQuickTest.message);
            const showRagBars =
              item.id === "rag" &&
              ragEmbeddingProvider === "openai_compatible" &&
              Boolean(ragQuickTest.message);
            const currentDimensions =
              typeof ui.ragEmbeddingDimensions === "number" && ui.ragEmbeddingDimensions > 0
                ? ui.ragEmbeddingDimensions
                : null;
            const canFillDetectedDimensions =
              item.id === "rag" &&
              ragEmbeddingProvider === "openai_compatible" &&
              ragDetectedDimensions != null &&
              currentDimensions !== ragDetectedDimensions;

            return (
              <div
                key={item.id}
                className="rounded-2xl border border-line bg-surface px-4 py-3"
              >
                <div className="flex flex-wrap items-center gap-2.5">
                  <CheckCircle2 size={17} className="shrink-0 text-success" aria-hidden="true" />
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-bold text-strong">{item.title}</span>
                      <StatusPill tone="success">已就绪</StatusPill>
                    </div>
                    <p className="mt-0.5 truncate text-xs text-subtle">{item.summary}</p>
                  </div>
                  {canQuickTest ? (
                    <button
                      type="button"
                      aria-label={`测试 ${item.title}`}
                      onClick={() => {
                        if (item.id === "llm") void runLlmQuickTest();
                        else if (item.id === "asr") void runAsrQuickTest();
                        else void runRagQuickTest();
                      }}
                      disabled={isQuickTesting}
                      className="shrink-0 rounded-lg border border-line bg-surface px-2.5 py-1.5 text-[11px] font-semibold text-subtle transition-colors hover:border-accent/50 hover:text-accent disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      {isQuickTesting ? "测试中..." : "测试"}
                    </button>
                  ) : null}
                  <button
                    type="button"
                    aria-label={`打开 ${item.title} 的详细设置`}
                    onClick={() => goToItem(item)}
                    className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-line bg-muted/60 px-2.5 py-1.5 text-[11px] font-semibold text-body transition-colors hover:border-accent/50 hover:text-accent"
                  >
                    <span>详细设置</span>
                    <ArrowRight size={12} aria-hidden="true" />
                  </button>
                </div>

                {showLlmBars ? (
                  <div className="mt-3 flex flex-col gap-2">
                    <TestResultBar
                      result={llmQuickTest}
                      onClose={() => {
                        llmTestSeqRef.current += 1;
                        setLlmQuickTest({ status: "idle", message: "" });
                      }}
                    />
                  </div>
                ) : null}

                {showAsrBars ? (
                  <div className="mt-3 flex flex-col gap-2">
                    <TestResultBar
                      result={asrQuickTest}
                      onClose={() => {
                        asrTestSeqRef.current += 1;
                        setAsrQuickTest({ status: "idle", message: "" });
                      }}
                    />
                  </div>
                ) : null}

                {showRagBars ? (
                  <div className="mt-3 flex flex-col gap-2">
                    <TestResultBar
                      result={ragQuickTest}
                      onClose={() => {
                        ragTestSeqRef.current += 1;
                        setRagQuickTest({ status: "idle", message: "" });
                        setRagDetectedDimensions(null);
                      }}
                    />
                    {canFillDetectedDimensions ? (
                      <button
                        type="button"
                        disabled={ragDimensionSaving}
                        onClick={() => void handleApplyDetectedDimensions()}
                        className="self-start rounded-lg bg-accent px-2.5 py-1 text-[11px] font-bold text-on-accent transition-opacity hover:opacity-90 disabled:opacity-50"
                      >
                        {ragDimensionSaving
                          ? "正在保存维度..."
                          : `一键回填维度（${ragDetectedDimensions}）`}
                      </button>
                    ) : null}
                  </div>
                ) : null}
              </div>
            );
          }

          return (
            <div
              key={item.id}
              className={`rounded-2xl border p-5 transition-colors ${
                isDownloading
                  ? "border-accent/40 bg-accent/5"
                  : "border-warning-border/80 bg-surface"
              }`}
            >
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="flex min-w-0 flex-1 items-start gap-3">
                  <div className="mt-0.5 shrink-0">
                    {isDownloading || isChecking ? (
                      <LoaderCircle
                        size={18}
                        className="animate-spin text-accent motion-reduce:animate-none"
                        aria-hidden="true"
                      />
                    ) : (
                      <AlertTriangle size={18} className="text-warning" aria-hidden="true" />
                    )}
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-bold text-strong">{item.title}</span>
                      {statusPill(item.status)}
                    </div>
                    <p className="mt-1 text-xs font-medium text-body">{item.summary}</p>
                    <p className="mt-1 text-xs text-subtle">{item.description}</p>
                  </div>
                </div>

                <button
                  type="button"
                  aria-label={`打开 ${item.title} 的详细设置`}
                  onClick={() => goToItem(item)}
                  className="inline-flex shrink-0 items-center gap-1 rounded-xl border border-line bg-muted/60 px-3 py-1.5 text-xs font-semibold text-body transition-colors hover:border-accent/50 hover:text-accent"
                >
                  <span>详细设置</span>
                  <ArrowRight size={13} aria-hidden="true" />
                </button>
              </div>

              {item.id === "llm" ? (
                <div className="mt-4 border-t border-line/70 pt-4">
                  <button
                    type="button"
                    onClick={() => goToItem(item)}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-accent px-3.5 py-2 text-xs font-bold text-on-accent transition-opacity hover:opacity-90"
                  >
                    <span>
                      {keyOptional ? "前往填写大模型接口" : "前往填写大模型接口与 API Key"}
                    </span>
                    <ArrowRight size={13} aria-hidden="true" />
                  </button>
                </div>
              ) : null}

              {item.id === "asr" ? (
                <div className="mt-4 border-t border-line/70 pt-4">
                  {item.provider === "aliyun_bailian" ? (
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        onClick={() => goToItem(item)}
                        className="inline-flex items-center gap-1.5 rounded-xl bg-accent px-3.5 py-2 text-xs font-bold text-on-accent transition-opacity hover:opacity-90"
                      >
                        <span>前往填写阿里云百炼 API Key</span>
                        <ArrowRight size={13} aria-hidden="true" />
                      </button>
                      {fasterWhisperAvailable ? (
                        <button
                          type="button"
                          onClick={() => onChangeSetting("asrProvider", "faster_whisper")}
                          className="rounded-xl border border-line px-3 py-2 text-xs font-semibold text-subtle hover:text-strong"
                        >
                          改用本地 Faster-Whisper
                        </button>
                      ) : null}
                    </div>
                  ) : isDownloading ? (
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-subtle">
                      <span>
                        正在下载语音模型{asrModelProgress != null ? `（${asrModelProgress}%）` : "..."}
                      </span>
                      <button
                        type="button"
                        onClick={() => onNavigate("runtime")}
                        className="font-semibold text-accent hover:underline"
                      >
                        查看进度
                      </button>
                    </div>
                  ) : item.provider === "whisper_cpp" ? (
                    <div className="flex flex-wrap items-center gap-2">
                      {fasterWhisperAvailable ? (
                        <button
                          type="button"
                          onClick={() => onChangeSetting("asrProvider", "faster_whisper")}
                          className="inline-flex items-center gap-1.5 rounded-xl bg-accent px-3.5 py-2 text-xs font-bold text-on-accent transition-opacity hover:opacity-90"
                        >
                          切换为 Faster-Whisper
                        </button>
                      ) : null}
                      <button
                        type="button"
                        onClick={() => onChangeSetting("asrProvider", "aliyun_bailian")}
                        className="rounded-xl border border-line px-3 py-2 text-xs font-semibold text-body hover:border-accent/50 hover:text-accent"
                      >
                        改用阿里云百炼
                      </button>
                    </div>
                  ) : item.recommendedModelId ? (
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        onClick={() => onDownloadFasterWhisperModel?.(item.recommendedModelId)}
                        className="inline-flex items-center gap-1.5 rounded-xl bg-accent px-3.5 py-2 text-xs font-bold text-on-accent transition-opacity hover:opacity-90"
                      >
                        <Download size={13} aria-hidden="true" />
                        <span>一键下载 Faster-Whisper（{item.recommendedModelLabel}）</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => onChangeSetting("asrProvider", "aliyun_bailian")}
                        className="rounded-xl border border-line px-3 py-2 text-xs font-semibold text-subtle hover:text-strong"
                      >
                        改用阿里云百炼
                      </button>
                    </div>
                  ) : !fasterWhisperAvailable && item.provider === "faster_whisper" ? (
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        onClick={() => onChangeSetting("asrProvider", "aliyun_bailian")}
                        className="inline-flex items-center gap-1.5 rounded-xl bg-accent px-3.5 py-2 text-xs font-bold text-on-accent transition-opacity hover:opacity-90"
                      >
                        改用阿里云百炼（云端免下载）
                      </button>
                      <button
                        type="button"
                        onClick={() => onNavigate("runtime")}
                        className="rounded-xl border border-line px-3 py-2 text-xs font-semibold text-subtle hover:text-strong"
                      >
                        查看本地运行环境
                      </button>
                    </div>
                  ) : null}
                </div>
              ) : null}

              {item.id === "rag" ? (
                <div className="mt-4 border-t border-line/70 pt-4">
                  {ragEmbeddingProvider === "openai_compatible" ? (
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        onClick={() => goToItem(item)}
                        className="inline-flex items-center gap-1.5 rounded-xl bg-accent px-3.5 py-2 text-xs font-bold text-on-accent transition-opacity hover:opacity-90"
                      >
                        <span>前往填写云端向量配置</span>
                        <ArrowRight size={13} aria-hidden="true" />
                      </button>
                      {fastembedAvailable ? (
                        <button
                          type="button"
                          onClick={() => onChangeSetting("ragEmbeddingProvider", "fastembed")}
                          className="rounded-xl border border-line px-3 py-2 text-xs font-semibold text-subtle hover:text-strong"
                        >
                          改用本地 FastEmbed
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() => onNavigate("runtime")}
                          className="rounded-xl border border-line px-3 py-2 text-xs font-semibold text-subtle hover:text-strong"
                        >
                          查看本地运行环境
                        </button>
                      )}
                    </div>
                  ) : !fastembedAvailable ? (
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        onClick={() => onChangeSetting("ragEmbeddingProvider", "openai_compatible")}
                        className="inline-flex items-center gap-1.5 rounded-xl bg-accent px-3.5 py-2 text-xs font-bold text-on-accent transition-opacity hover:opacity-90"
                      >
                        切换为云端 Embedding API（推荐）
                      </button>
                      <button
                        type="button"
                        onClick={() => onNavigate("runtime")}
                        className="rounded-xl border border-line px-3 py-2 text-xs font-semibold text-subtle hover:text-strong"
                      >
                        查看本地运行环境
                      </button>
                    </div>
                  ) : ragEmbeddingDownloading ? (
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-subtle">
                      <span>
                        正在下载 bge-small-zh-v1.5
                        {ragEmbeddingProgress != null ? `（${ragEmbeddingProgress}%）` : "..."}
                      </span>
                      <div className="flex items-center gap-3">
                        <button
                          type="button"
                          onClick={() => onCancelRagModelDownload?.("embedding")}
                          className="font-semibold text-danger hover:underline"
                        >
                          取消下载
                        </button>
                        <button
                          type="button"
                          onClick={() => onNavigate("runtime")}
                          className="font-semibold text-accent hover:underline"
                        >
                          查看进度
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        onClick={() => onDownloadRagModel?.("embedding")}
                        className="inline-flex items-center gap-1.5 rounded-xl bg-accent px-3.5 py-2 text-xs font-bold text-on-accent transition-opacity hover:opacity-90"
                      >
                        <Download size={13} aria-hidden="true" />
                        <span>一键下载向量模型（bge-small-zh-v1.5）</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => onChangeSetting("ragEmbeddingProvider", "openai_compatible")}
                        className="rounded-xl border border-line px-3 py-2 text-xs font-semibold text-body hover:border-accent/50"
                      >
                        改用云端 Embedding API
                      </button>
                      <button
                        type="button"
                        onClick={() => onNavigate("runtime")}
                        className="rounded-xl border border-line px-3 py-2 text-xs font-semibold text-subtle hover:text-strong"
                      >
                        下载慢？切 Hugging Face 镜像
                      </button>
                    </div>
                  )}
                </div>
              ) : null}
            </div>
          );
        })}
      </div>

      {/* 运行健康与速度建议 */}
      <div className="flex flex-col gap-3">
        <h4 className="text-xs font-bold uppercase tracking-wider text-subtle">运行健康与速度建议</h4>
        {setupHealth.advisories.map((advisory) => {
          const isWarning = advisory.status === "warning";
          return (
            <div
              key={advisory.id}
              className={`rounded-2xl border p-4 ${
                isWarning ? "border-warning-border/80 bg-warning-subtle/50" : "border-line bg-surface"
              }`}
            >
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-start gap-3">
                  {isWarning ? (
                    <AlertTriangle size={17} className="mt-0.5 shrink-0 text-warning" aria-hidden="true" />
                  ) : (
                    <CheckCircle2 size={17} className="mt-0.5 shrink-0 text-success" aria-hidden="true" />
                  )}
                  <div>
                    <p className="text-sm font-bold text-strong">{advisory.title}</p>
                    <p className="mt-0.5 text-xs font-medium text-body">{advisory.summary}</p>
                    <p className="mt-1 text-xs text-subtle">{advisory.description}</p>
                  </div>
                </div>
                {isWarning && advisory.id === "reasoning_effort" ? (
                  <div className="flex shrink-0 items-center gap-2">
                    <button
                      type="button"
                      onClick={() => onChangeSetting("reasoningEffort", "low")}
                      className="rounded-xl bg-accent px-3 py-1.5 text-xs font-bold text-on-accent transition-opacity hover:opacity-90"
                    >
                      一键设为「低」
                    </button>
                    <button
                      type="button"
                      onClick={() => onChangeSetting("reasoningEffort", "none")}
                      className="rounded-xl border border-line bg-surface px-3 py-1.5 text-xs font-semibold text-body hover:border-accent/50"
                    >
                      设为「无」
                    </button>
                    <JumpLink onClick={() => onNavigate("chat")}>前往对话设置</JumpLink>
                  </div>
                ) : advisory.id === "reasoning_effort" ? (
                  <JumpLink onClick={() => onNavigate("chat")}>前往对话设置</JumpLink>
                ) : isWarning && advisory.id === "generation_reasoning_effort" ? (
                  <div className="flex shrink-0 items-center gap-2">
                    <button
                      type="button"
                      onClick={() => onChangeSetting("generationReasoningEffort", "low")}
                      className="rounded-xl bg-accent px-3 py-1.5 text-xs font-bold text-on-accent transition-opacity hover:opacity-90"
                    >
                      一键设为「低」
                    </button>
                    <button
                      type="button"
                      onClick={() => onChangeSetting("generationReasoningEffort", "none")}
                      className="rounded-xl border border-line bg-surface px-3 py-1.5 text-xs font-semibold text-body hover:border-accent/50"
                    >
                      设为「无」
                    </button>
                    <JumpLink onClick={() => onNavigate("summary")}>前往总结与生成</JumpLink>
                  </div>
                ) : advisory.id === "generation_reasoning_effort" ? (
                  <JumpLink onClick={() => onNavigate("summary")}>前往总结与生成</JumpLink>
                ) : null}
              </div>
            </div>
          );
        })}
      </div>
    </>
  );
}
