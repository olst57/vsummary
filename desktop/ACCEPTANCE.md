# vsummary Desktop POC 手工验收单（Stage 2）

本表 6 项均为 **Go/No-Go 人工判定**。`desktop/scripts/verify-poc.ps1` 只能
自动验证 HTTP、单实例、进程回收和隔离；GUI 交互不得由脚本伪造。每项完成后
在记录栏填写日期、结果（Go / No-Go）和证据路径。

前置：

```powershell
cd D:\AiWork\Orca\vsummary\desktop
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\build-poc.ps1
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\verify-poc.ps1
```

## 1. >200MB 视频 seek 20+ 次

启动命令：

```powershell
.\dist\vsummary-POC.exe --mock --port 4173 --mock-video D:\media\large.mp4 --data-root D:\AiWork\Orca\vsummary\.vsummary
```

操作步骤：

1. 确认视频实际大于 200MB（`Get-Item D:\media\large.mp4`）。
2. 在页面播放器中快速拖动进度条 20 次以上，覆盖前、中、后段。
3. 观察窗口是否卡死、黑屏、音画不同步，以及任务管理器内存是否持续上涨。

通过标准：20+ 次 seek 均可继续播放；无明显卡顿/崩溃；内存回落后不持续增长。

记录栏：

| 日期 | 结果 | 证据路径 |
|---|---|---|
|  |  |  |

## 2. SSE 实时逐条与断开释放

启动命令：

```powershell
.\dist\vsummary-POC.exe --mock --port 4173 --data-root D:\AiWork\Orca\vsummary\.vsummary
```

操作步骤：

1. 观察页面 SSE 计数约每 200ms 增长一条，而不是批量出现。
2. 刷新页面或关闭窗口，再重新连接。
3. 窗口隐藏到托盘后继续观察计数是否仍增长。

通过标准：逐条实时到达；断开后旧连接释放，重连不重复叠加；托盘隐藏期间仍增长。

记录栏：

| 日期 | 结果 | 证据路径 |
|---|---|---|
|  |  |  |

## 3. `.md` / `.zip` 导出保存框落盘

启动命令：

```powershell
.\dist\vsummary-POC.exe --mock --port 4173 --data-root D:\AiWork\Orca\vsummary\.vsummary
```

操作步骤：

1. 点击 `export.md` 链接，在原生保存框选择目标并保存；打开文件检查内容。
2. 点击 `export.zip` 链接，保存后用资源管理器打开 zip，确认含 `README.txt`。
3. 再各点一次并在保存框取消，检查 `.vsummary\downloads` 无残留 `dl-*` 目录。

通过标准：保存框置顶；文件落盘且内容正确；取消后无临时文件残留。

记录栏：

| 日期 | 结果 | 证据路径 |
|---|---|---|
|  |  |  |

## 4. 页面原生桥接 `PickMediaFiles`

启动命令（trusted origin 必须是 `http://127.0.0.1:<port>`）：

```powershell
.\dist\vsummary-POC.exe --mock --port 4173 --data-root D:\AiWork\Orca\vsummary\.vsummary
```

操作步骤：

1. 在页面 DevTools 或页面按钮执行：

   ```js
   await window.mygo.call('DesktopBridge.PickMediaFiles')
   ```

2. 在原生多选文件框中选择 2 个媒体文件并确认。
3. 检查返回值是绝对路径数组；再取消一次，确认返回空而不报错。

通过标准：原生文件框置顶、可多选；返回绝对路径；取消不崩溃。

记录栏：

| 日期 | 结果 | 证据路径 |
|---|---|---|
|  |  |  |

## 5. 托盘常驻、退出与强杀 Job 回收

启动命令：

```powershell
.\dist\vsummary-POC.exe --launch-backend --backend-module fake_backend `
  --python C:\Users\admin\AppData\Local\Programs\Python\Python314\python.exe `
  --port 4173 --data-root D:\AiWork\Orca\vsummary\.vsummary
```

操作步骤：

1. 点窗口 X：窗口隐藏，托盘图标保留；左键恢复，右键菜单“显示主窗口”“退出”可用。
2. 记录 `backend.log` 中 `backend: started pid=`、`fake_backend child_pid=`、
   `fake_backend grandchild_pid=` 三个 PID。
3. 托盘“退出”：确认三个 PID 都消失。
4. 重新启动后直接 `Stop-Process -Force` 杀 POC，4 秒后检查三个 PID 都消失。
5. 再以 `--no-tray` 启动，点 X，确认进程退出而不是永久隐藏。

通过标准：托盘可恢复可退出；正常退出和强杀都回收父子孙；无托盘时关闭即退出；
若 mygo 日志显示 notification area 拒绝图标，关闭窗口应退出而非隐藏。

记录栏：

| 日期 | 结果 | 证据路径 |
|---|---|---|
|  |  |  |

## 6. GUI 质量：无黑框、DPI、IME、exe 体积

启动命令：

```powershell
.\dist\vsummary-POC.exe --mock --port 4173 --data-root D:\AiWork\Orca\vsummary\.vsummary
Get-Item .\dist\vsummary-POC.exe | Select-Object Length
```

操作步骤：

1. 启动时观察是否出现控制台黑框或长时间白屏/黑屏。
2. 在 100% / 150% / 200% 缩放下检查窗口、文字、按钮是否清晰且不重叠。
3. 在搜索/备注输入框用中文 IME 输入、候选、退格、回车。
4. 记录 exe 字节数，并与 Stage 0 的体积目标对照。

通过标准：无控制台黑框；无白闪；DPI 切换不模糊不截断；IME 可正常输入；
exe 体积在可接受范围且有记录。

记录栏：

| 日期 | 结果 | 证据路径 |
|---|---|---|
|  |  |  |
