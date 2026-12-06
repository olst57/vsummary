# VSummary 桌面壳 M2 规划与执行契约

本文档由 **AGY（规划 / 顾问 / 审核）** 制定，作为 **M2 — 前端薄桥接 `desktopBridge.js` 与原生体验接入（选文件/目录、拖放导入、导出保存反馈、系统通知）** 的单一事实源与验收基准，在当前分支 `feat/desktop-shell-m1` 上由 **Claude（编排者）** 调度 **Codex (`codex`)** 与 **DeepSeek Harness (`dsh`)** 落地实现。

---

## 一、M2 核心目标与范围

在 M1 稳固的桌面外壳之上，完成桌面原生能力到现有 React 19 前端（`src/frontend/src/local-features/`）的极薄桥接与后端最小协同，确保：
- **在桌面壳内**：本地选文件、单选重链接、选文件夹（重链接目录 / 旧版迁移）、拖放媒体文件自动弹出导入框、导出保存完成提示与「打开所在文件夹」、系统通知全部走系统原生能力；
- **在普通浏览器（`start.bat` / `start.command` / 直接开 Chrome）**：100% 自动回退到现有 HTTP 接口，零破坏、零报错。

### 明确包含（In Scope）
1. **M2-A（Go 桌面壳原生桥接与事件广播）**：`desktop/internal/bridge/`、`desktop/internal/download/`、`desktop/internal/shell/`、`desktop/cmd/vsummary-desktop/main.go`、`desktop/assets/mock.html`
2. **M2-B（Python 本地导入与重链接路由薄扩展）**：`src/backend/local/local_import_helpers.py`（纯标准库）、`src/backend/local/routes/local_import.py`、`tests/test_local_import_desktop_routes.py`
3. **M2-C（前端薄桥接层与原生体验接入）**：`src/frontend/src/local-features/` 内的 `desktopBridge.js`、`localWorkspaceApi.js`、`WorkspaceImportModal.jsx`、`LocalWorkspaceEffects.jsx` / `localHost.jsx` 及原生 `node --test` 单元测试

### 明确不做（Out of Scope，留给 M3/M4）
- **严禁改动 `src/frontend/packages/workspace-ui/`**（云端共用包，必须保持 100% 原样，不破坏 `verify-workspace-ui-boundary.mjs`）
- 不引入任何新的 npm 依赖、不运行 `npm install` 污染系统缓存（本机 `src/frontend/node_modules` 未安装，本机有 `Node v26.14.0`，前端单测使用 Node 原生 `node --test` 零依赖执行）
- 不改 `updater/apply_and_restart.py` 或 `scripts/build_release.ps1`（属于 M3）
- 不做全局 UI 视觉翻新、不引入 Tailwind v4（属于 M4）

---

## 二、硬红线与仓库约束

1. **项目内工具链与零污染红线（沿用 M1）**：
   - 所有 Go 命令必须通过 `.\desktop\scripts\go.ps1` 或 `.\desktop\scripts\build-poc.ps1` 执行，严禁直接调用系统 `go` 或写入 `%USERPROFILE%\go`、`%LOCALAPPDATA%\go-build`、`%APPDATA%\go`。
   - 所有运行时与测试数据必须留在 `.vsummary/` 下，确保 `%LOCALAPPDATA%\vsummary-POC`、`%APPDATA%\vsummary-POC`、`%USERPROFILE%\.vsummary-POC` 零污染且 `delta=0`。
2. **Python 环境与 `.importlinter` 契约**：
   - 严禁让 `backend.core` / `backend.api` / `backend.video_summary` 依赖 `backend.local`；
   - 本机 Python 3.14 未安装 `fastapi` / `pydantic`（已装 `pytest`），因此纯业务逻辑必须抽离到纯标准库 helper（`src/backend/local/local_import_helpers.py`），保证本机裸 Python 3.14 `pytest` 100% 真跑通，同时对 `src/backend/local/routes/local_import.py` 做 `ast.parse` 语法与契约静态核验。
3. **前端零破坏边界**：
   - 不得改动 `src/frontend/packages/workspace-ui/`；
   - 不得改动 `src/frontend/package.json` / `package-lock.json`；
   - 保持普通浏览器（`window.mygo` 不存在）下所有现有功能行为 100% 不变。
4. **残留进程归零**：完成后不得残留 `vsummary-POC.exe` 或临时 Python/Node 进程。

---

## 三、详细技术契约与模块拆分

### 模块 M2-A：Go 桌面壳原生桥接、文件拖放与导出反馈（建议主责：`codex`）

**涉及文件**：
- `desktop/internal/bridge/desktop_bridge.go` + 新增 `desktop/internal/bridge/desktop_bridge_test.go`
- `desktop/internal/download/handler.go` + `desktop/internal/download/handler_test.go`
- `desktop/internal/shell/app.go` + `desktop/internal/shell/app_test.go`
- `desktop/assets/mock.html`
- `desktop/cmd/vsummary-desktop/main.go`（编排者负责最终接线）

**具体契约**：
1. **`DesktopBridge` 服务方法扩展**（`desktop/internal/bridge/desktop_bridge.go`）：
   - 媒体扩展名列表对齐 `src/backend/local/desktop_media_picker.py`：
     `mp4, mov, mkv, avi, webm, m4v, mp3, wav, m4a, aac, flac, ogg, opus, wma`
   - 既有方法保留：
     - `PickMediaFiles() ([]string, error)`（多选媒体文件，更新使用上述完整扩展名列表；取消返回 `nil, nil`）
     - `RetryStartup() error`
     - `OpenLogsDir() error`
   - 新增方法：
     - `PickSingleMediaFile(title string) (string, error)`：原生单选媒体文件（`Multiple: false`，空 `title` 默认 `"选择媒体文件"`；取消返回 `"", nil`）
     - `PickDirectory(title string) (string, error)`：原生目录选择框（`Directory: true, Multiple: false`，空 `title` 默认 `"选择文件夹"`；取消返回 `"", nil`）
     - `RevealInFolder(path string) error`：在资源管理器中定位并选中目标文件（空路径或目标不存在时返回清晰错误；文件调用 `explorer.exe /select,<cleanPath>`，目录调用 `explorer.exe <cleanPath>`；通过可注入 seam 函数支持无 GUI 单元测试）
     - `Notify(title, body string) error`：发送系统原生通知（`mygo.NewNotification(mygo.NotificationOptions{Title: title, Body: body}).Show()`；空 `title` 默认 `"VSummary"`，空 `title` 且空 `body` 返回错误；通过可注入 seam 支持单元测试，底层不可用时记录或返回错误但不 panic）
     - `GetRuntimeInfo() RuntimeInfo`：返回只读结构体（JSON 字段：`isDesktop`, `version`, `mode`, `port`, `preferredPort`, `portFallbackReason`, `origin`, `dataRoot`），`IsDesktop` 恒为 `true`。
   - **重要**：以上新增的 `OpenDialog`、`RevealInFolder`、`Notify` 均应留出内部可替换函数 seam（与 `download.Handler.Save` 风格一致），在 `desktop_bridge_test.go` 中覆盖单选/多选/取消、目录选择、文件 vs 目录 reveal、空参数校验、Notify 与 `GetRuntimeInfo` 单元测试！
2. **导出下载落盘完成事件**（`desktop/internal/download/handler.go` + `shell/app.go`）：
   - 在 `download` 包定义：
     ```go
     type SavedDownload struct {
         Path  string `json:"path"`
         Dir   string `json:"dir"`
         Name  string `json:"name"`
         Bytes int64  `json:"bytes"`
     }
     ```
   - `download.Handler` 新增可选回调 `OnSaved func(SavedDownload)`；在 `finish()` 成功落盘后调用 `OnSaved(SavedDownload{Path: dst, Dir: filepath.Dir(dst), Name: filepath.Base(dst), Bytes: size})`（保存失败或取消不触发）。
   - 在 `shell/app.go` 定义 `var downloadSavedEvent = mygo.NewEvent[download.SavedDownload]("vsummary:download-saved")`，在 `onReady` 挂载 `download.Handler` 时将 `OnSaved` 接到 `downloadSavedEvent.Emit(win, saved)`（附日志与 nil 窗口保护）。
   - 在 `handler_test.go` 新增测试：保存成功时 `OnSaved` 收到精确字段；取消或失败时不触发 `OnSaved`。
3. **文件拖放 & 二次启动路径统一事件**（`desktop/internal/shell/app.go` + `main.go`）：
   - 定义：
     ```go
     type FileDropPayload struct {
         Paths  []string `json:"paths"`
         Source string   `json:"source"` // "drop" | "launch"
     }
     ```
   - 定义 `var fileDropEvent = mygo.NewEvent[FileDropPayload]("vsummary:file-drop")`；
   - 在 `onReady` 注册 `win.OnFileDrop(func(e *mygo.FileDropEvent) { ... })`：通过纯函数 `NormalizeDroppedPaths(paths []string) []string` 清洗（去空白、去重保序、`filepath.Clean`），若非空则记录日志并 `fileDropEvent.Emit(win, FileDropPayload{Paths: paths, Source: "drop"})`；
   - 在 `App` 上提供 `EmitDroppedPaths(paths []string, source string)`（若窗口尚未加载正式 URL 则暂存最近一批待发路径，待 `LoadURL` 完成后或页面就绪时可补发，避免启动瞬间丢失；单实例二次启动回调里若传入文件路径参数也可调用此方法以 `source="launch"` 派发，无路径参数则仅 `ShowWindow()`）；
   - `app_test.go` 补充 `NormalizeDroppedPaths` 等单元测试。
4. **`desktop/assets/mock.html` 自检台同步升级**：
   - 新增按钮自检 `PickSingleMediaFile`、`PickDirectory`、`Notify`、`GetRuntimeInfo`，并实时订阅 `window.mygo.on("vsummary:file-drop", ...)` 与 `window.mygo.on("vsummary:download-saved", ...)`（展示最近收到的拖放路径和导出保存记录，并提供「打开所在文件夹」按钮调 `DesktopBridge.RevealInFolder`），方便真机一键验穿 M2 全部 Go 桥接能力！

---

### 模块 M2-B：Python 本地导入与重链接路由薄扩展（建议主责：`dsh` 或 `codex`）

**涉及文件**：
- 新增 `src/backend/local/local_import_helpers.py`（纯标准库，零外部依赖）
- 修改 `src/backend/local/routes/local_import.py`
- 新增 `tests/test_local_import_desktop_routes.py`

**具体契约**：
1. **纯标准库 Helper（`src/backend/local/local_import_helpers.py`）**：
   - `normalize_source_paths(raw_paths: Sequence[str]) -> list[str]`：去除空白、过滤空字符串、去重保序。
   - `inspect_local_media_paths(raw_paths: Sequence[str], can_hardlink: Callable[[Path], bool]) -> dict[str, object]`：
     - 返回与 `/api/import/local/select` 100% 同构的字典：
       ```python
       {
           "source_paths": normalized,
           "hardlink_available": not incompatible,
           "incompatible_source_names": incompatible,
       }
       ```
     - 空列表返回 `{"source_paths": [], "hardlink_available": True, "incompatible_source_names": []}`。
   - `resolve_optional_path(explicit_path: str | None, fallback_picker: Callable[[], str | None]) -> Path | None`：
     - 当 `explicit_path` 非空（strip 后非空）时直接返回 `Path(explicit_path.strip())`，**不调用** `fallback_picker`；
     - 否则调用 `fallback_picker()`，返回 `Path(picked)` 或 `None`。
2. **路由更新（`src/backend/local/routes/local_import.py`）**：
   - 局部定义轻量 Pydantic 模型（不修改 `backend.api.schemas.contracts`）：
     - `InspectLocalPathsRequest(BaseModel)`: `source_paths: list[str] = Field(default_factory=list)`
     - `RelinkExternalVideoRequest(BaseModel)`: `source_path: str | None = None`
     - `RelinkSeriesFolderRequest(BaseModel)`: `directory: str | None = None`
   - `POST /api/import/local/select` 复用 `inspect_local_media_paths`。
   - **新增 `POST /api/import/local/inspect-paths`**：
     - 接收 `request: InspectLocalPathsRequest`；
     - 返回 `inspect_local_media_paths(request.source_paths, services.linked_series_workspace.can_hardlink)`。
   - **增强 `POST /api/videos/{series_id}/{video_id}/relink`**：
     - 新增可选参数 `request: RelinkExternalVideoRequest | None = Body(default=None)`；
     - 使用 `resolve_optional_path(request.source_path if request is not None else None, lambda: ...)`：显式传入 `source_path` 时跳过后端弹窗，否则沿用原 `select_local_media_paths(initial_directory=initial_dir, allow_multiple=False)`。
   - **增强 `POST /api/series/{series_id}/relink-folder`**：
     - 新增可选参数 `request: RelinkSeriesFolderRequest | None = Body(default=None)`；
     - 使用 `resolve_optional_path(request.directory if request is not None else None, lambda: select_local_media_directory(initial_directory=initial_dir))`：显式传入 `directory` 时跳过后端弹窗，否则沿用原逻辑。
3. **单元测试（`tests/test_local_import_desktop_routes.py`）**：
   - 使用标准库 `unittest`（`pytest` 兼容），零第三方依赖，在本机 Python 3.14 直接跑通：
     - 覆盖 `normalize_source_paths`、`inspect_local_media_paths`（空列表、全兼容、部分不兼容返回文件名、重复/空白清理）；
     - 覆盖 `resolve_optional_path`（传显式路径绝不触发 fallback picker；传 `None` 或空白时正确回退 picker；picker 取消返回 `None`）；
     - 用 `ast.parse` 校验 `src/backend/local/routes/local_import.py` 语法合法、包含 `/api/import/local/inspect-paths`、`/api/videos/{series_id}/{video_id}/relink`、`/api/series/{series_id}/relink-folder` 路由且未引入违规跨层依赖。

---

### 模块 M2-C：前端薄桥接 `desktopBridge.js` 与原生体验接入（建议主责：`dsh`）

**涉及文件（全部限定在 `src/frontend/src/local-features/`，零改动 `packages/workspace-ui/`）**：
- 新增 `src/frontend/src/local-features/desktop/desktopBridge.js`
- 新增 `src/frontend/src/local-features/desktop/desktopBridge.test.mjs`
- 修改 `src/frontend/src/local-features/api/localWorkspaceApi.js`
- 新增 `src/frontend/src/local-features/api/localWorkspaceApi.desktop.test.mjs`
- 修改 `src/frontend/src/local-features/workspace/ui/WorkspaceImportModal.jsx`
- 新增 `src/frontend/src/local-features/workspace/ui/DesktopShellBridgeEffects.jsx`
- 修改 `src/frontend/src/local-features/workspace/model/LocalWorkspaceEffects.jsx`（或直接在 `localHost.jsx` 挂载 `DesktopShellBridgeEffects`）
- 修改 `src/frontend/src/local-features/workspace/localHost.jsx`

**具体契约**：
1. **`desktopBridge.js`（薄探测与安全封装）**：
   - 导出工厂函数 `createDesktopBridge(win = typeof window !== "undefined" ? window : undefined)` 以及默认实例 `desktopBridge`：
     - `isDesktop()`：仅当 `typeof win?.mygo?.call === "function"` 返回 `true`，否则 `false`；
     - `pickMediaFiles()`：调 `win.mygo.call("DesktopBridge.PickMediaFiles")`，返回去重过滤后的 `string[]`（`null`/取消返回 `[]`）；非桌面壳抛受控错误或由调用方先判 `isDesktop()`；
     - `pickSingleMediaFile(title = "选择媒体文件")`：调 `win.mygo.call("DesktopBridge.PickSingleMediaFile", title)`，返回 `string | null`（空串归一为 `null`）；
     - `pickDirectory(title = "选择文件夹")`：调 `win.mygo.call("DesktopBridge.PickDirectory", title)`，返回 `string | null`（空串归一为 `null`）；
     - `revealInFolder(path)`：非桌面或空路径返回 `false`；桌面态调 `win.mygo.call("DesktopBridge.RevealInFolder", path)` 返回 `true`；
     - `notify(title, body)`：非桌面返回 `false`；桌面态调 `win.mygo.call("DesktopBridge.Notify", title, body)`（异常捕获不向上炸 UI，返回 `false`）；
     - `getRuntimeInfo()`：非桌面返回 `null`；桌面态调 `win.mygo.call("DesktopBridge.GetRuntimeInfo")`；
     - `onFileDrop(listener)`：非桌面返回 `() => {}`；桌面态订阅 `win.mygo.on("vsummary:file-drop", ...)`，统一规范化 payload `{ paths: string[], source: string }` 并返回退订函数；
     - `onDownloadSaved(listener)`：非桌面返回 `() => {}`；桌面态订阅 `win.mygo.on("vsummary:download-saved", ...)`，传递 `{ path, dir, name, bytes }` 并返回退订函数；
     - `isWindowInactive()`：当 `win?.document?.hidden === true || win?.mygo?.windowActive === false` 返回 `true`。
   - 导出媒体扩展名过滤辅助函数 `filterSupportedMediaPaths(paths)`（与后端 `desktop_media_picker.py` 扩展名集合一致：`.mp4 .mov .mkv .avi .webm .m4v .mp3 .wav .m4a .aac .flac .ogg .opus .wma`，大小写不敏感）。
2. **`localWorkspaceApi.js` 双模式零破坏接入**：
   - `createLocalWorkspaceApi(coreApi, options = {})` 支持可选注入 `options.desktopBridge`（默认使用 `desktopBridge`，便于单元测试零全局污染注入！）：
   - 新增 `inspectLocalMediaPaths(sourcePaths)`：`POST /api/import/local/inspect-paths`，返回 `{ sourcePaths, hardlinkAvailable, incompatibleSourceNames }`；
   - `selectLocalMedia()`：
     - 若 `bridge.isDesktop()`：调 `bridge.pickMediaFiles()` → 若为空直接返回 `{ sourcePaths: [], hardlinkAvailable: true, incompatibleSourceNames: [] }` → 否则调 `inspectLocalMediaPaths(paths)`；
     - 否则：100% 沿用原 `POST /api/import/local/select`；
   - `relinkExternalVideo(seriesId, videoId)`：
     - 若 `bridge.isDesktop()`：调 `bridge.pickSingleMediaFile("重新链接媒体文件")` → 若取消（`null`）直接返回 `{ relinked: false, relinked_count: 0 }` → 否则 `POST /api/videos/.../relink` 传 JSON body `{ source_path }`；
     - 否则：100% 沿用原无 body `POST`；
   - `relinkSeriesFromFolder(seriesId, videoId = null)`：
     - 若 `bridge.isDesktop()`：调 `bridge.pickDirectory("选择媒体所在文件夹（按文件名自动匹配）")` → 若取消直接返回 `{ relinked: false, relinked_count: 0 }` → 否则 `POST /api/series/.../relink-folder` 传 JSON body `{ directory }`；
     - 否则：100% 沿用原无 body `POST`；
   - `selectLegacyMigrationSource()`：
     - 若 `bridge.isDesktop()`：调 `bridge.pickDirectory("选择旧版 VSummary 数据目录")` → 返回 `{ path: dir }`（取消返回 `{ path: null }`）；
     - 否则：100% 沿用原 `POST /api/legacy-migration/select-source`。
3. **拖放导入确认框 & 导出保存浮层（`WorkspaceImportModal.jsx` + `DesktopShellBridgeEffects.jsx` + `localHost.jsx`）**：
   - `WorkspaceImportModal.jsx` 增加向后兼容的可选 props：
     - `initialSourcePaths = null`（非空数组时初始化 `sourcePaths` 并保持 `sourceType="local"`）
     - `initialHardlinkAvailable = true`（为 `false` 时默认切到 `"external_reference"`）
     - `initialSeriesTitle = ""`（可选预填默认系列名，例如拖入多文件时取共同父目录名或首个文件名去后缀，用户可随时修改）
   - `DesktopShellBridgeEffects.jsx`（在 `localHost.jsx` 的 `Effects` 中渲染，并通过 `localHost.jsx` 闭包 ref 拿到 `createLocalImportActions` 实例，**无需修改 `packages/workspace-ui/`**）：
     - **文件拖放**：
       - 仅当 `desktopBridge.isDesktop()` 时注册 `onFileDrop`；
       - 用 `filterSupportedMediaPaths(paths)` 筛选媒体文件；若全是非媒体文件，通过 `dispatch({ type: "load_failed", message: "拖入的文件不包含支持的音视频格式" })` 给出提示；
       - 若含合法媒体路径：调用 `api.inspectLocalMediaPaths(mediaPaths)` 后打开 `<WorkspaceImportModal>` 确认框（智能选择默认 mode：若当前已选中某个非 Playground 真实系列则可选 `"series-video"` 或新建 `"series"`，若处于首页/Playground 则默认 `"series"`，并预填 `initialSourcePaths` / `initialHardlinkAvailable`）；
       - 导入成功后通过 `latestActionsRef.current` 走现有 `onImportLocalSeries` / `onImportSeriesVideos` / `onImportLocalPlaygroundVideos` 自动刷新工作区库。
     - **导出保存完成提示与系统通知**：
       - 注册 `onDownloadSaved(saved)`：在页面右下角展示简洁的导出完成 Toast（显示文件名与路径摘要 + 「打开所在文件夹」按钮调 `desktopBridge.revealInFolder(saved.path)` + 关闭按钮，8 秒后自动关闭）；
       - 若 `desktopBridge.isWindowInactive()`，同时调用 `desktopBridge.notify("导出完成", saved.name)`。
4. **前端原生 Node 单元测试（`node --test`，零外部依赖）**：
   - `desktopBridge.test.mjs`：覆盖非桌面态降级（全方法安全不抛错）、桌面态 `pickMediaFiles`/`pickSingleMediaFile`/`pickDirectory`/`revealInFolder`/`notify`/`getRuntimeInfo`/`onFileDrop`/`onDownloadSaved`、取消返回 `[]`/`null`、`filterSupportedMediaPaths` 大小写与过滤测试；
   - `localWorkspaceApi.desktop.test.mjs`：覆盖桌面态与普通浏览器态的 `selectLocalMedia`、`relinkExternalVideo`、`relinkSeriesFromFolder`、`selectLegacyMigrationSource`、`inspectLocalMediaPaths`，验证取消时不发 HTTP 请求、桌面态发正确 body、浏览器态 100% 走原路由且不带多余 body。

---

## 四、验证与交付清单（Claude 编排完成提交 AGY 终审）

Claude 负责在 `feat/desktop-shell-m1` 分支上调度 `codex` 与 `dsh`（严格文件分区防冲突），完成接线与串行回归后提交完整证据：
1. `.\desktop\scripts\build-poc.ps1` 全绿（含 `go test ./... -count=1` 覆盖新增 `bridge`/`download`/`shell` 测试、`go vet ./...`、`gofmt` 干净、新 exe 字节数与 SHA256）。
2. `.\desktop\scripts\verify-poc.ps1` 全绿（`RESULT failures=0`，系统目录零污染 & 缓存 `delta=0`）。
3. Python 3.14 `pytest -q tests/test_local_server_stdin_shutdown.py tests/test_local_import_desktop_routes.py` 全绿。
4. Node 26 原生 `node --test src/frontend/src/local-features/desktop/desktopBridge.test.mjs src/frontend/src/local-features/api/localWorkspaceApi.desktop.test.mjs` 全绿，并对修改过的前端 `.js`/`.jsx` 做语法校验（确认无语法错误且 `src/frontend/packages/workspace-ui/` 零改动）。
5. 残留进程核查归零，未安装外部工具或污染系统目录，输出完整交付报告到 `.vsummary/m2-orchestration/final-report.md`。
