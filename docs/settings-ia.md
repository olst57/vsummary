# VSummary 设置页信息架构（现状快照）

> **文档定位**：记录当前分支上「控制中心」设置页的**真实信息架构**，作为维护、评审与后续 Phase 2 扩展的单一事实来源（现状）。
>
> **快照日期**：2026-12-13
> **基准分支**：`feat/desktop-shell-m1`
> **主实现文件**：`src/frontend/src/local-features/workspace/ui/WorkspaceSettingsPanel.jsx`（容器壳层）+ `src/frontend/src/local-features/workspace/ui/settings/*`（12 个模块化子文件）
>
> **范围**：仅覆盖「控制中心」设置面板；用量页（`WorkspaceUsagePage`）与导入弹窗（`WorkspaceImportModal`）不在本文范围。

---

## 1. 涉及文件

| 文件 | 职责 |
| --- | --- |
| `src/frontend/src/local-features/workspace/ui/WorkspaceSettingsPanel.jsx` | 控制中心容器壳层、侧栏分组导航、粘性页头、草稿脏状态追踪、全局确认弹层（恢复默认 / 确认更新） |
| `src/frontend/src/local-features/workspace/ui/settings/settingsConfig.js` | 方案 A 四组 7 Tab 定义、旧 Tab ID 兼容映射（`resolveSettingsTabTarget`）、健康项跳转目标、全量选项常量、Phase 2 扩展包预览元数据 |
| `src/frontend/src/local-features/workspace/ui/settings/settingsUi.jsx` | 统一原子组件：`PageHeading`、`SectionLabel`、`UnsavedBadge`、统一可关闭 `TestResultBar`（含关闭焦点恢复）、`StatusPill`、`Callout`、`JumpLink` |
| `src/frontend/src/local-features/workspace/ui/settings/SetupTab.jsx` | `setup` 快速配置页（健康总览、3 套运行模式预设、就绪单行紧凑卡、未完成云端纯跳转卡、本地下载快捷卡、推理建议跳转） |
| `src/frontend/src/local-features/workspace/ui/settings/GeneralTab.jsx` | `general` 常规与显示页（主题、关键收获、GPU 过渡动画、桌面窗口关闭行为） |
| `src/frontend/src/local-features/workspace/ui/settings/SummaryTab.jsx` | `summary` 总结与生成页（输出语言、自动生成含 `study_plan`、配图、多模态与折叠高级项） |
| `src/frontend/src/local-features/workspace/ui/settings/ChatTab.jsx` | `chat` 对话与检索偏好页（回复长度、上下文大小、对话偏好、RAG 证据数量与向量/重排就绪摘要联动） |
| `src/frontend/src/local-features/workspace/ui/settings/ProvidersTab.jsx` | `providers` 模型与接口页（标准横向 `tablist`，聚合大模型 `llm`、语音转写 `asr`、向量与重排 `rag` 三个子栏） |
| `src/frontend/src/local-features/workspace/ui/settings/LlmSection.jsx` | `providers#llm` 大模型接口表单（18 供应商含 5 个本地供应商、模型探测、Key 显隐与显式保存、连接测试、思考强度、联网搜索、用量统计入口） |
| `src/frontend/src/local-features/workspace/ui/settings/AsrSection.jsx` | `providers#asr` 语音转写表单（供应商切换、转写模式、本地语音模型状态、阿里云百炼堆叠卡片含 `paraformer-v2` / `paraformer-8k-v2`） |
| `src/frontend/src/local-features/workspace/ui/settings/RagSections.jsx` | `providers#rag` 向量化与重排序表单（云端预设、Key 显隐、向量维度探测与一键回填、按区显式保存、Rerank 头部开关槽） |
| `src/frontend/src/local-features/workspace/ui/settings/RuntimeTab.jsx` | `runtime` 运行环境与模型页（本地推理总览、3 张等高状态卡、3 张 Phase 2 扩展预览卡、云端轻量降噪与可折叠只读模型清单、本地离线模型资产管理、HF 镜像） |
| `src/frontend/src/local-features/workspace/ui/settings/ModelCards.jsx` | 语音转写模型卡片（按模型隔离下载进度与二步确认）与 RAG 检索模型卡片 |
| `src/frontend/src/local-features/workspace/ui/settings/SystemTab.jsx` | `system` 更新与数据页（互斥增量更新 / 完整安装包提示 + 旧版数据迁移 `WorkspaceLegacyMigrationPanel`） |
| `src/frontend/src/local-features/workspace/ui/WorkspaceLegacyMigrationPanel.jsx` | 旧版数据迁移面板（切换硬链接转换重跑 inspect 时保留手动 `includeData` 勾选） |
| `src/frontend/src/local-features/workspace/ui/LocalPanels.jsx` | 挂载设置面板，注入 `initialTab` 与全部 actions |
| `src/frontend/src/local-features/workspace/model/localSetupHealth.js` | 「快速配置」健康检查项与 `requiredItems` / `advisories` 跳转目标（`tab` + `section`）；同时供 `LocalSetupBanner` 与 `LocalHealthBadge` 复用 |
| `src/frontend/src/local-features/workspace/model/workspaceSettingsActions.js` | `onChangeSetting` 的保存语义、深链入口 `openSettingsPanel` |
| `src/frontend/src/local-features/api/localWorkspaceApi.js` | UI 字段 ↔ `/api/settings` snake_case 载荷映射 |
| `src/frontend/src/local-features/workspace/model/localUiSettings.js` | UI 设置的默认值 |
| `src/frontend/src/local-features/workspace/model/localUiNormalizer.js` | 设置值规范化与运行时能力字段兼容（含 `study_plan` 与 75 个 `llmProvider` 白名单） |
| `src/frontend/packages/workspace-ui/src/workspace/ui/shared/WorkspaceSettingsControls.jsx` | `WorkspaceSettingRow`（含 `headerAction` 槽）、`WorkspaceProviderSelect`（键盘导航）、`WorkspaceSegmentedControl`、`WorkspaceSelect` 等共享控件 |
| `tests/frontend/workspaceSettingsTabs.test.jsx` | 7 Tab 分组导航、APG 键盘导航（主纵栏 + `providers` 横栏）、旧 ID 别名兼容、ASR 保存与 `paraformer-8k-v2`、云端 RAG 与轻量运行时状态 |
| `tests/frontend/workspaceSettingsKeylessLocal.test.jsx` | 无 Key 本地供应商、API Key 行可见性、Setup 未配置纯跳转至 `providers#llm` |
| `tests/frontend/workspaceSettingsKeyInputs.test.jsx` | ASR Key 草稿与显式保存、LLM Key 编辑器保活、失焦隐式保存、重置确认 Esc |
| `tests/frontend/workspaceSettingsDownloadProgress.test.jsx` | `setup` 页与 `runtime` / `providers#asr` 页下载进度的归属隔离 |
| `tests/frontend/workspaceSettingsAsrSave.test.js` | ASR 隐式 / 显式保存、乱序响应防护、`asrCloudModel` 选择持久化 |
| `tests/frontend/workspaceSettingsDrafts.test.js` | `preserveDrafts` 密钥草稿保护（OpenAI / ASR / RAG Key） |
| `tests/frontend/localSetupHealth.test.js` | 健康检查项判定与新跳转目标（`providers#llm` / `providers#asr` / `providers#rag` / `runtime`） |

---

## 2. 全局框架

- **面板标题**：侧栏顶部眉标 `Preferences`，主标题 `控制中心`。
- **面板形态**：模态「控制中心」，左栏固定 `250px` 四组导航，右栏内容区（`max-w-5xl` 面板内 `max-w-3xl` 内容），面板高度 `80vh`；右侧顶部采用统一紧凑粘性页头，合并当前 Tab 标题、副标题与右上角关闭按钮（`title="关闭（Esc）"`）。
- **运行时能力门控**：`fasterWhisperAvailable`、`gpuEmbeddingAvailable`、`fastembedAvailable`、`onnxruntimeAvailable` 与 `unavailableReason` 来自 `ui.runtimeCapabilities`；`isCloudLiteRuntime = !fasterWhisperAvailable && !fastembedAvailable`，用于预设卡、「当前包」标签、`providers` 禁用说明与 `runtime` 降噪展示。
- **无障碍语义**：
  - 侧栏主导航：纵向 `tablist`（`aria-orientation="vertical"`），每个 Tab 使用 `settings-tab-<id>` / `settings-tabpanel-<id>` 关联，单一 roving `tabIndex`，`ArrowUp` / `ArrowDown` 循环切换，`Home` / `End` 跳首尾。
  - `providers` 子栏：标准横向 `tablist`（`aria-orientation="horizontal"`），支持 `ArrowLeft` / `ArrowRight` / `Home` / `End` 循环切换。
  - `WorkspaceProviderSelect`：原生支持 `ArrowDown` / `ArrowUp` / `Home` / `End` / `Escape` 键盘导航并恢复触发按钮焦点。
- **默认落点与深链兼容**：
  - `initialTab` 默认 `general`；若 `initialTab === "general"` 且 `setupHealth.missingRequiredCount > 0`，自动落到 `setup`。
  - 支持 `providers#llm` / `providers#asr` / `providers#rag` 深链语法，同时向后兼容旧 Tab ID：`keys → providers#llm`、`ai → summary`、`rag → chat`、`network → runtime`、`update → system`、`misc → general`。
- **统一状态反馈**：
  - 所有连接测试与显式保存结果统一使用可关闭的 `TestResultBar`（关闭按钮恢复触发焦点）。
  - 所有草稿态输入（`openaiBaseUrl`、`openaiModel`、`hfEndpoint`、`asrBaseUrl`、`ragEmbedding*`、`ragRerank*`）在相对已提交值有修改时展示 `UnsavedBadge`（「未保存更改」）。
  - 保存失败继续走全局 `load_failed` → `WorkspaceErrorBanner` 浮动层（`z-[90]`）。
- **滚动与 Esc 行为**：所有 Tab 共用一个滚动容器，切换 Tab 或子栏时回到顶部；`Esc` 优先关闭二级确认层（恢复默认 / 确认更新 / 模型下载确认），否则关闭整个控制中心。
- **侧栏底部**：`恢复默认设置`（危险操作，二次确认弹层带独立焦点陷阱；覆盖 `settings.toml`，不改 `.env`）。

---

## 3. Tab 总览（方案 A：4 组 7 Tab）

| # | 分组 | id | 名称 | 图标（lucide） | 角标逻辑 |
| --- | --- | --- | --- | --- | --- |
| 1 | *(顶部独立)* | `setup` | 快速配置 | `HeartPulse` | 下载中脉冲蓝标（`downloadingCount > 0`）/ 必配缺失数黄标 / 性能建议黄点 / 全就绪绿点 |
| 2 | 偏好与功能 | `general` | 常规与显示 | `Settings2` | — |
| 3 | 偏好与功能 | `summary` | 总结与生成 | `Sparkles` | — |
| 4 | 偏好与功能 | `chat` | 对话与检索 | `MessageSquareText` | — |
| 5 | 模型与算力 | `providers` | 模型与接口 | `KeyRound` | 子栏（大模型 / 语音转写 / 向量与重排）各自显示就绪状态徽标 |
| 6 | 模型与算力 | `runtime` | 运行环境与模型 | `Cpu` | — |
| 7 | 系统 | `system` | 更新与数据 | `RefreshCw` | — |

Tab 分组定义与顺序位于 `settings/settingsConfig.js`（`SETTINGS_TAB_GROUPS` / `SETTINGS_TABS`）。

---

## 4. Tab 明细

### 4.1 `setup` 快速配置（`SetupTab.jsx`）

页面标题：**快速配置** —— 「自动汇总使用 VSummary 所需的全部必填项与速度建议，一站完成初始化。」

状态徽标取值为 `已就绪` / `下载中` / `检查中` / `必填未完成`。

| 区块 | 内容 | 控件 / 条件 |
| --- | --- | --- |
| 健康总览卡 | 必配项完成数 / 总数、百分比、状态图标、进度条 | 只读；状态色随缺失 / 下载中 / 建议 / 就绪变化 |
| 运行模式预设 | ① 云端极速模式（推荐）② 混合模式（CPU 检索）③ 全本地加速 | 3 张卡片；②在 `fastembed` 不可用时禁用，③在 `faster-whisper` 或 `fastembed` 不可用时禁用；右上角显示「当前包：云端轻量运行时 / 完整本地运行时」 |
| 必填配置项 · 大模型接口 | 就绪态：单行紧凑卡（状态 + 摘要 + `测试连接` + `详细设置`）；未就绪态：纯跳转卡（无内联表单） | `前往配置大模型接口 →` 跳 `providers#llm`；测试结果使用统一 `TestResultBar` |
| 必填配置项 · 语音转写 | 就绪态：单行紧凑卡（无冗余测试按钮）；未就绪态：云端为纯跳转卡，本地提供一键下载与改用云端按钮 | 云端未配置 → `前往配置阿里云百炼 ASR →`（跳 `providers#asr`）或 `改用本地 Faster-Whisper`；本地未下载 → `一键下载 Faster-Whisper（推荐模型）` / `改用阿里云百炼`；无本地运行时 → `改用阿里云百炼（云端免下载）` / `查看运行环境`（跳 `runtime`） |
| 必填配置项 · 知识检索 | 就绪态：单行紧凑卡（云端模式提供 `测试连接` + 维度不一致一键回填保存）；未就绪态：云端收敛为纯跳转卡，本地提供一键下载与镜像快捷跳转 | 云端未配置 → `前往配置云端向量服务 →`（跳 `providers#rag`）；无本地引擎 → `切换为云端 Embedding API（推荐）` / `查看运行环境`（跳 `runtime`）；本地未下载 → `一键下载向量模型` / `改用云端 Embedding API` / `切 HuggingFace 镜像`（跳 `runtime`）；下载中 → 进度条 + `取消下载` |
| 运行健康与速度建议 | 当前包含「思考强度」建议 | 警告时提供 `一键设为「低」` / `设为「无」` 以及 `前往调整 →`（跳 `providers#llm`） |

> 设计约束：所有云端凭据与表单统一收口至 `providers` 页，避免 `setup` 页与 `providers` 页维护两套重复表单造成字段或保存语义漂移。

### 4.2 `general` 常规与显示（`GeneralTab.jsx`）

页面标题：**常规与显示** —— 「管理界面主题、基础展示项与桌面窗口行为。」

| 选项 | 控件 | 设置键 / 备注 |
| --- | --- | --- |
| 深色模式 | 分段：跟随系统 / 浅色 / 深色 | `theme` |
| 显示关键收获 | 开关 | `showTakeaways` |
| 过渡动画 GPU 加速 | 开关 | 存 `localStorage`（`readGpuMotionPreference` / `writeGpuMotionPreference`），不进 `settings.toml` |
| 关闭窗口 | 分段：最小化到托盘 / 完全退出 | 原 `misc` 页合入；桌面端走 `desktopBridge` IPC 持久化，非桌面端用 `localStorage` 兜底 |

### 4.3 `summary` 总结与生成（`SummaryTab.jsx`）

页面标题：**总结与生成** —— 「控制视频总结输出语言、自动产物、配图与多模态分析参数。」

| 区块 | 选项 | 控件 / 条件 |
| --- | --- | --- |
| 生成 | 输出语言 | 分段：跟随视频 / 简体中文 / English（`outputLanguage`） |
| 生成 | 自动生成 | 多选：思维导图 / 知识卡片 / 视频课件 / **学习计划（`study_plan`）** |
| 配图 | 逐字稿配图 | 分段：不生成 / 生成截图（`chapterVisualMode`） |
| 配图 | AI 概括配图 | 分段：关闭 / 自动配图（`noteVisualMode`） |
| 多模态 | AI 概括多模态 | 开关（`aiSummaryMultimodalEnabled`） |
| 高级设置（折叠 `WorkspaceAdvancedSettings`） | AI 概括多模态质量 | 数字输入（`maxVisualInputImages`）；仅多模态开启时显示 |
| 高级设置 | AI 概括配图上限 | 数字输入（`noteMaxImages`） |
| 高级设置 | 思维导图多模态输入 | 分段：关闭 / 标准（依赖多模态开关）/ 精细（`mindmapVisualInput`） |
| 高级设置 | 知识卡片多模态输入 | 同上（`cardsVisualInput`） |
| 高级设置 | 视频并行处理数 | 数字输入（`videoGenerationConcurrency`） |

### 4.4 `chat` 对话与检索（`ChatTab.jsx`）

页面标题：**对话与检索** —— 「控制对话回复风格、上下文长度与知识检索证据策略。」

| 区块 | 选项 | 控件 |
| --- | --- | --- |
| 对话行为 | 回复长度 | 分段：短 / 中 / 长（`answerDetailLevel`） |
| 对话行为 | 上下文大小 | 数字输入（`windowTokens`） |
| 对话行为 | 对话偏好 | 多行文本（`talkCustomPrompt`） |
| 知识检索偏好 | 检索硬件引擎 | 分段：CPU / GPU（不可用时禁用）/ 自动（`ragEmbeddingDevice`）；仅本地 FastEmbed |
| 知识检索偏好 | RAG 证据数量 | 数字输入（`ragMaxHits`），卡片底部展示当前向量/重排就绪摘要与 `前往向量与重排 →`（跳 `providers#rag`） |

### 4.5 `providers` 模型与接口（`ProvidersTab.jsx` + 3 个子区）

页面标题：**模型与接口** —— 「集中管理大模型、语音转写与向量重排接口及 API 密钥。」

顶部采用横向 `tablist` 切换三个子栏，每项展示图标、名称与状态徽标：

#### 4.5.1 `providers#llm` 大模型接口（`LlmSection.jsx`）

| 选项 | 控件 | 备注 |
| --- | --- | --- |
| 模型协议 | 供应商下拉（18 项，分三组，支持键盘导航） | 官方（7）：openai / anthropic / gemini / deepseek / xai / mistral / volcengine；平台（6）：azure / vertex_ai / bedrock / groq / perplexity / openrouter；本地（5）：ollama / lm_studio / **hosted_vllm** / **xinference** / **oobabooga** |
| API 根地址 | 文本输入 + `UnsavedBadge` | 失焦/回车保存（不提交 Key） |
| 模型名称 | 文本输入（带 `UnsavedBadge`），或探测成功后的下拉选择 + `探测模型` 按钮 | `探测模型` 下拉选中立即保存，可切换回手动填写 |
| API Key | 状态行 + 显示/隐藏（异步 `onRevealOpenaiApiKey`）+ 输入框/文本域 + `保存 Key` | Ollama 下隐藏；本地/回环地址可免 Key |
| 连接测试 | `测试` 按钮 + 统一可关闭 `TestResultBar` | 含竞态请求序号与卸载守卫 |
| 思考强度 | 分段：无 / 低 / 中 / 高 | `reasoningEffort` |
| 联网搜索 | 开关 | `webSearchEnabled` |
| API 用量统计 | `打开用量统计` 按钮 | 关闭设置面板并打开用量页 |

#### 4.5.2 `providers#asr` 语音转写（`AsrSection.jsx`）

| 选项 | 控件 / 条件 | 备注 |
| --- | --- | --- |
| 语音识别供应商 | 分段：本地 faster-whisper（运行时不支持时禁用并提示）/ 本地 whisper.cpp / 阿里云百炼 | `asrProvider` |
| 转写模式 | 分段：极速 / 平衡 / 高精度(建议) | 仅 `faster_whisper` |
| 本地语音模型 | 当前已选模型状态与模型选择/下载列表 + `前往运行环境管理模型 →`（跳 `runtime`） | 仅非云端 provider |
| 阿里云百炼 ASR | 堆叠卡片：模型下拉（`paraformer-v2（通用推荐）` / `paraformer-8k-v2（8kHz 语音）`）、API 地址（失焦/回车隐式保存，带 `UnsavedBadge`）、API Key（状态行 + 异步显示/隐藏 + 显式 `保存`）、`测试 ASR 连接` + 统一 `TestResultBar` | 仅 `aliyun_bailian` |

#### 4.5.3 `providers#rag` 向量与重排（`RagSections.jsx`）

| 区块 | 控件 / 内容 | 备注 |
| --- | --- | --- |
| 向量化引擎（Embedding） | 分段：云端 API / 本地 FastEmbed（未安装时禁用，当前已选中除外） | 无本地运行时展示提示卡与 `切换为云端 API` 按钮 |
| 云端 Embedding 表单 | 常用预设（硅基流动 bge-m3 / 阿里云百炼 v3 / OpenAI 3-small）、完整接口地址 / 模型名称 / 向量维度（可选，带 `UnsavedBadge`）、API Key（状态行 + 异步显示/隐藏 + 仅存 `.env`）、`测试 Embedding 连接`（支持 `detectedDimensions` 探测与一键回填）、`保存向量配置`、统一 `TestResultBar` | 显式保存仅提交 Embedding 相关 Key |
| 开启 RAG 重排序模型 | `WorkspaceSettingRow` 使用 `headerAction` 槽渲染右上角总开关（与下方控件纵向堆叠不重叠）+ 分段：云端 API / 本地 BGE + 本地模型未下载时提供 `下载重排序模型` / `前往运行环境 →` | `rerankerNeedsDownload` 时禁用总开关 |
| 云端 Rerank 表单 | 常用预设（硅基流动 / Jina AI）、完整接口地址 / 模型名称（带 `UnsavedBadge`）、API Key（状态行 + 异步显示/隐藏 + 仅存 `.env`）、`测试 Rerank 连接`、`保存重排序配置`、统一 `TestResultBar` | 显式保存仅提交 Rerank 相关 Key |

### 4.6 `runtime` 运行环境与模型（`RuntimeTab.jsx` + `ModelCards.jsx`）

页面标题：**运行环境与模型** —— 「查看本地推理运行时能力、配置下载镜像并管理全部离线模型资产。」

| 区块 | 内容 |
| --- | --- |
| 本地推理运行环境总览 | 标题区 + 不换行平台/加速器徽标（如 `WIN32 · CPU`）；三张单行等高状态卡：本地检索 · FastEmbed、本地转写 · Whisper、ONNX 运行时（CUDA / CPU / 未安装） |
| Phase 2 运行时扩展预留 | 3 张预览卡：`FastEmbed CPU 检索（~85 MB）`、`Faster-Whisper CPU 推理（ctranslate2）（~105 MB）`、`NVIDIA CUDA 加速套件（~460 MB）` |
| 下载镜像设置 | HuggingFace 镜像地址文本输入（失焦/回车保存，带 `UnsavedBadge`）；默认 `https://hf-mirror.com` |
| 离线模型资产（云端轻量包） | 1 条中性 `info` 说明 + 可折叠 `<details>`「离线模型资产（只读预览）」，内含 `改用云端转写`（跳 `providers#asr`）与 `改用云端向量与重排`（跳 `providers#rag`）链接 |
| 离线模型资产（完整本地包） | 统一归口展示语音转写模型列表（`WhisperModelCard`，支持按模型隔离进度与二步确认）与知识检索 RAG 模型列表（`RagModelCard`） |

### 4.7 `system` 更新与数据（`SystemTab.jsx` + `WorkspaceLegacyMigrationPanel.jsx`）

页面标题：**更新与数据** —— 「管理应用版本更新与旧版 VSummary 数据迁移。」

| 区块 | 内容 |
| --- | --- |
| 当前版本与检查更新 | 版本徽标（安装版含 variant；`source` 时显示 `v.Source`）；非 `source` 时显示 `检查更新` 按钮；面板挂载时自动检查一次 |
| 增量更新 / 完整安装包（严格互斥） | 优先显示 `需要完整安装包`（`requiresFullPackage`，含 `fullPackageUrl` 下载链接）；否则在 `status === "available" && canApply` 时显示 `发现 <latestVersion>` 与 `更新` 按钮 → 确认弹层 → 准备完成后倒计时重启 |
| 更新状态 | `正在准备更新` / `更新准备完成`（只读状态行） |
| 旧版数据迁移 | `WorkspaceLegacyMigrationPanel`（位于分隔线 `border-t border-line/70` 下方）：选择旧版目录、候选目录、系列预览、同时迁入 `data` 文件（重跑 `inspect` 时保留用户手动勾选）、跨卷硬链接转复制开关（开启后保持可见）、清理确认、开始/暂停/继续/刷新视频库与轮询恢复 |

---

## 5. 跨页联动关系（调整时必须同步）

| 联动点 | 位置 | 说明 |
| --- | --- | --- |
| 健康检查跳转目标 | `src/frontend/src/local-features/workspace/model/localSetupHealth.js` | `requiredItems`：`llm → providers#llm`、`asr → providers#asr`（云端/本地配置）或 `runtime`、`rag → providers#rag`（云端）或 `runtime`（本地下载）；`advisories`：`reasoning_effort → providers#llm`（已由 `SetupTab` 消费并渲染跳转按钮） |
| 健康判定共享 | `src/frontend/src/local-features/workspace/model/localSetupHealth.js` | `LocalSetupBanner`、`LocalHealthBadge`、`WorkspaceSettingsPanel` 三处共用 `evaluateLocalSetupHealth` |
| 外部深链 | `src/frontend/packages/workspace-ui/src/workspace/ui/WorkspacePage.jsx` | 分别打开 `runtime`（模型/下载）、`runtime`（本地转写）、`system`（更新） |
| 外部深链 | `src/frontend/src/local-features/workspace/localHost.jsx` | 引导页 `LocalSetupBanner` → `setup`；健康徽标 → `setup`；版本徽标 → `system` |
| 外部深链 | `src/frontend/src/local-features/workspace/ui/LocalStatusBar.jsx` | `setup` |
| 外部入口 | `src/frontend/packages/workspace-ui/src/workspace/ui/WorkspaceCommandPalette.jsx` | 命令面板打开设置，未传参 → 默认 `general`（必配未就绪时自动落到 `setup`） |
| 旧 Tab ID 兼容 | `src/frontend/src/local-features/workspace/ui/settings/settingsConfig.js` | `resolveSettingsTabTarget` 自动将 `keys` / `ai` / `rag` / `network` / `update` / `misc` 映射至新 Tab/子栏 |
| 回归测试 | `tests/frontend/workspaceSettings*.test.*`、`tests/frontend/localSetupHealth.test.js`、`tests/frontend/features/workspace/ui/WorkspaceLegacyMigrationPanel.test.jsx` | 覆盖 7 Tab 键盘导航、无 Key 本地供应商、Key 草稿/显式保存、下载进度归属、ASR 保存与 `paraformer-8k-v2`、健康检查跳转与旧版迁移勾选保留 |

---

## 6. 设置持久化语义（改选项时必须遵守）

| 类别 | 键 | 行为 |
| --- | --- | --- |
| 即时保存 | 多数非文本设置（`settings` 域） | `onChangeSetting` 直接 `PUT /api/settings` |
| 供应商切换 | `llmProvider` | 立即 `PUT /api/provider-settings` |
| 供应商文本草稿 | `openaiBaseUrl`、`openaiModel`、`hfEndpoint` | 仅改本地草稿（展示 `UnsavedBadge`），失焦/回车或显式保存时提交；`openaiModel` 经「探测模型」下拉选择时立即保存 |
| ASR 文本草稿 | `asrBaseUrl` | 失焦/回车触发隐式保存（不提交 Key） |
| RAG 云端草稿 | `ragEmbeddingEndpoint`、`ragEmbeddingModel`、`ragEmbeddingDimensions`、`ragEmbeddingApiKey`、`ragRerankEndpoint`、`ragRerankModel`、`ragRerankApiKey` | 仅草稿，由 `保存向量配置` / `保存重排序配置` 按区显式提交 |
| 防抖保存 | `talkCustomPrompt`、`maxVisualInputImages`、`noteMaxImages`、`videoGenerationConcurrency`、`windowTokens`、`ragMaxHits` | 450ms 防抖后保存 |
| 密钥 | `openaiApiKey`、`asrApiKey`、`ragEmbeddingApiKey`、`ragRerankApiKey` | 只有显式「保存」动作会写入；隐式保存一律发 `null`，避免半截草稿覆盖已存 Key；明文只落 `.env` |
| 本地偏好 | GPU 过渡动画、关闭窗口行为 | `localStorage` / 桌面壳 IPC，不进 `settings.toml` |

后端映射：`localWorkspaceApi.js` 的 `updateWorkspaceSettings` ↔ `UpdateWorkspaceSettingsRequest` / `WorkspaceSettingsResponse` ↔ `src/backend/video_summary/infrastructure/config/settings_service.py` / `settings.py`；`updateProviderSettings` ↔ `ProviderSettingsResponse` ↔ `.env`。

### 6.1 保存门控与例外

- `ragEmbeddingProvider → openai_compatible`、`ragRerankProvider → api`、`ragRerankEnabled → true`（api 模式）在云端配置不完整时只改草稿，避免提前触发 400。
- `asrProvider → faster_whisper` 与 `ragEmbeddingDevice → gpu` 是双层门控：UI 选项在能力不可用时禁用，同时 action 层也会拒绝并提示 `unavailableReason`。
- `asrProvider` 切换到非云端 provider 会先重新加载模型列表，失败则中止切换；`asrModelQuality` / `transcriptionMode` 保存后也会按 `ASR_MODEL_RELOAD_KEYS` 重新加载模型列表。
- 显式保存入口：`onSaveProviderSettings`、`onSaveApiKey`、`onSaveAsrSettings({ includeAsrApiKey })`、`onSaveRagSettings({ includeRagEmbeddingApiKey, includeRagRerankApiKey, overrides })`；隐式保存的密钥字段一律传 `null`。

### 6.2 未暴露为 UI 的设置项

以下键存在于 `localUiSettings.js` 默认值与 `PUT /api/settings` 载荷中，但当前控制中心没有对应行：

| 键 | 默认值 | 说明 |
| --- | --- | --- |
| `transcriptEnhancementEnabled` | `true` | 逐字稿增强开关，当前控制中心无 UI，但仍参与转写请求参数 |
| `chaoxingRequestDelaySeconds` | `0.2` | 超星请求间隔，当前无 UI |
| `chaoxingInitCourseDelaySeconds` | `0.3` | 超星初始化课程间隔，当前无 UI |

### 6.3 后端取值可达性现状

| 设置键 | 后端允许值 | 前端现状 | 状态 |
| --- | --- | --- | --- |
| `autoGenerateArtifacts` | `mindmap` / `knowledge_cards` / `courseware` / `study_plan` | `localUiNormalizer.js` 与 `SummaryTab.jsx` 均已补齐 `study_plan`（学习计划） | **已修复** |
| `llmProvider` | 75 个（`VALID_LLM_PROVIDERS`） | UI 下拉已扩展至 18 个（补齐 `hosted_vllm` / `xinference` / `oobabooga` 全部 5 个无 Key 本地供应商）；其余 57 个小众云端供应商仍保留在归一化白名单中，已有配置不会丢失 | **P0 已修复** |
| `asrCloudModel` | 任意非空字符串 | 阿里云百炼下拉已支持 `paraformer-v2` 与 `paraformer-8k-v2` | **已增强** |
| `chapterVisualMode` | `off` / `screenshots` / `multimodal` | `localUiNormalizer.js` 仍只保留 `off` / `screenshots`；待后端明确章节多模态截图规范后开放 | 待后续评估 |

### 6.4 未启用的用户偏好覆盖层（`/api/preferences`）

- `src/backend/core/preferences.py` 定义 7 个 `USER_OVERRIDABLE` 键：`ai_summary_multimodal_enabled`、`auto_generate_artifacts`、`answer_detail_level`、`model_profile`、`ai_summary_template`、`study_plan_daily_minutes`、`output_language`。
- 桌面宿主 `build_local_container` 未注入 `preference_store`（默认 `None`），`/api/preferences` 返回 404；该层目前不可用。若未来启用，启用前须定义优先级与唯一真源。

---

## 7. 方案 A 改造已解决的历史痛点与剩余待办

### 已解决
1. 原 2846 行单文件 `WorkspaceSettingsPanel.jsx` 已拆分为容器壳层 + `settings/*` 12 个高内聚模块。
2. 原最重的 `ai` 页已拆解：总结参数入 `summary`、语音转写服务入 `providers#asr`、离线模型下载统一归口至 `runtime`。
3. 所有模型接口与凭据（LLM / ASR / Embedding / Rerank）统一收口至 `providers` 横向三子栏；`setup` 页所有未配置云端卡均收敛为纯跳转按钮，消除多套重复编辑表单的维护漂移。
4. 原仅 1 项的 `misc` 页已并入 `general`；`update` 页升级为 `system`（更新与数据），与旧版数据迁移逻辑对齐。
5. 统一 `TestResultBar`（全站可关闭并恢复焦点）与 `UnsavedBadge`（全草稿字段可见未保存态）。
6. `runtime` 页在云端轻量包下采用中性提示 + Phase 2 扩展包预览 + 可折叠只读模型清单，消除成片黄色警告。
7. 修复 `study_plan` 静默丢失、3 个无 Key 本地供应商不可选、阿里云百炼 `paraformer-8k-v2` 缺失、`WorkspaceProviderSelect` 键盘导航、Rerank 头部开关重叠与旧版迁移重跑 `inspect` 覆盖手动勾选。

### 后续 Phase 2 待办
- 实现 `runtime` 页 3 个 Phase 2 本地运行时扩展包的真实下载/安装器。
- 评估是否暴露 `chapterVisualMode=multimodal` 及 `transcriptEnhancementEnabled` / 超星延迟参数。

---

## 8. 维护说明

- 修改 Tab 分组、名称或顺序时，请同步更新 `settings/settingsConfig.js`、本文第 3/4/5 节与 `tests/frontend/workspaceSettingsTabs.test.jsx`。
- 新增设置项时，按第 6 节持久化语义选择保存方式，并同步 `localUiSettings.js`、`localUiNormalizer.js`、`localWorkspaceApi.js` 与后端契约。
- 调整可选值时，必须同步检查 `localUiNormalizer.js` 与后端 `contracts.py` / `settings.py` / `preferences.py`。
- 完整演进路线见 `docs/modular-packaging-and-settings-plan.md`。

---

## 附录 A：设置键 → Tab / 选项对照

| 设置键 | Tab / 子栏 | 选项 / 行 | 备注 |
| --- | --- | --- | --- |
| `theme` | `general` | 深色模式 | |
| `showTakeaways` | `general` | 显示关键收获 | |
| （`localStorage`） | `general` | 过渡动画 GPU 加速 | 非 `ui` 设置 |
| （桌面 IPC / `localStorage`） | `general` | 关闭窗口 | 原 `misc` 合入 |
| `outputLanguage` | `summary` | 输出语言 | |
| `autoGenerateArtifacts` | `summary` | 自动生成 | 多选（含 `study_plan`） |
| `chapterVisualMode` | `summary` | 逐字稿配图 | |
| `noteVisualMode` | `summary` | AI 概括配图 | |
| `aiSummaryMultimodalEnabled` | `summary` | AI 概括多模态 | |
| `maxVisualInputImages` | `summary` 高级 | AI 概括多模态质量 | 仅多模态开启时显示 |
| `noteMaxImages` | `summary` 高级 | AI 概括配图上限 | |
| `mindmapVisualInput` | `summary` 高级 | 思维导图多模态输入 | |
| `cardsVisualInput` | `summary` 高级 | 知识卡片多模态输入 | |
| `videoGenerationConcurrency` | `summary` 高级 | 视频并行处理数 | |
| `answerDetailLevel` | `chat` | 回复长度 | |
| `windowTokens` | `chat` | 上下文大小 | |
| `talkCustomPrompt` | `chat` | 对话偏好 | |
| `ragEmbeddingDevice` | `chat` | 检索硬件引擎 | 仅本地 FastEmbed |
| `ragMaxHits` | `chat` | RAG 证据数量 | 附 `providers#rag` 跳转 |
| `llmProvider` | `providers#llm` | 模型协议 | 18 项（含 5 个本地供应商） |
| `openaiBaseUrl` | `providers#llm` | API 根地址 | 失焦/回车保存 + `UnsavedBadge` |
| `openaiModel` | `providers#llm` | 模型名称 | 支持探测模型下拉 |
| `openaiApiKey` | `providers#llm` | API Key | 仅显式保存 |
| `reasoningEffort` | `providers#llm` | 思考强度 | |
| `webSearchEnabled` | `providers#llm` | 联网搜索 | |
| `asrProvider` | `providers#asr` | 语音识别供应商 | |
| `transcriptionMode` | `providers#asr` | 转写模式 | 仅 `faster_whisper` |
| `asrModelQuality` | `providers#asr` / `runtime` | 语音模型质量 | 非云端 provider |
| `asrCloudModel` | `providers#asr` | 阿里云百炼 ASR · 模型 | `paraformer-v2` / `paraformer-8k-v2` |
| `asrBaseUrl` | `providers#asr` | 阿里云百炼 ASR · API 地址 | 失焦/回车隐式保存 |
| `asrApiKey` | `providers#asr` | 阿里云百炼 ASR · API Key | 仅显式保存 |
| `ragEmbeddingProvider` | `providers#rag` | 向量化引擎 | |
| `ragEmbeddingEndpoint` | `providers#rag` | 云端 Embedding 表单 | 草稿 + 显式保存 |
| `ragEmbeddingModel` | `providers#rag` | 云端 Embedding 表单 | 草稿 + 显式保存 |
| `ragEmbeddingDimensions` | `providers#rag` | 云端 Embedding 表单 | 支持探测维度一键回填 |
| `ragEmbeddingApiKey` | `providers#rag` | 云端 Embedding 表单 | 仅显式保存 |
| `ragRerankEnabled` | `providers#rag` | 开启 RAG 重排序模型 | 位于 `headerAction` 槽 |
| `ragRerankProvider` | `providers#rag` | 开启 RAG 重排序模型 | |
| `ragRerankEndpoint` | `providers#rag` | 云端 Rerank 表单 | 草稿 + 显式保存 |
| `ragRerankModel` | `providers#rag` | 云端 Rerank 表单 | 草稿 + 显式保存 |
| `ragRerankApiKey` | `providers#rag` | 云端 Rerank 表单 | 仅显式保存 |
| `hfEndpoint` | `runtime` | HuggingFace 镜像地址 | 失焦/回车保存 + `UnsavedBadge` |
| `hasOpenaiApiKey` / `openaiApiKeyMasked` | `providers#llm` / `setup` | API Key 状态 | 只读 |
| `hasAsrApiKey` / `asrApiKeyMasked` | `providers#asr` / `setup` | 百炼 ASR 状态 | 只读 |
| `hasRagEmbeddingApiKey` / `ragEmbeddingApiKeyMasked` | `providers#rag` / `setup` | Embedding Key 状态 | 只读 |
| `hasRagRerankApiKey` / `ragRerankApiKeyMasked` | `providers#rag` | Rerank Key 状态 | 只读 |
| `runtimeCapabilities` | `setup` / `providers` / `runtime` / `chat` | 运行时能力门控 | 只读 |
| `transcriptEnhancementEnabled` | — | 无 UI | 参与转写请求参数 |
| `chaoxingRequestDelaySeconds` | — | 无 UI | |
| `chaoxingInitCourseDelaySeconds` | — | 无 UI | |
