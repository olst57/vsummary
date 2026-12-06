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
<meta name="viewport" content="width=device-width, initial-scale=1">
<style>
  :root {
    color-scheme: light;
    --canvas: 241 245 249;
    --surface: 255 255 255;
    --muted: 250 250 249;
    --strong: 28 25 23;
    --body: 68 64 60;
    --subtle: 87 83 78;
    --faint: 113 106 101;
    --line: 231 229 228;
    --line-strong: 214 211 209;
    --accent: 79 70 229;
    --on-accent: 255 255 255;
    --danger: 208 35 48;
    --danger-bg: 254 236 238;
    --danger-border: 242 148 158;
    --warning: 180 83 9;
    --warning-bg: 254 246 220;
    --warning-border: 240 195 78;
    --success: 4 120 87;
  }

  @media (prefers-color-scheme: dark) {
    :root {
      color-scheme: dark;
      --canvas: 25 29 28;
      --surface: 32 37 35;
      --muted: 28 32 31;
      --strong: 232 230 222;
      --body: 222 220 211;
      --subtle: 183 185 177;
      --faint: 149 154 146;
      --line: 51 58 55;
      --line-strong: 67 75 71;
      --accent: 226 196 111;
      --on-accent: 30 28 20;
      --danger: 227 154 147;
      --danger-bg: 59 53 51;
      --danger-border: 100 78 74;
      --warning: 224 174 121;
      --warning-bg: 59 56 47;
      --warning-border: 99 85 65;
      --success: 159 198 162;
    }
  }

  * { box-sizing: border-box; }

  html, body {
    min-height: 100%;
    margin: 0;
    background: rgb(var(--canvas));
    color: rgb(var(--body));
    font-family: "IBM Plex Sans", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei UI", "Segoe UI", system-ui, sans-serif;
    -webkit-font-smoothing: antialiased;
  }

  main { max-width: 960px; margin: 0 auto; padding: 40px 28px 56px; }

  .page-header { margin: 0 0 8px; }
  h1 { margin: 0 0 6px; font-size: 22px; line-height: 1.3; color: rgb(var(--strong)); }
  .lede { margin: 0; font-size: 14px; line-height: 1.7; color: rgb(var(--subtle)); }

  .card {
    margin: 16px 0;
    padding: 18px 20px;
    border: 1px solid rgb(var(--line));
    border-radius: 16px;
    background: rgb(var(--surface));
    box-shadow: 0 1px 2px rgba(15, 23, 42, 0.05);
  }

  h2 { margin: 0 0 12px; font-size: 14px; font-weight: 600; color: rgb(var(--strong)); }

  dl { display: grid; grid-template-columns: auto 1fr; gap: 8px 20px; margin: 0; }
  dt { color: rgb(var(--subtle)); }
  dd {
    margin: 0;
    color: rgb(var(--body));
    font-family: "Cascadia Mono", "Consolas", monospace;
    word-break: break-all;
  }

  .fallback {
    margin: 16px 0;
    padding: 12px 14px;
    border: 1px solid rgb(var(--warning-border));
    border-radius: 12px;
    background: rgb(var(--warning-bg));
    color: rgb(var(--warning));
    line-height: 1.65;
  }
  .fallback strong { color: inherit; }

  .cause {
    margin: 0;
    padding: 12px 14px;
    border: 1px solid rgb(var(--danger-border));
    border-radius: 12px;
    background: rgb(var(--danger-bg));
    color: rgb(var(--danger));
    line-height: 1.65;
    white-space: pre-wrap;
    word-break: break-word;
  }

  pre {
    margin: 0;
    padding: 12px 14px;
    max-height: 340px;
    overflow: auto;
    border: 1px solid rgb(var(--line));
    border-radius: 12px;
    background: rgb(var(--muted));
    color: rgb(var(--body));
    font-family: "Cascadia Mono", "Consolas", monospace;
    font-size: 12px;
    line-height: 1.55;
    white-space: pre-wrap;
    word-break: break-all;
  }

  .actions {
    display: flex;
    flex-wrap: wrap;
    gap: 10px;
    align-items: center;
    margin-top: 20px;
  }

  button {
    padding: 9px 18px;
    border: 1px solid rgb(var(--line-strong));
    border-radius: 10px;
    background: rgb(var(--surface));
    color: rgb(var(--body));
    font: inherit;
    font-weight: 500;
    cursor: pointer;
    transition: background-color 150ms ease, border-color 150ms ease, color 150ms ease;
  }
  button:hover { background: rgb(var(--muted)); color: rgb(var(--strong)); }
  button:disabled { opacity: 0.6; cursor: default; }

  button:focus-visible,
  a:focus-visible {
    outline: 2px solid rgb(var(--accent));
    outline-offset: 2px;
  }

  #retry {
    border-color: transparent;
    background: rgb(var(--accent));
    color: rgb(var(--on-accent));
    font-weight: 600;
  }
  #retry:hover { background: rgb(var(--accent)); opacity: 0.9; color: rgb(var(--on-accent)); }

  #status { font-size: 13px; color: rgb(var(--success)); }
  #status.error { color: rgb(var(--danger)); }

  @media (prefers-reduced-motion: reduce) {
    button, .card, .fallback, .cause, pre {
      transition: none !important;
    }
  }
</style></head><body><main>
<header class="page-header">
<h1>启动失败</h1>
<p class="lede">本地服务没能就绪。可以重试启动，或把下面的诊断信息反馈给开发者。</p>
</header>
<section class="card" aria-labelledby="env-heading">
<h2 id="env-heading">运行环境</h2>
<dl>
`)
	fmt.Fprintf(&b, "<dt>版本</dt><dd>%s</dd>\n", html.EscapeString(version))
	fmt.Fprintf(&b, "<dt>运行模式</dt><dd>%s</dd>\n", html.EscapeString(string(mode)))
	fmt.Fprintf(&b, "<dt>首选端口</dt><dd>%s</dd>\n", html.EscapeString(portText(preferredPort)))
	fmt.Fprintf(&b, "<dt>实际端口</dt><dd>%s</dd>\n", html.EscapeString(portText(actualPort)))
	fmt.Fprintf(&b, "<dt>origin</dt><dd>%s</dd>\n", html.EscapeString(origin))
	fmt.Fprintf(&b, "<dt>数据目录</dt><dd>%s</dd>\n", html.EscapeString(dataRoot))
	b.WriteString("</dl>\n</section>\n")

	if strings.TrimSpace(fallbackReason) != "" {
		fmt.Fprintf(&b,
			"<div class=\"fallback\" id=\"port-fallback\" role=\"alert\"><strong>端口已回退：</strong>首选端口 %s 不可用，本次使用 %s。<br>%s<br><strong>Chrome 扩展 / MCP 地址可能已变化，请更新为 http://127.0.0.1:%s</strong></div>\n",
			html.EscapeString(portText(preferredPort)),
			html.EscapeString(portText(actualPort)),
			html.EscapeString(fallbackReason),
			html.EscapeString(portText(actualPort)),
		)
	}

	b.WriteString("<section class=\"card\" aria-labelledby=\"cause-heading\">\n<h2 id=\"cause-heading\">错误原因</h2>\n")
	if cause != nil {
		fmt.Fprintf(&b, "<p class=\"cause\" id=\"cause\">%s</p>\n", html.EscapeString(cause.Error()))
	} else {
		b.WriteString("<p class=\"cause\" id=\"cause\">（未提供）</p>\n")
	}
	b.WriteString("</section>\n")

	fmt.Fprintf(&b, "<section class=\"card\" aria-labelledby=\"logs-heading\">\n<h2 id=\"logs-heading\">最近 %d 行日志</h2>\n<pre id=\"logs\">", len(logs))
	for _, line := range logs {
		b.WriteString(html.EscapeString(line))
		b.WriteByte('\n')
	}
	b.WriteString("</pre>\n</section>\n")

	b.WriteString("<pre id=\"diag-text\" hidden>")
	b.WriteString(html.EscapeString(DiagnosticsText(mode, preferredPort, actualPort, fallbackReason, origin, dataRoot, version, cause, logs)))
	b.WriteString("</pre>\n")

	b.WriteString(`<div class="actions">
  <button id="retry" onclick="retryStartup()">重试启动</button>
  <button id="open-logs" onclick="openLogs()">打开日志目录</button>
  <button id="copy" onclick="copyDiagnostics()">复制诊断信息</button>
  <span id="status" role="status" aria-live="polite"></span>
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
