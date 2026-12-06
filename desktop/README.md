# vsummary Desktop POC（Stage 1）

用 Go + `github.com/egoist/mygo` 实现的最小三模式 Windows 桌面壳，用来验证
Go/No-Go 风险。它不修改现有 Python 后端与 React 前端，也不嵌入前端资源。

## 构建与自动检查

```powershell
.\desktop\scripts\build-poc.ps1
.\desktop\scripts\verify-poc.ps1
```

`build-poc.ps1` 依次执行 `go test ./... -count=1`、`go vet ./...`，然后构建：

```text
go build -trimpath -buildvcs=false -ldflags "-s -w -H=windowsgui -X github.com/egoist/mygo.production=1"
```

产物是 `desktop/dist/vsummary-POC.exe`。`-buildvcs=false` 让 exe 哈希不随
`desktop/` 是否被 git 跟踪变化。所有 Go 缓存、模块和产物都在仓库内
`.tools/` 与 `desktop/dist/`，不写 `%USERPROFILE%\go`、`%APPDATA%\go` 或
`%LOCALAPPDATA%\go-build`。

受控验证：在同一个 PowerShell 会话连续执行 3 次 `go test ./... -count=1`
和 1 次 `build-poc.ps1`，前后对 `%LOCALAPPDATA%\go-build`、`%APPDATA%\go`
做文件数/字节/最新 mtime 快照，数值均未变化。

`verify-poc.ps1` 会重新构建，并用 production exe 自动检查 mock health、
`/`、视频 Range 206、markdown attachment、单实例、`fake_backend` 的
LOCALAPPDATA/父子孙、强杀后 Job Object 回收，以及用户目录零污染与
本次运行系统缓存 `delta=0`。`temp/stage0-baseline.json` 仍做只读比较，
差异只打印 WARN 并保留 v1/当前数值。GUI 交互项不能由脚本代验，见
`desktop/ACCEPTANCE.md`。

M1 新增两个关闭场景（端口由脚本挑空闲端口，默认 4194 / 4195）：

- **优雅关闭**：`fake_backend` + `--exit-after`。POC 退出码必须是 0，
  `backend.log` 必须同时出现 `fake_backend graceful_shutdown_start` 与
  `fake_backend graceful_shutdown_done`，且两行 `YYYY-MM-DD HH:MM:SS.mmm`
  前缀的时间差 < 2000ms。
- **超时强杀**：启动前设 `$env:FAKE_BACKEND_IGNORE_SHUTDOWN="1"`，后端忽略
  stdin。`--exit-after` 触发退出后，`backend: started pid=` /
  `fake_backend child_pid=` / `fake_backend grandchild_pid=` 三个 PID 必须
  在 5s 内全部消失（Job Object 兜底），结束后清除该环境变量。

脚本结束时统一回收本轮启动的 POC 进程、清除
`FAKE_BACKEND_IGNORE_SHUTDOWN`，并照旧输出 `RESULT failures=N`，退出码
反映失败数；未预期的终止错误也会先清理再输出 RESULT。

## 手工验收命令

```powershell
# 默认自检
.\desktop\dist\vsummary-POC.exe --mock --port 4173 --data-root .\.vsummary
# 指定大视频
.\desktop\dist\vsummary-POC.exe --mock --port 4173 --mock-video D:\media\large.mp4 --data-root .\.vsummary
# 联调已启动的 Web 前端/后端
.\desktop\dist\vsummary-POC.exe --attach-url http://127.0.0.1:5173 --data-root .\.vsummary
# 真实 Python 后端
.\desktop\dist\vsummary-POC.exe --launch-backend --backend-root <repo> --port 4173 `
  --python C:\Users\admin\AppData\Local\Programs\Python\Python314\python.exe `
  --data-root .\.vsummary
```

`--attach-url` 现在保留 path/query/fragment（空 path 归一为 `/`）作为启动
URL；trusted origin 与 health 仍只使用 `scheme://host[:port]`，且默认端口
`http:80` / `https:443` 会从 origin 中去掉，与 Chromium 序列化的 origin 一致。

生产 exe 用 `--python <path>` 指定解释器（默认 `python`，即 PATH 中的
`python`）。测试里的 `usablePython` 先读 `VSUMMARY_PYTHON`，再依次尝试
`PATH` 中的 `python`/`python3`、`%LOCALAPPDATA%\Programs\Python\Python*\python.exe`、
`%ProgramFiles%\Python*\python.exe`、`%ProgramFiles(x86)%\Python*\python.exe`，
每个候选都用 `-c "print(1)"` 验证。本机已验证
`C:\Users\admin\AppData\Local\Programs\Python\Python314\python.exe` 可用；
WindowsApps 的 `python.exe` 别名执行失败，会被跳过而不是当作可用运行时。

## 优雅关闭（M1-B）

Go 壳在 `BuildEnv` 里给后端注入 `VSUMMARY_SHUTDOWN_ON_STDIN_EOF=1`，并在
`cmd.Start()` 之前取得 `cmd.StdinPipe()` 持有写端。退出时
`Supervisor.Shutdown(grace)` 先写 `shutdown\n` 再关闭写端（关闭写端本身
就产生 EOF），后端自行退出后立刻返回（正常 < 1s），grace 到期才
`Kill()` 走 Job Object 收整棵树。grace 取值：托盘退出 10s，进程退出兜底
/main defer 3s，重试重启旧实例 3s。

Python 侧对应 `src/backend/local/http/stdin_shutdown.py`：

- `install_stdin_shutdown_watcher(server, *, stream=None, env=None)` 只在
  `env["VSUMMARY_SHUTDOWN_ON_STDIN_EOF"] == "1"` 时起一个 daemon 线程，
  否则返回 `None`、不建线程，行为与旧版 100% 一致；
- 线程循环 `readline()`，读到 `""`（EOF）或 `strip() == "shutdown"` 就把
  `server.should_exit = True` 后退出，并吞掉解释器退出期的
  `OSError`/`ValueError`；
- `server.py` 只在 `main()` 里 `server.run()` 之前 import 并调用一次，
  CLI 参数与默认值未变，`start.bat` / `start.command` 不受影响。

单测不依赖 uvicorn/sqlalchemy（假 server + `io.StringIO`）：

```powershell
C:\Users\admin\AppData\Local\Programs\Python\Python314\python.exe -m pytest -q tests/test_local_server_stdin_shutdown.py
```

## 故障诊断页与托盘（M1-C）

启动失败页（`desktop/internal/shell/splash.go` 的 `ErrorPageHTML`）结构化
展示版本、运行模式、首选端口 vs 实际端口、origin、数据目录、错误原因和
最近 100 行日志（`Log.Last(100)`，环形缓冲已合并 `desktop.log` 与
`backend.log`）。发生端口回退时高亮提示
“Chrome 扩展 / MCP 地址可能已变化，请更新为 http://127.0.0.1:<实际端口>”。
三个按钮：`重试启动`（`DesktopBridge.RetryStartup`）、`打开日志目录`
（`DesktopBridge.OpenLogsDir`，先 `MkdirAll` 再 `explorer.exe`）、
`复制诊断信息`（`navigator.clipboard.writeText`，失败降级隐藏
`<textarea>` + `document.execCommand('copy')`，成功后显示“已复制”）。
所有动态文本都过 `html.EscapeString`。

`RetryStartup` 只是往容量 1 的 channel 投递信号（满则丢弃，永不阻塞）。
`startupLoop` 收到重试信号后会先 `LoadHTML(assets.SplashHTML, "")` 离开
陈旧错误页，再进入新一轮；splash 页用 `#stage` 显示
“正在启动本地服务…”/“正在等待健康检查…”。

托盘注册在后台 goroutine 里完成：`a.tray` 由 `trayMu` 保护。首次
`NewTray` 后等 750ms 观察窗口，若本轮新日志出现
`notification area did not take the tray icon`，就销毁旧 tray 并按 1s、2s
退避重试（最多重试 2 次 = 共 3 次尝试）；只比对每轮新增的日志窗口，旧
拒绝日志不会误判。全部失败则销毁 tray、`trayReady=false`，关窗即退出。
右键菜单：`显示主窗口`、`在浏览器中打开`（默认浏览器打开 `StartupURL`，
为空用 `Origin`）、`打开数据目录`、`打开日志目录`、分隔线、`退出`
（`QuitFromTray`，grace 10s）。

## 数据与进程隔离

- 默认数据目录 `<repo>\.vsummary`，内含 `appdata/ localappdata/ userdata/
  cache/ logs/ temp/ downloads/ webview2/`。
- Go 壳在启动最早阶段把 `LOCALAPPDATA`、`WEBVIEW2_USER_DATA_FOLDER`、
  `TMP`、`TEMP` 重定向到数据目录。
- 单实例锁使用 `<repo>\.vsummary\runtime`（固定为仓库根下的路径，不随
  `--data-root` 变化），通过 `XDG_RUNTIME_DIR` 交给 mygo。
- Python 子进程例外：`--launch-backend` 会把 `LOCALAPPDATA` 还原为系统原值，
  供 `DrissionPage` / `browser_cookie3` 读取系统浏览器配置；后端数据仍由
  `VSUMMARY_DATA`、`--managed-data-root`、`HF_HOME` 指向项目内。
- 下载先落到 `.vsummary\downloads\dl-*\<name>`，再由保存框决定目标；
  跨卷复制先写目标同目录的 `.part-*`，`Sync` 后原子替换，失败不破坏已有文件。

## 已知 POC 限制

- `ProbePort` 关闭探测 listener 到 Python 真正绑定之间有 TOCTOU 窗口；
  `RetryStartup` 复用第一次探测的固定端口，不重新探测。端口被抢占时需要
  重启 exe。
- mygo 可能在读取 `WEBVIEW2_USER_DATA_FOLDER` 前按 `LOCALAPPDATA` 预建
  `%LOCALAPPDATA%\vsummary-POC\WebView2` 空目录；本 POC 把 `LOCALAPPDATA`
  重定向到了数据目录，所以真实用户目录不应出现该目录，但该空目录行为本身
  仍是上游实现细节。
- 启动早期存在毫秒级 `SessionEnding` 窗口：后端 supervisor 尚未发布时系统
  注销/关机，可能来不及同步 `Kill` 后端树。
- 仓库路径过深时，mygo 的单实例 socket 路径可能超过其 100 字节上限并回退到
  系统临时目录；POC 不保证该极端路径下的项目内隔离。
- 托盘图标是否真的被通知区接受由 mygo 日志判断（`notification area did not
  take the tray icon`）。被拒绝时会按 1s / 2s 退避重试注册（共 3 次尝试），
  仍失败则 `trayReady=false`，关闭窗口会退出，而不是留下无法恢复的隐藏
  窗口。该判断仍是观察窗口（750ms）而非可靠 API，慢启动的 explorer 可能在
  3 次尝试之后才接受图标。
- GUI 项（托盘点击/菜单、原生保存框、>200MB 视频拖动、DPI、IME）需按
  `desktop/ACCEPTANCE.md` 手工验收，自动脚本不伪造这些结果。

## Start→Assign 窗口

Windows 上 `cmd.Start()` 到 `job.assign()` 之间的孤儿窗口已用
`CREATE_SUSPENDED` 消除：进程先挂起启动，加入 Job Object 成功后才恢复线程；
assign/resume 失败会杀掉并回收挂起进程。

## Stage 1 文件清单披露

除 spec 列出的文件外，还改了以下文件：

- `desktop/assets/assets.go`：Go `//go:embed` 不能引用父目录，因此由该文件
  声明 `assets` 包并嵌入 `desktop/assets/*`。
- `desktop/internal/runtime/env_windows_test.go`：`LOCALAPPDATA` 还原与
  大小写不敏感合并测试。
- `desktop/scripts/go.ps1`：项目内 Go 环境、`TMP`/`TEMP` 与 telemetry 重定向。
- `desktop/scripts/bootstrap-go.ps1`：固定 Go 版本下载、SHA256 校验与解压。

## 测试

```powershell
.\desktop\scripts\go.ps1 test ./... -count=1
.\desktop\scripts\go.ps1 vet ./...
```
