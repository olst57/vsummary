# VSummary 桌面端轻量化分包、云端/本地配置改造与全功能自选包实施计划书

> **文档状态**：Phase 1–3 全部完成（Phase 2–3 与实测修复验收通过，待提交），待进入 Phase 4 / Phase 5  
> **基准分支**：`feat/desktop-shell-m1`（本地最新提交 `40d6411`，远端已推送至 `c68410c`）  
> **更新日期**：2026-12-14  
> **定位**：作为后续新会话直接接手实施的单一事实来源（Single Source of Truth）。

---

## 1. 当前基线与已验证成果

### 1.1 代码库状态
- **已提交并推送（`c68410c`）**：B1 并排双栏工作台、动效与 GPU 回退开关、桌面壳右键治理与关闭行为持久化（托盘 / 退出）、后端与 MySQL 优雅退出（无 10s 强杀、无 3s 取消 Traceback）。
- **已提交（`6aadaaa`，Phase 1.1 & 1.3 + 轻量模式兼容补丁）**：
  1. `src/backend/video_summary/infrastructure/rag/rag_models.py`：缺少 `fastembed` 时 `find_local_fastembed_model` / `is_downloaded` / `list_models` 优雅降级为未下载，不再抛出 `ModuleNotFoundError`。
  2. `src/backend/video_summary/infrastructure/runtime_capabilities.py`：`faster_whisper_available` 改为真实探测 `find_spec("faster_whisper")`，在云端轻量包环境下返回准确的中文 `unavailable_reason`。
  3. `src/frontend/src/local-features/workspace/model/LocalWorkspaceEffects.jsx` + `tests/frontend/features/workspace/model/localWorkspaceStartup.test.jsx`：修复启动竞态，消除云端轻量版启动期 `GET /api/asr/faster_whisper/models` 的 400 噪声。
  4. Phase 1.1 后端云端 Embedding / Rerank 全链路 API 与测试接口（含 `detected_dimensions` 自动回传与固定维度自动回退）及 Phase 1.3 `localSetupHealth.js` 云端就绪判定。
- **已提交（`40d6411`，Phase 1.2 控制中心设置页方案 A 模块化重构）**：
  - 将 `WorkspaceSettingsPanel.jsx` 重构为 4 组 7 Tab（`setup` / 偏好与功能 `general`·`summary`·`chat` / 模型与算力 `providers[llm·asr·rag]`·`runtime` / 系统 `system`）+ 12 个 `settings/*` 模块；同步更新深链、旧 Tab 别名兼容、`WorkspaceSettingsControls` 无障碍、保存失败态、挂载单次更新检查、57 项设置回归测试与 `docs/settings-ia.md`。
- **已完成待提交（Phase 2 按需下载本地运行时扩展引擎）**：
  - 后端启动期加载器 `src/backend/local/runtime_addons_loader.py`（接入 `src/backend/local/http/server.py` 最早期启动，支持 ABI 校验、`pending_delete` 自动清理、`sys.path` 确定顺序注入与 Windows `os.add_dll_directory` + `PATH` 注册）。
  - 后端管理与路由层 `src/backend/local/runtime_addons_manager.py` + `src/backend/local/routes/runtime_addons.py`（支持 `env` / `local` / `remote`（含 GitHub 镜像回退） / `builtin_fallback` 清单解析、HTTP `Range` 断点续传、强制 SHA256 校验、防 ZipSlip 安全解压、互斥扩展替换、卸载前活动任务拦截与 DLL 占用延迟删除 `pending_delete`，暴露 `GET /api/runtime-addons`、`POST .../{id}/install`、`POST .../{id}/cancel`、`GET .../{id}/progress` SSE、`DELETE .../{id}`，并在应用增量更新接口加装活动扩展安装拦截）。
  - 桌面壳无感重启后端 `desktop/internal/shell/app.go` (`App.RestartBackend`) + `desktop/internal/bridge/desktop_bridge.go` (`DesktopBridge.RestartBackend`) + `desktop/cmd/vsummary-desktop/main.go` + `desktopBridge.js` (`restartBackend()`)：同端口 10s 优雅停服 + 重启 + `/api/health` 就绪等待，窗口不关闭。
  - 前端控制中心 `RuntimeTab.jsx` + `WorkspaceSettingsPanel.jsx` + `localWorkspaceApi.js` + `workspaceSettingsActions.js` + `workspacePageModel.js` + `LocalPanels.jsx`：将 3 张扩展预览卡接驳为真实一键安装 / 实时 SSE 进度条 / 取消下载 / 二次确认卸载 / 桌面端「立即应用」无感重启横幅与浏览器端手动重启提示。
- **已完成待提交（实机日志回归修复 + Phase 3 工程化打包脚本与发布矩阵）**：
  - 实机日志 3 项修复：MySQL 统一 `--default-time-zone=+00:00` 与 `--mysqlx=0`（关闭 Windows 33060 监听）+ 连接会话 `SET time_zone = '+00:00'` + Job/SSE/Usage 全链路 UTC 归一化（消除 UTC+8 本机 `+8h` 偏差）；`localWorkspaceApi.js` 的 `toWorkspaceSettings` 边界归一化 `runtimeCapabilities` 为 camelCase（彻底消除设置页 `PUT /api/settings` 后的 `GET /api/asr/faster_whisper/models -> 400` 噪声）。
  - Phase 3 工程化脚本：`scripts/package/environment.lite.yml`、`scripts/package/settings.lite.toml`、`scripts/package/environment.{cpu,gpu}.yml`（补齐 `deno>=2,<3` 与 `yt-dlp[default]`）、`scripts/package/start.bat.tpl`（修正入口为 `backend.local.http.server`）、`scripts/package/smoke_test_pack.py`、`scripts/package/build_lite_base.ps1`、`scripts/package/build_runtime_addons.ps1`。
  - 实测产出与门禁验收（`v0.7.0-lite.5` + `addons v1.0.0`）：
    - 基础包 `vsummary-lite-cloud-v0.7.0-lite.5.zip`：**`623.4 MB`**（解压 `1,906.2 MB`，完整保留 `MySQL 575.5 MB` + 补齐 `deno 2.9.9` & `yt-dlp-ejs 0.9.0`），`smoke_test_pack.py` 全量通过（MySQL UTC `+00:00`、X Plugin 已禁用、0 ICU 警告、优雅退出 `1.80s` / `0 Traceback`）。
    - 运行时扩展包实测体积：`rag-cpu` **`12.2 MB`**（纯 CPU `onnxruntime 1.24.4` + `fastembed 0.9.1`）、`asr-cpu` **`87.6 MB`**（含 CPU `onnxruntime` 供 Silero VAD）、`asr-gpu-cu12` **`1,277.3 MB`**（含完整 `nvidia/cublas` + `cudnn` + `cuda_runtime`）；3 个扩展包均已在真实 Cloud-Lite Python 上跑通安装、挂载（1/3/6 DLL 目录）、模块导入与能力检测闭环。
- **仓库中既有的无关未提交文档（严禁覆盖、回滚或误提交）**：
  - `docs/browser-extension.md`（已修改）
  - `docs/desktop-startup-optimization-plan.md`（未跟踪）

### 1.2 已验证的「方案 Y 云端轻量包」原型（`v0.7.0-lite.1`）
已在本地完成方案 Y 原型组装与端到端冷启动冒烟验证：
- **解压目录**：`temp/packs/vsummary-lite-cloud-v0.7.0-lite.1`（入口 `VSummary.exe`）
- **压缩包**：`temp/packs/vsummary-lite-cloud-v0.7.0-lite.1.zip`

| 指标 | 旧版 Full-GPU (`v0.6.0`) | 方案 Y 云端轻量包 (`v0.7.0-lite.1`) | 削减幅度 |
| --- | --- | --- | --- |
| 解压后体积 | `4,947.8 MB`（仅 `runtime`） | **`1,320.0 MB`**（含桌面壳、前后端、MySQL） | **-73.3%** |
| 其中 `runtime/mysql` | `575.5 MB` | **`87.0 MB`** | **-84.9%** |
| `.zip` 压缩体积 | ~1.8–2.1 GB | **`479.9 MB`** | ~-75% |
| `.7z` (LZMA2) 预估体积 | ~1.2–1.4 GB | **~310–340 MB** | ~-75% |

- **已验证通过的冒烟项**：
  - 保留 `lancedb` + `pyarrow` + `llama-index` + `litellm` + `yt-dlp` + `dashscope` + `ffmpeg 9.1` + 精简 MySQL 8.4.13。
  - 剥离 `nvidia`、`onnxruntime`、`fastembed`、`faster_whisper`、`ctranslate2`、`av` 以及 `*.pdb` / `*.lib` / `include`。
  - 隔离目录冷启动：`mysqld --initialize-insecure` + Alembic 迁移 + Uvicorn 启动成功（`/api/health -> 200`）；核心接口（`/`, `/api/videos`, `/api/settings`, `/api/provider-settings`, `/api/rag/models`, `/api/asr/whisper_cpp/models`, `/api/workspace/index/status`, `/api/application-update`, `/api/workspace/events`）全量 HTTP 200；`/api/asr/faster_whisper/models` 按预期返回 HTTP 400（无 500）；`stdin` 优雅退出耗时 `1.61s`，0 Traceback，MySQL `Normal shutdown` → `Shutdown complete`。
- **实机双击 `VSummary.exe` 验收结果（2026-12-10 23:04）**：
  - 桌面壳 + 后端 + MySQL 全链路正常，`startup ready` 约 10s，`crash.log` 为 0 字节，退出耗时 `2.687s`（`backend exit=0`、MySQL `Shutdown complete`、无 `killing tree`）。
  - 发现 4 项细节，其中 2 项程序/打包问题已当场修复并重新验证，2 项属测试目录环境问题：
    1. **[已修复 & 触发策略升级] MySQL 裁剪遗漏 `runtime/mysql/lib/private`（`4.05 MB`）**：原型期裁剪 MySQL 时误漏 ICU 数据目录，虽已补回并复测 `missing_icu_warning=False`（更新后 `.zip` 为 **`482.5 MB`**），但该问题直接印证了**裁剪组件内部文件极易埋下隐蔽缺件风险**。因此正式方案确立铁律：**后续打包对所有保留模块（含 MySQL）一律完整保留，不做内部裁剪，仅清理明确垃圾文件**。
    2. **[已修复] 启动期 `GET /api/asr/faster_whisper/models` 出现 400 噪声**：根因是 `LocalWorkspaceEffects.jsx` 在 `/api/settings` 返回前就用默认值 `faster_whisper` 抢先发了请求；已修复并补回归测试（`localWorkspaceStartup.test.jsx` 2/2 PASS）。
    3. **[环境项] 测试目录 Low 完整性标签导致托盘注册 `Access is denied`**：因 `D:\AiWork\Orca\vsummary` 继承沙盒 `Low Mandatory Level (0x1000)`，触发与 Explorer (`Medium 0x2000`) 的 UIPI 不匹配；解压新版 `.zip` 到普通目录（如 `D:\VSummary\`）即可恢复托盘。
    4. **[环境项] 深层测试路径触发单实例 socket 路径过长警告（112 字符 > Windows 108 字节上限）**：桌面壳已自动回退至系统 temp 目录；发包说明建议短路径安装（如 `C:\VSummary\`）。
- **依赖完整性审计结果（对照 `pyproject.toml`，2026-12-11）**：
  - 核心 34 个 Python 依赖（B 站/抖音 F2/超星导入、RAG 向量栈、LLM/Agent/MCP、云转写）及 `ffmpeg`/`ffprobe`/`mysqld`/`mysqladmin` 全部齐全。
  - 发现 1 处源自旧 `v0.6.0` 底包的遗漏：缺少 `deno>=2,<3` 与 `yt-dlp[default]` 附带的 `yt-dlp-ejs`（仅影响需 EJS 解算的 YouTube 下载）→ **已纳入 Phase 3 正式打包清单必选补齐**。

---

## 2. 总体架构设计：三层解耦（基础包 + 运行时扩展 + 模型资产）

```mermaid
flowchart TD
    Base["Layer 1: Cloud-Lite 基础包 (~420-480MB .7z)\nVSummary.exe + 前端 + 完整 MySQL + Python 3.11 + LanceDB/LlamaIndex\n不裁剪保留模块内部，仅清垃圾文件；开箱支持全云端能力"]

    Addons["Layer 2: 按需运行时扩展包 (存放于用户数据目录 addons/)\n跨版本升级复用，不污染主安装目录"]
    A1["Addon: rag-cpu (~60-90MB .7z)\n完整 fastembed + onnxruntime(CPU)\n毫秒级检索，无 CUDA/ORT 冲突"]
    A2["Addon: asr-cpu (~80-110MB .7z)\n完整 faster-whisper + ctranslate2(CPU) + av"]
    A3["Addon: asr-gpu-cu12 (~400-550MB .7z)\n完整 faster-whisper + ctranslate2 + av + 对应 CUDA 运行库\n仅 NVIDIA 显卡可见"]

    Models["Layer 3: 离线模型资产 (存放于用户数据目录 cache/huggingface)\n沿用现有断点续传下载器"]
    M1["BGE Embedding / Reranker"]
    M2["Faster-Whisper / Whisper.cpp 模型"]

    Base --> Addons
    Addons --> A1
    Addons --> A2
    Addons --> A3
    A1 --> M1
    A2 --> M2
    A3 --> M2
```

### 核心架构决策
1. **打包铁律：组件完整保留，不做模块内部裁剪（仅清理明确垃圾文件）**：
   - **绝不为了省几十/几百 MB 去拆解已保留模块的内部文件**（例如不裁剪 MySQL 的 `bin`/`lib`/`share`/`plugin`/`private`，不删除 Python 第三方包的子目录/资源文件）。这些文件大多是上游发行版的必要组成部分，盲目裁剪极易引入隐蔽运行时故障（如原型期遇到的 MySQL ICU `lib/private` 缺失）。
   - **仅清理确定无运行时作用的垃圾文件**：`__pycache__`、`*.pdb`（调试符号）、`*.lib`（C/C++ 静态链接库）、`runtime/include` 与 `runtime/Library/include`（编译期头文件）、测试缓存与临时数据（`.vsummary/`）等。
   - **体积控制完全通过「整块可选模块按需分包」实现**：基础包只包含云端全功能所需的完整核心组件（保留完整 MySQL + 完整 Python 依赖，剔除顶层可选的本地推理栈 `nvidia`/`onnxruntime`/`fastembed`/`faster_whisper`/`ctranslate2`/`av`），解压约 ~1.8 GB、`.zip` ~650 MB、`.7z` ~420–480 MB，相比 4.95 GB 的 Full-GPU 包依然大幅瘦身且 100% 稳定。
2. **为什么保留 LanceDB 在基础包内（方案 Y）**：
   - `lancedb` + `pyarrow` + `llama-index` 解压虽占约 580 MB，但压缩后仅约 150 MB，换来的是**基础包即具备完整全系列知识库检索（RAG）能力**（只需填入云端 Embedding/Rerank API，或稍后一键补装 `rag-cpu` 扩展）。
3. **为什么 RAG 推荐「云端 API」或「本地 CPU」，不单独维护 RAG GPU 包**：
   - 桌面端视频字幕/切片量级下，BGE-small-zh Embedding + BGE-reranker-v2-m3 在 CPU 上检索耗时为毫秒级（重排 Top-20 约 100–300ms），仅建库为一次性操作。
   - 彻底规避 `onnxruntime-gpu` + 600 MB CUDA 依赖膨胀、驱动版本冲突以及日志中反复出现的 `部分节点未分配到首选执行提供器，落到 CPU` 警告。
   - GPU 加速资源只聚焦给真正吃算力的 **Faster-Whisper 语音转写**（`asr-gpu-cu12`）。
4. **扩展包存放与隔离原则**：
   - 所有运行时扩展包统一解压到受管数据目录：`<managed-data-root>/addons/<abi>/<addon_id>/`（如 `cp311-win_amd64/rag-cpu/`）。
   - 后端启动时由引导模块将已安装且校验通过的 addon 目录按确定顺序插入 `sys.path` 并通过 `os.add_dll_directory(...)` 注册原生 DLL 目录。
   - **收益**：主程序覆盖升级时无需重新下载几百 MB 的 CPU/GPU 运行时；支持用户在设置页随时卸载单个扩展释放磁盘空间。

---

## 3. 分阶段实施路线

### Phase 1：云端 Embedding / Rerank 全链路打通 + 设置页与向导重设计（已完成：`6aadaaa`、`40d6411`）

> **目标**：让方案 Y 云端轻量包在 UI 上实现 100% 闭环配置，用户无需手动编辑 `settings.toml` / `.env` 即可用云端服务跑通全部功能（LLM + 语音转写 + 全系列 RAG），并为 Phase 2 的本地运行时下载预留清晰位置。

#### 1.1 后端 API 与配置服务补齐
后端底层配置与检索执行链路**已经实现**，无需重写推理引擎：
- 已有数据模型：`src/backend/video_summary/infrastructure/config/settings.py`（`AgentRetrievalSettings` 已包含 `embedding_provider` [`fastembed` / `openai_compatible`]、`embedding_endpoint`、`embedding_model`、`embedding_dimensions`、`embedding_api_key`、`rerank_provider` [`fastembed` / `api`]、`rerank_endpoint`、`rerank_model`、`rerank_api_key`）。
- 已有执行适配器：`src/backend/video_summary/infrastructure/rag/agent_memory/retrieval.py`（`ApiEmbedding`）与 `src/backend/api/adapters/agent_runtime_provider.py`（`ApiReranker`）。

**需要补齐的接口与逻辑**：
1. **Schema 扩展**（`src/backend/api/schemas/contracts.py`）：
   - 在 `WorkspaceSettingsResponse` 和 `UpdateWorkspaceSettingsRequest` 中补充：
     - `rag_embedding_provider` (`"fastembed" | "openai_compatible"`)
     - `rag_embedding_endpoint` / `rag_embedding_model` / `rag_embedding_dimensions` / `rag_embedding_api_key`（入参）及 `has_rag_embedding_api_key` / `rag_embedding_api_key_masked`（出参）
     - `rag_rerank_provider` (`"fastembed" | "api"`)
     - `rag_rerank_endpoint` / `rag_rerank_model` / `rag_rerank_api_key`（入参）及 `has_rag_rerank_api_key` / `rag_rerank_api_key_masked`（出参）
   - 扩展 `RuntimeCapabilitiesResponse`：补充 `fastembed_available: bool`、`onnxruntime_available: bool`（与 `faster_whisper_available` 对称，前端据此判断本地 RAG / 本地 ASR 运行时是否已就绪）。
2. **服务层与密钥安全**（`src/backend/video_summary/infrastructure/config/settings_service.py`）：
   - `update_workspace_settings(...)` 支持读写上述字段；**所有 API Key 仅写入 `.env`（`EMBEDDING_API_KEY` / `RERANK_API_KEY`），严禁写入 `config/settings.toml`**。
   - 校验逻辑升级：
     - 当 `rag_embedding_provider == "openai_compatible"` 时，跳过本地 `fastembed` 模型存在性校验；
     - 当 `rag_rerank_enabled == True` 且 `rag_rerank_provider == "api"` 时，跳过本地 reranker 模型下载校验，改为校验 `rerank_endpoint` + `rerank_model` + API Key；
     - 允许“切换 provider 但暂未填完 Key”时给出友好字段级报错，不破坏已有配置。
   - 新增连通性探测方法 `test_rag_embedding_settings(...)` 与 `test_rag_rerank_settings(...)`：
     - Embedding 测试发一条极短文本请求，同时**自动回传检测到的向量维度 `detected_dimensions`**，前端可直接一键回填 `embedding_dimensions`，大幅降低用户配置门槛。
3. **路由层**（`src/backend/local/routes/settings.py`）：
   - `GET /api/settings/rag-embedding-api-key`、`GET /api/settings/rag-rerank-api-key`（与 `/api/settings/asr-api-key` 一致，按需明文回显）。
   - `POST /api/settings/rag/embedding/test`、`POST /api/settings/rag/rerank/test`。
   - 切换 Embedding provider / model / dimensions 后自动触发 `services.invalidate_agent_workspace_indexes()`，并在前端明确提示“向量模型已变更，需重建知识库索引”。

#### 1.2 前端设置页布局重构与向导改造（已完成：`40d6411`）
> 最终落地采用评审通过的**方案 A（4 组 7 Tab + `providers` 横向三子栏）**，完整现状与键位映射见 `docs/settings-ia.md`：
> - **独立入口**：`setup`（快速配置，就绪项单行紧凑卡，未就绪云端 LLM/ASR/RAG 统一收敛为纯跳转卡，消除重复表单漂移）
> - **偏好与功能**：`general`（合入原 `misc` 关闭窗口）、`summary`（补齐 `study_plan`）、`chat`（RAG 证据数联动向量/重排就绪摘要与快捷跳转）
> - **模型与算力**：`providers`（横向 `tablist` 聚合 `llm` 18 供应商 / `asr` 含 `paraformer-8k-v2` / `rag` 含维度探测回填与 `headerAction` 开关槽）、`runtime`（运行环境总览 + 3 张 Phase 2 扩展预览卡 + 云端轻量只读折叠模型清单 + 离线模型资产归口）
> - **系统**：`system`（严格互斥的增量更新 / 完整安装包 + 旧版数据迁移 `WorkspaceLegacyMigrationPanel`）

原改造设计要点（已全部对照落地）：
核心改造文件：
- `src/frontend/src/local-features/workspace/ui/WorkspaceSettingsPanel.jsx`
- `src/frontend/src/local-features/workspace/model/localSetupHealth.js`
- `src/frontend/src/local-features/workspace/model/localUiSettings.js`
- `src/frontend/src/local-features/workspace/model/workspaceSettingsActions.js`
- `src/frontend/src/local-features/api/localWorkspaceApi.js`
- `src/frontend/src/local-features/workspace/ui/LocalSetupBanner.jsx`

**设置页信息架构重组建议（更符合用户心智，减少跨 Tab 跳转）**：
1. **快速配置（引导向导 `setup`）**：
   - 顶部增加 **「使用模式预设」一键切换卡片**：
     - **云端极速模式（轻量包推荐）**：大模型 API + 阿里云百炼云转写 + 云端 Embedding/Rerank（零本地运行环境下载，填 Key 即用）。
     - **混合模式（性价比推荐）**：大模型 API + 阿里云百炼/本地转写 + 本地 CPU 知识检索（需安装 ~80MB 本地 RAG 组件）。
     - **全本地离线加速**：本地/API 大模型 + 本地 Faster-Whisper（CPU/GPU）+ 本地 RAG。
   - 三步就绪检查清单逐项内联展示操作按钮与状态徽章：
     1. 大模型接口（必填）
     2. 语音转写（云端百炼 / 本地 Faster-Whisper / whisper.cpp）
     3. 知识检索 RAG（云端 Embedding API / 本地 FastEmbed；并在单视频模式下清晰说明“未配置时单视频总结仍可用，仅跨视频知识检索受限”）
2. **常规与显示（`general`）**：主题、显示关键收获、输出语言、过渡动画 GPU 加速。
3. **模型供应商（`keys`）**：主 LLM 供应商、Base URL、模型发现、API Key、连接测试、HF 镜像设置。
4. **语音与检索（整合原分散配置，或拆为「语音转写」+「知识检索 RAG」）**：
   - **语音转写区**：Segmented 切换「云端（阿里云百炼） / 本地（Faster-Whisper） / 本地（whisper.cpp）」；若选中本地但未装运行时，显示轻量提示卡片 + 「前往运行环境安装」跳转按钮（Phase 2 变为直接一键安装）。
   - **知识检索 RAG 区**：
     - **向量化（Embedding）**：切换「云端 OpenAI 兼容 API / 本地 FastEmbed」；云端模式下提供常见服务商快捷填充（硅基流动 / 阿里云百炼 / OpenAI / 自定义）、Endpoint、Model、API Key、维度（支持“测试并自动识别维度”按钮）。
     - **重排序（Rerank）**：开关 + 切换「云端 Rerank API / 本地 BGE Reranker」；云端模式下提供 Endpoint、Model、API Key、测试连接按钮。
     - **检索参数**：`max_hits`、本地设备（仅本地模式显示）。
5. **AI 生成与对话（原 `ai` + `chat` 精简归位）**：并发度、视觉截图策略、自动生成产物、对话上下文窗口与思考强度。
6. **运行环境与下载（原 `network` 升级）**：
   - **上半区（本地运行环境管理）**：展示当前为“云端轻量运行时”，列出可选本地组件卡片（`RAG 本地推理 (CPU)`、`语音转写 (CPU)`、`语音转写 (NVIDIA GPU)`），Phase 1 先展示检测状态与说明，Phase 2 接入在线一键安装/卸载。
   - **下半区（离线模型下载）**：Faster-Whisper / Whisper.cpp 模型与 BGE Embedding / Reranker 模型下载管理（当对应运行时未安装时置灰下载按钮并提示先安装运行环境，避免下完无法运行）。
7. **应用更新 / 杂项**：保留现有更新面板、数据迁移入口与窗口关闭行为设置。

#### 1.3 `localSetupHealth.js` 判定逻辑升级
- `ragItem` 不再写死要求本地 `bge-small-zh-v1.5`：
  - 若 `ragEmbeddingProvider === "openai_compatible"`：检查 `ragEmbeddingEndpoint` + `ragEmbeddingModel` + `ragEmbeddingDimensions` + API Key（回环地址免 Key）即可判定为 `ready`！
  - 若 `ragEmbeddingProvider === "fastembed"`：先检查 `runtimeCapabilities.fastembedAvailable`；未装本地运行时状态提示为“需安装本地 RAG 运行环境，或切换为云端 Embedding”，避免误导用户去点无法工作的本地下载。
- `asrItem`：在 `faster_whisper` 选中但 `fasterWhisperAvailable === false` 时，明确提示“需安装本地转写运行环境或改用阿里云百炼”。
- **消除轻量版启动期 400 噪声**：在 `LocalWorkspaceEffects.jsx` / 设置加载链路中，当 `runtimeCapabilities.fasterWhisperAvailable === false` 时跳过调用 `GET /api/asr/faster_whisper/models`，直接置空模型列表并保持后端日志零 400。

---

### Phase 2：按需下载本地运行时扩展引擎（CPU / GPU Add-on Manager）（已完成）

> **目标**：让基础包用户在设置页内一键下载安装 CPU 或 NVIDIA GPU 本地运行时扩展，无需重新下载整个应用。

#### 2.1 运行时扩展清单规范（`runtime-addons-manifest.json`）
托管于 GitHub Release（或镜像站），格式示例：
```json
{
  "schema_version": 1,
  "python_abi": "cp311-win_amd64",
  "addons": [
    {
      "id": "rag-cpu",
      "name": "本地知识检索运行时 (CPU)",
      "version": "1.0.0",
      "accelerator": "cpu",
      "size_bytes": 85000000,
      "sha256": "...",
      "url": "https://.../vsummary-addon-rag-cpu-cp311-win64-v1.0.0.zip",
      "mirrors": [],
      "provides": ["fastembed", "onnxruntime"],
      "conflicts": []
    },
    {
      "id": "asr-cpu",
      "name": "本地语音转写运行时 (CPU)",
      "version": "1.0.0",
      "accelerator": "cpu",
      "size_bytes": 105000000,
      "sha256": "...",
      "url": "https://.../vsummary-addon-asr-cpu-cp311-win64-v1.0.0.zip",
      "provides": ["faster_whisper", "ctranslate2", "av"],
      "conflicts": ["asr-gpu-cu12"]
    },
    {
      "id": "asr-gpu-cu12",
      "name": "本地语音转写加速运行时 (NVIDIA CUDA 12)",
      "version": "1.0.0",
      "accelerator": "nvidia",
      "min_driver": "525.60",
      "size_bytes": 460000000,
      "sha256": "...",
      "url": "https://.../vsummary-addon-asr-gpu-cu12-cp311-win64-v1.0.0.zip",
      "provides": ["faster_whisper", "ctranslate2", "av", "nvidia.cublas", "nvidia.cudnn"],
      "conflicts": ["asr-cpu"]
    }
  ]
}
```
> **关键设计**：`asr-cpu` 与 `asr-gpu-cu12` 声明互斥（`conflicts`），安装 GPU 版时自动卸载/覆盖 CPU 版，避免 `ctranslate2` DLL 冲突；`rag-cpu` 与任意 ASR 扩展完全正交、互不冲突。

#### 2.2 后端扩展加载与管理模块
1. **启动期路径注入**（新增 `src/backend/local/runtime_addons_loader.py`，在 `backend/local/http/server.py` 入口最早期调用）：
   - 扫描 `<managed-data-root>/addons/<abi>/installed.json`。
   - 校验 ABI 匹配与目录完整后：
     - 将 `<addon_dir>/site-packages` 插入 `sys.path`；
     - 遍历 `<addon_dir>/dlls` 及 `site-packages/nvidia/*/bin`、`av.libs`，调用 `os.add_dll_directory(...)` 并追加到 `PATH`。
   - 启动日志清晰打印已挂载的 addon 列表与版本，便于排障。
2. **下载/校验/安装/卸载服务**（新增 `src/backend/local/runtime_addons_manager.py`）：
   - 复用 `InMemoryProgressTracker` + 现有 SSE（`/api/workspace/events`）实时推送下载进度、解压进度、校验状态与错误原因。
   - **安全与断点续传**：HTTP `Range` 断点续传至 `.part` 临时文件 → 下载完成后强制 SHA256 校验 → 解压到临时 staging 目录 → 原子切换至正式目录并更新 `installed.json`。
   - **卸载**：检查当前无运行中转写/索引任务 → 从 `installed.json` 移除并删除对应目录（若 Windows DLL 正在被当前进程占用，则标记 `pending_delete` 并随后端重启自动清理）。
3. **后端无缝重启生效**：
   - 安装或卸载含 `.pyd` / `.dll` 的扩展后，扩展桌面壳 IPC（`desktop/internal/shell/`）增加 `restartBackend()` 能力：前端展示“运行环境已安装，点击「立即应用」重启后台服务（约 2–3 秒，窗口不关闭）”，复用已验证通过的优雅退出 + 重启流程。
4. **API 端点**：
   - `GET /api/runtime-addons`：返回清单 + 本地安装状态 + 硬件推荐标记 + `restart_required` 标志。
   - `POST /api/runtime-addons/{addon_id}/install`
   - `POST /api/runtime-addons/{addon_id}/cancel`
   - `DELETE /api/runtime-addons/{addon_id}`

---

### Phase 3：工程化打包脚本与发布矩阵沉淀（已完成）

> **目标**：把本地原型脚本正式工程化写入仓库 `scripts/package/`，确保 CI 与本地一键复现、防回退。

1. **固化配置文件与依赖清单**：
   - 同步更新 `scripts/package/environment.cpu.yml` / `environment.gpu.yml`（或新建 `environment.lite.yml`），**必选补齐 `pyproject.toml` 中的 `deno>=2,<3` 与 `yt-dlp[default]`（含 `yt-dlp-ejs`）**，确保 YouTube 最新 JS Challenge 解析完整可用。
   - 新增 `scripts/package/settings.lite.toml`：默认 `asr.provider = "aliyun_bailian"`、`agent_retrieval.embedding_provider = "openai_compatible"`（或保留优雅降级提示），确保基础包首次启动不触发本地运行时错误。
   - 顺手核对并修正 `scripts/package/start.bat.tpl`（当前第 17 行引用旧入口 `backend.api.http.server`，需核对是否应统一为 `backend.local.http.server`）。
2. **固化打包脚本**：
   - `scripts/package/build_lite_base.ps1`：
     - 自动调用 `desktop/scripts/build-release.ps1` 与 `npm run build`；
     - 采用**精确顶层绝对路径 `/XD`** 剥离可选的本地推理栈顶层目录（`nvidia`/`onnxruntime`/`fastembed`/`faster_whisper`/`ctranslate2`/`av`，严禁使用宽泛通配符如 `nvidia_*`，避免误删 `litellm/llms/nvidia_nim` 等嵌套子模块）；
     - **完整保留 `runtime/mysql` 及其他所有核心模块**（不做任何组件内部文件删减，杜绝缺件风险）；仅清理确定无运行时作用的垃圾文件（`__pycache__`、`*.pdb`、`*.lib`、`runtime/include`、`runtime/Library/include`、临时目录 `.vsummary`）；
     - 自动写入 `config/settings.toml`、`VERSION`、`updater/app-files.json`；
     - 支持同时输出 `.zip` 与 `.7z`（若本机存在 `7z.exe`）及 `SHA256SUMS.txt`。
   - `scripts/package/build_runtime_addons.ps1`：
     - 从干净构建环境或全量依赖源精确切分出 `rag-cpu`、`asr-cpu`、`asr-gpu-cu12` 三个独立扩展包：每个扩展包**完整保留自身依赖模块**（仅清理 `__pycache__` / `*.pdb` / `*.lib` 垃圾文件，与基础包 `site-packages` 做顶层包去重），并自动生成 `runtime-addons-manifest.json`。
   - `scripts/package/smoke_test_pack.py`：
     - 将已验证的端到端冷启动冒烟脚本纳入仓库，作为每次打完包的自动门禁（验证 `ffmpeg`、Python 导入、MySQL 冷启动建库迁移且无 ICU 警告、核心 HTTP API、SSE、优雅退出 0 Traceback）。

---

### Phase 4：最终产出「全功能自选包」（暂不执行，待 Phase 1–3 稳定后落地）

完成 Phase 1–3 后，基于**同一套 Base + Add-on 产物**提供两种“全功能自选包”交付形态，零重复维护：

1. **形态 A（主推标准分发）：在线自选基础包（Modular Cloud-Lite）**
   - 用户只需下载 ~420–480 MB `.7z`（或 ~650 MB `.zip`）完整基础包（所有基础模块零裁剪）；
   - 首次打开即通过「快速配置」向导自选：**纯云端 / 加装本地 CPU / 加装本地 NVIDIA GPU**，应用内自动下载对应扩展包并复用跨版本缓存。
2. **形态 B（离线/网盘/内网分发）：全功能自选离线整合包（Custom Offline Bundle Builder）**
   - 新增 `scripts/package/build_custom_bundle.ps1 -Profile <cloud-lite|cpu-full|gpu-full|custom> -Addons <rag-cpu,asr-gpu-cu12>`：
     - 直接以 `Lite Base` 为底包，按自选参数把对应 Add-on 预装进内置扩展目录（或打包进同一自解压安装器/NSIS/Inno Setup 可勾选组件界面）；
     - 支持可选图形化安装向导（如 Inno Setup / NSIS 组件勾选页：`[x] 核心程序（必选）`、`[ ] 本地知识检索 CPU 组件`、`[ ] 本地语音转写 CPU/GPU 组件`，支持本地离线子包或在线按需拉取）。
   - **发布矩阵一览**：
     - `VSummary-vX.Y.Z-win64-lite.7z`（~420–480 MB，主推，默认下载；核心模块零裁剪）
     - `VSummary-vX.Y.Z-addon-rag-cpu.zip`（~85 MB）
     - `VSummary-vX.Y.Z-addon-asr-cpu.zip`（~105 MB）
     - `VSummary-vX.Y.Z-addon-asr-gpu-cu12.zip`（~460–550 MB）
     - `VSummary-vX.Y.Z-win64-full-gpu.7z`（由 Base + Add-ons 自动合成，供离线/网盘党一步到位）

---

### Phase 5：视频下载速度优化专项（独立优化线，可与 Phase 1 并行）

> **目标**：在不提高 B 站风控触发率、不破坏现有下载/断点续传/格式降级链路的前提下，把长视频外链下载的平均耗时降低 25% 以上；若服务端存在单 IP 限速，则以“达到 CDN 实际上限”为验收目标，而不是盲目增加线程数。

#### 5.1 当前基线与瓶颈判断（`v0.7.0-lite.2`，2026-12-11 实测）

- 样本：B 站 `BV1rXkfzFE9K`，时长 `2090s`（34 分 50 秒），选择 `720p 30fps`，实际文件为 AV1（MP4 头为 `isomav01iso2mp41`），大小 `163.91 MB`。
- 下载区间：`23:30:49–23:36:06`，耗时 `317s`，平均有效下载速率约 `4.13 Mbps`；完整导入任务耗时 `482s`，下载占约 `66%`。
- 当前单个视频的下载**不是多线程/多连接**：`src/backend/bilibili/ytdlp_bilibili.py:285` 的 yt-dlp 命令没有传 `-N` / `--concurrent-fragments`，而 yt-dlp 默认 `concurrent_fragment_downloads=1`。`--http-chunk-size 10M` 只是顺序发送 Range 请求，不会自动并行。
- 720p 30fps 选择器使用 `bv*+ba`（视频流 + 音频流），下载完成后由 ffmpeg 合并；即使开启 `-N`，并行的也是单条视频流/音频流内部的分片，而不是把整个视频拆成多个任务。
- `video_generation_concurrency=5`（`src/backend/api/di/bootstrap.py:787`）是“最多同时运行多少个视频任务”，不是“单个下载开几个连接”。单纯提高该值不会让单个下载变快，多个任务同时下载时反而会分走带宽，并增加风控暴露面。
- AV1 不是本次下载慢的直接原因。AV1 通常能减少传输字节；它主要增加下载完成后的软件解码、抽帧和视觉分析开销。后续优化必须把“网络下载耗时”和“AV1 解码/抽帧耗时”分开统计，避免误判。

#### 5.2 实施步骤

1. **先补观测，不改下载策略**：
   - 在 yt-dlp 启动与完成日志中记录：`format_id`、`vcodec`、`acodec`、`protocol`、`height`、`fps`、`filesize`、`avg_speed`、`elapsed`、`http_chunk_size`、`concurrent_fragments`、重试次数、最终 CDN 主机名。
   - 在任务事件中分别上报 `download`、`merge`、`extract_audio`、`transcribe`、`sample_frames` 的耗时，前端进度文案明确区分“网络下载”和“本地解码/抽帧”。
   - 验收：能根据一条日志独立回答“慢在网络、CDN、合并还是 AV1 解码”，不再依赖人工推算。

2. **建立 B 站下载实验矩阵（先离线基准，不改默认值）**：
   - 并发片段：`N=1,2,4,8`（`-N` / `--concurrent-fragments`）。
   - HTTP 分块：`不设置`、`4M`、`10M`（当前值）。
   - 编码偏好：`auto`、`avc_preferred`、`av01_preferred`。
   - 样本至少覆盖：短视频（<5 分钟）、长视频（>30 分钟）、AV1 与 H.264 各 2 个；每个组合至少跑 3 次，记录中位数与 P95。
   - 测试条件固定：同一网络、同一时段、无其他下载任务；每次使用独立输出目录，避免缓存命中影响结果。
   - 重点观察：`403/429`、片段重试、下载中断、合并失败、文件时长/音画同步是否异常。

3. **增加受控配置项**：
   - `external_import.bilibili.concurrent_fragments`：默认保持 `1`，允许 `1–8`；只有基准证明有效且稳定后才调整默认值。
   - `external_import.bilibili.http_chunk_size_mb`：可空；为空时不传 `--http-chunk-size`，用于对比分块是否真的有益。
   - `external_import.bilibili.codec_preference`：`auto | avc | av01`，默认 `auto`。`avc` 用于兼容性/低解码开销场景，`av01` 用于更小体积场景，不做无条件强制。
   - `external_import.max_concurrent_downloads`：新增独立下载信号量，默认建议 `2`，避免 5 个生成任务同时进入下载阶段把带宽打满。该值与 `video_generation_concurrency` 解耦。

4. **实现并发片段与自适应回退**：
   - 当 `concurrent_fragments > 1` 时，向 yt-dlp 传 `-N <N>`；仅对 DASH/HLS 分片下载生效，直链场景仍应回退为单连接。
   - 首次出现 `403/429`、连续片段失败或速度明显低于 `N=1` 时，自动降回 `1` 并重试一次；记录 `fallback_reason`，不静默吞掉。
   - 保留现有 `--http-chunk-size 10M` 作为可配置项，不直接删除；通过实验决定默认值。
   - 继续保留现有清晰度降级链（720p30 → 720p → 480p → best），并发优化不得绕过该链路。

5. **格式策略与“下载慢/解码慢”分离**：
   - 默认 `codec_preference=auto`，不因为 AV1 解码慢就直接禁用 AV1；先以实测下载耗时和后续抽帧耗时共同决策。
   - 若目标机器无 AV1 硬件解码且用户更在意导入总时长，可在设置中提供“优先 H.264（兼容/低 CPU）”选项；该选项只影响格式偏好，不改变下载并发。
   - 记录最终文件的 `vcodec`、分辨率和时长，防止“下载很快但文件不可播放/音画不同步”被误判为成功。

6. **前端与运维可观测性**：
   - 下载阶段显示实时速度、已下载字节、预计剩余时间、当前格式与编码。
   - 提供“网络下载”和“本地处理”两段耗时摘要，避免用户把 AV1 抽帧耗时误认为下载耗时。
   - 日志中保留 CDN 主机与重试原因，便于判断是单连接限速、节点质量还是本机带宽问题。

#### 5.3 验收指标

- 长视频样本的下载耗时中位数相比当前 `N=1` 基线下降 **≥25%**，或达到实测本机/CDN 带宽上限。
- 下载成功率不低于基线；`403/429`、片段重试率、合并失败率不得显著上升。
- 下载文件可正常播放，时长与源视频一致，音画同步；AV1 与 H.264 样本均需覆盖。
- 开启多片段后，单任务 CPU 额外开销可控；同时运行多个视频时，下载信号量能避免全部任务同时抢占带宽。
- 关闭实验开关后，行为可立即回退到当前单连接链路，且不需要重建既有任务。

#### 5.4 风险与回退

- **B 站风控/限速**：并发片段可能触发 `403/429` 或降低单连接速度。必须保留 `N=1` 回退，并将默认值变更放在独立提交中，便于快速回滚。
- **服务端按 IP 限速**：如果多连接无法提升总吞吐，应停止继续加线程，转向 CDN 节点/代理/重试策略，避免用线程数掩盖网络瓶颈。
- **下载与生成并发叠加**：`video_generation_concurrency=5` 已允许多任务并行；新增下载信号量默认 `2`，防止 5 个任务同时下载造成整体变慢。
- **AV1 解码开销**：AV1 可能让后续抽帧更慢，但不应被误判为下载慢；验收必须拆分阶段耗时。
- **文件完整性**：并发片段不得改变 `.part` 断点续传、合并与最终校验逻辑；任何并发优化都必须通过现有下载/导入回归测试。

#### 5.5 交付物与建议提交拆分

1. **观测提交**：日志字段、阶段耗时、前端速度/ETA，不改变下载行为。
2. **实验提交**：配置项、`-N` 参数、CDN/格式日志与基准脚本；默认值仍为 `N=1`。
3. **默认值提交**：仅在基准通过后调整 B 站默认并发片段与下载信号量，并附实测报告。
4. **格式偏好提交**：可选的 H.264 优先策略及设置页说明。
5. **测试与文档**：命令构造单测、403/429 回退单测、长视频回归、`docs/` 基准结果与本计划更新。

---

## 4. 关键风险与避坑备忘

| 风险项 | 根因 / 现象 | 预防与应对方案 |
| --- | --- | --- |
| `robocopy /XD` 通配符误删嵌套子包 | 原型期 `nvidia_*` 曾误删 `litellm/llms/nvidia_nim` 导致 `litellm` 导入失败 | 必须先枚举 `site-packages` 顶层目录，向 `/XD` 传**完整绝对路径**，且打包后必跑 `smoke_test_pack.py` |
| 对保留组件做内部文件裁剪引发隐蔽缺件 | 原型期裁剪 MySQL 时遗漏 `lib/private` 导致 ICU 正则数据不可用 | **严禁裁剪保留模块的内部文件**（MySQL、Python 依赖、Add-on 包均完整保留），只删 `__pycache__` / `*.pdb` / `*.lib` / `include` 等垃圾文件 |
| 切换 Embedding 模型导致向量维度不匹配 | 本地 `bge-small-zh-v1.5` (512 维) 切换为云端 `text-embedding-3-small` (1536 维) 后 LanceDB 报错 | 测试接口自动返回 `detected_dimensions`；变更 provider/model/dimensions 时强制失效旧索引并在 UI 提示“点击重建知识库索引” |
| Python ABI 不兼容 | 未来基础包从 Python 3.11 升到 3.12 后，旧用户目录里的 `cp311` `.pyd` 扩展会崩溃 | 扩展路径按 `addons/<python_abi>/` 分层存放，ABI 不匹配时自动忽略旧目录并引导重新下载匹配版本 |
| Windows DLL 加载与卸载文件锁 | CUDA (`cublas`/`cudnn`) 与 `ctranslate2` DLL 需注册搜索路径；运行中无法删除已加载 `.pyd/.dll` | 启动期显式 `os.add_dll_directory`；卸载时若遇占用写入 `pending_delete` 清单并在后端重启前清理 |
| 密钥泄露进配置文件 | 用户填写云端 Embedding / Rerank API Key | 严格沿用现有架构：明文 Key 只落 `.env`，`config/settings.toml` 只存 provider / endpoint / model / dimensions |
| B 站下载并发片段过高触发风控 | 增加 `-N` 后可能出现 `403/429`、片段重试或单连接降速 | 默认保持 `N=1`；实验确认后再改默认值；出现风控立即回退 `N=1` 并记录 `fallback_reason` |
| 下载并发与生成任务并发叠加 | `video_generation_concurrency=5` 时多个任务可能同时进入下载阶段，整体带宽反而下降 | 新增独立 `max_concurrent_downloads` 信号量（默认 2），与生成并发解耦，并在前端提示排队状态 |
| Windows 沙盒 / 只读 `TMPDIR` 影响 MySQL 初始化 | InnoDB 优先读取 `TMPDIR` 创建临时文件 | 冒烟与 CI 脚本显式设置 `TEMP` / `TMP` / `TMPDIR` 指向可写工作临时目录 |
| 在 `Low Mandatory Level` 沙盒目录或超长路径内实测 `VSummary.exe` | 进程继承 `Low(0x1000)` 导致 Explorer UIPI 拒绝托盘注册；路径超长（>108 字节）触发单实例 socket 回退警告 | 实机验收必须将压缩包解压至普通短路径（如 `C:\VSummary\` 或 `D:\VSummary\`），避免放在沙盒工作区深层目录 |

---

## 5. 新会话接手检查清单（Next-Session Handoff）

> **阶段进度快照（2026-12-14）**：
> - **Phase 1 已全部完成并提交**：
>   - `6aadaaa`：云端轻量运行时兼容补丁（`rag_models.py` / `runtime_capabilities.py` / `LocalWorkspaceEffects.jsx`）、**Phase 1.1 后端云端 Embedding / Rerank 全链路 API 与测试接口**（含 `embedding_dimensions` 改可选、固定维度模型 `400/422` 进程级自动回退缓存、`job_worker.py` 精确报错）与 **Phase 1.3 `localSetupHealth.js` 云端就绪判定**。
>   - `40d6411`：**Phase 1.2 控制中心设置页方案 A 模块化重构**（4 组 7 Tab + `settings/*` 12 模块、云端未就绪卡纯跳转收敛、统一 `TestResultBar`/`UnsavedBadge`、补齐 `study_plan`/3 个无 Key 本地供应商/`paraformer-8k-v2`、修复保存失败态与更新检查重复请求、同步 `docs/settings-ia.md`；设置回归测试 57/57 PASS、生产构建通过、实机前后端联调验证通过）。
> - **Phase 2 已全部完成（待提交）**：
>   - 后端 `runtime_addons_loader.py` + `runtime_addons_manager.py` + `routes/runtime_addons.py` + `server.py` / `app.py` / `settings.py`；
>   - 桌面壳 Go `App.RestartBackend` + `DesktopBridge.RestartBackend` + `main.go` 接线；
>   - 前端 `desktopBridge.js` + `localWorkspaceApi.js` + `workspaceSettingsActions.js` + `workspacePageModel.js` + `LocalPanels.jsx` + `WorkspaceSettingsPanel.jsx` + `RuntimeTab.jsx`；
>   - 验收：后端 pytest 17/17 PASS（含实机修复：MySQL UTC & `--mysqlx=0`、Job/SSE UTC 对齐）、Go 全量 `go test ./...` & `go build ./...` 全部通过、Node 桌面桥接与 API 测试 46/46 PASS、Vitest 设置与启动测试 14/14 PASS、`verify:workspace-ui-boundary` 与前端生产构建通过。
> - **Phase 3 已全部完成并补齐 GPU Embedding / Reranker 全链路（待提交）**：
>   - 固化 `scripts/package/{environment.lite.yml,settings.lite.toml,build_lite_base.ps1,build_runtime_addons.ps1,smoke_test_pack.py}`，同步更新 `environment.{cpu,gpu}.yml`（补齐 `deno>=2,<3` + `yt-dlp[default]`）与 `start.bat.tpl`（`backend.local.http.server`）。
>   - 新增第 4 个按需运行时扩展 **`rag-gpu-cu12`**（`fastembed` + `onnxruntime-gpu` + CUDA 12 运行库），支持本地 Embedding 与 BGE Reranker GPU 加速；`runtime_addons_loader.py` 强制 `rag-gpu-cu12` 挂载优先级高于 `asr-*` 避免 CPU 版 `onnxruntime` 遮蔽 CUDA；前后端同步补齐 `GPU 就绪`/`CUDA 就绪` 展示、本地 BGE 重排硬件引擎切换与 N 卡直达安装引导；同步修复实测发现的进度条卡 100%、Silero VAD 误杀整段音频重试以及 `faster-whisper` GPU 自动设备配置。
>   - 已实产 `vsummary-lite-cloud-v0.7.0-lite.6.zip`（`623.4 MB`）与 4 个扩展包（`rag-cpu` `12.2 MB` / `rag-gpu-cu12` `1,769.1 MB` / `asr-cpu` `87.6 MB` / `asr-gpu-cu12` `1,277.3 MB`）+ `runtime-addons-manifest.json`，全部通过 `smoke_test_pack.py`、78 项后端单测、32 项前端 Vitest、46 项 Node 桥接测试，并在 `v0.7.0-lite.6` 上同时挂载 `asr-gpu-cu12` + `rag-gpu-cu12` 实测跑通 `BAAI/bge-small-zh-v1.5` 与 `BAAI/bge-reranker-base` 的 `CUDAExecutionProvider` 真机推理。
> - **下一步待办**：
>   1. **Phase 4**：基于 Base + Add-ons 实现 `scripts/package/build_custom_bundle.ps1` 产出「全功能自选离线整合包」。
>   2. **Phase 5（可并行）**：B 站长视频下载速度观测与并发片段优化实验。

在新会话开始接手前，建议按以下顺序快速核对环境：

1. **确认分支与基线**：
   - 确认位于 `D:\AiWork\Orca\vsummary` 的 `feat/desktop-shell-m1` 分支；
   - `git status --short` 仅包含两个勿动的既有文档（`docs/browser-extension.md`、`docs/desktop-startup-optimization-plan.md`）。
2. **确认工具链约束**：
   - Go 命令统一走 `desktop/scripts/go.ps1` 或 `desktop/scripts/build-release.ps1`（勿动系统 `%USERPROFILE%\go`）；
   - 前端构建与测试统一设 `$env:TEMP = "D:\AiWork\Orca\vsummary\temp"`，Vitest 需传 `NODE_OPTIONS="--localstorage-file=D:\AiWork\Orca\vsummary\temp\vitest-ls.sqlite"`；
   - 后端单测使用内置 Python 3.11（`D:\AIProgram\vsummary-full-gpu-v0.6.0\runtime\python.exe`）。
