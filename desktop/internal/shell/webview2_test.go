package shell

import (
	"errors"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"vsummary/desktop/internal/config"
)

type webViewRecorder struct {
	guide     WebViewGuide
	dialogs   int
	opened    []string
	quitCalls int
	quitCh    chan struct{}
}

func newWebViewTestApp(available bool, action WebViewAction, openErr error) (*App, *webViewRecorder) {
	rec := &webViewRecorder{quitCh: make(chan struct{}, 4)}
	app := New(Options{})
	app.webViewAvailable = func() bool { return available }
	app.showWebViewDialog = func(guide WebViewGuide) WebViewAction {
		rec.dialogs++
		rec.guide = guide
		return action
	}
	app.openURL = func(url string) error {
		rec.opened = append(rec.opened, url)
		return openErr
	}
	app.quitApp = func() {
		rec.quitCalls++
		rec.quitCh <- struct{}{}
	}
	return app, rec
}

func waitForQuit(t *testing.T, rec *webViewRecorder) {
	t.Helper()
	select {
	case <-rec.quitCh:
	case <-time.After(2 * time.Second):
		t.Fatal("app did not quit")
	}
}

func TestEnsureWebViewAvailableSkipsGuideWhenAvailable(t *testing.T) {
	app, rec := newWebViewTestApp(true, WebViewActionCancel, nil)

	if !app.ensureWebViewAvailable() {
		t.Fatal("ensureWebViewAvailable = false with a runtime")
	}
	if rec.dialogs != 0 {
		t.Errorf("dialogs = %d, want 0", rec.dialogs)
	}
	if len(rec.opened) != 0 {
		t.Errorf("opened = %v, want none", rec.opened)
	}
	if rec.quitCalls != 0 {
		t.Errorf("quit calls = %d, want 0", rec.quitCalls)
	}
	if app.quitting.Load() {
		t.Error("quitting = true with an available runtime")
	}
}

func TestEnsureWebViewAvailableDownloadOpensURLAndQuits(t *testing.T) {
	app, rec := newWebViewTestApp(false, WebViewActionDownload, nil)

	if app.ensureWebViewAvailable() {
		t.Fatal("ensureWebViewAvailable = true without a runtime")
	}
	waitForQuit(t, rec)

	if rec.dialogs != 1 {
		t.Errorf("dialogs = %d, want 1", rec.dialogs)
	}
	if len(rec.opened) != 1 || rec.opened[0] != webView2DownloadURL {
		t.Errorf("opened = %v, want [%s]", rec.opened, webView2DownloadURL)
	}
	if rec.quitCalls != 1 {
		t.Errorf("quit calls = %d, want 1", rec.quitCalls)
	}
	if !app.quitting.Load() {
		t.Error("quitting = false, want true")
	}
	select {
	case <-app.quitCh:
	default:
		t.Error("quit channel is still open")
	}
}

func TestEnsureWebViewAvailableCancelQuitsWithoutURL(t *testing.T) {
	app, rec := newWebViewTestApp(false, WebViewActionCancel, nil)

	if app.ensureWebViewAvailable() {
		t.Fatal("ensureWebViewAvailable = true without a runtime")
	}
	waitForQuit(t, rec)

	if len(rec.opened) != 0 {
		t.Errorf("opened = %v, want none", rec.opened)
	}
	if rec.quitCalls != 1 {
		t.Errorf("quit calls = %d, want 1", rec.quitCalls)
	}
	if !app.quitting.Load() {
		t.Error("quitting = false, want true")
	}
}

func TestEnsureWebViewAvailableOpenFailureStillQuits(t *testing.T) {
	app, rec := newWebViewTestApp(false, WebViewActionDownload, errors.New("no browser"))

	if app.ensureWebViewAvailable() {
		t.Fatal("ensureWebViewAvailable = true without a runtime")
	}
	waitForQuit(t, rec)

	if len(rec.opened) != 1 {
		t.Errorf("opened = %v, want one attempt", rec.opened)
	}
	if rec.quitCalls != 1 {
		t.Errorf("quit calls = %d, want 1", rec.quitCalls)
	}
}

func TestWebViewGuideContract(t *testing.T) {
	guide := newWebViewGuide()
	if guide.Title != "缺少 WebView2 运行时" {
		t.Errorf("title = %q", guide.Title)
	}
	if guide.DownloadButton != "下载 WebView2 运行时" {
		t.Errorf("download button = %q", guide.DownloadButton)
	}
	if guide.CancelButton != "取消并退出" {
		t.Errorf("cancel button = %q", guide.CancelButton)
	}
	if !strings.Contains(guide.Message, "start.bat") {
		t.Errorf("message does not mention start.bat: %q", guide.Message)
	}
	if webView2DownloadURL != "https://go.microsoft.com/fwlink/p/?LinkId=2124703" {
		t.Errorf("download URL = %q", webView2DownloadURL)
	}
}

func TestEnsureWebViewAvailableLogsMissingRuntime(t *testing.T) {
	ring := config.NewRing(10)
	logger, err := config.NewLogger(filepath.Join(t.TempDir(), "desktop.log"), ring)
	if err != nil {
		t.Fatalf("NewLogger: %v", err)
	}
	defer logger.Close()

	rec := &webViewRecorder{quitCh: make(chan struct{}, 1)}
	app := New(Options{Log: logger})
	app.webViewAvailable = func() bool { return false }
	app.showWebViewDialog = func(WebViewGuide) WebViewAction { return WebViewActionCancel }
	app.quitApp = func() {
		rec.quitCalls++
		rec.quitCh <- struct{}{}
	}

	app.ensureWebViewAvailable()
	waitForQuit(t, rec)

	want := "webview2: Microsoft Edge WebView2 Runtime is not installed"
	for _, line := range ring.Last(20) {
		if strings.Contains(line, want) {
			return
		}
	}
	t.Fatalf("desktop log has no %q line: %v", want, ring.Last(20))
}
