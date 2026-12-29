# 依赖并行升级工作流规范（`/swarm` + Worktree + 独立 QA）

本规范用于指导本仓库前端（`src/frontend/`）、后端 Python（5 处主 manifest）及 Desktop Go（`desktop/`）的定期安全审计与受控依赖升级。核心目标：**物理隔离、可审计、可回滚、零测试弱化、人工门禁**。

---

## 一、角色分工与物理隔离

| 角色 | 职责 | 工作目录 / 分支 | 写权限与严格边界 |
| --- | --- | --- | --- |
| **Coordinator**（主控） | 拆分任务、创建隔离 worktree、同步约束、调度交接、人工确认后顺序合并与清理 | 主仓库（仅管理分支/worktree，不直接改业务代码） | 严禁越权合并或静默 `git push` |
| **Frontend Worker** | 前端依赖审计、锁文件更新、必要配置迁移、前端单测与构建 | 独立 worktree `wt-fe-*`（分支 `deps/fe-*`） | **仅限 `src/frontend/`**（含 `packages/workspace-ui/`；若测试框架升级确需适配，经明确授权后仅限 `tests/frontend/`）；禁碰后端、Go、`docs/`、`demos/` |
| **Backend Worker** | Python 5 处主 manifest 与 Desktop Go 依赖/工具链审计、升级与全量单测 | 独立 worktree `wt-be-*`（分支 `deps/be-*`） | **仅限后端 manifest / `desktop/`**；必须在 `wt-be-*\.venv` 内使用独立虚拟环境，**严禁触碰**主仓库 `.venv`、`D:\vsummary\runtime` 与 `src/frontend/` |
| **QA / Reviewer** | 记录升级前基线、独立复核 Diff、实时校验 7 天冷却期、核查零断言弱化、跑通全量测试并输出前后对比表 | 主仓库 + 各 worktree（**严格只读**） | **严禁修改任何代码、依赖、配置或环境** |
| **Monitor**（可选） | 监控协作停滞并在卡住时提醒对应成员 | 面板只读 | 仅在停滞时介入，任务结束主控发 `[done]` 即静默 |

---

## 二、七条不可突破的红线

1. **升级分级控制**：
   - **默认首轮**：仅自动执行 **Security / Patch / Minor** 升级；所有 **Major（含 0.x 破坏性版本）** 仅输出清单、调用点排查与破坏性变更评估，**严禁自动修改**。
   - **后续 Major 轮次**：仅执行人工逐项点名批准的包，严格 **单包（或强耦合家族）单原子 commit**。
2. **7 天发布冷却期（Supply-Chain Cooldown）**：
   - 所有非安全更新及所有新增/变更的**直接与传递依赖**，发布时间必须满 **7 天**（以任务启动时间往前推 7×24h 作为 UTC 截止线）；**紧急高危 CVE 如需跳过 7 天窗口，必须先经人工批准并在 QA 报告中单列注明**。
   - 执行安装时优先使用工具级截断参数：npm 侧 `--min-release-age=7` 按本机 npm 版本支持情况使用（不支持时改用 `--before=<ISO_UTC>` + 实时源核验），Python/uv 侧使用 `--exclude-newer <ISO_UTC>`；且 Worker 与 QA 必须**分别向实时源（`registry.npmjs.org` / PyPI JSON API / `go.dev/dl/?mode=json`）二次核验全部变更条目**，确保 **0 违规**。
3. **传递依赖硬约束红线（Python）**：
   - 升级前先在独立 `.venv` 实测依赖解析与 `pip check`（并做 py3.11/py3.12 及 CPU/GPU manifest 干跑）。
   - 若仓库既有核心依赖明确上限锁死目标包：**严禁**用 `--no-deps` 强装，**严禁**降级任何已修复安全漏洞的包（如 `litellm`、`filelock`、`pillow`、`langgraph` 等）；直接跳过该包并注明上游阻塞方。
4. **原生扩展 / 核心框架 / 桌面桥接红线**：
   - 涉及 CUDA/ABI 锁定（如 `onnxruntime-gpu<1.27`、`nvidia-*-cu12`）、打包脚本强耦合（如 `fastembed==0.9.1`）或预发布桌面桥接依赖（如 `mygo` beta）一律默认仅报告不自动升级。
5. **2 轮修复回滚红线**：
   - 单个依赖若在 **2 轮定位修复内**仍未跑通测试/构建，**立即回滚该包改动**并记录阻塞原因，不得拖累其余包推进。
6. **零测试/检查弱化红线**：
   - 严禁通过删除/改松断言、新增 `skip`/`xfail`、放宽 `knip` / `verify:workspace-ui-boundary` / `.importlinter` / `go vet` 规则来凑过测试。
7. **禁止自动合并与静默推送**：
   - QA 验收通过后**必须暂停在合并前**，保留独立分支与 worktree，待人工检查 Diff 明确批准后再顺序合并、清理 worktree 并决定是否 `git push`（全程禁止 `force push`）。

---

## 三、标准五阶段执行流程

### Phase 0：预检与 Worktree 隔离准备（Coordinator）
1. 检查主仓库 `git status --short --branch` 与当前 `HEAD`（记录基线 SHA `<BASE>`）。
2. 在独立目录创建干净的 git worktree 与分支（不带入主工作区未提交文件）：
   ```powershell
   git worktree add "<WORKTREE_ROOT>\wt-fe" -b deps/fe-upgrade HEAD
   git worktree add "<WORKTREE_ROOT>\wt-be" -b deps/be-upgrade HEAD
   ```
3. 明确同步本轮 UTC 7 天截止时间（`cutoff = now_utc - 7 days`）、目录边界与允许升级清单。

### Phase 1：并行审计与基线采集
- **QA / Reviewer（只读）** 在主仓库 `<BASE>` 记录基线指纹：
  - 主仓库 `HEAD`、`git status --short`、主 `.venv` 文件数与总字节数、本地运行时 `D:\vsummary\runtime\python.exe` 关键包版本；
  - 前端：`npm test` 用例数与耗时、`npm run build` 耗时与核心 chunk / 总 `dist` 体积、`verify:workspace-ui-boundary`、`audit:references`、`npm audit`；
  - 后端/Go：`lint-imports` 契约数、全量 MySQL 单测基线数、`go vet` & `go test` 包数。
- **Frontend / Backend Worker** 在各自 worktree 输出审计清单（Patch/Minor/Security 列表 + Major 破坏性评估 + OSV/CVE 汇总）。

### Phase 2：隔离执行与每提交门禁
- 每完成一个独立 commit，必须完整跑通对应门禁命令（见第四节），确认：
  - `git status --porcelain` 干净（不提交 `.venv`、`.vitest/`、临时目录）；
  - `git diff --name-only <BASE>..HEAD` 严格落在授权目录内；
  - 后端 **5 处主 manifest** 保持同步一致：`pyproject.toml`、`requirements.txt`、`scripts/package/environment.{cpu,gpu,lite}.yml`。
  - **其余 `requirements.*.txt` 关系说明**：
    - `requirements.cpu.txt`、`requirements.gpu.txt` 与 `requirements.dev.txt` 均通过 `-r requirements.txt` 继承核心依赖，仅额外叠加环境/开发专属包（如 CPU/GPU 版 `fastembed`/`onnxruntime`、`vulture`）；常规核心依赖升级修改上述 5 处主 manifest 即可自动继承，仅在变动叠加包时同步维护对应文件。
    - `requirements.nodeps.txt` 仅固定以 `--no-deps` 安装的抖音下载库 `f2`（提交级锁定，其实际运行时依赖已拆列在 `requirements.txt`），属于隔离设计约束，不随常规依赖批量升级。

### Phase 3：独立 QA 复核与基线对比（只读）
QA 对每个候选分支独立执行：
1. **Diff 与原子性审查**：确认 commit 拆分粒度、文件边界、0 断言弱化、0 未授权代码改动。
2. **实时冷却期校验**：脚本拉取 npm / PyPI / go.dev 发布时间戳，校验全部变更条目 `published_at <= cutoff`（0 违规；若有人工特批的紧急 CVE 需单列说明）。
3. **独立复跑全量门禁**：在候选 worktree 独立复跑所有测试、构建与契约检查，输出 **Before vs After 对比表**（耗时、产物体积、安全漏洞变化、用例总数）。
4. **隔离复核**：确认主仓库 `HEAD`、未跟踪目录（如 `demos/`）、主 `.venv` 与 `D:\vsummary\runtime` 零改动。

### Phase 4：人工门禁、收尾清理与本地同步
人工确认 Diff 与 QA 报告后按序收尾：
1. **合并前检查**：先查主仓库 `git status --short`，**除预先声明保留的未跟踪目录（如 `demos/`）外**，若存在未提交改动立即暂停交由人工处理（严禁覆盖、stash 或丢弃）。
2. **顺序合并**：依次 `git merge deps/fe-*` 与 `git merge --no-edit deps/be-*` 回目标分支，确认无冲突且 `git log --oneline --graph` 清晰。
3. **释放资源**：移除临时 worktree（见第五节 Windows 只读文件处理）并用安全 `git branch -d` 删除已合并分支。
4. **本地环境同步与真机冒烟**：
   - 前端：`src/frontend` 执行 `npm ci && npm test && npm run build`；
   - Desktop Go：执行 `.\desktop\scripts\bootstrap-go.ps1` 与 `.\desktop\scripts\go.ps1 vet/test`；
   - 本地运行时 `D:\vsummary\runtime\python.exe`：先确认无 `VSummary` / `python` / `mysqld` 进程占用 → `pip freeze` 备份 → 用 `--upgrade-strategy only-if-needed` **按 QA 验证过的精确版本号**定向安装 → `pip check` + `LanceDB/pyarrow/pandas` 实机导入冒烟；
   - 真机启动 `VSummary.exe` 冒烟（明/暗主题切换、统计图表、流式请求、日志 0 Error / `crash.log` 0 B）通过后再执行 `git push`。

---

## 四、本仓库标准验证门禁命令

> 以下标注的用例数/契约数/包数为**参考基线**，每轮实际验收门槛均以 **Phase 1 实测采集基线**为准。

### 1. 前端（`<repo-or-wt>\src\frontend`）
```powershell
# 避免受限沙箱 TEMP 目录触发 esbuild 删除权限锁，统一指向可写项目临时目录
$env:TEMP = "<repo-or-wt>\temp"; $env:TMP = $env:TEMP
New-Item -ItemType Directory -Force -Path $env:TEMP | Out-Null

npm ci
npm test                              # vitest run (参考基线 607+) && node --test (参考基线 82+)
npm run build                         # build:workspace-ui && vite build
npm run verify:workspace-ui-boundary  # workspace-ui 边界 AST 审计
npm run audit:references              # knip 未使用/断裂引用审计
npm audit                             # 核对安全漏洞变化
```

### 2. 后端 Python（`<wt-be>`，使用独立 `<wt-be>\.venv`）
```powershell
# 架构依赖契约（参考基线 11/11 KEPT，以 Phase 1 采集为准）
$env:PYTHONPATH = "src;."
.\.venv\Scripts\lint-imports.exe

# 清单一致性 + 依赖完整性
.\.venv\Scripts\python.exe -m pytest tests/backend/unit/test_dependency_manifests.py -q
.\.venv\Scripts\python.exe -m pip check   # 除既有 --no-deps 的 f2 0.0.1.7 提示外须 0 冲突

# 全量后端单测（独立临时 MySQL）
.\.venv\Scripts\python.exe tools/run_backend_tests.py `
  --mysql-home D:\vsummary\runtime\mysql `
  tests/backend tests/test_*.py -q
```

### 3. Desktop Go（`<repo-or-wt>\desktop`）
```powershell
.\scripts\bootstrap-go.ps1            # 校验 SHA256 并引导项目本地 .tools\go
.\scripts\go.ps1 version
.\scripts\go.ps1 mod download
.\scripts\go.ps1 vet ./...
.\scripts\go.ps1 test -count=1 ./...  # 参考基线 8/8 测试包，以 Phase 1 采集为准
```

---

## 五、已沉淀的 Windows / 本仓库专项注意点

- **避免高磁盘 I/O 与前端测试并发**：不要在删除大体积 worktree（含 `node_modules`/`.venv`）等高磁盘/CPU I/O 操作期间并行运行 `npm test`，以免引发多 worker jsdom 异步调度抖动导致偶发时序假阴性。
- **MySQL + GPU/CPU 基线差异**：在装有 NVIDIA GPU 的宿主机上使用 `requirements.cpu.txt` 跑隔离测试时，`tests/backend/unit/config/test_default_ai_summary_template.py` 会因默认 `rag_embedding_device="gpu"` 与 CPU `onnxruntime` 不匹配而稳定失败 1 例；QA 需在未修改基线上复现确认完全一致，严禁修改断言绕过。
- **`f2 0.0.1.7` 预期 `pip check` 提示**：`f2` 按 `requirements.nodeps.txt` 设计以 `--no-deps` 安装，`pip check` 仅提示 `f2` 缺少 `aiofiles`/`curl-cffi`/`m3u8` 属正常预期，其余包必须 0 冲突。
- **Windows `AF_UNIX` 路径长度限制（Go 测试）**：在较深 worktree 路径跑 `go test` 时，将 `GOTMPDIR`/`TMP`/`TEMP` 设为短路径（≤34 字符），防止 socket `sun_path` 超过 108 字节。
- **Windows 清理含 Go 缓存的 worktree**：Go 模块缓存（`.tools\gopath\pkg\mod`）含只读文件，若 `git worktree remove --force` 报 `Permission denied`，先递归去掉 `ReadOnly` 属性再删除目录并执行 `git worktree prune`。
- **预发行版本号前缀**：[updater/update.py](../updater/update.py) 与 [application_update.py](../src/backend/local/application_update.py) 的版本/更新日志正则均强制要求 **`v` 前缀**（如 `v0.6.6-rc.1`）；发版前务必用解析器校验 `VERSION` 与 `CHANGELOG.md`。
- **本地同步精确锁定**：向 `D:\vsummary\runtime\python.exe` 同步时**不要按范围安装**（防止 `pip` 拉入未满 7 天的新版），必须按 QA 实测通过的精确版本号配合 `--upgrade-strategy only-if-needed` 安装。

---

## 六、可复用 `/swarm` 指令模板

### 模板 A：季度全栈 Patch / Minor / Security 升级
```text
/swarm 基于当前 HEAD 按模块并行升级仓库依赖，严格执行以下约束：
1. 角色与隔离：
   - frontend-worker：独立 worktree，仅限 src/frontend/；
   - backend-worker：独立 worktree + 独立 worktree\.venv，仅限后端 5 处主 manifest 与 desktop/go.mod；
   - qa-reviewer：主仓库只读，记录基线、实时校验 7 天冷却期、核查零断言弱化并输出前后对比表。
2. 升级范围：仅自动升级 Security / Patch / Minor；所有 Major（含 0.x 破坏性版本）仅输出清单、调用点与破坏性评估，严禁自动修改。
3. 安全红线：跳过发布不足 7 天的非安全版本（紧急高危 CVE 如需跳过须先经人工批准并在 QA 报告单列）；原生/CUDA/桌面桥接依赖仅报告不强升；单包 2 轮修复不过立即回滚；严禁删改断言或放宽检查。
4. 人工门禁：QA 验收通过后暂停在合并前，保留独立分支与 worktree，严禁触碰主仓库 .venv、本地 runtime 与执行 git push。
```

### 模板 B：定向 Major 依赖升级（逐包原子提交）
```text
/swarm 基于最新 HEAD 启动定向 Major 依赖升级（目标包：<列出包名与目标主版本>）：
1. 按模块创建独立 worktree 与分支（后端必须使用 worktree 内独立 .venv），单包单原子 commit。
2. 强制规则：实时核验 npm/PyPI 7 天冷却期（0 违规）；若遇既有核心依赖传递上限锁死则跳过并报告阻塞方（严禁 --no-deps 强装或降级安全包）；单包 2 轮修复不过立即回滚；零断言弱化。
3. qa-reviewer 独立记录基线并输出构建耗时、产物体积、安全漏洞与测试总数前后对比表，确认主仓库与本地运行时零改动后暂停在合并前等我确认。
```

### 模板 C：人工验收通过后的标准收尾
```text
Diff 与 QA 复核通过，请按以下顺序收尾：
1. 先查主仓库 git status，除预先声明保留的未跟踪目录（如 demos/）外，若有未提交改动立即暂停提醒（严禁覆盖/stash/丢弃）。
2. 顺序将候选分支合并回当前主分支（禁止 force push，暂不执行 git push）。
3. 清理临时 worktree 释放磁盘空间，并用 git branch -d 删除已合并临时分支。
4. 清理完成后再同步主仓库前端依赖并跑通 npm test / npm run build；保持主仓库 .venv 与本地 runtime 不动（另行提供精确锁定版本的同步命令）。
```
