package config

import (
	"fmt"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
)

func freePort(t *testing.T) int {
	t.Helper()
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("listen for free port: %v", err)
	}
	port := ln.Addr().(*net.TCPAddr).Port
	if err := ln.Close(); err != nil {
		t.Fatalf("close probe listener: %v", err)
	}
	return port
}

func TestListenMockPrefersRequestedPort(t *testing.T) {
	port := freePort(t)
	ln, chosen, err := ListenMock(port)
	if err != nil {
		t.Fatalf("ListenMock(%d): %v", port, err)
	}
	defer ln.Close()
	if chosen != port {
		t.Fatalf("chosen port = %d, want %d", chosen, port)
	}
	if got := ln.Addr().String(); !strings.HasSuffix(got, fmt.Sprintf(":%d", port)) {
		t.Fatalf("listener address = %q, want :%d", got, port)
	}
}

func TestListenMockFallsBackWhenPortBusy(t *testing.T) {
	busy, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("occupy port: %v", err)
	}
	defer busy.Close()
	port := busy.Addr().(*net.TCPAddr).Port

	ln, chosen, err := ListenMock(port)
	if err != nil {
		t.Fatalf("ListenMock(%d) with port busy: %v", port, err)
	}
	defer ln.Close()
	if chosen == port {
		t.Fatalf("chosen port = %d: fell back to the busy port", chosen)
	}
	if chosen <= 0 {
		t.Fatalf("chosen port = %d, want an ephemeral port", chosen)
	}
}

func TestListenMockStyle4173(t *testing.T) {
	probe, err := net.Listen("tcp", "127.0.0.1:4173")
	if err != nil {
		t.Skipf("4173 is not available in this environment (%v); fallback is covered by TestListenMockFallsBackWhenPortBusy", err)
	}
	probe.Close()

	ln, chosen, err := ListenMock(4173)
	if err != nil {
		t.Fatalf("ListenMock(4173): %v", err)
	}
	defer ln.Close()
	if chosen != 4173 {
		t.Fatalf("chosen port = %d, want 4173", chosen)
	}
	if origin := OriginForPort(chosen); origin != "http://127.0.0.1:4173" {
		t.Fatalf("origin = %q", origin)
	}
}

func TestTrustedOriginUsesActualPort(t *testing.T) {
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("listen: %v", err)
	}
	actual := ln.Addr().(*net.TCPAddr).Port
	if err := ln.Close(); err != nil {
		t.Fatalf("close: %v", err)
	}

	ln, chosen, err := ListenMock(actual)
	if err != nil {
		t.Fatalf("ListenMock(%d): %v", actual, err)
	}
	defer ln.Close()

	origin := OriginForPort(chosen)
	if origin != fmt.Sprintf("http://127.0.0.1:%d", chosen) {
		t.Fatalf("origin = %q, want actual port %d", origin, chosen)
	}
	if strings.HasSuffix(origin, "/") {
		t.Fatalf("origin %q has a trailing slash", origin)
	}
}

func TestParseOrigin(t *testing.T) {
	origin, port, err := ParseOrigin("http://127.0.0.1:5173/app?x=1")
	if err != nil {
		t.Fatalf("ParseOrigin: %v", err)
	}
	if origin != "http://127.0.0.1:5173" {
		t.Fatalf("origin = %q", origin)
	}
	if port != 5173 {
		t.Fatalf("port = %d", port)
	}

	origin, port, err = ParseOrigin("https://localhost")
	if err != nil {
		t.Fatalf("ParseOrigin https: %v", err)
	}
	if origin != "https://localhost" || port != 443 {
		t.Fatalf("origin = %q port = %d", origin, port)
	}
}

func TestParseAttachURLKeepsPathAndQuery(t *testing.T) {
	cases := []struct {
		raw     string
		origin  string
		startup string
		port    int
	}{
		{"http://127.0.0.1:4173/sub?x=1", "http://127.0.0.1:4173", "http://127.0.0.1:4173/sub?x=1", 4173},
		{"http://127.0.0.1:4173/", "http://127.0.0.1:4173", "http://127.0.0.1:4173/", 4173},
		{"http://example.com", "http://example.com", "http://example.com/", 80},
		{"https://example.com", "https://example.com", "https://example.com/", 443},
		{"http://example.com:80/path", "http://example.com", "http://example.com/path", 80},
		{"https://example.com:443/", "https://example.com", "https://example.com/", 443},
		{"https://example.com:8443/a?b=1#frag", "https://example.com:8443", "https://example.com:8443/a?b=1#frag", 8443},
	}
	for _, tc := range cases {
		origin, startup, port, err := ParseAttachURL(tc.raw)
		if err != nil {
			t.Fatalf("ParseAttachURL(%q): %v", tc.raw, err)
		}
		if origin != tc.origin || startup != tc.startup || port != tc.port {
			t.Errorf("ParseAttachURL(%q) = (%q, %q, %d), want (%q, %q, %d)",
				tc.raw, origin, startup, port, tc.origin, tc.startup, tc.port)
		}
	}
}

func TestParseAttachURLRejectsBadInput(t *testing.T) {
	for _, raw := range []string{"ftp://example.com", "http://", "http://example.com:70000"} {
		if _, _, _, err := ParseAttachURL(raw); err == nil {
			t.Errorf("ParseAttachURL(%q) succeeded, want an error", raw)
		}
	}
}

func TestRepoRootFromDesktopDist(t *testing.T) {
	repo := t.TempDir()
	if err := os.MkdirAll(filepath.Join(repo, "desktop"), 0o755); err != nil {
		t.Fatalf("mkdir desktop: %v", err)
	}
	if err := os.WriteFile(filepath.Join(repo, "desktop", "go.mod"), []byte("module vsummary/desktop\n"), 0o644); err != nil {
		t.Fatalf("write go.mod: %v", err)
	}
	exe := filepath.Join(repo, "desktop", "dist", "vsummary-POC.exe")
	if got := RepoRoot(exe); got != repo {
		t.Fatalf("RepoRoot(%q) = %q, want %q", exe, got, repo)
	}

	repoDistExe := filepath.Join(repo, "dist", "vsummary-POC.exe")
	if got := RepoRoot(repoDistExe); got != repo {
		t.Fatalf("RepoRoot(%q) = %q, want %q", repoDistExe, got, repo)
	}
}

func TestRepoRootRejectsUnrelatedDist(t *testing.T) {
	want, ok := findRepoUpward(mustGetwd())
	if !ok {
		t.Fatalf("cannot find the real repository root from %q", mustGetwd())
	}

	for name, marker := range map[string]string{
		"no marker":        "",
		"unrelated module": "module other\n",
	} {
		home := t.TempDir()
		if marker != "" {
			if err := os.MkdirAll(filepath.Join(home, "desktop"), 0o755); err != nil {
				t.Fatalf("%s: mkdir desktop: %v", name, err)
			}
			if err := os.WriteFile(filepath.Join(home, "desktop", "go.mod"), []byte(marker), 0o644); err != nil {
				t.Fatalf("%s: write go.mod: %v", name, err)
			}
		}
		exe := filepath.Join(home, "dist", "vsummary-POC.exe")
		got := RepoRoot(exe)
		if got == home {
			t.Fatalf("%s: RepoRoot(%q) escaped to %q", name, exe, got)
		}
		if got != want {
			t.Fatalf("%s: RepoRoot(%q) = %q, want the real repo %q", name, exe, got, want)
		}
	}
}

func TestSelectPortUsesFreePreferredPort(t *testing.T) {
	port := freePort(t)
	sel := SelectPort(port)
	if sel.PreferredPort != port {
		t.Fatalf("PreferredPort = %d, want %d", sel.PreferredPort, port)
	}
	if sel.ActualPort != port {
		t.Fatalf("ActualPort = %d, want the free preferred port %d", sel.ActualPort, port)
	}
	if sel.FallbackReason != "" {
		t.Fatalf("FallbackReason = %q, want empty when the preferred port is free", sel.FallbackReason)
	}
}

func TestSelectPortZeroPicksEphemeralPort(t *testing.T) {
	sel := SelectPort(0)
	if sel.ActualPort <= 0 {
		t.Fatalf("ActualPort = %d, want an ephemeral port", sel.ActualPort)
	}
	if sel.FallbackReason != "" {
		t.Fatalf("FallbackReason = %q, want empty for preferred port 0", sel.FallbackReason)
	}
}

func TestSelectPortFallsBackWhenUnknownProgramOwnsPort(t *testing.T) {
	busy, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("occupy port: %v", err)
	}
	defer busy.Close()
	port := busy.Addr().(*net.TCPAddr).Port

	sel := SelectPort(port)
	if sel.ActualPort == port || sel.ActualPort <= 0 {
		t.Fatalf("ActualPort = %d, want a free fallback port instead of busy %d", sel.ActualPort, port)
	}
	if !strings.Contains(sel.FallbackReason, strconv.Itoa(port)) {
		t.Fatalf("FallbackReason = %q, missing the preferred port %d", sel.FallbackReason, port)
	}
	if !strings.Contains(sel.FallbackReason, strconv.Itoa(sel.ActualPort)) {
		t.Fatalf("FallbackReason = %q, missing the actual port %d", sel.FallbackReason, sel.ActualPort)
	}
	if strings.Contains(sel.FallbackReason, "疑似 VSummary") {
		t.Fatalf("FallbackReason = %q, raw listener must not look like a VSummary instance", sel.FallbackReason)
	}
	if !strings.Contains(sel.FallbackReason, "未知程序") {
		t.Fatalf("FallbackReason = %q, want the unknown-program wording", sel.FallbackReason)
	}
	assertPortUsable(t, sel.ActualPort)
}

func TestSelectPortDetectsSuspectedVSummaryInstance(t *testing.T) {
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("listen: %v", err)
	}
	port := ln.Addr().(*net.TCPAddr).Port
	srv := &http.Server{Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/api/health" {
			http.NotFound(w, r)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"status":"ok"}`))
	})}
	go func() { _ = srv.Serve(ln) }()
	defer srv.Close()

	sel := SelectPort(port)
	if sel.ActualPort == port || sel.ActualPort <= 0 {
		t.Fatalf("ActualPort = %d, want a fallback port", sel.ActualPort)
	}
	if !strings.Contains(sel.FallbackReason, "疑似 VSummary 实例") {
		t.Fatalf("FallbackReason = %q, want the suspected-VSummary wording", sel.FallbackReason)
	}
	if !strings.Contains(sel.FallbackReason, "http://127.0.0.1:"+strconv.Itoa(sel.ActualPort)) {
		t.Fatalf("FallbackReason = %q, missing the new plugin/MCP address", sel.FallbackReason)
	}
	assertPortUsable(t, sel.ActualPort)
}

func assertPortUsable(t *testing.T, port int) {
	t.Helper()
	ln, err := net.Listen("tcp", net.JoinHostPort("127.0.0.1", strconv.Itoa(port)))
	if err != nil {
		t.Fatalf("fallback port %d is not bindable: %v", port, err)
	}
	_ = ln.Close()
}
