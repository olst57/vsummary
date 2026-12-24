import { useEffect, useRef, useState } from "react";
import {
  isImeComposing,
  WorkspaceProviderSelect,
  WorkspaceSegmentedControl,
  WorkspaceSettingRow,
  WorkspaceTextInput,
  WorkspaceToggleSwitch,
} from "@alpha03123/vsummary-workspace-ui";
import { ArrowRight, LoaderCircle } from "lucide-react";
import { allowsEmptyLlmApiKey } from "../../model/localSetupHealth";
import { PROVIDER_OPTIONS, REASONING_EFFORT_OPTIONS } from "./settingsConfig";
import { SectionLabel, TestResultBar, UnsavedBadge } from "./settingsUi";

export function LlmSection({
  ui,
  isDirty,
  onChangeSetting,
  onSaveProviderSettings,
  onSelectProviderModel,
  onDiscoverProviderModels,
  onSaveApiKey,
  onRevealOpenaiApiKey,
  onTestProviderConnection,
  onOpenUsagePage,
  onCommitFields,
}) {
  const [providerTest, setProviderTest] = useState({ status: "idle", message: "" });
  const [keySaveResult, setKeySaveResult] = useState({ status: "idle", message: "" });
  const [showKey, setShowKey] = useState(false);
  const [revealedKey, setRevealedKey] = useState("");
  const [revealLoading, setRevealLoading] = useState(false);
  const [discovery, setDiscovery] = useState("idle");
  const [detectedModels, setDetectedModels] = useState([]);
  const [discoveryError, setDiscoveryError] = useState("");
  const mountedRef = useRef(true);
  const testSeqRef = useRef(0);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      testSeqRef.current += 1;
    };
  }, []);

  const isOllama = ui.llmProvider === "ollama";
  const keyOptional = allowsEmptyLlmApiKey(ui.llmProvider, ui.openaiBaseUrl);
  const hasSavedKey = Boolean(ui.hasOpenaiApiKey || ui.openaiApiKeyMasked);
  const draftKey = (ui.openaiApiKey || "").trim();
  const keyStatusText = hasSavedKey ? "已配置" : keyOptional ? "可选" : "未配置";
  const modelOptions = [...new Set([...detectedModels, ui.openaiModel].filter(Boolean))].map(
    (model) => ({ id: model, label: model }),
  );
  const displayKeyStatus = showKey
    ? draftKey || revealedKey || ui.openaiApiKeyMasked || "已配置"
    : draftKey
      ? ui.openaiApiKeyMasked || "待保存的新密钥"
      : ui.openaiApiKeyMasked || "已配置";

  const commitProviderFields = async () => {
    if (typeof onSaveProviderSettings !== "function") {
      onCommitFields?.(["openaiBaseUrl", "openaiModel"]);
      return;
    }
    try {
      const result = await onSaveProviderSettings();
      if (!mountedRef.current || result?.ok === false) return;
      onCommitFields?.(["openaiBaseUrl", "openaiModel"]);
    } catch {
      // Preserve dirty indicator on save failure.
    }
  };

  const handleToggleReveal = async () => {
    if (showKey) {
      setShowKey(false);
      return;
    }
    if (draftKey || revealedKey || typeof onRevealOpenaiApiKey !== "function") {
      setShowKey(true);
      return;
    }
    setRevealLoading(true);
    try {
      const value = await onRevealOpenaiApiKey();
      if (!mountedRef.current) return;
      if (typeof value === "string" && value) {
        setRevealedKey(value);
      }
      setShowKey(true);
    } finally {
      if (mountedRef.current) setRevealLoading(false);
    }
  };

  const handleSaveKey = async () => {
    if (providerTest.status === "testing") return;
    if (!draftKey) {
      setKeySaveResult({ status: "failed", message: "请先输入 API Key。" });
      return;
    }
    if (typeof onSaveApiKey === "function") {
      setKeySaveResult({ status: "saving", message: "正在保存 API Key..." });
      try {
        const result = await onSaveApiKey();
        if (!mountedRef.current) return;
        if (result?.ok === false) {
          setKeySaveResult({
            status: "failed",
            message: result.message || "API Key 保存失败",
          });
          return;
        }
        setRevealedKey("");
        onCommitFields?.(["openaiBaseUrl", "openaiModel"]);
        setKeySaveResult({ status: "success", message: "API Key 已保存（仅写入本机 .env）。" });
      } catch (error) {
        if (!mountedRef.current) return;
        setKeySaveResult({
          status: "failed",
          message: error instanceof Error ? error.message : "API Key 保存失败",
        });
      }
    }
  };

  const runProviderTest = async () => {
    if (typeof onTestProviderConnection !== "function") return;
    const seq = ++testSeqRef.current;
    setProviderTest({ status: "testing", message: "正在测试模型连接..." });
    const result = await onTestProviderConnection();
    if (!mountedRef.current || seq !== testSeqRef.current) return;
    setProviderTest({
      status: result?.ok ? "success" : "failed",
      message: result?.message ?? "模型连接测试失败",
    });
  };

  const handleToggleDiscovery = async () => {
    if (discovery === "ready") {
      setDiscovery("idle");
      setDetectedModels([]);
      setDiscoveryError("");
      return;
    }
    if (typeof onDiscoverProviderModels !== "function") return;
    setDiscovery("loading");
    setDiscoveryError("");
    try {
      const models = await onDiscoverProviderModels();
      if (!mountedRef.current) return;
      setDetectedModels(Array.isArray(models) ? models : []);
      setDiscovery("ready");
    } catch (error) {
      if (!mountedRef.current) return;
      setDiscovery("idle");
      setDiscoveryError(error instanceof Error ? error.message : "模型探测失败");
    }
  };

  return (
    <>
      <SectionLabel>接口与模型</SectionLabel>
      <WorkspaceSettingRow
        title="模型协议"
        description="选择模型服务商对接协议（第三方中转接口通常选择 openai）。"
      >
        <WorkspaceProviderSelect
          value={ui.llmProvider}
          ariaLabel="模型协议"
          options={PROVIDER_OPTIONS}
          onChange={(nextValue) => {
            testSeqRef.current += 1;
            setProviderTest({ status: "idle", message: "" });
            onChangeSetting("llmProvider", nextValue);
          }}
          className="w-full sm:w-[280px]"
        />
      </WorkspaceSettingRow>

      <WorkspaceSettingRow
        title={
          <span className="flex flex-wrap items-center gap-2">
            API 根地址
            <UnsavedBadge show={isDirty?.("openaiBaseUrl")} />
          </span>
        }
        description="自定义服务商的 API 基础 URL（留空则默认使用官方地址）。失焦 / 回车保存。"
      >
        <div className="w-full sm:w-[340px]">
          <WorkspaceTextInput
            value={ui.openaiBaseUrl}
            aria-label="API 根地址"
            onChange={(nextValue) => onChangeSetting("openaiBaseUrl", nextValue)}
            onBlur={() => void commitProviderFields()}
            onKeyDown={(event) => {
              if (isImeComposing(event)) return;
              if (event.key === "Enter") {
                event.preventDefault();
                void commitProviderFields();
              }
            }}
            placeholder="默认指向官方地址"
            className="w-full"
          />
        </div>
      </WorkspaceSettingRow>

      <WorkspaceSettingRow
        title={
          <span className="flex flex-wrap items-center gap-2">
            模型名称
            <UnsavedBadge show={isDirty?.("openaiModel")} />
          </span>
        }
        description="可探测当前可用模型并选择，或手动填写模型 ID。"
      >
        <div className="flex w-full flex-col gap-2 sm:w-[340px]">
          <div className="flex w-full flex-col gap-2 sm:flex-row sm:items-center">
            {discovery === "ready" ? (
              <WorkspaceProviderSelect
                value={ui.openaiModel}
                options={modelOptions}
                onChange={(nextValue) => {
                  if (typeof onSelectProviderModel === "function") {
                    void Promise.resolve(onSelectProviderModel(nextValue))
                      .then((result) => {
                        if (!mountedRef.current || result?.ok === false) return;
                        onCommitFields?.(["openaiModel"], { openaiModel: nextValue });
                      })
                      .catch(() => {
                        // Preserve dirty indicator on save failure.
                      });
                  } else {
                    onChangeSetting("openaiModel", nextValue);
                    onCommitFields?.(["openaiModel"], { openaiModel: nextValue });
                  }
                }}
                className="w-full min-w-0 flex-1"
                hideGroupLabels
                ariaLabel="模型名称"
              />
            ) : (
              <WorkspaceTextInput
                value={ui.openaiModel}
                aria-label="模型名称"
                onChange={(nextValue) => onChangeSetting("openaiModel", nextValue)}
                onBlur={() => void commitProviderFields()}
                onKeyDown={(event) => {
                  if (isImeComposing(event)) return;
                  if (event.key === "Enter") {
                    event.preventDefault();
                    void commitProviderFields();
                  }
                }}
                placeholder="gpt-5.4"
                className="w-full min-w-0 flex-1"
              />
            )}
            <button
              type="button"
              onClick={() => void handleToggleDiscovery()}
              disabled={discovery === "loading"}
              className="inline-flex h-10 shrink-0 items-center justify-center gap-2 rounded-xl border border-line px-3 text-xs font-bold text-body transition-colors hover:bg-muted disabled:cursor-not-allowed disabled:opacity-50"
            >
              {discovery === "loading" ? (
                <LoaderCircle size={15} className="animate-spin motion-reduce:animate-none" aria-hidden="true" />
              ) : discovery === "ready" ? (
                "手动填写"
              ) : (
                "探测模型"
              )}
            </button>
          </div>
          {discoveryError ? (
            <p className="text-xs font-semibold text-danger">{discoveryError}</p>
          ) : null}
        </div>
      </WorkspaceSettingRow>

      <SectionLabel className="pt-2">凭证与测试</SectionLabel>
      {!isOllama ? (
        <WorkspaceSettingRow
          title={
            <span className="flex flex-wrap items-center gap-2">
              API Key
              <UnsavedBadge show={Boolean(draftKey)} />
            </span>
          }
          description={
            keyOptional
              ? "本地/兼容服务通常无需 API Key；若你的本地代理要求鉴权仍可填写。"
              : "访问大语言模型服务所需的授权 API 密钥，仅写入本机 .env。"
          }
          contentClassName="2xl:w-full 2xl:flex-1 2xl:shrink"
        >
          <div className="w-full min-w-0 max-w-full rounded-2xl border border-line bg-surface px-4 py-3">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <div className="min-w-0">
                <p className={`text-sm font-semibold ${hasSavedKey ? "text-success" : "text-subtle"}`}>
                  {keyStatusText}
                </p>
                {hasSavedKey || draftKey ? (
                  <p className="mt-1 max-w-full break-all text-xs text-subtle [overflow-wrap:anywhere]">
                    当前状态：{displayKeyStatus}
                  </p>
                ) : null}
              </div>
              <button
                type="button"
                aria-label={showKey ? "隐藏 API Key" : "显示 API Key"}
                onClick={() => void handleToggleReveal()}
                disabled={revealLoading || (!hasSavedKey && !draftKey)}
                className="w-full rounded-xl border border-line px-3 py-2 text-xs font-bold text-subtle transition-colors hover:bg-muted disabled:cursor-not-allowed disabled:opacity-50 sm:w-auto"
              >
                {revealLoading ? "读取中..." : showKey ? "隐藏" : "显示"}
              </button>
            </div>
            <WorkspaceTextInput
              type={showKey ? "text" : "password"}
              value={ui.openaiApiKey}
              aria-label="API Key"
              onChange={(nextValue) => onChangeSetting("openaiApiKey", nextValue)}
              onKeyDown={(event) => {
                if (isImeComposing(event)) return;
                if (event.key === "Enter") {
                  event.preventDefault();
                  void handleSaveKey();
                }
              }}
              placeholder={
                hasSavedKey
                  ? "输入新 Key 以覆盖现有配置"
                  : keyOptional
                    ? "可选（本地服务通常无需 API Key）"
                    : "sk-..."
              }
              className="mt-3 w-full min-w-0"
            />
            <div className="mt-3 flex justify-end">
              <button
                type="button"
                onClick={() => void handleSaveKey()}
                disabled={!draftKey || providerTest.status === "testing"}
                className="w-full rounded-xl bg-inverse px-4 py-2 text-xs font-bold text-on-inverse transition-colors hover:bg-inverse/90 disabled:cursor-not-allowed disabled:opacity-50 sm:w-auto"
              >
                保存 Key
              </button>
            </div>
            <TestResultBar
              className="mt-3"
              result={keySaveResult}
              onClose={() => setKeySaveResult({ status: "idle", message: "" })}
            />
          </div>
        </WorkspaceSettingRow>
      ) : null}

      <WorkspaceSettingRow title="连接测试" description="发起一次轻量模型请求以校验地址、模型名与密钥。">
        <div className="w-full sm:w-[340px]">
          <button
            type="button"
            aria-label="测试模型连接"
            onClick={() => void runProviderTest()}
            disabled={providerTest.status === "testing"}
            className="w-full rounded-xl bg-accent px-4 py-2.5 text-xs font-bold text-on-accent transition-colors hover:bg-accent/90 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {providerTest.status === "testing" ? "测试中..." : "测试"}
          </button>
          <TestResultBar
            className="mt-3"
            result={providerTest}
            onClose={() => {
              testSeqRef.current += 1;
              setProviderTest({ status: "idle", message: "" });
            }}
          />
        </div>
      </WorkspaceSettingRow>

      <SectionLabel className="pt-2">推理与能力</SectionLabel>
      <WorkspaceSettingRow
        title="思考强度"
        description="控制对话与默认内容生成的思考深度（也可在「总结与生成」中为生成任务单独覆盖；日常建议「无」或「低」）。"
      >
        <WorkspaceSegmentedControl
          value={ui.reasoningEffort}
          ariaLabel="思考强度"
          options={REASONING_EFFORT_OPTIONS}
          onChange={(nextValue) => onChangeSetting("reasoningEffort", nextValue)}
        />
      </WorkspaceSettingRow>

      <WorkspaceSettingRow
        title="联网搜索"
        description="开启后，Agent 仅在本地内容缺失或你明确要求联网时才会使用联网搜索。需要当前模型或供应商支持联网搜索。"
      >
        <WorkspaceToggleSwitch
          checked={ui.webSearchEnabled}
          onChange={(value) => onChangeSetting("webSearchEnabled", value)}
          ariaLabel="联网搜索"
        />
      </WorkspaceSettingRow>

      {typeof onOpenUsagePage === "function" ? (
        <WorkspaceSettingRow title="API 用量统计" description="查看真实 token 用量、供应商与模型分布。">
          <button
            type="button"
            onClick={onOpenUsagePage}
            className="rounded-xl bg-accent px-4 py-2.5 text-sm font-bold text-on-accent shadow-sm transition-colors hover:bg-accent/90"
          >
            打开用量统计
            <ArrowRight size={14} className="ml-1 inline" aria-hidden="true" />
          </button>
        </WorkspaceSettingRow>
      ) : null}
    </>
  );
}
