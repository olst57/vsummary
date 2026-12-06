# VSummary 桌面壳 M1 规划与执行契约

本文档由 **AGY（规划 / 顾问 / 审核）** 制定，作为 **M1 — 完善受管运行时、优雅关闭、托盘健壮性与故障诊断页** 的单一事实源与验收基准，由 **Claude（编排者）** 负责拆解并调度 **Codex (`codex`)** 与 **DeepSeek Harness (`dsh`)** 落地实现。

---

## 一、M1 核心目标与范围

在已验证通过的最小 POC 基础上，将 `desktop/` 升级为可稳定管理真实 VSummary 本地 Python + 私有 MySQL 8.4 运行时的桌面外壳，并一次性收口 POC 实测中发现的问题。

### 明确包含（In Scope）
1. **受管运行时与环境完整对齐**（`desktop/internal/config`、`desktop/internal/runtime`）
2. **零控制台跨平台优雅关闭机制**（`desktop/internal/runtime` + 极少量 `src/backend/local/http/server.py` 协同 + `desktop/testdata/fake_backend.py`）
3. **故障诊断页完善与壳层健壮性修复**（`desktop/internal/shell`、`desktop/internal/bridge`、`desktop/assets`）
4. **单元测试与端到端自动验证升级**（`desktop/.../*_test.go`、`desktop/scripts/verify-poc.ps1` 或 `verify-m1.ps1`、`tests/...`）

### 明确不做（Out of Scope，留给 M2/M3/M4）
- 不改 `src/frontend/`（前端 `desktopBridge.js` 属于 M2）
- 不改 `updater/apply_and_restart.py` 或 `scripts/build_release.ps1`（属于 M3）
- 不重构前端 UI 视觉（属于 M4）
- 不引入任何系统级安装或修改用户目录（硬红线）

---

## 二、硬红线与仓库约束

1. **项目内工具链与目录隔离（严禁破坏）**：
   - 所有 Go 命令**必须**通过 `.\desktop\scripts\go.ps1`（或 `build-poc.ps1`）执行，**严禁**直接调用系统 `go` 或写入 `%USERPROFILE%\go`、`%LOCALAPPDATA%\go-build`、`%APPDATA%\go`。
   - 所有运行时数据、WebView2 数据、临时文件、测试目录必须留在仓库 `.vsummary/` 下，确保系统 `%LOCALAPPDATA%\vsummary-POC`、`%APPDATA%\vsummary-POC`、`%USERPROFILE%\.vsummary-POC` 零污染且 `delta=0`。
2. **Python 架构契约（`.importlinter`）**：
   - Python 侧仅允许在 `src/backend/local/http/server.py` 做极薄协同（以及在 `tests/` 新增单测）；不得让 `backend.core` / `backend.api` / `backend.video_summary` 依赖 `backend.local`。
   - 不得破坏 `start.bat` / `start.command` / 直接运行 `python -m backend.local.http.server` 的既有行为（新机制必须由显式环境变量开关启用，默认关闭）。
3. **跨平台编译与零 CGO**：
   - 保持 `CGO_ENABLED=0` 纯 Go 编译，`go test ./... -count=1` 与 `go vet ./...` 零警告通过。
   - `go build -trimpath -buildvcs=false -ldflags "-s -w -H=windowsgui -X github.com/egoist/mygo.production=1"` 必须成功产出 `desktop/dist/vsummary-POC.exe`（M1 暂保持同产物名以兼容现有脚本与验证链路）。

---

## 三、详细技术设计与任务模块拆分

建议拆分为 **3 个核心开发包（可按文件分区并行或分阶段推进）+ 1 个集成回归验证包**，由 Claude 视并发策略决定是否使用独立 child worktree 或严格文件互斥分区。

### 模块 M1-A：受管运行时与环境对齐（建议主责：`codex`）

**涉及文件**：
- `desktop/internal/config/runtime_config.go`
- `desktop/internal/config/ports_test.go`（及新增 `runtime_config_test.go`）
- `desktop/internal/runtime/env_windows_test.go`（及 `supervisor.go` 中环境/路径准备辅助函数）

**具体要求**：
1. **首次运行 `.env` 自动初始化**（对齐 `scripts/package/start.bat.tpl`）：
   - 在启动受管后端前，若 `<BackendRoot>\.env` 不存在且 `<BackendRoot>\.env.example` 存在，安全复制 `.env.example` → `.env`（使用原子写或排他创建，绝不覆盖已有 `.env`）；仅在 `--launch-backend` 且非 `fake_backend`（或提供可测试函数）时执行，复制结果写入日志。
2. **环境变量严格对齐 `scripts/package/start.bat.tpl` / `start.bat`**：
   - 修复 POC 偏差：`HF_HOME` 改为 `<DataRoot>\cache\huggingface`，`HUGGINGFACE_HUB_CACHE` 改为 `<DataRoot>\cache\huggingface\hub`（原 POC 写成了 `<DataRoot>\hf`，必须对齐）。
   - `PATH` 注入顺序对齐 `start.bat.tpl`：`runtime\Lib\site-packages\nvidia\*\bin` 置于最前（按稳定排序），随后 `runtime`、`runtime\Library\bin`、`runtime\Scripts`，再接原系统 `PATH`。
   - 保持 `VSUMMARY_DATA=<DataRoot>`、`PYTHONPATH=<BackendRoot>\src`（`fake_backend` 时追加 `desktop\testdata`）、`TMP`/`TEMP=<DataRoot>\temp`、`VSUMMARY_DESKTOP_PID`、`VSUMMARY_DESKTOP_EXE`、`PYTHONDONTWRITEBYTECODE=1`、`PYTHONUNBUFFERED=1`，并保持 `LOCALAPPDATA` 还原为系统原值（`OrigLocalAppData`）。
3. **Python 与 MySQL 运行时自动探测（兼容 Pack 整合包 & 源码态）**：
   - 新增可选 CLI 参数 `--mysql-home <dir>`（默认空，走自动探测）。
   - **Python 探测顺序**（当 `--python` 未显式传或为默认值时）：
     1. 显式 `--python`（若用户明确传入则严格使用，不静默替换）；
     2. `<BackendRoot>\runtime\python.exe`（整合包）；
     3. `<BackendRoot>\.venv\Scripts\python.exe`（源码 venv）；
     4. 回退 `PATH` 中的 `python`。
   - **MySQL Home 探测顺序**（当 `--backend-module != "fake_backend"` 时做预检，或记录清晰探测来源）：
     1. 显式 `--mysql-home`；
     2. `<BackendRoot>\runtime\mysql`（整合包，检查 `bin\mysqld.exe` 与 `share` 目录）；
     3. 环境变量 `VSUMMARY_MYSQL_HOME`；
     4. `PATH` 中 `mysqld.exe` 所在目录的上级目录（校验含 `bin\mysqld.exe` 与 `share`）；
     5. `%ProgramFiles%\MySQL\MySQL Server *`（校验含 `bin\mysqld.exe` 与 `share`）。
   - 启动真实后端前若未找到合法 Python 或 MySQL Home，返回清晰、面向用户的中文诊断错误（例如“未找到内置或已安装的 MySQL 8.4，请检查 runtime/mysql 或设置 VSUMMARY_MYSQL_HOME”），直接进入故障诊断页而不是盲目拉起后吐出难懂的堆栈。
4. **端口探测与冲突说明**：
   - 保持优先使用首选端口（默认 `4173`）；当首选端口被占用时：
     - 先短超时（<=500ms）探测 `GET http://127.0.0.1:<preferred>/api/health`：记录占用情况（是疑似其他 VSummary 实例还是未知程序）；
     - 回退到空闲回环端口时，在 `Options`/状态中记录 `PreferredPort`、`ActualPort` 及 `PortFallbackReason`，写入 `desktop.log` 并在诊断/状态信息中可展示（提醒 Chrome 插件/MCP 地址已变更）。

---

### 模块 M1-B：零控制台跨平台优雅关闭机制（建议主责：`codex` 或 `dsh`）

**涉及文件**：
- `desktop/internal/runtime/supervisor.go`
- `desktop/internal/runtime/supervisor_test.go`
- `desktop/testdata/fake_backend.py`
- `src/backend/local/http/server.py`
- `tests/` 下新增针对 stdin 优雅关闭的单测（如 `tests/test_local_server_stdin_shutdown.py`，注意本机是 Python 3.14 且无完整依赖，单测尽量只用标准库 mock `uvicorn.Server` 对象，确保不依赖 `uvicorn`/`sqlalchemy` 也能运行！）

**核心设计契约（AGY 拍板方案：Stdin EOF 控制通道 + Job Object 兜底）**：
1. **协议约定**：
   - Go 壳启动子进程时注入环境变量：`VSUMMARY_SHUTDOWN_ON_STDIN_EOF=1`。
   - Go 壳在 `cmd.Start()` 前调用 `cmd.StdinPipe()` 持有写端 `stdinPipe`（运行期间保持打开，不写入无关数据）。
   - **优雅关闭流程 `Supervisor.Shutdown(grace)`**：
     1. 先向 `stdinPipe` 写入 `"shutdown\n"` 并立即关闭 `stdinPipe`（关闭写端产生 EOF，即使写入失败关闭也能触发 EOF）；
     2. 在非 Windows 平台可同时发 `SIGTERM` / `os.Interrupt`；在 Windows 无控制台子进程上**不再调用必败的 `os.Interrupt` 产生噪音日志**（或仅在未持有 stdinPipe 时尝试）；
     3. 等待 `<-done` 最多 `grace`（默认 10s，托盘退出传 10s）；
     4. 若在 `grace` 内子进程自行退出 → 关闭 Job Object & 日志，正常返回（预期耗时 < 1s，彻底解决 POC 托盘退出干等 8s 问题！）；
     5. 若 `grace` 超时仍未退出 → 记录超时警告，调用 `s.Kill()` 关闭 Job Object 强杀整棵进程树。
   - **强杀/崩溃兜底**：保持现有 `CREATE_SUSPENDED` + `AssignProcessToJobObject(KILL_ON_JOB_CLOSE)` + `ResumeThread` 零窗口机制不变。
2. **Python 后端协同（`src/backend/local/http/server.py`）**：
   - 新增独立、可单测的轻量函数（如 `install_stdin_shutdown_watcher(server, *, stream=None, env=None)`）：
     - 仅当 `os.environ.get("VSUMMARY_SHUTDOWN_ON_STDIN_EOF") == "1"` 时启动一个 `daemon=True` 的后台线程；
     - 线程循环读取 `stream.readline()`（默认 `sys.stdin`）；一旦读到空字符串（EOF）或去掉空白后为 `"shutdown"`，立即设置 `server.should_exit = True` 并退出线程；
     - 捕获 `OSError`/`ValueError` 避免解释器关闭阶段异常；
     - 在 `main()` 中调用 `install_stdin_shutdown_watcher(server)` 后再 `server.run()`。
   - **验证行为**：Uvicorn 检测到 `server.should_exit = True` 后优雅结束事件循环 → 执行 ASGI `lifespan` `finally`（停 `outbox_worker`/`job_worker`）→ 走出 `with local_server(...)` 执行 `finally`（`sessions.kw["bind"].dispose()` + `managed_mysql.stop()`）→ 正常退出码 `0`。
   - 未设置该环境变量时，完全不启动线程，与原行为 100% 一致。
3. **`desktop/testdata/fake_backend.py` 协同升级**：
   - 支持 `VSUMMARY_SHUTDOWN_ON_STDIN_EOF=1`（同时支持可选环境变量 `FAKE_BACKEND_IGNORE_SHUTDOWN=1` 模拟“卡死不退出”以测试超时强杀兜底路径！）：
     - 正常收到 stdin `"shutdown"` 或 EOF 时：打印 `fake_backend graceful_shutdown_start`，优雅终止自己拉起的 child/grandchild，关闭 HTTPServer，打印 `fake_backend graceful_shutdown_done`，以 `0` 退出；
     - 当 `FAKE_BACKEND_IGNORE_SHUTDOWN=1` 时忽略 stdin EOF，验证 Go 端 `Shutdown(grace)` 在超时后仍通过 Job Object 完整回收父/子/孙进程树。

---

### 模块 M1-C：故障诊断页完善、托盘健壮性与壳层问题收口（建议主责：`dsh` 或 `codex`）

**涉及文件**：
- `desktop/internal/shell/app.go`
- `desktop/internal/shell/tray.go`
- `desktop/internal/shell/splash.go`
- `desktop/internal/shell/splash_test.go`（新增单元测试！）
- `desktop/internal/bridge/desktop_bridge.go`
- `desktop/assets/splash.html`
- `desktop/assets/mock.html`
- `desktop/cmd/vsummary-desktop/main.go`（仅做新选项/回调接线）

**具体要求**：
1. **故障诊断页完善**（`splash.go` + `desktop_bridge.go`）：
   - 展示清晰结构化信息：版本、运行模式、首选端口 vs 实际端口（若发生端口回退需高亮提示插件/MCP 地址变化）、origin、数据目录、错误原因、最近 100 行日志（优先合并 desktop.log 与 backend.log 的环形缓冲）。
   - 提供 3 个按钮：
     1. **重试启动**：调用 `DesktopBridge.RetryStartup()`；
     2. **打开日志目录**：新增 `DesktopBridge.OpenLogsDir() error`，使用 `explorer.exe <DataRoot>\logs` 打开日志目录（目录不存在先 `MkdirAll`）；
     3. **复制诊断信息**：前端一键复制完整纯文本诊断包（版本、OS、模式、端口、origin、错误原因、最近日志），优先 `navigator.clipboard.writeText`，失败时降级用隐藏 `<textarea>` + `document.execCommand('copy')`，并显示「已复制」状态反馈。
2. **`RetryStartup` 切回加载页**（`app.go`）：
   - 当 `startupLoop` 收到重试信号并进入新一轮启动时，**先调用 `p.LoadHTML(assets.SplashHTML, "")`** 切回加载页，避免用户在长达 45s 的等待期间停留在旧错误页。
   - 启动页（`splash.html`）可展示简洁清晰的阶段提示文案（“正在准备运行环境与本地服务…”）。
3. **托盘健壮性与菜单完善**（`tray.go`）：
   - 修复 `a.tray` 并发访问竞态（用 `trayMu` 或 `winMu` 保护读写）。
   - 托盘注册重试：当首次检查日志发现 `notification area did not take the tray icon` 时，增加有限次退避重试（例如最多重试 2 次，间隔 1s / 2s，每次先销毁旧 tray 再重新 `NewTray` 并按当前时间片/行号检查新日志，避免被历史拒绝日志误判！）；若全部失败，再销毁托盘并保持 `trayReady=false`（关闭窗口直接退出）。
   - 完善托盘右键菜单：
     - 「显示主窗口」
     - 「在浏览器中打开」（调用系统默认浏览器打开当前 `StartupURL` / `Origin`）
     - 「打开数据目录」
     - 「打开日志目录」
     - 分隔线
     - 「退出」（调用 `QuitFromTray()`，使用 `10 * time.Second` grace）。
4. **收口其余 POC 实测小问题**：
   - `app.go` 中 `ExitAfter` 触发退出时同步调用 `a.quitOnce.Do(func() { close(a.quitCh) })`，与 `QuitFromTray` / `OnBeforeQuit` 保持一致。
   - `mock.html` 视频提示统一写明 `--mock-video` / `--video-file`。
   - 为 `shell` 包补齐可运行的单元测试（例如 `ErrorPageHTML` 渲染与 HTML 转义、端口回退提示、诊断文本输出、`RetryStartup` 非阻塞投递等），提升测试覆盖率。

---

## 四、编排与协作规则

1. **角色职责**：
   - **AGY（规划 / 顾问 / 审核）**：已输出本规划文档。Claude 遇到架构疑问、接口边界分歧或环境阻塞时，必须通过 `ask` 询问 AGY 决策；全部开发完成后由 Claude 提交集成结果与证据，由 AGY 做最终代码审查与实机回归测试。
   - **Claude（编排者）**：
     - 根据本规划拆解清晰任务，调度 **`codex`** 与 **`dsh`**（DeepSeek Harness）协作执行（两者都必须真正参与分工，按擅长模块分配，如：M1-A + M1-B 或核心 Go runtime 给 `codex`，M1-C 诊断页/托盘/单测或 Python 侧/验证脚本给 `dsh`；具体切分由 Claude 结合文件无冲突原则编排）。
     - 若并行调度编辑仓库文件，**必须确保不同 worker 之间无共享文件写入冲突**（使用独立 `new-child` worktree 再由 Claude 合并，或严格按模块互斥文件分区并在最后由 Claude 统一集成接线）。
     - 负责汇总结果、运行全套构建与验证脚本（`build-poc.ps1`、`verify-poc.ps1`、Python 单测、新增 M1 优雅关闭端到端测试、零残留进程与零用户目录污染检查），确认全部通过后再向 AGY 回报 `worker_done`。
2. **明确交付与验收证据清单（Claude 回报时必须附带）**：
   - `.\desktop\scripts\build-poc.ps1` 完整通过输出（含 `go test ./... -count=1`、`go vet ./...`、exe 字节数与 SHA256）。
   - `.\desktop\scripts\verify-poc.ps1` 完整通过输出（`RESULT failures=0`，包含新增的优雅关闭验证：证明 `fake_backend` 收到 stdin EOF 后在 <2s 内打印 `graceful_shutdown_done` 并以 `exit 0` 退出，以及 `FAKE_BACKEND_IGNORE_SHUTDOWN=1` 超时后仍被 Job Object 完整回收父/子/孙进程）。
   - Python 单测结果（针对 `server.py` 的 `install_stdin_shutdown_watcher`，使用本机可用 Python 运行通过）。
   - 明确列出修改/新增的文件清单、`git diff --stat`，以及各 worker（`codex` / `dsh`）各自完成的子任务与验证情况。
   - 确认零残留进程、零用户目录污染（`delta=0`）。
