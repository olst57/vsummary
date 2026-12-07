package shell

import (
	"errors"
	"strings"
	"testing"

	"vsummary/desktop/assets"
	"vsummary/desktop/internal/config"
)

func renderErrorPage(t *testing.T, preferred, actual int, fallbackReason, origin, dataRoot, version string, cause error, logs []string) string {
	t.Helper()
	return ErrorPageHTML(config.ModeLaunchBackend, preferred, actual, fallbackReason, origin, dataRoot, version, cause, logs)
}

func TestErrorPageHTMLEscapesDynamicValues(t *testing.T) {
	cause := errors.New(`boom <script>alert('cause')</script> A&B-RAW`)
	origin := `http://127.0.0.1:4173/?next=<script>alert('origin')</script>`
	dataRoot := `D:\repo\.vsummary\<script>alert('root')</script>`
	logs := []string{
		`line <script>alert('log')</script> A&B-LOG`,
		`quote " and ' stay escaped only where needed`,
	}

	out := renderErrorPage(t, 4173, 4173, "", origin, dataRoot, "0.1.0-poc", cause, logs)

	escaped := []string{
		"&lt;script&gt;alert(&#39;cause&#39;)&lt;/script&gt;",
		"&lt;script&gt;alert(&#39;origin&#39;)&lt;/script&gt;",
		"&lt;script&gt;alert(&#39;root&#39;)&lt;/script&gt;",
		"&lt;script&gt;alert(&#39;log&#39;)&lt;/script&gt;",
		"A&amp;B-RAW",
		"A&amp;B-LOG",
	}
	for _, want := range escaped {
		if !strings.Contains(out, want) {
			t.Errorf("escaped form %q missing from the error page", want)
		}
	}
	raw := []string{
		"<script>alert('cause')</script>",
		"<script>alert('origin')</script>",
		"<script>alert('root')</script>",
		"<script>alert('log')</script>",
		"A&B-RAW",
		"A&B-LOG",
	}
	for _, banned := range raw {
		if strings.Contains(out, banned) {
			t.Errorf("unescaped %q leaked into the error page", banned)
		}
	}
	// The page's own script tag must still be there: escaping must not be
	// achieved by dropping the diagnostics script.
	if !strings.Contains(out, "copyDiagnostics") {
		t.Error("diagnostics script missing")
	}
}

func TestErrorPageHTMLPortFallbackNotice(t *testing.T) {
	out := renderErrorPage(t, 4173, 51234, "首选端口被其他程序占用", "http://127.0.0.1:51234", `D:\repo\.vsummary`, "0.1.0-poc", nil, nil)

	wants := []string{
		"端口已回退",
		"51234",
		"http://127.0.0.1:51234",
		"Chrome 扩展 / MCP 地址可能已变化",
		"首选端口被其他程序占用",
	}
	for _, want := range wants {
		if !strings.Contains(out, want) {
			t.Errorf("fallback notice missing %q", want)
		}
	}

	clean := renderErrorPage(t, 4173, 4173, "", "http://127.0.0.1:4173", `D:\repo\.vsummary`, "0.1.0-poc", nil, nil)
	for _, banned := range []string{"端口已回退", "Chrome 扩展 / MCP 地址可能已变化", "port-fallback"} {
		if strings.Contains(clean, banned) {
			t.Errorf("no-fallback page must not mention %q", banned)
		}
	}
}

func TestErrorPageHTMLDiagnosticsFields(t *testing.T) {
	logs := []string{
		"2026-01-02 03:04:05.006 backend: started pid=1234",
		"2026-01-02 03:04:06.007 fake_backend listening on 127.0.0.1:4192",
	}
	out := renderErrorPage(t, 4173, 51234, "端口被占用", "http://127.0.0.1:51234", `D:\repo\.vsummary`, "9.9.9-test", errors.New("健康检查超时"), logs)

	for _, want := range []string{
		"9.9.9-test",                // version
		"launch-backend",            // mode
		"4173",                      // preferred port
		"51234",                     // actual port
		"http://127.0.0.1:51234",    // origin
		`D:\repo\.vsummary`,         // data root
		"健康检查超时",                    // cause
		"backend: started pid=1234", // log line 1
		"fake_backend listening",    // log line 2
		"最近 2 行日志",                  // log header
		"重试启动",                      // retry button
		"打开日志目录",                    // open logs button
		"复制诊断信息",                    // copy button
		"DesktopBridge.RetryStartup",
		"DesktopBridge.OpenLogsDir",
		"navigator.clipboard.writeText",
		"execCommand('copy')",
		"已复制",
	} {
		if !strings.Contains(out, want) {
			t.Errorf("error page missing %q", want)
		}
	}
}

func TestDiagnosticsTextIncludesContext(t *testing.T) {
	logs := []string{"2026-01-02 03:04:05.006 hello from the ring"}
	text := DiagnosticsText(config.ModeLaunchBackend, 4173, 51234, "端口被占用", "http://127.0.0.1:51234", `D:\repo\.vsummary`, "9.9.9-test", errors.New("健康检查超时"), logs)

	for _, want := range []string{
		"9.9.9-test",
		"launch-backend",
		"4173",
		"51234",
		"端口被占用",
		"http://127.0.0.1:51234",
		`D:\repo\.vsummary`,
		"健康检查超时",
		"hello from the ring",
	} {
		if !strings.Contains(text, want) {
			t.Errorf("diagnostic text missing %q", want)
		}
	}
}

func TestErrorPageHTMLToleratesMissingValues(t *testing.T) {
	// Zero-value options must not panic or render "0" as a port.
	out := renderErrorPage(t, 0, 0, "", "", "", "", nil, nil)
	if !strings.Contains(out, "启动失败") {
		t.Fatal("error page did not render")
	}
	if strings.Contains(out, "<dd>0</dd>") {
		t.Error("unknown ports should render as '-' rather than 0")
	}
	if !strings.Contains(out, config.AppVersion) {
		t.Error("empty version should fall back to config.AppVersion")
	}
}

func TestErrorPageHTMLThemeFocusAndStatusSemantics(t *testing.T) {
	out := renderErrorPage(t, 4173, 51234, "端口被占用", "http://127.0.0.1:51234", `D:\repo\.vsummary`, "9.9.9-test", errors.New("健康检查超时"), []string{"log line"})

	for _, want := range []string{
		"prefers-color-scheme",
		"prefers-reduced-motion",
		":focus-visible",
		`id="status"`,
		`role="status"`,
		`aria-live="polite"`,
	} {
		if !strings.Contains(out, want) {
			t.Errorf("error page missing %q", want)
		}
	}
}

func TestSplashHTMLIsProductBranded(t *testing.T) {
	for _, want := range []string{
		"VSummary",
		`id="stage"`,
		`id="elapsed"`,
		`id="wait-hint"`,
		`role="status"`,
		`role="timer"`,
		`aria-live="polite"`,
		`aria-hidden="true"`,
		"已等待 0 秒",
		"setInterval",
		"pagehide",
		"prefers-color-scheme",
		"prefers-reduced-motion",
	} {
		if !strings.Contains(assets.SplashHTML, want) {
			t.Errorf("splash HTML missing %q", want)
		}
	}
	for _, banned := range []string{"Desktop POC", "fonts.googleapis.com", "http://", "https://"} {
		if strings.Contains(assets.SplashHTML, banned) {
			t.Errorf("splash HTML must not contain %q", banned)
		}
	}
}
