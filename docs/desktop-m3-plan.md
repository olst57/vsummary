# VSummary 桌面壳 M3 规划与执行契约

本文档由 **AGY（规划 / 顾问 / 审核）** 制定，作为 **M3 — 增量更新器协同、Win10 WebView2 检测引导与发布打包集成** 的单一事实源与验收基准，在当前分支 `feat/desktop-shell-m1` 上由 **Claude（编排者）** 调度 **Codex (`codex`)** 与 **DeepSeek Harness (`dsh`)** 落地实现。

---

## 一、M3 核心目标与范围

完成桌面壳与现有增量更新体系、发布打包流水线以及 Windows 10 缺失 WebView2 Runtime 场景的端到端衔接，使整合包根目录直接内置无黑框、可自动升级的 `VSummary.exe`（同时保留 `start.bat` 作为排障回退）。

### 明确包含（In Scope）
1. **M3-A（增量更新器与桌面壳退出/重启协同）**：
   - `src/backend/local/application_update.py`
   - `updater/apply_and_restart.py`
   - `desktop/internal/shell/app.go`、`desktop/internal/bridge/desktop_bridge.go`、`desktop/cmd/vsummary-desktop/main.go`
   - `src/frontend/src/local-features/desktop/desktopBridge.js`、`src/frontend/src/local-features/api/localWorkspaceApi.js` 及单测
2. **M3-B（Win10 WebView2 Runtime 启动引导检测）**：
   - `desktop/internal/shell/webview2.go`、`desktop/internal/shell/webview2_test.go`、`desktop/internal/shell/app.go`
3. **M3-C（整合包默认模式、正式构建脚本与发布打包集成）**：
   - `desktop/internal/config/runtime_config.go`（`AppName`/`AppTitle`/`AppVersion` 可由 `-ldflags -X` 注入；无参数双击整合包 `VSummary.exe` 自动默认 `--launch-backend`）
   - `desktop/scripts/build-release.ps1`（独立编译 `VSummary.exe`）
   - `scripts/build_release.ps1`、`tools/release_packaging.py`
   - 全套 Go / Python / Node / PowerShell 自动化测试

### 明确不做（Out of Scope，留给 M4）
- **严禁改动 `src/frontend/packages/workspace-ui/`**、`src/frontend/package.json`、`package-lock.json`
- 不运行 `npm install` / `npm ci`
- 不做前端 UI 视觉重构（属于 M4）
- 不修改 `desktop/scripts/build-poc.ps1` / `verify-poc.ps1` 的默认 POC 产物名与既有验证语义（保证向后兼容）

---

## 二、硬红线与仓库约束

1. **Go 隔离红线（沿用 M1/M2）**：所有 Go 命令必须通过 `.\desktop\scripts\go.ps1` / `build-poc.ps1` / `build-release.ps1`，严禁写系统 `%USERPROFILE%\go`、`%LOCALAPPDATA%\go-build`、`%APPDATA%\go`。
2. **数据零污染**：所有运行时与测试数据必须落在 `.vsummary/` 下；系统 `vsummary-POC`、`VSummary` 路径保持零污染，系统 Go 缓存 `delta=0`。
3. **Python 兼容与 `.importlinter` 契约**：
   - 保持 `updater/apply_and_restart.py` 与 `src/backend/local/application_update.py` 纯标准库，裸 Python 3.14 可直接 `pytest` 跑通；
   - **严禁破坏既有测试签名**：`tests/backend/unit/api/test_application_update_launcher.py` 以 `apply_and_restart.apply_and_restart(root=root, wait_for_pid=123, variant="cpu")` 调用并断言 `_restart_pack.assert_called_once_with(root)`，因此当未传 `restart_exe` 时必须仍以单参数 `_restart_pack(root)` 调用（或按兼容签名设计）。
   - 不违反 `.importlinter` 任何分层契约。
4. **前端红线**：仅在 `src/frontend/src/local-features/` 做极薄扩展，普通浏览器 100% 保持原行为。
5. **残留进程归零**。

---

## 三、详细技术设计与模块拆分

### 模块 M3-A：增量更新器与桌面壳退出/重启协同

#### 1. Python 后端侧（`src/backend/local/application_update.py`，建议主责：`dsh`）
- 新增纯函数 `resolve_desktop_update_target(env: Mapping[str, str] | None = None) -> tuple[int | None, Path | None]`：
  - 读取 `VSUMMARY_DESKTOP_PID`：仅当是严格正整数（`> 0`）时解析为 `desktop_pid`，否则为 `None`；
  - 读取 `VSUMMARY_DESKTOP_EXE`：非空字符串时解析为 `Path(raw.strip())`，否则为 `None`。
- 修改 `schedule_update(*, root: Path, variant: str, container: object) -> int`：
  - 读取 `(desktop_pid, desktop_exe) = resolve_desktop_update_target()`；
  - `wait_pid = desktop_pid if desktop_pid is not None else os.getpid()`；
  - 启动 `updater/apply_and_restart.py` 的命令参数：
    - 基础参数保持不变：`[sys.executable, str(launcher_path), "--root", str(root), "--wait-for-pid", str(wait_pid), "--variant", variant, "--prepared"]`；
    - 当 `desktop_exe is not None` 时追加 `["--restart-exe", str(desktop_exe)]`。
  - **退出协调**：
    - **非桌面模式（`desktop_pid is None`）**：100% 保持原行为——启动 `Thread(target=_exit_after_delay, daemon=True).start()`（3 秒后 `os._exit(0)`）；
    - **桌面模式（`desktop_pid is not None`）**：不立即在 3 秒强行 `os._exit(0)`（避免跳过 `managed_mysql.stop()` 导致私有 MySQL 脏关机，且真正释放 `.exe` 文件锁的是桌面壳进程退出）；交由桌面壳的 `QuitForUpdate` 优雅停 Python + MySQL 再退出 `VSummary.exe`。
    - 为防外部工具直接调用 `/api/application-update/apply` 而未通知前端桥接导致永远不退出，仍保留一个更长的安全兜底（或注释清晰说明：例如仅在非桌面模式立即 `_exit_after_delay`；桌面模式由前端 `scheduleApplicationUpdate` 立即调 `desktopBridge.requestUpdateExit(restartAfterSeconds)` 驱动壳层退出）。

#### 2. 独立更新重启器侧（`updater/apply_and_restart.py`，建议主责：`dsh`）
- 新增纯函数 `resolve_restart_target(root: Path, restart_exe: Path | None = None, env: Mapping[str, str] | None = None) -> tuple[str, Path]`：
  - 返回 `("exe", path)` 或 `("bat", path)`，优先级严格如下：
    1. 显式传入的 `restart_exe`（存在且 `is_file()`）；
    2. 环境变量 `VSUMMARY_DESKTOP_EXE`（非空、存在且 `is_file()`）；
    3. `<root>\VSummary.exe`（存在且 `is_file()`）；
    4. `<root>\start.bat`（存在且 `is_file()`）；
    5. 全部不存在时抛出 `RuntimeError(f"Pack launch target not found under: {root}")`。
- 修改 `apply_and_restart(*, root: Path, wait_for_pid: int, variant: str | None = None, prepared: bool = False, restart_exe: Path | None = None) -> int`：
  - 等待 `wait_for_pid` 退出后，在 Windows 上增加短暂文件锁释放缓冲（例如若目标 exe 存在且即将被替换，给 OS 释放映像锁最多 2 秒轮询，不阻塞无锁场景）；
  - `finally` 块兼容既有单测：
    - 当 `restart_exe is None` 时调用 `_restart_pack(root)`（**严格满足既有测试 `restart.assert_called_once_with(root)`**！）；
    - 当 `restart_exe is not None` 时调用 `_restart_pack(root, restart_exe=restart_exe)`。
- 修改 `_restart_pack(root: Path, *, restart_exe: Path | None = None) -> None`：
  - 调用 `kind, target = resolve_restart_target(root, restart_exe=restart_exe)`；
  - 当 `kind == "exe"`：`subprocess.Popen([str(target)], cwd=root, close_fds=True, creationflags=_background_process_flags(), stdin=DEVNULL, stdout=DEVNULL, stderr=DEVNULL)`；
  - 当 `kind == "bat"`：保持原 `["cmd.exe", "/c", "start", "", str(target)]`。
- `main()` 增加可选参数 `--restart-exe`（`type=Path, default=None`）并传入 `apply_and_restart`。

#### 3. Go 桌面壳 + 前端协同（Go：`codex`；前端：`dsh`）
- **`desktop/internal/shell/app.go`**：
  - 新增 `QuitForUpdate(delay time.Duration)`：
    - 将 `delay` 限制在 `[0, 30*time.Second]`；
    - 记录日志 `update: graceful exit requested (delay=...)`；
    - 使用 `updateQuitOnce` 保证幂等（防止重复点击触发多次）；
    - 在后台 goroutine 中等待 `delay`（若已提前退出则不重复等待）→ 设置 `a.quitting.Store(true)` & `a.quitOnce.Do(close(a.quitCh))` → 调用 `a.Shutdown(10 * time.Second)` 优雅停止 Python 与 MySQL → 调用 `a.quitApp()`（默认 `mygo.App.Quit()`，留测试 seam 便于单测验证顺序与幂等！）。
- **`desktop/internal/bridge/desktop_bridge.go` & `main.go`**：
  - `DesktopBridge` 新增回调 `RequestUpdateExitFn func(delay time.Duration) error` 与导出方法 `RequestUpdateExit(delaySeconds int) error`（`delaySeconds < 0` 归 0，超过 30 夹到 30，未配置返回明确错误）；
  - `main.go` 将 `desktopBridge.RequestUpdateExitFn` 接到 `func(d time.Duration) error { app.QuitForUpdate(d); return nil }`。
- **`src/frontend/src/local-features/desktop/desktopBridge.js` & `localWorkspaceApi.js`**：
  - `desktopBridge.js` 新增 `requestUpdateExit(delaySeconds = 0)`：非桌面返回 `false`；桌面态调 `DesktopBridge.RequestUpdateExit(normalizedDelay)` 返回 `true`（异常捕获返回 `false`）；
  - `localWorkspaceApi.js` 中 `scheduleApplicationUpdate()` 在 `POST /api/application-update/apply` 成功后，若 `bridge.isDesktop()`，调用 `void bridge.requestUpdateExit(result.restartAfterSeconds)`；浏览器态 100% 保持原样。

---

### 模块 M3-B：Win10 WebView2 Runtime 检测引导（建议主责：`codex`）

**涉及文件**：
- 新增 `desktop/internal/shell/webview2.go` + `desktop/internal/shell/webview2_test.go`
- 修改 `desktop/internal/shell/app.go`

**具体契约**：
1. **启动前守卫**：在 `app.onReady()` 调用 `mygo.NewWindow(...)` **之前**执行 `a.ensureWebViewAvailable()`：
   - 默认调用 `mygo.WebViewAvailable()`（留可注入测试 seam `webViewAvailable func() bool`）；
   - 当可用时返回 `true`，继续正常创建主窗口。
2. **缺失时的引导与优雅退出（绝不让 `mygo.NewWindow` panic！）**：
   - 记录明确错误日志：`webview2: Microsoft Edge WebView2 Runtime is not installed`；
   - 弹出中文原生提示对话框（通过可注入测试 seam `showWebViewDialog func(WebViewGuide) WebViewAction`，生产默认 `mygo.Dialog.Message`）：
     - 标题：`缺少 WebView2 运行时`
     - 说明：明确告知需要 Microsoft Edge WebView2 Runtime 才能运行 VSummary 桌面版，并提示若暂时不想安装可运行目录内的 `start.bat` 在浏览器中使用；
     - 按钮选项：
       - `下载 WebView2 运行时`（默认按钮，打开官方 Evergreen Bootstrapper 直链 `https://go.microsoft.com/fwlink/p/?LinkId=2124703`，使用可注入 `openURL` seam，生产默认 `openInBrowser`）；
       - `取消并退出`。
   - 对话框返回后记录用户选择日志，调用 `a.quitting.Store(true)`、`a.quitOnce.Do(close(a.quitCh))` 与 `a.quitApp()` 优雅退出（不启动 Python 后端、不建托盘、不 panic）。
3. **单元测试（`webview2_test.go`）**：
   - 覆盖 WebView2 可用（不弹窗、不退出）、缺失且用户选择“下载”（打开官方链接 + 优雅退出）、缺失且用户选择“取消”（不打开链接 + 优雅退出）、打开链接失败仍优雅退出不崩溃。

---

### 模块 M3-C：整合包默认模式与构建打包流水线集成（建议主责：`codex` Go/PS1 + `dsh` Python/测试）

**涉及文件**：
- `desktop/internal/config/runtime_config.go` + `runtime_config_test.go`
- 新增 `desktop/scripts/build-release.ps1`
- `scripts/build_release.ps1`
- `tools/release_packaging.py`
- 新增 `tests/test_desktop_update_coordination.py`

**具体契约**：
1. **桌面壳正式版构建身份注入与整合包自动默认模式**（`desktop/internal/config/runtime_config.go`）：
   - 将 `AppName`、`AppTitle`、`AppVersion` 从 `const` 改为包级 `var`（默认值仍为 `"vsummary-POC"`、`"vsummary Desktop POC"`、`"0.1.0-poc"`，确保 POC 构建与所有既有测试零破坏），支持在正式发布构建通过 `-ldflags "-X ..."` 注入 `VSummary` / `VSummary` / `<release-version>`！
   - **整合包双击自动模式判定**：
     - 新增纯函数 `DetectDefaultMode(exePath, backendRoot string) Mode`：
       - 若 `<exeDir>\runtime\python.exe` 与 `<exeDir>\src\backend` 同时存在（或 `<backendRoot>\runtime\python.exe` 与 `<backendRoot>\src\backend` 存在），返回 `ModeLaunchBackend`；
       - 否则返回 `ModeMock`（保持开发态/POC 零变化）。
     - 在 `ParseArgs` 中：仅当用户未显式传 `--mock`、`--attach-url`、`--launch-backend` 时使用 `DetectDefaultMode(exePath, backend)`；显式传任何模式 flag 时严格遵从该 flag！
     - 确认整合包目录根判定：`RepoRoot(exePath)` 当 `exePath` 直接位于整合包根目录（含 `runtime\python.exe` + `src\backend`，不含 `desktop\go.mod`）时，应返回 `filepath.Dir(exePath)`（而不是回退到 `cwd`！这是双击桌面快捷方式时 `cwd` 可能为 `System32` 或桌面的关键防御！）。
2. **正式桌面壳构建脚本（`desktop/scripts/build-release.ps1`）**：
   - 参数：`-Version`（默认读取仓库 `VERSION` 文件或 `"0.0.0-dev"`）、`-OutputPath`（默认 `desktop/dist/VSummary.exe`）、`-SkipTests`（可选开关，默认先跑 `go vet ./...`）；
   - 全程通过 `desktop/scripts/go.ps1` 使用项目内隔离 `.tools/go`（零系统污染！）；
   - 编译命令注入：
     `-trimpath -buildvcs=false -ldflags "-s -w -H=windowsgui -X github.com/egoist/mygo.production=1 -X vsummary/desktop/internal/config.AppName=VSummary -X vsummary/desktop/internal/config.AppTitle=VSummary -X vsummary/desktop/internal/config.AppVersion=$Version"`；
   - 输出产物路径、字节数与 SHA256。
3. **发布脚本与打包工具集成（`scripts/build_release.ps1` + `tools/release_packaging.py`）**：
   - `scripts/build_release.ps1`：
     - 新增可选参数 `[switch]$SkipDesktopShell`（默认不跳过，即整合包自动内置 `VSummary.exe`）；
     - 新增函数 `Build-DesktopShell -DestinationPath <path>`：调用 `desktop\scripts\build-release.ps1 -Version $Script:ReleaseVersion -OutputPath $DestinationPath -SkipTests`；
     - 在 `Build-AppPackage` 中：若非 `-SkipDesktopShell`，编译并放入 `$appRoot\VSummary.exe`（在 `Write-AppFilesManifest` 之前写入，从而自动写入 `updater\app-files.json` 并被增量 delta 包追踪！）；继续保留 `start.bat` 作为排障回退！
     - 在 `Test-DeltaProtectedPath` 中增加 `.vsummary/` 保护（`$normalized.StartsWith(".vsummary/")`），防止增量更新误触或清理桌面壳/后端的用户数据目录，同时确认 `VSummary.exe` **不被保护**（允许 delta 更新替换新版本 `VSummary.exe`）。
   - `tools/release_packaging.py`：
     - 新增常量 `DESKTOP_EXECUTABLE_NAME = "VSummary.exe"` 与纯函数 `is_delta_protected_path(path: str) -> bool`（与 `scripts/build_release.ps1` 的 `Test-DeltaProtectedPath` 规则保持一致：保护 `.env`、`config/settings.toml`、`updater/config.json`、`updater/installed.json`、`workspace/`、`videos/`、`data/`、`.vsummary/`，不保护 `VSummary.exe`、`start.bat`、`src/` 等）；
     - 保持原有所有导出符号与行为 100% 兼容。
4. **综合自动化测试**：
   - `tests/test_desktop_update_coordination.py`（纯标准库，裸 Python 3.14 `pytest` 直接运行）：
     - 覆盖 `application_update.resolve_desktop_update_target` 与 `schedule_update`（非桌面模式传 `os.getpid()` + 调 `_exit_after_delay`；桌面模式传 `VSUMMARY_DESKTOP_PID` + `--restart-exe` 且不走 3s `os._exit(0)`）；
     - 覆盖 `updater.apply_and_restart.resolve_restart_target` 全部 4 级优先级（`--restart-exe` > `VSUMMARY_DESKTOP_EXE` > `VSummary.exe` > `start.bat`）与无文件报错；
     - 覆盖 `_restart_pack` 对 `.exe` 无黑框直启 vs `.bat` 走 `cmd.exe /c start`；
     - 覆盖 `apply_and_restart` 兼容既有单测（无 `restart_exe` 时以 `_restart_pack(root)` 调用）；
     - 覆盖 `tools.release_packaging.is_delta_protected_path`（`.vsummary/` 受保护、`VSummary.exe` 允许 delta 更新）。
   - Go 单测：`desktop/internal/config/runtime_config_test.go`（整合包双击默认 `ModeLaunchBackend`、`RepoRoot` 在整合包目录不依赖 `cwd`）、`desktop/internal/shell/webview2_test.go`、`desktop/internal/shell/app_test.go`（`QuitForUpdate` 优雅停服与幂等）、`desktop/internal/bridge/desktop_bridge_test.go`（`RequestUpdateExit`）。
   - Node 原生单测：`desktopBridge.test.mjs` 与 `localWorkspaceApi.desktop.test.mjs` 补充 `requestUpdateExit` 和 `scheduleApplicationUpdate` 桌面/浏览器双模式测试。
   - PowerShell 实测验证：
     1. 实际运行 `.\desktop\scripts\build-release.ps1 -Version v0.7.0-test` 产出 `desktop/dist/VSummary.exe` 并验证体积与哈希（测完清理临时测试产物或保持在被忽略的 `desktop/dist/`）；
     2. Dot-source `scripts/build_release.ps1` 验证语法合法及 `Test-DeltaProtectedPath` 对 `.vsummary/logs/desktop.log` 返回 `$true`、对 `VSummary.exe` 返回 `$false`！

---

## 四、编排与回归证据清单（提交 AGY 终审）

Claude 负责调度 `codex` 与 `dsh` 完成开发与主工作区串行回归，把完整证据写入 `.vsummary/m3-orchestration/final-report.md`：
1. `.\desktop\scripts\build-poc.ps1` 全绿（含全量 `go test ./... -count=1`、`go vet ./...`、`gofmt -l desktop/` 空）。
2. `.\desktop\scripts\build-release.ps1 -Version v0.7.0-m3` 真实构建 `desktop/dist/VSummary.exe` 成功（报告字节数与 SHA256），且系统 Go 缓存 `delta=0`。
3. `.\desktop\scripts\verify-poc.ps1` 全绿（`RESULT failures=0`，零污染、`delta=0`）。
4. Python 3.14 `pytest -q tests/test_local_server_stdin_shutdown.py tests/test_local_import_desktop_routes.py tests/test_desktop_update_coordination.py` 全绿（并验证 `tests/backend/unit/api/test_application_update_launcher.py` 兼容不破，注意绕开 `tests/backend/conftest.py` 可用 `python -m unittest tests/backend/unit/api/test_application_update_launcher.py` 直接跑通！）。
5. Node `node --test src/frontend/src/local-features/desktop/desktopBridge.test.mjs src/frontend/src/local-features/api/localWorkspaceApi.desktop.test.mjs` 全绿 + 修改 JS 语法检查通过。
6. Dot-source `scripts/build_release.ps1` 的 PowerShell 契约检查通过。
7. 残留进程为 0，禁止路径（`packages/workspace-ui`、`package.json`、`package-lock.json`）零改动。
