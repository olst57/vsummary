# VSummary 桌面壳 M4 实施计划：前端渐进式 UI 视觉翻新与桌面视觉统一

> 对应架构设计文档：[desktop-shell-design.md](./desktop-shell-design.md) 阶段 3 · M4。
> 前置状态：M1（commit `92e4c47`）、M2（commit `7daad9a`）、M3（commit `7bf56c1`）已全部验收并推送至 `feat/desktop-shell-m1`。

---

## 一、目标与原则

M4 在已稳固运行的 Go + `mygo` 桌面壳和现有 React 19 + Vite 7 + Tailwind v3.4 + `@alpha03123/vsummary-workspace-ui` 架构基础上，完成**分模块、渐进式、可自动化验证**的 UI 视觉翻新与桌面体验统一：

1. **视觉语言端到端统一（桌面壳内嵌页 ↔ 本地前端 ↔ 共享工作区）**：
   - 消除桌面壳内嵌原生页（启动 Splash、故障诊断页、Mock 自检台）与桌面下载提示条中残留的旧深蓝 `#0f172a` POC 硬编码样式；
   - 统一到 VSummary 双态语义设计系统：亮色暖白卡片（`#FFFFFF`）+ 浅灰画布（`#F1F5F9`）+ Indigo 强调色（`#4F46E5`）；暗色 Slate & Chalk（`#191D1C` 画布 / `#202523` 面板 / `#E8E6DE` 文字 / `#E2C46F` 粉笔黄强调色）。
2. **WCAG 2.1 AA 对比度与无障碍基线闭环**：
   - 亮/暗两套主题的全部常规正文、次级/弱化文字、主按钮（`on-accent / accent`）及状态徽章（danger / warning / success）对比度全部 **>= 4.5:1**（经自动化脚本精确校验）；
   - 统一 `:focus-visible` 键盘焦点环、`role="dialog"` / `aria-modal` / `aria-expanded` / `aria-live` 语义、装饰图标 `aria-hidden="true"`、`Escape` 关闭与 `@media (prefers-reduced-motion: reduce)` 降动效支持。
3. **严格守住云端共享包与零依赖边界**：
   - 严守 Tailwind **v3.4**（禁止混用 Tailwind v4 语法或 `@theme`）；
   - 禁止修改 `package.json` / `package-lock.json` / `packages/workspace-ui/package.json` / `packages/workspace-ui/tailwind.colors.js`，禁止执行 `npm install` / `npm ci`；
   - 严守 `src/frontend/scripts/verify-workspace-ui-boundary.mjs` 约束（`packages/workspace-ui/src/` 内不得逃逸包边界或引入未声明依赖）；
   - 100% 保持既有 Go / Python / Node 测试、DOM ID 契约和 `verify-poc.ps1` 零破坏。

---

## 二、模块划分与文件所有权（零重叠并行）

### M4-A — 桌面原生壳内嵌表面视觉统一（Go / 桌面静态 HTML，由 `codex` 执行）

**文件所有权**：
- `desktop/assets/splash.html`
- `desktop/internal/shell/splash.go`
- `desktop/internal/shell/splash_test.go`
- `desktop/assets/mock.html`

**交付项**：
1. **统一亮暗双态语义 CSS 变量**：
   - 三块原生 HTML 表面全部使用 `:root`（亮色暖白 + Indigo `#4F46E5`）与 `@media (prefers-color-scheme: dark)`（暗色 Slate & Chalk `#191D1C` / `#202523` / `#E2C46F`）对齐 `workspace-ui` 色板，不再写死单色 `#0f172a` / `#38bdf8`。
   - 统一字体栈：`"IBM Plex Sans", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei UI", "Segoe UI", system-ui, sans-serif`，日志/路径统一等宽栈 `"Cascadia Mono", "Consolas", monospace`。
2. **启动页 `desktop/assets/splash.html` 正式产品化**：
   - 页面 `<title>` 与主标题升级为 `VSummary`（去除旧 `vsummary Desktop POC` 字样）；
   - 加入简洁矢量品牌标识（内联 `<svg aria-hidden="true">`，禁止使用 Emoji）、卡片化居中排布、柔和加载环与清晰阶段文案区；
   - **硬契约保留**：保留 `id="stage"`（并增加 `role="status" aria-live="polite"`），确保 `App.setSplashStage` 的 `document.getElementById('stage').textContent` 写入逻辑 100% 兼容；
   - 完整实现 `@media (prefers-reduced-motion: reduce)`（停止旋转动画并呈现清晰静态指示态）。
3. **故障诊断页 `desktop/internal/shell/splash.go` 层级与可访问性升级**：
   - 将版本/模式/端口/origin/数据目录 `<dl>`、端口回退提醒、错误原因、日志尾部组织为层次清晰的语义卡片；
   - 建立按钮主次层级：`#retry`（重试启动）采用主按钮强调色填充、`#open-logs` 与 `#copy` 采用描边次按钮；为所有按钮提供 `:focus-visible` 焦点环；为 `#status` 补 `role="status" aria-live="polite"`；
   - **硬契约保留**：完整保留 `DiagnosticsText`、`ErrorPageHTML` 函数签名、全部 HTML 转义逻辑、全部 DOM ID（`#port-fallback`、`#cause`、`#logs`、`#diag-text`、`#retry`、`#open-logs`、`#copy`、`#status`）、全部提示文案与 JS 桥接调用（`DesktopBridge.RetryStartup`、`DesktopBridge.OpenLogsDir`、`navigator.clipboard.writeText`、`execCommand('copy')`、`已复制`）。
   - 在 `desktop/internal/shell/splash_test.go` 增补自动化断言：验证亮暗主题变量（`prefers-color-scheme`）、`prefers-reduced-motion`、`:focus-visible`、以及 `assets.SplashHTML` 包含 `VSummary` 与 `id="stage"` 且不再含旧 `Desktop POC`。
4. **自检台 `desktop/assets/mock.html` 主题对齐**：
   - 复用同一套亮暗双态语义变量、卡片圆角与按钮/输入框 `:focus-visible` 风格；
   - **硬契约保留**：保留标题中可匹配 `"vsummary Desktop POC"` 及 `"mock"` 的文本（供 `server_test.go:229` 与 `verify-poc.ps1:338` 断言通过），保留全部控件 ID、桥接测试脚本与冷启动 `ConsumePendingFileDrop` 拉取握手逻辑，**不修改 `verify-poc.ps1` 与 `server_test.go`**。

---

### M4-B — 本地桌面专属 UI 视觉翻新与拖放反馈（`src/frontend/src/`，由 `dsh` 执行）

**文件所有权**：
- `src/frontend/index.html`
- `src/frontend/src/styles.css`
- `src/frontend/src/local-features/desktop/dragOverlayState.js`（新增，纯 ESM 状态辅助）
- `src/frontend/src/local-features/desktop/dragOverlayState.test.mjs`（新增，纯 `node --test`）
- `src/frontend/src/local-features/workspace/ui/DesktopShellBridgeEffects.jsx`
- `src/frontend/src/local-features/workspace/ui/LocalHealthBadge.jsx`
- `src/frontend/src/local-features/workspace/ui/LocalVersionBadge.jsx`
- `src/frontend/src/local-features/workspace/ui/LocalSetupBanner.jsx`
- `src/frontend/src/local-features/workspace/ui/WorkspaceImportModal.jsx`
- `src/frontend/src/local-features/workspace/ui/WorkspaceLegacyMigrationPanel.jsx`
- `src/frontend/src/local-features/workspace/ui/WorkspaceSettingsPanel.jsx`
- `src/frontend/src/local-features/examples/ExampleCards.jsx`

**交付项**：
1. **`index.html` 与 `src/frontend/src/styles.css` 桌面视觉底座**：
   - `index.html` `<title>` 更新为 `VSummary`；
   - `src/frontend/src/styles.css` 保持 Tailwind v3.4 三行指令，并在 `@layer base` / `@layer components` 中补充本地宿主专属样式：语义 `::selection` 高亮色、`.desktop-toast-card`、`.desktop-drop-overlay` 与 `@media (prefers-reduced-motion: reduce)` 兜底。
2. **`DesktopShellBridgeEffects.jsx` 语义化重绘 + 原生拖拽悬浮反馈**：
   - 彻底移除硬编码深蓝内联对象（`toastStyle` / `toastTitleStyle` / `toastSubtitleStyle` / `toastDismissStyle` / `toastActionStyle`）；
   - 改用与 `WorkspaceFinishedToast` 一致的 `.workspace-elevated-panel` + 语义 Tailwind 类（`bg-raised`、`border-line`、`text-strong`、`text-subtle`、`text-success`）与 Lucide 图标（`CheckCircle2`、`FolderOpen`、`X` 替代裸字符 `×`），补齐 `role="status" aria-live="polite"` 与 `focus-visible` 焦点环；
   - 新增桌面模式拖拽文件悬浮提示层：
     - 纯逻辑抽离到 `src/frontend/src/local-features/desktop/dragOverlayState.js`（管理嵌套 `dragenter`/`dragleave` 深度计数、`hasFileDragPayload(dataTransfer)` 识别、`drop`/`blur`/窗口离开可靠归零），并用 `dragOverlayState.test.mjs` 完整覆盖单测；
     - 覆盖层标记 `pointer-events-none` 且不干扰 WebView2 原生 `vsummary:file-drop` 路径投递，提供清晰的虚线边框、图标与中文引导文案（“松开即可导入本地音视频”）。
   - 保持 M2 冷启动 `ConsumePendingFileDrop` 拉取握手、`key={importRequest.requestId}` 重挂载刷新及 `onResolveVideo` 按 `targetSeriesId` 分流逻辑 100% 不变。
3. **工具栏胶囊与首页引导组件精修**：
   - `LocalHealthBadge.jsx`：统一 `h-7` 胶囊视觉高度，补齐全部 4 态 `aria-label`，为 `LoaderCircle` 增加 `motion-reduce:animate-none`；
   - `LocalVersionBadge.jsx`：展开为规范格式化源码，去除违规的 `dark:` 类覆盖，统一 `h-7` 节律与语义令牌，有新版本时展示小状态点（`aria-hidden="true"`）与清晰对比样式，无新版本时补充清晰 `title`；
   - `LocalSetupBanner.jsx`：增加已完成进度胶囊（`已完成 X / Y`），为必配卡片补充状态提示与未完成项右侧引导箭头，补齐按钮 `focus-visible` 环与 `motion-reduce:animate-none`；
   - `ExampleCards.jsx`：展开规范源码，为 `<Play>` 补 `aria-hidden="true"`，外层 `<a>` 提供清晰的 `focus-visible` 环，为位移与封面缩放补充 `motion-reduce:transform-none motion-reduce:transition-none`。
4. **导入弹窗、控制中心与旧版迁移面板可访问性及细节升级**：
   - `WorkspaceImportModal.jsx`：弹窗容器补齐 `role="dialog" aria-modal="true" aria-labelledby`，在非加载/非视频选择子框状态下支持 `Escape` 关闭，桌面模式（`desktopBridge.isDesktop()`）下在本地导入区增加“也可直接将本地音视频拖入窗口”辅助提示，加载图标补 `motion-reduce:animate-none`；保持既有 props、测试钩子与提交流程零破坏；
   - `WorkspaceSettingsPanel.jsx`：主容器补齐 `role="dialog" aria-modal="true" aria-labelledby`、`Escape` 键关闭（在未打开恢复默认/确认更新子弹窗时）、侧栏补齐 `role="tablist"` / `role="tab"` / `aria-selected`、修正 `"下载管理 "` 尾部多余空格、将侧栏待配置徽章文字改为高对比语义色（避免暗色浅黄底配白字低对比）、装饰图标补 `aria-hidden="true"` 与 `motion-reduce:animate-none`；
   - `WorkspaceLegacyMigrationPanel.jsx`：展开清晰排版，装饰图标补 `aria-hidden="true"` 与 `motion-reduce:animate-none`，将裸露下划线链接按钮（“在当前视频完成后暂停”、“刷新视频库”）升级为一致的语义次级/幽灵按钮并补 `focus-visible` 焦点环。

---

### M4-C — 核心工作区对比度、导航与阅读面板渐进翻新（`src/frontend/packages/workspace-ui/`，由 `codex` 执行）

**文件所有权**：
- `src/frontend/packages/workspace-ui/src/styles.css`
- `src/frontend/packages/workspace-ui/src/workspace/ui/WorkspaceToolbar.jsx`
- `src/frontend/packages/workspace-ui/src/workspace/ui/shared/WorkspaceToolHeader.jsx`
- `src/frontend/packages/workspace-ui/src/workspace/ui/WorkspaceFinishedToast.jsx`
- `src/frontend/packages/workspace-ui/src/workspace/ui/WorkspaceLibraryHomePane.jsx`
- `src/frontend/src/local-features/desktop/themeTokens.test.mjs`（新增，纯 `node --test`：自动化校验亮/暗对比度 >= 4.5:1、reduced-motion 覆盖与 `workspace-ui` 包边界静态检查）

**交付项**：
1. **WCAG 2.1 AA 对比度校准与阅读区排版精修（`packages/workspace-ui/src/styles.css`）**：
   - `:root` 亮色主题：
     - `--workspace-accent-color`: `79 70 229`（`#4F46E5`，白字对比度由 4.47:1 提升至 **6.29:1**，且与 `--color-info` 统一）；
     - `--faint`: `113 106 101`（在 `--canvas` 上达到 **4.85:1**，在 `--surface` 上达到 **5.31:1**）；
   - 保持全部 CSS 变量名与 RGB 通道格式 100% 不变（云端 `vsummary-cloud` 零兼容风险）；
   - 强化 `@media (prefers-reduced-motion: reduce)`：补齐 `html, body, #root`、`.theme-transitioning`、`.workspace-hero-surface`、`.workspace-accent-panel` 与 `.btn-primary:active` / `.btn-danger:active` 的 `transform: none`；
   - 精修 `.markdown-body` 长文阅读体验：为代码块增加 `border: 1px solid rgb(var(--line))`、表格统一边框与行悬停微底色、为标题与引用锚点补 `scroll-margin-top: 1.5rem`。
2. **核心导航与工具头无障碍及微交互精修**：
   - `WorkspaceToolbar.jsx`：全部 `<button>` 显式声明 `type="button"`，所有装饰图标补 `aria-hidden="true"`，优化侧栏切换/助手/用量/设置按钮激活态视觉边界与焦点环；
   - `WorkspaceToolHeader.jsx`：`WorkspaceExportMenu` 补齐 `aria-expanded={open}`、`aria-haspopup="menu"`、`role="menu"`、`role="menuitem"` 与 `Escape` 键关闭支持，所有装饰图标补 `aria-hidden="true"`；
   - `WorkspaceFinishedToast.jsx`：补齐 `aria-live="polite"` 与按钮焦点环；
   - `WorkspaceLibraryHomePane.jsx`：`LinkField` 与 `AddBar` 增加清晰的 `focus-within:ring-2 focus-within:ring-accent/20`、`focus-visible:ring-2 focus-visible:ring-accent/30` 反馈，装饰图标补 `aria-hidden="true"`。
3. **自动化对比度与包边界防回归测试（`themeTokens.test.mjs`）**：
   - 纯 Node 零依赖解析 `packages/workspace-ui/src/styles.css` 的 `:root` 与 `.dark` RGB 变量，按 WCAG 2.1 相对亮度公式断言全部关键前景色/背景色对对比度 `>= 4.5`；
   - 校验 `src/frontend/src/styles.css` 与 `packages/workspace-ui/src/styles.css` 均不含 Tailwind v4 指令（如 `@theme` / `@import "tailwindcss"`）；
   - 静态扫描 `packages/workspace-ui/src/` 中本次改动文件的 `import`/`export ... from` 语句，确保全部相对导入不逃逸包根目录且外部依赖均声明在 `packages/workspace-ui/package.json` 中。

---

## 三、验收与回归清单

M4 交付前必须在主工作区串行跑完并全部通过：

1. **Go 构建与桌面壳全套验证**：
   - `.\desktop\scripts\build-poc.ps1`（`go test ./...` 全包 ok 含新 `splash_test.go`、`go vet` 无输出、`gofmt -l` 空）
   - `.\desktop\scripts\build-release.ps1`（真实产出 `VSummary.exe` 并校验 SHA256）
   - `.\desktop\scripts\verify-poc.ps1`（`RESULT failures=0`、本次隔离目录 delta=0、系统三路径 absent、无残留进程）
2. **前端零依赖自动化测试与语法校验**：
   - `node --test` 全量通过：
     - `src/frontend/src/local-features/desktop/desktopBridge.test.mjs`
     - `src/frontend/src/local-features/api/localWorkspaceApi.desktop.test.mjs`
     - `src/frontend/src/local-features/desktop/dragOverlayState.test.mjs`
     - `src/frontend/src/local-features/desktop/themeTokens.test.mjs`
   - 全局 `tsc --noEmit --noResolve --allowJs --checkJs false --jsx preserve` 对全部改动/新增 `.js`/`.jsx`/`.mjs` 文件执行语法校验退出码 `0`。
3. **Python 回归检查**：
   - `pytest tests/test_local_server_stdin_shutdown.py tests/test_local_import_desktop_helpers.py tests/test_desktop_update_coordination.py` 全绿。
4. **红线与洁净度审计**：
   - `src/frontend/package.json`、`src/frontend/package-lock.json`、`src/frontend/packages/workspace-ui/package.json`、`src/frontend/packages/workspace-ui/tailwind.colors.js`、`docs/browser-extension.md`、`updater/`、`src/backend/` 零改动；
   - 残留进程（`vsummary-POC.exe` / `VSummary.exe` / 测试 Python 进程）计数 `0`；
   - 未执行任何 `git commit` / `git push`，交由 AGY 终审签收。
