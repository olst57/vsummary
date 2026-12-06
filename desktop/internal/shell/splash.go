package shell

import (
	"fmt"
	"html"
	gort "runtime"
	"strings"

	"vsummary/desktop/internal/config"
)

// portText renders a port for the diagnostic page; 0 means "unknown".
func portText(port int) string {
	if port <= 0 {
		return "-"
	}
	return fmt.Sprintf("%d", port)
}

// DiagnosticsText is the plain-text diagnostic package the error page's
// "copy" button puts on the clipboard.
func DiagnosticsText(mode config.Mode, preferredPort, actualPort int, fallbackReason, origin, dataRoot, version string, cause error, logs []string) string {
	if version == "" {
		version = config.AppVersion
	}
	var b strings.Builder
	b.WriteString("vsummary 桌面壳启动失败诊断\n")
	fmt.Fprintf(&b, "版本: %s\n", version)
	fmt.Fprintf(&b, "操作系统: %s/%s\n", gort.GOOS, gort.GOARCH)
	fmt.Fprintf(&b, "运行模式: %s\n", string(mode))
	fmt.Fprintf(&b, "首选端口: %s\n", portText(preferredPort))
	fmt.Fprintf(&b, "实际端口: %s\n", portText(actualPort))
	if fallbackReason != "" {
		fmt.Fprintf(&b, "端口回退原因: %s\n", fallbackReason)
	}
	fmt.Fprintf(&b, "origin: %s\n", origin)
	fmt.Fprintf(&b, "数据目录: %s\n", dataRoot)
	if cause != nil {
		fmt.Fprintf(&b, "错误原因: %s\n", cause.Error())
	} else {
		b.WriteString("错误原因: (无)\n")
	}
	fmt.Fprintf(&b, "最近 %d 行日志:\n", len(logs))
	for _, line := range logs {
		b.WriteString(line)
		b.WriteByte('\n')
	}
	return b.String()
}

// ErrorPageHTML renders the startup failure page: version, mode, preferred
// versus actual port (highlighted after a fallback), origin, data root, the
// cause and the recent log tail, with retry / open-logs / copy-diagnostics
// buttons. Every dynamic value is HTML escaped.
func ErrorPageHTML(mode config.Mode, preferredPort, actualPort int, fallbackReason, origin, dataRoot, version string, cause error, logs []string) string {
	if version == "" {
		version = config.AppVersion
	}
	var b strings.Builder
	b.WriteString(`<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><title>启动失败</title>
<style>
  html,body{height:100%;margin:0;background:#0f172a;color:#e2e8f0;
    font-family:"Segoe UI","Microsoft YaHei UI",system-ui,sans-serif}
  main{max-width:960px;margin:0 auto;padding:40px 28px 56px}
  h1{font-size:20px;margin:0 0 4px}
  h2{font-size:14px;margin:24px 0 8px;color:#cbd5e1}
  dl{display:grid;grid-template-columns:auto 1fr;gap:6px 16px;margin:16px 0}
  dt{color:#94a3b8}dd{margin:0;font-family:Consolas,"Cascadia Mono",monospace;word-break:break-all}
  .fallback{border:1px solid #b45309;background:#2a1c0c;color:#fcd34d;border-radius:8px;
    padding:10px 12px;margin:14px 0;line-height:1.55}
  .fallback strong{color:#fde68a}
  .cause{color:#fca5a5;background:#1f1720;border:1px solid #4c1d24;border-radius:8px;padding:10px;
    margin:14px 0;white-space:pre-wrap;word-break:break-word}
  pre{background:#0b1220;border:1px solid #1e293b;border-radius:8px;padding:12px;
    max-height:340px;overflow:auto;white-space:pre-wrap;word-break:break-all;
    font-size:12px;line-height:1.5;margin:0}
  .actions{display:flex;flex-wrap:wrap;gap:10px;align-items:center;margin-top:20px}
  button{border:1px solid #334155;background:#1e293b;color:#e2e8f0;border-radius:8px;
    padding:9px 18px;font:inherit;cursor:pointer}
  button:hover{background:#27364f}
  button:disabled{opacity:.6;cursor:default}
  #status{color:#86efac;font-size:13px}
  #status.error{color:#fca5a5}
</style></head><body><main>
<h1>启动失败</h1>
<p style="color:#94a3b8;margin:0">本地服务没能就绪。可以重试启动，或把下面的诊断信息反馈给开发者。</p>
<dl>
`)
	fmt.Fprintf(&b, "<dt>版本</dt><dd>%s</dd>\n", html.EscapeString(version))
	fmt.Fprintf(&b, "<dt>运行模式</dt><dd>%s</dd>\n", html.EscapeString(string(mode)))
	fmt.Fprintf(&b, "<dt>首选端口</dt><dd>%s</dd>\n", html.EscapeString(portText(preferredPort)))
	fmt.Fprintf(&b, "<dt>实际端口</dt><dd>%s</dd>\n", html.EscapeString(portText(actualPort)))
	fmt.Fprintf(&b, "<dt>origin</dt><dd>%s</dd>\n", html.EscapeString(origin))
	fmt.Fprintf(&b, "<dt>数据目录</dt><dd>%s</dd>\n", html.EscapeString(dataRoot))
	b.WriteString("</dl>\n")

	if strings.TrimSpace(fallbackReason) != "" {
		fmt.Fprintf(&b,
			"<div class=\"fallback\" id=\"port-fallback\"><strong>端口已回退：</strong>首选端口 %s 不可用，本次使用 %s。<br>%s<br><strong>Chrome 扩展 / MCP 地址可能已变化，请更新为 http://127.0.0.1:%s</strong></div>\n",
			html.EscapeString(portText(preferredPort)),
			html.EscapeString(portText(actualPort)),
			html.EscapeString(fallbackReason),
			html.EscapeString(portText(actualPort)),
		)
	}

	if cause != nil {
		fmt.Fprintf(&b, "<h2>错误原因</h2>\n<p class=\"cause\" id=\"cause\">%s</p>\n", html.EscapeString(cause.Error()))
	} else {
		b.WriteString("<h2>错误原因</h2>\n<p class=\"cause\" id=\"cause\">（未提供）</p>\n")
	}

	fmt.Fprintf(&b, "<h2>最近 %d 行日志</h2>\n<pre id=\"logs\">", len(logs))
	for _, line := range logs {
		b.WriteString(html.EscapeString(line))
		b.WriteByte('\n')
	}
	b.WriteString("</pre>\n")

	b.WriteString("<pre id=\"diag-text\" hidden>")
	b.WriteString(html.EscapeString(DiagnosticsText(mode, preferredPort, actualPort, fallbackReason, origin, dataRoot, version, cause, logs)))
	b.WriteString("</pre>\n")

	b.WriteString(`<div class="actions">
  <button id="retry" onclick="retryStartup()">重试启动</button>
  <button id="open-logs" onclick="openLogs()">打开日志目录</button>
  <button id="copy" onclick="copyDiagnostics()">复制诊断信息</button>
  <span id="status"></span>
</div>
<script>
function setStatus(text, isError) {
  var el = document.getElementById('status');
  el.textContent = text;
  el.className = isError ? 'error' : '';
}
function bridgeCall(method) {
  if (!window.mygo || typeof window.mygo.call !== 'function') {
    throw new Error('window.mygo 不可用');
  }
  return window.mygo.call(method);
}
async function retryStartup() {
  var button = document.getElementById('retry');
  setStatus('', false);
  button.disabled = true;
  try {
    await bridgeCall('DesktopBridge.RetryStartup');
    setStatus('已请求重试，正在重新启动…', false);
  } catch (err) {
    setStatus('重试失败：' + String(err && err.message ? err.message : err), true);
    button.disabled = false;
  }
}
async function openLogs() {
  var button = document.getElementById('open-logs');
  setStatus('', false);
  button.disabled = true;
  try {
    await bridgeCall('DesktopBridge.OpenLogsDir');
    setStatus('已打开日志目录', false);
  } catch (err) {
    setStatus('打开日志目录失败：' + String(err && err.message ? err.message : err), true);
  } finally {
    button.disabled = false;
  }
}
function diagnostics() {
  var el = document.getElementById('diag-text');
  return el ? el.textContent : '';
}
function legacyCopy(text) {
  var area = document.createElement('textarea');
  area.value = text;
  area.setAttribute('readonly', '');
  area.style.position = 'fixed';
  area.style.top = '-1000px';
  area.style.left = '-1000px';
  area.style.opacity = '0';
  document.body.appendChild(area);
  area.select();
  area.setSelectionRange(0, area.value.length);
  var ok = false;
  try {
    ok = document.execCommand('copy');
  } catch (err) {
    ok = false;
  }
  document.body.removeChild(area);
  return ok;
}
async function copyDiagnostics() {
  var text = diagnostics();
  try {
    if (!navigator.clipboard || typeof navigator.clipboard.writeText !== 'function') {
      throw new Error('clipboard API 不可用');
    }
    await navigator.clipboard.writeText(text);
  } catch (err) {
    if (!legacyCopy(text)) {
      setStatus('复制失败，请手动选中日志复制', true);
      return;
    }
  }
  setStatus('已复制', false);
}
</script>
</main></body></html>`)
	return b.String()
}
