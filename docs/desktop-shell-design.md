# VSummary 桌面壳架构设计与最小 POC 搭建计划

本文档确定 VSummary 桌面端的技术选型、系统边界、关键子系统设计以及最小 POC（概念验证）搭建与验收计划。

---

## 一、核心决策与技术栈定型

经过结合现有仓库代码体量与分发形态的评估，桌面端采取**“轻量薄壳 + 复用前端 + 保留本地后端与外围生态”**的路线：

| 层次 | 选型与策略 | 说明 |
| :--- | :--- | :--- |
| **桌面外壳层** | **Go + `mygo`（`github.com/egoist/mygo`）** | 纯 Go 零 CGO，直接调用系统原生 WebView（Windows `WebView2` / macOS `WKWebView`），无 Electron 体积与内存负担。 |
| **界面层** | **复用现有 `src/frontend`**（React 19 + Vite 7 + Tailwind v3.4 + `@alpha03123/vsummary-workspace-ui`） | 现有前端共 112 个源码文件、约 2.44 万行代码，且与云端 `vsummary.net` 共用工作区包。先做薄桥接，壳层稳固后再渐进重构 UI 视觉，不另起炉灶分叉。 |
| **本地后端与生态** | **保留现有 Python 3.11 + FastAPI (`uvicorn`) + 受管私有 MySQL 8.4 + LanceDB** | 原样保留 `/api/*`、`/mcp`、Chrome 浏览器插件（`extensions/bilibili-sidepanel`）、`DrissionPage` Cookie 登录与整合包结构。 |

### 最关键的架构原则：WebView 直连本机 HTTP

> **桌面壳内的 WebView 必须直接加载本机 `http://127.0.0.1:<port>`，绝不通过 `mygo` 自定义 scheme 或 Go IPC 代理视频流和常规业务 API。**

原因如下：
1. **规避大视频 seek 缓冲问题**：`src/backend/api/routes/videos.py` 中的 `preview_video` 直接以 `FileResponse` 提供本地视频预览与进度条拖拽（HTTP `Range`）。`mygo` 在 Windows WebView2 自定义协议下存在整包缓冲风险；直连真实本机 HTTP 可确保 `<video>` 秒级起播与频繁 seek 正常。
2. **保证 SSE 长连接稳定**：AI 对话（`agent.py`）、视频/系列处理进度（`videos.py`）、持久任务队列（`jobs.py`）和模型下载（`localWorkspaceApi.js`）重度依赖 `text/event-stream` SSE，直连 FastAPI 无需额外透传流式帧。
3. **兼容 Chrome 插件与 MCP**：`extensions/bilibili-sidepanel/app-target.js` 默认连接 `http://127.0.0.1:4173`，`src/backend/local/http/app.py` 也挂载了 MCP HTTP 端点，后端本就必须监听本机回环 HTTP 端口。

---

## 二、整体架构与边界划分

### 1. 分层调用关系

```text
+-----------------------------------------------------------------------+
| Go + mygo 桌面壳 (desktop/ -> VSummary.exe)                           |
|  - 单实例锁 & 命令行参数/拖放转发                                       |
|  - 启动 Splash 页 / 故障诊断页（内嵌 HTML，轮询 /api/health）          |
|  - 无黑框拉起并守护 Python 后端 + Windows Job Object 进程树回收        |
|  - 系统托盘（最小化后台运行、显示窗口、打开目录/日志、退出清理）        |
|  - 下载保存接管（.md/.zip/.pdf/.srt） & 增量更新重启协同               |
|  - mygo.Bind 薄原生桥（TrustedOrigins 仅放行 127.0.0.1/<port>）       |
+-------------------------------+---------------------------------------+
                                | 加载 http://127.0.0.1:4173
                                v
+-----------------------------------------------------------------------+
| 系统 WebView (Windows WebView2 / macOS WKWebView)                     |
|  - 渲染 src/frontend (React 19 + workspace-ui)                        |
|  - src/frontend/src/local-features/ 中仅加薄探测层 desktopBridge.js   |
|  - 常规 API / 视频流 / SSE 仍直接请求同源 http://127.0.0.1:4173       |
+-------------------------------+---------------------------------------+
                                | HTTP / Range / SSE (同源)
                                v
+-----------------------------------------------------------------------+
| 本地 Python 后端 (backend.local.http.server) & 外部生态               |
|  - FastAPI 托管 dist 静态资源（mount_frontend_dist）+ /api + /mcp     |
|  - 受管私有 MySQL 8.4 (ManagedLocalMySql) + LanceDB + FileBlobStore   |
|  - Chrome 侧边栏插件 (默认连 127.0.0.1:4173) / DrissionPage Cookie    |
+-----------------------------------------------------------------------+
```

### 2. 各层职责边界表

| 模块 | 负责做什么 | 明确不做什么 |
| :--- | :--- | :--- |
| **Go + `mygo` 桌面壳** | 单实例互斥、无黑框启动与进程树回收、健康检查等待、托盘常驻、原生文件/目录弹窗、拖放路径接收、下载保存接管、更新退出协调 | 不重写业务 API、不中转视频流或 SSE、不接管数据库迁移、不内嵌重型页面 |
| **React 19 前端** | 全部视频工作区、导图、对话与设置 UI；通过极薄 `desktopBridge.js` 优先调用壳原生能力（不在壳内时自动退回 HTTP） | 不引入独立“桌面版专用 UI 分支”、不在当前构建中混用 Tailwind v3 与 v4 |
| **Python + MySQL 后端** | 全部转写/摘要/RAG/Agent/导入/更新计算与存储；继续监听 `127.0.0.1:4173`（开发态 `8001`）服务 WebView、插件与 MCP | 不再在桌面态强制弹出浏览器新标签页；桌面态文件选择由壳层逐步接管 |

> **端口策略**：Pack/桌面态默认优先使用 `127.0.0.1:4173`（与 `scripts/package/start.bat.tpl` 和 Chrome 插件默认目标一致）。启动前需探测端口占用：若已是 VSummary 实例且健康，则直接唤醒或提示复用；若被其他程序占用，再回退到空闲端口并在诊断信息中说明（同时提示插件/MCP 地址变更）。

---

## 三、目录结构规划（根目录 `desktop/`）

建议将 Go 代码放在仓库根目录 `desktop/` 下，独立维护 `go.mod`，从而完全不干扰 Python 的 `pyproject.toml`、`.importlinter` 架构契约与 `src/frontend` 的 npm workspace。

```text
vsummary/
├── desktop/
│   ├── go.mod
│   ├── go.sum
│   ├── cmd/
│   │   └── vsummary-desktop/
│   │       └── main.go              # 入口：参数解析、单实例检查、启动 mygo App
│   ├── internal/
│   │   ├── config/
│   │   │   └── runtime_config.go    # 运行模式(pack/source/attach/mock)与环境变量组装
│   │   ├── runtime/
│   │   │   ├── supervisor.go        # 子进程拉起(CREATE_NO_WINDOW)、/api/health 轮询、优雅退出
│   │   │   ├── job_windows.go       # Windows Job Object (KILL_ON_JOB_CLOSE) 进程树兜底回收
│   │   │   └── job_unix.go          # macOS/Linux 进程组信号回收
│   │   ├── shell/
│   │   │   ├── app.go               # mygo 窗口生命周期、StateKey、OnClose 隐藏托盘
│   │   │   ├── tray.go              # 托盘图标与右键菜单（显示/打开浏览器/数据目录/日志/退出）
│   │   │   └── splash.go            # 内嵌启动加载页与失败诊断页渲染
│   │   ├── bridge/
│   │   │   └── desktop_bridge.go    # mygo.Bind 暴露给 localhost 的轻量原生能力（选文件/打开路径/状态）
│   │   ├── download/
│   │   │   └── handler.go           # 拦截 attachment 导出下载，调用保存框并可打开文件夹
│   │   ├── singleinstance/
│   │   │   └── lock.go              # 单实例锁与二次启动参数/路径唤醒转发
│   │   └── mockserver/
│   │       └── server.go            # 仅 POC 阶段使用：内置 Range/SSE/下载自检服
│   └── assets/
│       ├── icon.ico / icon.png
│       └── splash.html              # 启动等待与错误诊断模板
├── src/
│   ├── backend/                     # 现有 Python 后端（极少量协同改动）
│   └── frontend/                    # 现有 React 前端（仅新增薄 desktopBridge.js）
├── scripts/                         # build_release.ps1 后续集成 VSummary.exe 编译
└── updater/                         # apply_and_restart.py 后续增加重启桌面 exe 支持
```

---

## 四、关键子系统详细设计

### 4.1 启动流程与状态机

1. **单实例校验**：启动时尝试获取本机互斥锁（命名 Mutex / 本地 Socket）。若已有实例运行，将本次命令行传入的媒体路径转发给已有实例并激活主窗口，随后退出新进程。
2. **立即亮窗口（Splash 态）**：不等待 Python 和 MySQL 初始化完才弹窗，而是第一时间通过 `mygo.NewWindow` 显示主窗口并加载内嵌启动页（展示“正在准备运行环境 → 启动私有数据库与服务 → 等待就绪”）。
3. **拉起与健康探测**：
   - 在后台 goroutine 启动后端进程（若为 `--attach-url` 模式则跳过拉起）。
   - 每 250ms 探测一次 `GET http://127.0.0.1:<port>/api/health`（见 `src/backend/api/routes/health.py`），直到返回 `200 {"status":"ok"}`。
4. **切换正式界面**：健康检查通过后调用 `win.Page().LoadURL("http://127.0.0.1:<port>")` 载入完整前端（打包态由 `src/backend/api/http/static_assets.py` 的 `mount_frontend_dist` 托管）。
5. **异常诊断**：若子进程提前退出或超时（例如超过 45 秒未就绪、端口被未知进程占用、Win10 缺少 WebView2 Runtime），在窗口内渲染错误诊断页，展示最后 N 行后端日志，提供“重试启动 / 打开日志目录 / 复制诊断信息”按钮。

### 4.2 进程生命周期与环境变量对齐（防孤儿进程）

1. **环境变量与运行时对齐**：
   - 完整对齐 `scripts/package/start.bat.tpl` 与 `start.command` 的逻辑：
     - 首次运行若不存在 `.env`，从 `.env.example` 复制；
     - 注入 `VSUMMARY_DATA`（默认 `<ROOT>/.vsummary`）、`HF_HOME`、`HUGGINGFACE_HUB_CACHE`、`PYTHONPATH=<ROOT>/src`；
     - 注入 `PATH`：`runtime`、`runtime/Library/bin`、`runtime/Scripts`，并扫描 `runtime/Lib/site-packages/nvidia/*/bin` 加入 `PATH`（GPU 版依赖 CUDA/cuDNN 动态库）；
     - 传递启动参数：`--host 127.0.0.1 --port <port> --managed-mysql-home <ROOT>/runtime/mysql --managed-data-root <VSUMMARY_DATA>` 给 `python -m backend.local.http.server`（`backend.api.http.server` 也是转发至此模块）。
   - Windows 下子进程设置 `CREATE_NO_WINDOW`（`syscall.SysProcAttr{HideWindow: true}`），彻底消除控制台黑框。
   - 捕获子进程 `stdout`/`stderr`，写入 `<VSUMMARY_DATA>/logs/desktop-backend.log`（或统一日志目录）并保留内存中最近 500 行环形缓冲，便于启动失败时直接在界面排查。
2. **优雅关闭 + Job Object 强制兜底**：
   - `backend/local/http/server.py` 在 `local_server()` 的 `finally` 中负责 `sessions.kw["bind"].dispose()` 与 `managed_mysql.stop()`。如果直接强杀 Python，会导致私有 `mysqld` 残留或脏关机锁表。
   - **正常退出顺序**：通知 Python 优雅关闭（如发送控制台 Ctrl 事件 / 本地受控 shutdown 信号或等待 Uvicorn 退出）→ 最多等待 8–10 秒让 `managed_mysql.stop()` 正常落盘退出 → 超时再终止进程树。
   - **崩溃/强杀兜底（Windows）**：创建 Windows Job Object，开启 `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE` 并把 Python 子进程加入该 Job；即使 Go 外壳本身崩溃或在任务管理器中被强杀，Windows 内核也会自动连带终止 Python 及其拉起的 `mysqld`。
3. **关窗与活跃任务保护**：
   - 点击窗口右上角 `X` 时，通过 `OnClose` 拦截默认退出，隐藏窗口并驻留系统托盘，避免后台转写/下载被误断。
   - 从托盘点击“退出”时，可先查询任务状态（或提示“仍有任务正在处理，确认退出将中断当前任务”），确认后再走优雅回收流程。

### 4.3 前端薄桥接与渐进替换策略

在 `src/frontend/src/local-features/` 新增极薄的探测模块 `desktopBridge.js`：
- 运行在桌面壳内（检测到 `mygo` 生成的 TS/JS 桥接对象）时走原生能力；
- 运行在普通浏览器（`start.bat` / `start.command` / 开发者直接开 Chrome）时自动回退到现有 HTTP 接口，保证零破坏。

| 能力点 | 现有实现 | 桌面壳演进方案 |
| :--- | :--- | :--- |
| **选择本地媒体** | `localWorkspaceApi.selectLocalMedia()` 调 `POST /api/import/local/select`（后端用 `tkinter`/`osascript` 弹窗并返回 `can_hardlink`） | 桌面端调 `mygo` `Dialog.Open` 选择文件，再调后端新增轻量接口（如 `inspect-paths`）计算硬链接兼容性，随后直接复用 `local_import.py` 已有的 `from-paths` 导入路由 |
| **重链接 & 旧版迁移** | `/api/videos/.../relink`、`/api/series/.../relink-folder`、`legacy_migration.py` 的 `/select-source` 由后端弹 `tkinter` | 后续让对应路由支持可选 `source_path`/`directory` 参数，桌面端先用原生框选好路径再传入；普通浏览器保留原样 |
| **拖放导入** | 仅网页内 `<input>` 或按钮触发 | 桌面壳捕获文件拖入事件，将本机绝对路径列表派发给前端，自动弹出导入确认框 |
| **文件导出下载** | 后端返回 `Content-Disposition: attachment`（`.md` / `.zip` / `.pdf` / `.srt`） | 桌面壳下载处理器统一接管，弹出原生保存框或保存至用户选定目录并支持“打开所在文件夹” |

### 4.4 与现有增量更新器及发布打包的协同

当前 `src/backend/local/application_update.py` 与 `updater/apply_and_restart.py` 的机制是：
- 后端 `schedule_update()` 校验无活跃任务后，拉起 `updater/apply_and_restart.py --wait-for-pid <python_pid>`，然后延迟 `RESTART_DELAY_SECONDS` 调用 `os._exit(0)`；
- `apply_and_restart.py` 等旧 PID 退出后覆盖文件，并在 `finally` 中调用 `_restart_pack` 启动 `root / "start.bat"`。

接入 Go 桌面壳后，必须解决**exe 文件占用锁**与**重启目标**两个问题：
1. Go 壳启动后端时注入环境变量：`VSUMMARY_DESKTOP_PID` 与 `VSUMMARY_DESKTOP_EXE`。
2. 当存在 `VSUMMARY_DESKTOP_PID` 时：
   - 后端将 `--wait-for-pid` 指向桌面壳进程 PID，并通知壳层（或返回状态让前端通过桥接通知壳层）触发“更新退出”：由壳层先优雅停止 Python 与 MySQL，再退出 `VSummary.exe` 释放可执行文件锁；
   - `updater/apply_and_restart.py` 完成增量替换后，优先拉起 `VSUMMARY_DESKTOP_EXE`（若不存在则回退 `start.bat`）。
3. **打包集成**：
   - 后续在 `scripts/build_release.ps1` 与 `tools/release_packaging.py` 中增加 `VSummary.exe` 编译步骤（`go build -ldflags="-s -w -H=windowsgui"`）并置于整合包根目录；
   - 保留 `start.bat` 作为排障回退启动脚本；
   - Windows 10 启动引导阶段检测系统是否已安装 `WebView2 Runtime`，缺失时弹出明确下载引导或自动调用 evergreen bootstrapper。

### 4.5 外部 Cookie 登录与插件兼容

- `src/backend/local/routes/cookie_login.py`（B站/抖音通过 `DrissionPage` 拉起外部浏览器登录提取 Cookie）**维持现状**，不强行塞入 WebView2。
- Chrome 插件（`extensions/bilibili-sidepanel`）与 MCP 端点继续通过 `http://127.0.0.1:4173` 无感接入。

---

## 五、当前本机环境前置检查结果

在制定本计划前，已对当前工作机环境做过实测检查（2026-12-05）：

| 检查项 | 当前状态 | 对 POC 的影响与准备动作 |
| :--- | :--- | :--- |
| **Go 工具链** | **系统未安装 Go**（`go` 不在 PATH，标准安装目录亦不存在） | 系统未安装 Go，改用项目内便携工具链（`.tools/go`，由 `desktop/scripts/bootstrap-go.ps1` 引导）。`github.com/egoist/mygo` 的 `go.mod` 要求 Go 1.27.3+，项目固定使用 Go 1.27.4 便携 zip 满足该要求；模块、构建与临时缓存全部落在 `.tools/`。 |
| **Node.js / npm** | **已安装**（`C:\Program Files\nodejs\node.exe`） | 满足前端编译与调试需求。 |
| **Python / Conda / MySQL** | 系统仅有 Python 3.14；**未检测到 `conda`、`.venv`、`runtime/`、`MySQL`** | 本机尚无现成运行的 `vsummary` 本地后端实例。 |
| **前端打包产物** | `src/frontend/dist/index.html` **不存在** | 如需真实联调需先执行 `npm ci && npm run build` 或启动 `npm run dev`。 |

**结论**：由于本机当前没有现成跑起来的 Python + MySQL 后端，**最小 POC 必须内置 `--mock` 自检服务模式**，让我们无需先配完整 Conda/MySQL 就能把 `mygo` 桌面壳的核心技术风险全部实机验穿；同时保留 `--attach-url` 与 `--launch-backend` 模式，等环境就绪或拷贝整合包后即可一键切换真实联调。

---

## 六、最小 POC 搭建计划（先验穿风险，再全面投入）

POC 的目标不是做完所有功能，而是用 **约 300–500 行 Go 代码**、**零修改现有核心业务**，在真机上把 `mygo` 在 Windows 下最容易翻车的 6 个关键问题一次验证通过。

### 阶段 0：前置环境准备

1. 使用 `desktop/scripts/bootstrap-go.ps1` 引导项目内隔离的 Go 工具链：脚本下载 Go **1.27.4** windows-amd64 便携 zip（`https://go.dev/dl/go1.27.4.windows-amd64.zip`），校验固定 SHA256（`178ab98950ac69ab25069307dc6ade79f3816e414cce95b4da166a115cde1e7e`）后解压到 `.tools/go/`；重复执行时若已是 1.27.4 则直接复用。所有模块缓存、构建缓存与临时文件限定在 `.tools/`（`GOPATH=.tools/gopath`、`GOCACHE=.tools/gocache`、`GOTMPDIR=.tools/tmp`、`GOENV=.tools/go.env`），并使用 `GOTOOLCHAIN=local`、`GOTELEMETRY=off`、`CGO_ENABLED=0`。禁止 `winget`/`choco`/`scoop` 或任何系统安装器，禁止 `setx`、注册表与持久化环境变量；`.tools/` 已被 `.gitignore` 忽略。
2. 通过 `desktop/scripts/go.ps1` 做冒烟验证（包装器仅在当前进程及其子进程内注入上述隔离环境变量）：执行 `go.ps1 version` 应输出 `go1.27.4 windows/amd64`；执行 `go.ps1 env GOROOT GOPATH GOMODCACHE GOCACHE GOTMPDIR GOENV GOTOOLCHAIN GOTELEMETRY CGO_ENABLED` 确认各路径均指向 `.tools/`；随后在 `.tools/tmp/` 的临时模块中 `go get github.com/egoist/mygo@latest` 并以 `CGO_ENABLED=0` 构建，确认依赖拉取与纯 Go 无 CGO 编译链路畅通。

### 阶段 1：最小可运行壳搭建（双/三模式）

在 `desktop/` 下搭建最小骨架（仅包含 `main.go` + 轻量 `mockserver` + `shell` + `runtime`）：

1. **支持 3 种启动模式**：
   - `--mock`（默认 POC 模式）：启动内置 Go HTTP 服务监听 `127.0.0.1:4173`，提供：
     - `GET /api/health`（延迟 1.5 秒后返回 `200 {"status":"ok"}`，用于验证 Splash 等待与切页）；
     - `GET /mock/video`（使用 `http.ServeContent` 提供支持 HTTP `Range` 的本地大视频测试文件）；
     - `GET /mock/sse`（每 200ms 持续推送 `text/event-stream` 事件流）；
     - `GET /mock/export.zip` 与 `/mock/export.md`（带 `Content-Disposition: attachment` 响应头）；
     - `GET /`（极简自检控制台页面，包含视频播放器、SSE 测试按钮、导出按钮、Go 原生桥接测试按钮）。
   - `--attach-url http://127.0.0.1:4173`：不启动子进程，直接把已启动的前端/后端套进 `mygo` 窗口（日常联调 Vite + FastAPI 用）。
   - `--launch-backend`：读取指定整合包或源码目录，无黑框拉起 `python -m backend.local.http.server`，绑定 Windows Job Object，等待 `/api/health` 后打开界面。
2. **基础壳能力**：
   - 启动即展示窗口（内嵌加载页）→ `/api/health` 通过后 `LoadURL` 跳转；
   - 关闭窗口拦截（隐藏到系统托盘）+ 托盘菜单（打开窗口 / 退出）；
   - 单实例互斥锁（二次启动唤醒主窗口）；
   - 通过 `mygo.Bind` 绑定 1 个最小测试结构体（如 `DesktopBridge.PickMediaFiles()` 调用原生文件选择框并返回本机路径），配置 `TrustedOrigins` 放行 `http://127.0.0.1:4173`；
   - 验证下载事件/保存行为（导出 `.md`/`.zip`）；
   - 验证无黑框编译：`CGO_ENABLED=0 go build -ldflags="-s -w -H=windowsgui" -o VSummary-POC.exe ./cmd/vsummary-desktop`。

### 阶段 2：6 项硬性 Go/No-Go 验收清单

POC 编译完成后，按以下 6 项逐一实机验证。**全部通过再进入正式开发；若发现 `mygo` 底层存在无法接受的硬伤，立即在此阶段低成本切换至 Wails 或 Tauri v2**：

| 序号 | 验收项 | 实机验证方法 | 通过标准（Go/No-Go） |
| :--- | :--- | :--- | :--- |
| **1** | **大视频播放与高频 seek** | 在 `--mock` 页加载 >200MB 本地 `.mp4`，快速来回拖动进度条 20 次以上 | 拖动响应迅速（秒级起播/跳转），进程内存平稳、无整包读入内存导致的飙升或卡死 |
| **2** | **SSE 流式推送稳定性** | 开启 `/mock/sse` 持续推送并打开浏览器 DevTools / 日志观察 | 事件实时逐条到达无批缓冲；关闭或刷新页面时服务端连接能及时释放 |
| **3** | **文件导出下载体验** | 点击下载 `.md` 与 `.zip`（`Content-Disposition: attachment`） | 能正常弹出保存对话框或完成落盘（无静默失败、无窗口被空白下载页劫持） |
| **4** | **`http://127.0.0.1` 下原生 IPC 可用** | 在 `http://127.0.0.1:4173` 页面内点击调用 `DesktopBridge.PickMediaFiles()` | `TrustedOrigins` 放行生效，原生多选文件框正常置顶弹出并回传真实绝对路径 |
| **5** | **托盘常驻与进程树清理** | ① 点右上角 `X` 观察托盘与后台 SSE；② 托盘点退出；③ 任务管理器强杀 `VSummary-POC.exe` | ① 关窗后托盘留存且后台服务不停；② 正常退出后无任何残留进程；③ 强杀主进程后 Job Object 自动回收子进程 |
| **6** | **GUI 基础体验与产物体积** | 双击 `VSummary-POC.exe` 启动，测试高分屏缩放、中文输入法 IME、查看 `.exe` 大小 | 启动无黑框闪现、界面文字清晰不糊、中文候选框跟随正常、单文件体积符合预期（几 MB~十几 MB 级） |

### 阶段 3：POC 通过后的正式落地里程碑

1. **M1 — 完善受管运行时与诊断页**：
   - 完整对齐 `scripts/package/start.bat.tpl` / `start.command` 环境变量及 GPU NVIDIA DLL PATH；
   - 实现优雅关闭（先停 FastAPI 触发 `managed_mysql.stop()`，超时再强杀）与完善故障诊断页。
2. **M2 — 前端薄桥接与原生体验替换**：
   - 在 `src/frontend/src/local-features/` 新增 `desktopBridge.js`，接管本地文件/目录选择、拖放导入、导出保存优化与系统通知。
3. **M3 — 更新器协同与构建流水线集成**：
   - 更新 `src/backend/local/application_update.py` 与 `updater/apply_and_restart.py` 支持桌面壳 PID 与重启；
   - 集成到 `scripts/build_release.ps1` / `tools/release_packaging.py`，补齐 Win10 WebView2 Runtime 检测引导。
4. **M4 — 前端渐进式 UI 视觉翻新**：
   - 在稳固运行的桌面壳基础上，分模块重构主题样式、导航布局与核心阅读/工作区交互体验。
