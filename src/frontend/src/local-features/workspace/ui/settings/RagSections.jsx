import { useEffect, useRef, useState } from "react";
import {
  WorkspaceSegmentedControl,
  WorkspaceSettingRow,
  WorkspaceTextInput,
  WorkspaceToggleSwitch,
} from "@alpha03123/vsummary-workspace-ui";
import { Download, LoaderCircle } from "lucide-react";
import { CLOUD_EMBEDDING_PRESETS, CLOUD_RERANK_PRESETS } from "./settingsConfig";
import {
  Callout,
  JumpLink,
  SectionLabel,
  StatusPill,
  TestResultBar,
  UnsavedBadge,
} from "./settingsUi";

function statusTextFor(model, downloadingRagModelKey) {
  if (!model) return "尚未下载";
  if (model.downloaded) return "已下载到本地";
  if (model.status === "cancelling") return "正在取消下载...";
  if (model.status === "running" || downloadingRagModelKey === model.key) {
    return `正在下载... ${
      typeof model.progress === "number" ? `${Math.round(model.progress)}%` : ""
    }`.trim();
  }
  if (model.status === "failed") return "下载失败";
  return "尚未下载";
}

export function EmbeddingSection({
  ui,
  isDirty,
  fastembedAvailable,
  ragModels = [],
  downloadingRagModelKey = null,
  onChangeSetting,
  onChangeSettings,
  onSaveRagSettings,
  onRevealRagEmbeddingApiKey,
  onTestRagEmbeddingConnection,
  onDownloadRagModel,
  onCancelRagModelDownload,
  onNavigate,
  onCommitFields,
}) {
  const [embeddingTest, setEmbeddingTest] = useState({ status: "idle", message: "" });
  const [embeddingSave, setEmbeddingSave] = useState({ status: "idle", message: "" });
  const [detectedDimensions, setDetectedDimensions] = useState(null);
  const [showKey, setShowKey] = useState(false);
  const [revealedKey, setRevealedKey] = useState("");
  const [revealLoading, setRevealLoading] = useState(false);
  const mountedRef = useRef(true);
  const testSeqRef = useRef(0);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      testSeqRef.current += 1;
    };
  }, []);

  const provider =
    ui.ragEmbeddingProvider === "openai_compatible" ? "openai_compatible" : "fastembed";
  const embeddingModel = ragModels.find((model) => model.key === "embedding") ?? null;
  const embeddingDownloading =
    embeddingModel?.status === "running" ||
    embeddingModel?.status === "cancelling" ||
    downloadingRagModelKey === "embedding";
  const hasSavedKey = Boolean(ui.hasRagEmbeddingApiKey || ui.ragEmbeddingApiKeyMasked);
  const draftKey = (ui.ragEmbeddingApiKey || "").trim();
  const currentDimensions =
    typeof ui.ragEmbeddingDimensions === "number" && ui.ragEmbeddingDimensions > 0
      ? ui.ragEmbeddingDimensions
      : null;
  const dimensionsMismatch =
    detectedDimensions != null && currentDimensions !== detectedDimensions;
  const localEngineNote = fastembedAvailable
    ? ""
    : "（当前云端轻量包不含本地 FastEmbed 引擎，本地选项不可用。）";
  const displayKeyStatus = showKey
    ? draftKey || revealedKey || ui.ragEmbeddingApiKeyMasked || "已配置"
    : draftKey
      ? "待保存的新密钥"
      : ui.ragEmbeddingApiKeyMasked || (hasSavedKey ? "已配置" : "未配置");

  const applyPreset = (preset) => {
    testSeqRef.current += 1;
    const patch = {
      ragEmbeddingProvider: "openai_compatible",
      ragEmbeddingEndpoint: preset.endpoint,
      ragEmbeddingModel: preset.model,
      ragEmbeddingDimensions: preset.dimensions,
    };
    if (typeof onChangeSettings === "function") {
      onChangeSettings(patch);
    } else {
      for (const [key, value] of Object.entries(patch)) {
        onChangeSetting(key, value);
      }
    }
    setEmbeddingTest({ status: "idle", message: "" });
    setEmbeddingSave({ status: "idle", message: "" });
    setDetectedDimensions(null);
  };

  const handleToggleReveal = async () => {
    if (showKey) {
      setShowKey(false);
      return;
    }
    if (draftKey || revealedKey || typeof onRevealRagEmbeddingApiKey !== "function") {
      setShowKey(true);
      return;
    }
    setRevealLoading(true);
    try {
      const value = await onRevealRagEmbeddingApiKey();
      if (!mountedRef.current) return;
      if (typeof value === "string" && value) {
        setRevealedKey(value);
      }
      setShowKey(true);
    } finally {
      if (mountedRef.current) setRevealLoading(false);
    }
  };

  const handleTest = async () => {
    if (typeof onTestRagEmbeddingConnection !== "function") return;
    const seq = ++testSeqRef.current;
    setEmbeddingTest({ status: "testing", message: "正在测试云端 Embedding 连接..." });
    setDetectedDimensions(null);
    const result = await onTestRagEmbeddingConnection();
    if (!mountedRef.current || seq !== testSeqRef.current) return;
    const dims =
      typeof result?.detectedDimensions === "number" && result.detectedDimensions > 0
        ? result.detectedDimensions
        : null;
    setDetectedDimensions(result?.ok ? dims : null);
    setEmbeddingTest({
      status: result?.ok ? "success" : "failed",
      message: result?.message ?? "云端 Embedding 测试失败",
    });
  };

  const handleSave = async () => {
    if (embeddingTest.status === "testing") return;
    if (typeof onSaveRagSettings !== "function") return;
    setEmbeddingSave({ status: "saving", message: "正在保存向量配置..." });
    const result = await onSaveRagSettings({
      includeRagEmbeddingApiKey: true,
      includeRagRerankApiKey: false,
    });
    if (!mountedRef.current) return;
    if (result?.ok) {
      setRevealedKey("");
      onCommitFields?.([
        "ragEmbeddingEndpoint",
        "ragEmbeddingModel",
        "ragEmbeddingDimensions",
      ]);
    }
    setEmbeddingSave({
      status: result?.ok ? "success" : "failed",
      message: result?.ok
        ? "云端向量配置已保存（索引将在下次检索时自动重建）"
        : result?.message || "保存失败",
    });
  };

  return (
    <>
      <SectionLabel>向量化引擎（Embedding）</SectionLabel>
      <WorkspaceSettingRow
        title="引擎切换"
        description={`用于构建视频知识库索引与跨视频语义检索。${localEngineNote}`}
      >
        <WorkspaceSegmentedControl
          value={provider}
          ariaLabel="向量化引擎"
          options={[
            { id: "openai_compatible", label: "云端 API" },
            {
              id: "fastembed",
              label: "本地 FastEmbed",
              disabled: !fastembedAvailable && provider !== "fastembed",
              disabledReason: "当前为云端轻量版，未内置本地 FastEmbed 运行时。",
            },
          ]}
          onChange={(nextValue) => {
            testSeqRef.current += 1;
            setEmbeddingTest({ status: "idle", message: "" });
            setEmbeddingSave({ status: "idle", message: "" });
            setDetectedDimensions(null);
            onChangeSetting("ragEmbeddingProvider", nextValue);
          }}
        />
      </WorkspaceSettingRow>

      {provider === "openai_compatible" ? (
        <div className="flex flex-col gap-4 rounded-2xl border border-line bg-soft/30 p-5">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs font-semibold text-subtle">常用云端预设：</span>
            {CLOUD_EMBEDDING_PRESETS.map((preset) => (
              <button
                key={preset.id}
                type="button"
                onClick={() => applyPreset(preset)}
                className="rounded-lg border border-line bg-surface px-2.5 py-1 text-xs font-semibold text-body transition-colors hover:border-accent/50 hover:text-accent"
              >
                {preset.label}
              </button>
            ))}
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="sm:col-span-2">
              <label className="mb-1 flex flex-wrap items-center gap-2 text-xs font-semibold text-strong">
                Embedding 完整接口地址
                <UnsavedBadge show={isDirty?.("ragEmbeddingEndpoint")} />
              </label>
              <WorkspaceTextInput
                value={ui.ragEmbeddingEndpoint || ""}
                aria-label="Embedding 完整接口地址"
                onChange={(nextValue) => onChangeSetting("ragEmbeddingEndpoint", nextValue)}
                placeholder="https://api.siliconflow.cn/v1/embeddings"
                className="w-full"
              />
            </div>

            <div>
              <label className="mb-1 flex flex-wrap items-center gap-2 text-xs font-semibold text-strong">
                模型名称
                <UnsavedBadge show={isDirty?.("ragEmbeddingModel")} />
              </label>
              <WorkspaceTextInput
                value={ui.ragEmbeddingModel || ""}
                aria-label="Embedding 模型名称"
                onChange={(nextValue) => onChangeSetting("ragEmbeddingModel", nextValue)}
                placeholder="BAAI/bge-m3"
                className="w-full"
              />
            </div>

            <div>
              <label className="mb-1 flex flex-wrap items-center gap-2 text-xs font-semibold text-strong">
                向量维度（可选）
                <UnsavedBadge show={isDirty?.("ragEmbeddingDimensions")} />
              </label>
              <WorkspaceTextInput
                value={ui.ragEmbeddingDimensions ? String(ui.ragEmbeddingDimensions) : ""}
                aria-label="Embedding 向量维度（可选）"
                onChange={(nextValue) => {
                  const parsed = Number.parseInt(nextValue, 10);
                  onChangeSetting(
                    "ragEmbeddingDimensions",
                    nextValue.trim() && Number.isInteger(parsed) && parsed > 0 ? parsed : null,
                  );
                }}
                placeholder="留空使用模型默认维度"
                type="number"
                className="w-full"
              />
            </div>

            <div className="sm:col-span-2">
              <label className="mb-1 flex flex-wrap items-center gap-2 text-xs font-semibold text-strong">
                Embedding API Key（仅存 .env）
                <UnsavedBadge show={Boolean(draftKey)} />
              </label>
              <div className="flex flex-col gap-2 sm:flex-row">
                <WorkspaceTextInput
                  value={ui.ragEmbeddingApiKey || ""}
                  aria-label="Embedding API Key"
                  onChange={(nextValue) => onChangeSetting("ragEmbeddingApiKey", nextValue)}
                  placeholder={
                    ui.ragEmbeddingApiKeyMasked
                      ? `已保存：${ui.ragEmbeddingApiKeyMasked}`
                      : "填写 EMBEDDING_API_KEY"
                  }
                  type={showKey ? "text" : "password"}
                  className="w-full flex-1"
                />
                <button
                  type="button"
                  aria-label={showKey ? "隐藏 Embedding API Key" : "显示 Embedding API Key"}
                  disabled={revealLoading || (!hasSavedKey && !draftKey)}
                  onClick={() => void handleToggleReveal()}
                  className="shrink-0 whitespace-nowrap rounded-xl border border-line bg-surface px-3 py-2 text-xs font-semibold text-subtle transition-colors hover:text-strong disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {revealLoading ? "读取中..." : showKey ? "隐藏" : "显示"}
                </button>
              </div>
              <div className="mt-1.5 flex flex-wrap items-center gap-2 text-[11px] text-subtle">
                <StatusPill tone={hasSavedKey ? "success" : "subtle"}>
                  {hasSavedKey ? "已配置" : "未配置"}
                </StatusPill>
                <span className="break-all [overflow-wrap:anywhere]">
                  当前状态：{displayKeyStatus}
                </span>
              </div>
            </div>
          </div>

          {detectedDimensions != null ? (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-accent/30 bg-accent/5 px-3 py-2">
              <span className="text-[11px] font-semibold text-body">
                探测到模型默认向量维度：<strong>{detectedDimensions}</strong>
              </span>
              {dimensionsMismatch ? (
                <button
                  type="button"
                  onClick={() => onChangeSetting("ragEmbeddingDimensions", detectedDimensions)}
                  className="rounded-lg bg-accent px-2.5 py-1 text-[11px] font-bold text-on-accent transition-opacity hover:opacity-90"
                >
                  一键回填维度（{detectedDimensions}）
                </button>
              ) : (
                <StatusPill tone="success">维度一致</StatusPill>
              )}
            </div>
          ) : null}

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={embeddingTest.status === "testing"}
              onClick={() => void handleTest()}
              className="rounded-xl border border-line bg-surface px-3.5 py-2 text-xs font-semibold text-body transition-colors hover:border-accent/50 hover:text-accent disabled:opacity-50"
            >
              {embeddingTest.status === "testing" ? "测试中..." : "测试 Embedding 连接"}
            </button>
            <button
              type="button"
              onClick={() => void handleSave()}
              disabled={embeddingTest.status === "testing" || embeddingSave.status === "saving"}
              className="rounded-xl bg-accent px-4 py-2 text-xs font-bold text-on-accent transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {embeddingSave.status === "saving" ? "保存中..." : "保存向量配置"}
            </button>
            <span className="text-[11px] text-subtle">
              切换模型或维度后，已有系列知识库索引会自动失效并重建。
            </span>
          </div>

          <TestResultBar
            result={embeddingTest}
            onClose={() => {
              testSeqRef.current += 1;
              setEmbeddingTest({ status: "idle", message: "" });
              setDetectedDimensions(null);
            }}
          />
          <TestResultBar
            result={embeddingSave}
            onClose={() => setEmbeddingSave({ status: "idle", message: "" })}
          />
        </div>
      ) : !fastembedAvailable ? (
        <Callout tone="warning">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <span>
              当前为云端轻量版运行环境，未内置本地 FastEmbed 引擎。推荐切换到「云端 API」立即启用知识库检索。
            </span>
            <button
              type="button"
              onClick={() => onChangeSetting("ragEmbeddingProvider", "openai_compatible")}
              className="rounded-xl bg-accent px-3 py-1.5 text-xs font-bold text-on-accent"
            >
              切换为云端 API
            </button>
          </div>
        </Callout>
      ) : (
        <Callout tone={embeddingModel?.downloaded ? "success" : "neutral"}>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <span>
              本地向量模型：{embeddingModel?.label ?? "bge-small-zh-v1.5"} ·{" "}
              {statusTextFor(embeddingModel, downloadingRagModelKey)}
            </span>
            {embeddingDownloading ? (
              <div className="flex items-center gap-3">
                <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-subtle">
                  <LoaderCircle
                    size={13}
                    className="animate-spin motion-reduce:animate-none"
                    aria-hidden="true"
                  />
                  {typeof embeddingModel?.progress === "number"
                    ? `${Math.round(embeddingModel.progress)}%`
                    : "下载中"}
                </span>
                <button
                  type="button"
                  onClick={() => onCancelRagModelDownload?.("embedding")}
                  className="text-xs font-semibold text-danger hover:underline"
                >
                  取消下载
                </button>
              </div>
            ) : embeddingModel?.downloaded ? (
              <JumpLink onClick={() => onNavigate?.("runtime")}>在本地环境与模型中管理</JumpLink>
            ) : (
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => onDownloadRagModel?.("embedding")}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-accent px-3 py-1.5 text-xs font-bold text-on-accent"
                >
                  <Download size={13} aria-hidden="true" />
                  一键下载
                </button>
                <JumpLink onClick={() => onNavigate?.("runtime")}>前往下载管理</JumpLink>
              </div>
            )}
          </div>
        </Callout>
      )}
    </>
  );
}

export function RerankSection({
  ui,
  isDirty,
  fastembedAvailable,
  ragModels = [],
  downloadingRagModelKey = null,
  onChangeSetting,
  onChangeSettings,
  onSaveRagSettings,
  onRevealRagRerankApiKey,
  onTestRagRerankConnection,
  onDownloadRagModel,
  onCancelRagModelDownload,
  onNavigate,
  onCommitFields,
}) {
  const [rerankTest, setRerankTest] = useState({ status: "idle", message: "" });
  const [rerankSave, setRerankSave] = useState({ status: "idle", message: "" });
  const [showKey, setShowKey] = useState(false);
  const [revealedKey, setRevealedKey] = useState("");
  const [revealLoading, setRevealLoading] = useState(false);
  const mountedRef = useRef(true);
  const testSeqRef = useRef(0);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      testSeqRef.current += 1;
    };
  }, []);

  const provider = ui.ragRerankProvider === "api" ? "api" : "fastembed";
  const reranker = ragModels.find((model) => model.key === "reranker") ?? null;
  const rerankerNeedsDownload =
    provider === "fastembed" && (!fastembedAvailable || (reranker != null && !reranker.downloaded));
  const effectiveEnabled =
    (provider === "fastembed" ? !rerankerNeedsDownload : true) && ui.ragRerankEnabled;
  const hasSavedKey = Boolean(ui.hasRagRerankApiKey || ui.ragRerankApiKeyMasked);
  const draftKey = (ui.ragRerankApiKey || "").trim();
  const rerankerDownloading =
    reranker?.status === "running" ||
    reranker?.status === "cancelling" ||
    downloadingRagModelKey === "reranker";
  const localEngineNote = fastembedAvailable
    ? ""
    : "（当前云端轻量包不含本地 FastEmbed 引擎，本地选项不可用。）";
  const displayKeyStatus = showKey
    ? draftKey || revealedKey || ui.ragRerankApiKeyMasked || "已配置"
    : draftKey
      ? "待保存的新密钥"
      : ui.ragRerankApiKeyMasked || (hasSavedKey ? "已配置" : "未配置");

  const applyPreset = (preset) => {
    testSeqRef.current += 1;
    const patch = {
      ragRerankProvider: "api",
      ragRerankEndpoint: preset.endpoint,
      ragRerankModel: preset.model,
    };
    if (typeof onChangeSettings === "function") {
      onChangeSettings(patch);
    } else {
      for (const [key, value] of Object.entries(patch)) {
        onChangeSetting(key, value);
      }
    }
    setRerankTest({ status: "idle", message: "" });
    setRerankSave({ status: "idle", message: "" });
  };

  const handleToggleReveal = async () => {
    if (showKey) {
      setShowKey(false);
      return;
    }
    if (draftKey || revealedKey || typeof onRevealRagRerankApiKey !== "function") {
      setShowKey(true);
      return;
    }
    setRevealLoading(true);
    try {
      const value = await onRevealRagRerankApiKey();
      if (!mountedRef.current) return;
      if (typeof value === "string" && value) {
        setRevealedKey(value);
      }
      setShowKey(true);
    } finally {
      if (mountedRef.current) setRevealLoading(false);
    }
  };

  const handleTest = async () => {
    if (typeof onTestRagRerankConnection !== "function") return;
    const seq = ++testSeqRef.current;
    setRerankTest({ status: "testing", message: "正在测试云端 Rerank 连接..." });
    const result = await onTestRagRerankConnection();
    if (!mountedRef.current || seq !== testSeqRef.current) return;
    setRerankTest({
      status: result?.ok ? "success" : "failed",
      message: result?.message ?? "云端 Rerank 测试失败",
    });
  };

  const handleSave = async () => {
    if (rerankTest.status === "testing") return;
    if (typeof onSaveRagSettings !== "function") return;
    setRerankSave({ status: "saving", message: "正在保存重排序配置..." });
    const result = await onSaveRagSettings({
      includeRagEmbeddingApiKey: false,
      includeRagRerankApiKey: true,
    });
    if (!mountedRef.current) return;
    if (result?.ok) {
      setRevealedKey("");
      onCommitFields?.(["ragRerankEndpoint", "ragRerankModel"]);
    }
    setRerankSave({
      status: result?.ok ? "success" : "failed",
      message: result?.ok ? "云端重排序配置已保存" : result?.message || "保存失败",
    });
  };

  return (
    <>
      <SectionLabel>重排序模型（Rerank）</SectionLabel>
      <WorkspaceSettingRow
        title="开启 RAG 重排序模型"
        description={
          provider === "api"
            ? `开启后使用云端 Rerank API 对候选段落二次精排，显著提升跨视频问答精准度。${localEngineNote}`
            : rerankerNeedsDownload
              ? !fastembedAvailable
                ? "当前未安装本地 FastEmbed 运行时，可切换为「云端 API」重排序。"
                : "重排序模型尚未下载，下载前不能开启 reranking。"
              : "开启后将对检索到的资料进行二次精细筛选，提高回答准确度（响应时间略增）。"
        }
        headerAction={
          <WorkspaceToggleSwitch
            checked={effectiveEnabled}
            disabled={rerankerNeedsDownload}
            onChange={(value) => onChangeSetting("ragRerankEnabled", value)}
            ariaLabel="开启 RAG 重排序模型"
          />
        }
      >
        <WorkspaceSegmentedControl
          value={provider}
          ariaLabel="重排序引擎"
          options={[
            { id: "api", label: "云端 API" },
            {
              id: "fastembed",
              label: "本地 BGE",
              disabled: !fastembedAvailable && provider !== "fastembed",
              disabledReason: "当前为云端轻量版，未内置本地 FastEmbed 运行时。",
            },
          ]}
          onChange={(nextValue) => {
            testSeqRef.current += 1;
            setRerankTest({ status: "idle", message: "" });
            setRerankSave({ status: "idle", message: "" });
            onChangeSetting("ragRerankProvider", nextValue);
          }}
        />
      </WorkspaceSettingRow>

      {provider === "api" ? (
        <div className="flex flex-col gap-4 rounded-2xl border border-line bg-soft/30 p-5">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs font-semibold text-subtle">常用 Rerank 预设：</span>
            {CLOUD_RERANK_PRESETS.map((preset) => (
              <button
                key={preset.id}
                type="button"
                onClick={() => applyPreset(preset)}
                className="rounded-lg border border-line bg-surface px-2.5 py-1 text-xs font-semibold text-body transition-colors hover:border-accent/50 hover:text-accent"
              >
                {preset.label}
              </button>
            ))}
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="sm:col-span-2">
              <label className="mb-1 flex flex-wrap items-center gap-2 text-xs font-semibold text-strong">
                Rerank 完整接口地址
                <UnsavedBadge show={isDirty?.("ragRerankEndpoint")} />
              </label>
              <WorkspaceTextInput
                value={ui.ragRerankEndpoint || ""}
                aria-label="Rerank 完整接口地址"
                onChange={(nextValue) => onChangeSetting("ragRerankEndpoint", nextValue)}
                placeholder="https://api.siliconflow.cn/v1/rerank"
                className="w-full"
              />
            </div>

            <div className="sm:col-span-2">
              <label className="mb-1 flex flex-wrap items-center gap-2 text-xs font-semibold text-strong">
                重排序模型名称
                <UnsavedBadge show={isDirty?.("ragRerankModel")} />
              </label>
              <WorkspaceTextInput
                value={ui.ragRerankModel || ""}
                aria-label="重排序模型名称"
                onChange={(nextValue) => onChangeSetting("ragRerankModel", nextValue)}
                placeholder="BAAI/bge-reranker-v2-m3"
                className="w-full"
              />
            </div>

            <div className="sm:col-span-2">
              <label className="mb-1 flex flex-wrap items-center gap-2 text-xs font-semibold text-strong">
                Rerank API Key（仅存 .env）
                <UnsavedBadge show={Boolean(draftKey)} />
              </label>
              <div className="flex flex-col gap-2 sm:flex-row">
                <WorkspaceTextInput
                  value={ui.ragRerankApiKey || ""}
                  aria-label="Rerank API Key"
                  onChange={(nextValue) => onChangeSetting("ragRerankApiKey", nextValue)}
                  placeholder={
                    ui.ragRerankApiKeyMasked
                      ? `已保存：${ui.ragRerankApiKeyMasked}`
                      : "填写 RERANK_API_KEY"
                  }
                  type={showKey ? "text" : "password"}
                  className="w-full flex-1"
                />
                <button
                  type="button"
                  aria-label={showKey ? "隐藏 Rerank API Key" : "显示 Rerank API Key"}
                  disabled={revealLoading || (!hasSavedKey && !draftKey)}
                  onClick={() => void handleToggleReveal()}
                  className="shrink-0 whitespace-nowrap rounded-xl border border-line bg-surface px-3 py-2 text-xs font-semibold text-subtle transition-colors hover:text-strong disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {revealLoading ? "读取中..." : showKey ? "隐藏" : "显示"}
                </button>
              </div>
              <div className="mt-1.5 flex flex-wrap items-center gap-2 text-[11px] text-subtle">
                <StatusPill tone={hasSavedKey ? "success" : "subtle"}>
                  {hasSavedKey ? "已配置" : "未配置"}
                </StatusPill>
                <span className="break-all [overflow-wrap:anywhere]">
                  当前状态：{displayKeyStatus}
                </span>
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={rerankTest.status === "testing"}
              onClick={() => void handleTest()}
              className="rounded-xl border border-line bg-surface px-3.5 py-2 text-xs font-semibold text-body transition-colors hover:border-accent/50 hover:text-accent disabled:opacity-50"
            >
              {rerankTest.status === "testing" ? "测试中..." : "测试 Rerank 连接"}
            </button>
            <button
              type="button"
              onClick={() => void handleSave()}
              disabled={rerankTest.status === "testing" || rerankSave.status === "saving"}
              className="rounded-xl bg-accent px-4 py-2 text-xs font-bold text-on-accent transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {rerankSave.status === "saving" ? "保存中..." : "保存重排序配置"}
            </button>
          </div>

          <TestResultBar
            result={rerankTest}
            onClose={() => {
              testSeqRef.current += 1;
              setRerankTest({ status: "idle", message: "" });
            }}
          />
          <TestResultBar
            result={rerankSave}
            onClose={() => setRerankSave({ status: "idle", message: "" })}
          />
        </div>
      ) : rerankerNeedsDownload ? (
        <Callout tone={fastembedAvailable ? "neutral" : "warning"}>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <span>
              本地重排序模型：{reranker?.label ?? "bge-reranker-base"} ·{" "}
              {statusTextFor(reranker, downloadingRagModelKey)}
              {!fastembedAvailable ? "（当前包未内置本地引擎，可改用云端 API）" : ""}
            </span>
            {fastembedAvailable ? (
              rerankerDownloading ? (
                <div className="flex items-center gap-3">
                  <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-subtle">
                    <LoaderCircle
                      size={13}
                      className="animate-spin motion-reduce:animate-none"
                      aria-hidden="true"
                    />
                    {typeof reranker?.progress === "number"
                      ? `${Math.round(reranker.progress)}%`
                      : "下载中"}
                  </span>
                  <button
                    type="button"
                    onClick={() => onCancelRagModelDownload?.("reranker")}
                    className="text-xs font-semibold text-danger hover:underline"
                  >
                    取消下载
                  </button>
                </div>
              ) : (
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => onDownloadRagModel?.("reranker")}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-accent px-3 py-1.5 text-xs font-bold text-on-accent"
                  >
                    <Download size={13} aria-hidden="true" />
                    一键下载
                  </button>
                  <JumpLink onClick={() => onNavigate?.("runtime")}>前往下载管理</JumpLink>
                </div>
              )
            ) : (
              <button
                type="button"
                onClick={() => onChangeSetting("ragRerankProvider", "api")}
                className="rounded-xl bg-accent px-3 py-1.5 text-xs font-bold text-on-accent"
              >
                切换为云端 API
              </button>
            )}
          </div>
        </Callout>
      ) : (
        <Callout tone="success">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <span>本地重排序模型已就绪：{reranker?.label ?? "bge-reranker-base"}。</span>
            <JumpLink onClick={() => onNavigate?.("runtime")}>在本地环境与模型中管理</JumpLink>
          </div>
        </Callout>
      )}
    </>
  );
}
