# VSummary 桌面启动优化计划（后续阶段）

- 日期：2026-12-07（2026-12-15 基于 `v0.6.4` 两次冷启动实测更新并启动 Phase B/C/D 实施）
- 分支：`feat/desktop-shell-m1`
- 状态：Phase 0（commit `f65a99b`）与 Phase A（commit `4c230cc`）已完成；Phase B / C 与 Phase D 关键项（Engine/SessionFactory 复用）已于 2026-12-15 实施并通过单元、架构边界与 Go 桌面壳测试。
- 原则：先实测再优化；每阶段独立可回滚；不破坏 `.importlinter` 边界与既有测试契约。

## 1. 基线（2026-12-07 20:48 启动实测）

数据来源：`.vsummary/logs/desktop.log`、`.vsummary/logs/backend.log`、`.vsummary/mysql/logs/mysqld.err`。

| 时刻 | 事件 | 距上一步 |
|---|---|---|
| 20:48:17.563 | 壳写出第一行日志，开始启动 | — |
| 20:48:17.648 | Python 后端进程 resume | 0.09s |
| 20:48:21.976 | mysqld 进程启动 | 4.33s（Python 导入） |
| 20:48:22.958 | MySQL ready for connections | 0.98s |
| 20:48:24.280 | uvicorn “Started server process” | 1.32s（等 DB + Alembic + 容器） |
| 20:48:24.422 | Application startup complete | 0.14s |
| 20:48:24.681 | 首次 `/api/health` 200 | 0.26s |
| 20:48:24.871 | 首页探测成功 | 0.19s |
| 20:48:24.874 | `startup ready`，开始 LoadURL | — |

合计约 7.31s；21:27 那次 8.8s。**LoadURL 之后还有一段首屏空窗**：

- 20:48：静态资源 `24.975` 完成 → 首个 `/api/health`/`/api/videos` `32.715`，间隔 **7.74s**。
- 21:27：资源 `37.228` 完成 → 首个请求 `42.948`，间隔 **5.72s**。

用户感知的“启动卡住”通常是两段叠加：**splash 7–9 秒 + 首屏空窗 5.7–7.7 秒**。

### 1.1 `v0.6.4`（Cloud-Lite）两次启动实测对比（2026-12-15，`D:\vsummary`）

| 阶段 | 首次运行（全新解压 + 冷盘 + 首次建库） | 第二次运行（已有库 + 热缓存） | 占比 / 说明 |
|---|---:|---:|---|
| 桌面壳拉起 Python | `0.15s` | `0.06s` | 壳开销极低 |
| **Python 顶层模块导入期** | **`20.45s`** | **`4.63s`** | **占总时长 60.0% / 69.4%，绝对主力瓶颈** |
| MySQL 初始化 / 启动至可连 | `5.96s`（含首次 `--initialize-insecure` `2.77s`） | `0.62s` | 常规启动仅 `0.62s` |
| DB 等待 + Alembic + 容器 + FastMCP + Uvicorn | `7.24s`（含首次全量建表约 `5s`） | `1.14s` | 已有库仍每次导入并执行 `alembic` |
| 健康探测 + 切页（`startup ready`） | `0.29s` | `0.22s` | 250ms 轮询引入半周期平均延迟 |
| **壳开始 → `startup ready` 合计** | **`34.10s`** | **`6.68s`** | Phase A 生效后首屏全 API 仅 `0.21–0.25s` |

`python -X importtime -c "import backend.local.http.server"` 复测（热缓存 `3.22–3.95s`，半冷 `11.07s`）：
- `backend.local.http.app` → `backend.api.common.app` → `backend.api.di.bootstrap` → `backend.api.adapters.agent_runtime_provider`：**`2.21–2.62s`**
  - `rag_retrieval_proxy` → `agent_memory` → `lancedb`（`1.02–1.10s`，含 `pyarrow.dataset`/`pandas`/`lance_namespace`）+ `llama_index.core`（`0.66–0.73s`）：**`1.66–1.89s`**
  - `backend.agent_graph` → `langgraph` + `langchain_core`：**`0.53–0.65s`**
- `backend.local.persistence.managed_mysql` → `migrate` → `alembic`（连带 `sqlalchemy.dialects.postgresql/mssql`）：**`0.11–0.44s`**
- 额外实测发现：后台会持续请求 `GET /api/workspace/index/status?series_id=<id>`，因此 `index_health.py` 在**无索引或目标系列尚无已索引视频时也绝不能触发 `lancedb` / `llama_index` 导入**。

## 2. 根因清单

### 2.1 首屏字体阻塞（P0，前端）

- `src/frontend/index.html:7-12` 与 `src/frontend/dist/index.html:7-12` 在 `<head>` 同步加载 `https://fonts.googleapis.com/...` 样式表。
- 审计日志显示资源加载完成到首个 API 请求之间无任何请求，间隔 5.7–7.7s；本机 curl `fonts.googleapis.com` 的 CSS 约 2.1s，`fonts.gstatic.com` 域名 4.6s 才返回 404。
- CSS 字体回退链已包含 PingFang SC / Microsoft YaHei / Segoe UI，移除该链接不会缺字。
- **已实测确认（2026-12-08）**：在真实桌面壳内用 WebView2 CDP 做五阶段 A/B（同一后端会话、禁用缓存、窗口前台、禁用后台节流）。时间均相对 document 请求：

| 阶段 | `fonts.googleapis.com` CSS | DOMContentLoaded | 首个 `/api/health` |
|---|---|---|---|
| 基线 | 4.72s 后 `ERR_CONNECTION_CLOSED` | 4.77s | 4.80s |
| 阻断 googleapis+gstatic | 0.02s 被拦截 | 0.06s | 0.06s |
| 仅阻断 googleapis | 0.02s 被拦截 | 0.06s | 0.06s |
| 解除阻断 | 1.30s 后失败 | 1.30s | 1.31s |
| 再次阻断 | 0.02s 被拦截 | 0.06s | 0.07s |

  应用脚本 0.10s 已下载完但未执行；首个 API 的 initiator 是 `assets/index-*.js`，排除后端轮询、React 挂载、脚本体积等解释。`fonts.gstatic.com` 从未发出请求，说明阻塞源就是 `fonts.googleapis.com` 的 CSS，而非字体文件。trace：`C:\Users\admin\AppData\Roaming\orca\chat-scratch\9af26398a29fe6c18a1c911053d68573\fonts-cdp\fonts-trace.json`。

- **独立复核（2026-12-08）**：Orca 会话 `8094b01e-86fe-456b-9f23-291bf82e3c12` 对原始 trace 做只读复核，结论 confirmed（置信度 >95%）。它确认外部 `<link rel="stylesheet">` 位于模块脚本之前，同时阻塞首绘与脚本执行；并指出探针有两处不影响结论的统计瑕疵：lifecycle 未按 `loaderId` 过滤、懒加载 chunk 被计入 `last_asset`。三路独立复核（数据、前端、冷启动日志）也均为 confirmed（0.90 / 0.94 / 0.80）。

- **Phase A 已实现并验收（2026-12-08）**：commit `4c230cc` 删除 `src/frontend/index.html` 的两条 preconnect 与 Google Fonts 样式表；`npm --prefix src/frontend run build` 重建 dist。3 次无 CDP 真实冷启动：

| 运行 | `startup ready → GET /` | `GET / → 首个 /api/health` | `startup ready → 首个 /api/health` |
|---|---|---|---|
| 1 | 0.022s | 0.157s | 0.179s |
| 2 | 0.022s | 0.155s | 0.177s |
| 3 | 0.000s | 0.181s | 0.181s |

  修复前同口径为 5.4s 以上。三次 10s 截图均已是完整知识工作台，无空白首帧；三次退出均 `code=0`，无 VSummary/mysqld 残留。截图：`C:\Users\admin\AppData\Roaming\orca\chat-scratch\9af26398a29fe6c18a1c911053d68573\cold-start-after-fix\run{1,2,3}-10s.png`。

### 2.2 启动期重导入（P0/P1，后端）

导入剖析（`-X importtime` 累计，嵌套不可相加）：

| 模块 | 累计 |
|---|---|
| `backend.api.common.app` | 5.4s |
| `backend.api.di.bootstrap` | 5.0s |
| `backend.api.adapters.agent_runtime_provider` | 4.5s |
| `backend.api.adapters.rag_retrieval_proxy` | 3.4s |
| `vsummary...rag.agent_memory.index_builder/retrieval` | 3.4s |
| `lancedb` | 2.0s |
| `llama_index.core` | 1.3s |
| `agent_graph` / `langgraph` | 1.0s / 0.9s |
| `pandas` + `pyarrow` | ~0.9s |

关键导入链：

1. `src/backend/api/di/bootstrap.py:21` 顶层导入 `LazyAgentRuntimeProvider`。
2. `src/backend/api/adapters/agent_runtime_provider.py:11-25` 顶层导入 `agent_graph`、`agent_memory`、`rag_retrieval_proxy` 等。
3. `src/backend/api/adapters/rag_retrieval_proxy.py:6-8` 顶层导入 `SeriesRetrievalService` / RAG 模型。
4. `src/backend/api/di/workspace_services.py:9` 顶层导入 `AgentGraphService`（仅类型注解使用，文件已有 `from __future__ import annotations`），经 `agent_graph/__init__.py:1` 拉起 `langgraph`。
5. `src/backend/video_summary/infrastructure/rag/agent_memory/index_health.py:8` 顶层 `import lancedb`；`retrieval.py:24-32` 顶层导入 `llama_index`。首页 `/api/workspace/index/status` 会触发这条链。
6. `bootstrap.py` 顶层还有 DrissionPage、yt_dlp、chaoxing、FasterWhisperModelManager、LLM 工作流等重导入。
7. `src/backend/mcp/video_series_server.py` 的 `create_mcp_server` 在 `create_app` 时同步构建 FastMCP。

注意：`/api/health` 依赖 `WorkspaceServicesDep`（`src/backend/api/routes/health.py`），所以懒加载的目标是**缩短导入时间**，不是让 uvicorn 在 DB/容器之前绑定；`server.py:84-105` 仍需先建 MySQL、容器，再启动 uvicorn。

### 2.3 数据库与迁移（P2）

- `src/backend/local/persistence/managed_mysql.py:142` 每次启动执行 `upgrade_to_head()`。
- `alembic` 导入 0.23s；1.32s 中还包含 DB 轮询、容器构建、FastMCP 导入。
- 不要写 `runtime.json` 缓存 schema revision：恢复 `mysql/data` 备份、覆盖安装或降级时会与真实库脱节。正确做法是连上 MySQL 后查 `SELECT version_num FROM alembic_version`，与代码 head 比对。

### 2.4 次级阻塞

- `/api/settings` 触发 `detect_runtime_capabilities()`：`nvidia-smi`（2s 超时）、`powershell Get-CimInstance`（2s 超时）、`import onnxruntime`（`src/backend/video_summary/infrastructure/runtime_capabilities.py`）。
- MySQL 重复建连销毁：`_require_database_driver`、`_wait_for_database` 各建引擎；`server.py` 两次 `create_session_factory`。
- 轮询间隔 250ms：`managed_mysql.py:291`、`desktop/internal/shell/app.go:603`。
- 静态资源 `Cache-Control: no-store`（`src/backend/api/http/static_assets.py`），回环传输影响较小，属可选优化。
- 预编译 `.pyc`：**不实施**。`PYTHONDONTWRITEBYTECODE=1` 只禁写不禁读；`scripts/build_release.ps1:587-595` 反而清理 `.pyc`，`:947` 增量包排除 `.pyc`；实测差异在噪声内。

## 3. 决策摘要

| 选项 | 决策 | 阶段 | 预期收益 | 主要风险 |
|---|---|---|---|---|
| 1. Splash 计时/阶段 | 采纳，独立实施 | Phase 0 | 0s 真实加速；消除“假死”体感 | 阶段写入不能阻塞 `startupLoop`；防覆盖首页 |
| 字体阻塞 | 采纳，优先验证 | Phase A | 首屏空窗 5.7–7.7s → <1s | 字体回退外观变化；自托管增加包体 |
| 2. RAG/Agent 懒加载 | 采纳（修正预期） | Phase B | 启动导入省 3–4s | 首用冷加载；测试/打包边界；首页请求仍触发 RAG |
| 3. 迁移缓存 | 采纳改良版 | Phase C | 0.3–0.8s | 迁移判定必须查库，不能信任缓存文件 |
| 5. 预编译 pyc | 否决 | — | 噪声内 | 包体膨胀、无实测收益 |

## 4. Phase A：移除/自托管首屏字体（前端，无后端改动）

**改动**

- 删除 `src/frontend/index.html` 与 `src/frontend/dist/index.html` 中的 `fonts.googleapis.com` / `fonts.gstatic.com` 链接；或改为本地自托管字体文件。
- 保留 CSS 字体回退链（`IBM Plex Sans` 在前，系统字体兜底）；如选择自托管，新增 `@font-face` 并随包发布。
- 重新构建前端：`npm --prefix src/frontend run build`。

**验收**

- `startup ready`（LoadURL）到首个 `/api/videos` 从 5.7–7.7s 降到 **<1s**。
- 断网/无代理环境首屏正常，无外部字体请求。
- 浅色/深色主题、中文/英文界面无字体缺失。

**回滚**：恢复原 `<link>` 即可。

## 5. Phase B：RAG/Agent 懒加载与 `server.py` 启动重叠（后端）

**具体实施项**

1. `src/backend/api/di/workspace_services.py`：`AgentGraphService`、`AgentContextBudgetService` 等仅用于类型注解的导入移入 `if TYPE_CHECKING:`，切断对 `backend.agent_graph` / `langgraph` 的顶层拉起。
2. `src/backend/api/adapters/rag_retrieval_proxy.py`：`SeriesRetrievalService` 移入 `if TYPE_CHECKING:`，消除导入代理类时的 `agent_memory` 链式加载。
3. `src/backend/api/adapters/agent_runtime_provider.py`：把 `agent_graph`、`agent_memory`、`rag_retrieval_proxy`、`LiteLLMChatGateway`、`LiteLLMNativeWebSearchGateway` 等重导入移入对应方法内；保留测试 `mock.patch` 所需的轻量模块级符号（`load_env_settings`、`load_settings`、`normalize_openai_base_url`、`load_effective_settings`、`_resolve_local_reranker_cache_dir`）。
4. 拆分轻量索引元数据模块 `src/backend/video_summary/infrastructure/rag/agent_memory/index_metadata.py`（零 `lancedb` / `llama_index` 依赖，承载 `INDEX_TABLE_NAME`、`build_embedding_profile`、`_build_video_signature`、`_read_signature_file`、`_write_signature_file`、`_escape_lance_string`、`has_lance_table_dir`），并在 `retrieval.py` 保留兼容重导出；重构 `index_health.py`：
   - 顶层移除 `import lancedb` 与 `retrieval` 导入；
   - `plan.generation` 为空、索引目录/manifest/profile 缺失、`series_id is None`，或 `series_id` 下尚无已入库签名的已处理视频时，**全程不导入 `lancedb`**；
   - 仅当 `series_id` 存在且 manifest 中确有对应已处理视频签名时，才局部 `import lancedb` 做行存在性校验。
5. `src/backend/local/http/server.py`：把 `build_local_container`、`create_app` 移出模块顶层，在 `managed_mysql.start_and_migrate(..., on_server_started=...)` 拉起 `mysqld` 子进程后立即预导入，使 `mysqld` 启动（约 `0.62s`）与 FastAPI/路由导入在主线程中确定性重叠，无额外线程竞争。

**验收**

- `python -X importtime -c "import backend.local.http.server"` 与 `import backend.local.http.app` 不再出现 `lancedb`、`llama_index`、`langgraph`、`alembic`。
- `GET /api/workspace/index/status`（含无索引/未索引系列的 `?series_id=...` 轮询）不触发 `lancedb`/`llama_index` 导入，耗时 **<100ms**。
- Agent/RAG 首次调用功能正常；`.importlinter` 边界与既有单测全绿。

## 6. Phase C：迁移快检、轮询收紧、硬件能力缓存与连接复用（后端 + 桌面壳）

**具体实施项**

1. `src/backend/video_summary/infrastructure/persistence/migrate.py`：
   - 将 `alembic.command` / `alembic.config.Config` 改为函数内局部导入；
   - 新增基于 `ast` 静态解析 `migrations/versions/*.py` 并校验 DAG 完整性（无重复 revision、父节点存在、无环/断连环）的 `expected_head_revisions()` 与 `is_database_at_head(connection)`（直接用已有 `Connection` 查 `SELECT version_num FROM alembic_version` 与代码 head 集合严格原样比对；表缺失、异常、重复/空白行、多头或不一致一律返回 `False` 走完整 `upgrade_to_head`）。
2. `src/backend/local/persistence/managed_mysql.py`：
   - 移除顶层 `from ...migrate import upgrade_to_head`，改为保留同名延迟包装函数 `upgrade_to_head(options)` 以兼容既有测试 `patch`；
   - `_require_database_driver()` 改为直接校验 PyMySQL 驱动，不再构建并销毁临时 Engine；
   - 已有实例连上 MySQL 后，先用已建立的连接判断 `is_database_at_head(connection)`，若已处于 head 则跳过 `upgrade_to_head()`（仍执行 `before_migrate`），否则照常升级；
   - `_wait_for_database` 轮询间隔从 `250ms` 收紧至 `50ms`，新增 `on_server_started` 回调并在新启/重启 `mysqld`（含首次建库/恢复及换端口重启，不含已运行实例复用）时触发，且记录活跃运行端口供 `stop()` 优雅关闭、不把回调异常误包装为 `ManagedLocalMySqlError`。
3. `src/backend/local/http/server.py`：复用单一 `sessions`（`create_session_factory`），消除 `before_migrate` 内重复建连及未释放临时 Engine 的问题。
4. `src/backend/video_summary/infrastructure/runtime_capabilities.py`：增加线程安全的进程级缓存（`detect_runtime_capabilities(*, refresh: bool = False)` + `invalidate_runtime_capabilities_cache()`），并在 `runtime_addons_loader.py` / `runtime_addons_manager.py` 的扩展加载、安装与卸载处失效缓存。
5. `desktop/internal/shell/app.go`：将 `/api/health` 启动轮询间隔从 `250ms` 收紧至 `50ms`。

**验收**

- `import backend.local.persistence.managed_mysql` 不再导入 `alembic`。
- 全新库、已有库（at head）、旧版备份恢复、降级/head 漂移、损坏 `alembic_version` 五种场景单测全绿。
- `detect_runtime_capabilities()` 连续调用命中缓存且 `invalidate` / `refresh=True` 生效。
- Go 桌面壳单测全绿。

## 7. Phase D：可选优化

- 复用 `managed_mysql` 与 `server.py` 的 SQLAlchemy Engine，减少重复握手。
- 带 hash 的 `/assets/*` 改长缓存（当前 `no-store`），减少回环重复传输。
- 评估 WebView2 启动参数 / 杀软排除对冷启动的 1–2s 波动。

## 8. 不实施

- 预编译 `.pyc`（选项 5）。
- 以 `runtime.json` 记录 schema revision 的迁移缓存方案。

## 9. 验收矩阵与实测结果（2026-12-15）

### 9.1 模块导入耗时前后对比（同一 `D:\vsummary\runtime\python.exe` 热缓存口径）

| 模块 | 优化前 | 优化后 | 改善与加载集合 |
|---|---:|---:|---|
| `backend.local.http.server` | `3.22–3.95s` | **`0.12–0.14s`** | **-96%**；`lancedb`/`llama_index`/`langgraph`/`alembic`/`fastapi`/`uvicorn` 均为 `[]`，进程启动约 `0.13s` 即可拉起 `mysqld` |
| `backend.local.persistence.managed_mysql` | `0.44s`（含 `alembic`） | **`0.46s`（仅 `sqlalchemy`，无 `alembic`）** | `alembic` 与 `postgresql/mssql` 方言完全移出启动热路径 |
| `backend.local.http.app` | `2.76–3.46s` | **`1.16–1.34s`** | **-60%+**；彻底消除 `lancedb`/`llama_index`/`langgraph`/`pandas`/`pyarrow`/`alembic`，并通过 `on_server_started` 与 `mysqld` 启动（`~0.62s`）重叠 |
| `inspect_index_health`（无索引/未索引 `series_id`/工作区级） | 触发 `lancedb` + `llama_index` | **零 `lancedb`/`llama_index` 导入** | 已由 `test_startup_lazy_imports.py` 子进程探针锁定 |

### 9.2 自动化验证

- `tests/backend/unit/api/test_startup_lazy_imports.py`、`test_migration_fast_check.py`、`test_onnx_runtime_capabilities.py`、`test_index_health.py`、`test_mysql_persistence_foundation.py`、`test_macos_runtime.py`、`test_runtime_addons.py`、`test_release_packaging.py` 等：**78 passed, 1 skipped**（POSIX flock 仅非 Windows）；
- 扩展单测（`unit/api`、`unit/agent_memory`、`unit/persistence`、`unit/settings`）：Cloud-Lite 与完整运行时全绿；
- `.importlinter` 架构边界：**11 kept, 0 broken**；
- 桌面壳 Go 单测（`desktop/scripts/go.ps1 test ./...`）：**全部通过**（`desktop/internal/shell` 含 50ms 轮询改动）。

### 9.3 验收矩阵

| 场景 | 期望 |
|---|---|
| 正常冷启动 | `startup ready` ≤3.3s（Phase B/C 打包实测待下一次打包验证），首屏 API <1s（Phase A 已验证 `0.21–0.25s`） |
| 断网/无代理 | 首屏无外部字体请求，正常渲染 |
| 后端启动失败 | 250ms 内切错误页，splash 计时停止 |
| MySQL 锁冲突 | 错误页可读，重试可用 |
| 全新数据库 | 初始化 + 迁移成功 |
| 已有数据库 | `alembic_version` 快检命中 head 跳过迁移且数据可读 |
| 备份恢复/降级 | `alembic_version` 不匹配自动走完整 `upgrade_to_head`，不静默跳过 |
| 首次 Agent/RAG 调用 | 功能正常；`lancedb`/`llama_index`/`langgraph` 首次调用按需加载 |

## 10. 参考

- 审计会话 `orca_session_id:8094b01e-86fe-456b-9f23-291bf82e3c12` 的报告。
- agy CLI 独立评审：`C:\Users\admin\AppData\Roaming\orca\chat-scratch\9af26398a29fe6c18a1c911053d68573\agy-review.md`。
- 代码位置见各节行号；日志位于 `.vsummary/logs/`。
