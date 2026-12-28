package bridge

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"reflect"
	"sort"
	"strings"
	"testing"
	"time"

	"github.com/egoist/mygo"
)

func TestPickMediaFilesUsesTheFullMediaFilter(t *testing.T) {
	var got mygo.OpenDialogOptions
	b := &DesktopBridge{
		OpenDialog: func(opts mygo.OpenDialogOptions) ([]string, error) {
			got = opts
			return nil, nil
		},
	}

	files, err := b.PickMediaFiles()
	if err != nil {
		t.Fatalf("PickMediaFiles: %v", err)
	}
	if files != nil {
		t.Fatalf("cancelled picker returned %v, want nil", files)
	}
	if !got.Multiple {
		t.Error("PickMediaFiles must allow multiple selection")
	}
	if got.Directory {
		t.Error("PickMediaFiles must select files, not directories")
	}
	if got.Title != "选择媒体文件" {
		t.Errorf("title = %q", got.Title)
	}
	if len(got.Filters) != 1 {
		t.Fatalf("filters = %d, want 1", len(got.Filters))
	}
	want := []string{
		"mp4", "mov", "mkv", "avi", "webm", "m4v",
		"mp3", "wav", "m4a", "aac", "flac", "ogg", "opus", "wma",
	}
	gotExts := append([]string(nil), got.Filters[0].Extensions...)
	sort.Strings(gotExts)
	sort.Strings(want)
	if !reflect.DeepEqual(gotExts, want) {
		t.Fatalf("extensions = %v, want %v", gotExts, want)
	}
}

func TestPickSingleMediaFile(t *testing.T) {
	var got mygo.OpenDialogOptions
	b := &DesktopBridge{
		OpenDialog: func(opts mygo.OpenDialogOptions) ([]string, error) {
			got = opts
			return []string{`C:\media\clip.mp4`, `C:\media\other.mp4`}, nil
		},
	}

	path, err := b.PickSingleMediaFile("")
	if err != nil {
		t.Fatalf("PickSingleMediaFile: %v", err)
	}
	if path != `C:\media\clip.mp4` {
		t.Errorf("path = %q", path)
	}
	if got.Multiple || got.Directory {
		t.Errorf("options = %+v, want a single-file picker", got)
	}
	if got.Title != "选择媒体文件" {
		t.Errorf("default title = %q", got.Title)
	}

	if _, err := b.PickSingleMediaFile("重新链接媒体文件"); err != nil {
		t.Fatalf("PickSingleMediaFile with title: %v", err)
	}
	if got.Title != "重新链接媒体文件" {
		t.Errorf("explicit title = %q", got.Title)
	}
}

func TestPickSingleMediaFileCancelAndError(t *testing.T) {
	b := &DesktopBridge{
		OpenDialog: func(mygo.OpenDialogOptions) ([]string, error) { return nil, nil },
	}
	path, err := b.PickSingleMediaFile("")
	if err != nil || path != "" {
		t.Fatalf("cancel = (%q, %v), want (\"\", nil)", path, err)
	}

	b.OpenDialog = func(mygo.OpenDialogOptions) ([]string, error) {
		return nil, errors.New("no dialog")
	}
	path, err = b.PickSingleMediaFile("")
	if err == nil || path != "" {
		t.Fatalf("error = (%q, %v), want (\"\", error)", path, err)
	}
}

func TestPickDirectory(t *testing.T) {
	var got mygo.OpenDialogOptions
	b := &DesktopBridge{
		OpenDialog: func(opts mygo.OpenDialogOptions) ([]string, error) {
			got = opts
			return []string{`C:\media`}, nil
		},
	}

	path, err := b.PickDirectory("")
	if err != nil {
		t.Fatalf("PickDirectory: %v", err)
	}
	if path != `C:\media` {
		t.Errorf("path = %q", path)
	}
	if !got.Directory || got.Multiple {
		t.Errorf("options = %+v, want a single-directory picker", got)
	}
	if got.Title != "选择文件夹" {
		t.Errorf("default title = %q", got.Title)
	}

	if _, err := b.PickDirectory("选择旧版 VSummary 数据目录"); err != nil {
		t.Fatalf("PickDirectory with title: %v", err)
	}
	if got.Title != "选择旧版 VSummary 数据目录" {
		t.Errorf("explicit title = %q", got.Title)
	}
}

func TestPickDirectoryCancel(t *testing.T) {
	b := &DesktopBridge{
		OpenDialog: func(mygo.OpenDialogOptions) ([]string, error) { return nil, nil },
	}
	path, err := b.PickDirectory("")
	if err != nil || path != "" {
		t.Fatalf("cancel = (%q, %v), want (\"\", nil)", path, err)
	}
}

func TestRevealInFolderFileAndDirectory(t *testing.T) {
	dir := t.TempDir()
	file := filepath.Join(dir, "clip.mp4")
	if err := os.WriteFile(file, []byte("x"), 0o644); err != nil {
		t.Fatalf("write file: %v", err)
	}

	var calls [][]string
	b := &DesktopBridge{
		RevealPath: func(name string, args ...string) error {
			calls = append(calls, append([]string{name}, args...))
			return nil
		},
	}

	if err := b.RevealInFolder(file); err != nil {
		t.Fatalf("reveal file: %v", err)
	}
	if err := b.RevealInFolder(dir); err != nil {
		t.Fatalf("reveal directory: %v", err)
	}

	wantFile := []string{"explorer.exe", "/select," + filepath.Clean(file)}
	wantDir := []string{"explorer.exe", filepath.Clean(dir)}
	if len(calls) != 2 {
		t.Fatalf("reveal calls = %d, want 2", len(calls))
	}
	if !reflect.DeepEqual(calls[0], wantFile) {
		t.Errorf("file reveal = %v, want %v", calls[0], wantFile)
	}
	if !reflect.DeepEqual(calls[1], wantDir) {
		t.Errorf("directory reveal = %v, want %v", calls[1], wantDir)
	}
}

func TestRevealInFolderRejectsEmptyAndMissingPaths(t *testing.T) {
	called := 0
	b := &DesktopBridge{
		RevealPath: func(string, ...string) error {
			called++
			return nil
		},
	}

	for _, path := range []string{"", "   ", filepath.Join(t.TempDir(), "missing.mp4")} {
		if err := b.RevealInFolder(path); err == nil {
			t.Errorf("RevealInFolder(%q) returned nil, want an error", path)
		}
	}
	if called != 0 {
		t.Errorf("reveal seam called %d times for invalid paths", called)
	}
}

func TestRevealInFolderPropagatesSeamError(t *testing.T) {
	file := filepath.Join(t.TempDir(), "clip.mp4")
	if err := os.WriteFile(file, []byte("x"), 0o644); err != nil {
		t.Fatalf("write file: %v", err)
	}
	boom := errors.New("explorer boom")
	b := &DesktopBridge{
		RevealPath: func(string, ...string) error { return boom },
	}
	if err := b.RevealInFolder(file); !errors.Is(err, boom) {
		t.Fatalf("RevealInFolder error = %v, want %v", err, boom)
	}
}

func TestNotify(t *testing.T) {
	var got mygo.NotificationOptions
	b := &DesktopBridge{
		ShowNotification: func(opts mygo.NotificationOptions) error {
			got = opts
			return nil
		},
	}

	if err := b.Notify("", "导出完成"); err != nil {
		t.Fatalf("Notify: %v", err)
	}
	if got.Title != "VSummary" || got.Body != "导出完成" {
		t.Errorf("notification = %+v", got)
	}

	if err := b.Notify("自定义标题", "正文"); err != nil {
		t.Fatalf("Notify with title: %v", err)
	}
	if got.Title != "自定义标题" || got.Body != "正文" {
		t.Errorf("notification = %+v", got)
	}
}

func TestNotifyRejectsDoubleEmpty(t *testing.T) {
	called := 0
	b := &DesktopBridge{
		ShowNotification: func(mygo.NotificationOptions) error {
			called++
			return nil
		},
	}
	if err := b.Notify("", "   "); err == nil {
		t.Error("Notify with an empty title and body returned nil, want an error")
	}
	if called != 0 {
		t.Errorf("notification seam called %d times for empty input", called)
	}
}

func TestNotifyPropagatesSeamError(t *testing.T) {
	boom := errors.New("not supported")
	b := &DesktopBridge{
		ShowNotification: func(mygo.NotificationOptions) error { return boom },
	}
	if err := b.Notify("标题", ""); !errors.Is(err, boom) {
		t.Fatalf("Notify error = %v, want %v", err, boom)
	}
}

func TestGetRuntimeInfo(t *testing.T) {
	b := &DesktopBridge{
		DataRoot:           `C:\data`,
		Version:            "0.6.3",
		Mode:               "launch-backend",
		Port:               8765,
		PreferredPort:      8764,
		PortFallbackReason: "port busy",
		Origin:             "http://127.0.0.1:8765",
	}

	got := b.GetRuntimeInfo()
	want := RuntimeInfo{
		IsDesktop:          true,
		Version:            "0.6.3",
		Mode:               "launch-backend",
		Port:               8765,
		PreferredPort:      8764,
		PortFallbackReason: "port busy",
		Origin:             "http://127.0.0.1:8765",
		DataRoot:           `C:\data`,
	}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("RuntimeInfo = %+v, want %+v", got, want)
	}
	if !strings.EqualFold(strings.TrimSpace(got.Origin), "http://127.0.0.1:8765") {
		t.Errorf("origin = %q", got.Origin)
	}
}

func TestRuntimeInfoJSONNames(t *testing.T) {
	data, err := json.Marshal(RuntimeInfo{})
	if err != nil {
		t.Fatalf("json.Marshal: %v", err)
	}
	var decoded map[string]any
	if err := json.Unmarshal(data, &decoded); err != nil {
		t.Fatalf("json.Unmarshal: %v", err)
	}
	for _, key := range []string{
		"isDesktop", "version", "mode", "port", "preferredPort",
		"portFallbackReason", "origin", "dataRoot",
	} {
		if _, ok := decoded[key]; !ok {
			t.Errorf("RuntimeInfo %s has no %q field", data, key)
		}
	}
	if len(decoded) != 8 {
		t.Errorf("RuntimeInfo %s has %d fields, want exactly 8", data, len(decoded))
	}
}

func TestConsumePendingFileDrop(t *testing.T) {
	want := &PendingFileDrop{
		Paths:  []string{`C:\media\launch.mp4`},
		Source: "launch",
	}
	b := &DesktopBridge{
		ConsumePendingDrop: func() *PendingFileDrop { return want },
	}

	got, err := b.ConsumePendingFileDrop()
	if err != nil {
		t.Fatalf("ConsumePendingFileDrop: %v", err)
	}
	if got != want {
		t.Fatalf("pending = %+v, want the configured batch %+v", got, want)
	}

	b.ConsumePendingDrop = func() *PendingFileDrop { return nil }
	got, err = b.ConsumePendingFileDrop()
	if err != nil || got != nil {
		t.Fatalf("empty source = (%+v, %v), want (nil, nil)", got, err)
	}

	b.ConsumePendingDrop = nil
	got, err = b.ConsumePendingFileDrop()
	if err != nil || got != nil {
		t.Fatalf("no source = (%+v, %v), want (nil, nil)", got, err)
	}
}

func TestRequestUpdateExitClampsAndBridges(t *testing.T) {
	var got []time.Duration
	b := &DesktopBridge{
		RequestUpdateExitFn: func(delay time.Duration) error {
			got = append(got, delay)
			return nil
		},
	}

	for _, seconds := range []int{-5, 0, 7, 30, 31, 300} {
		if err := b.RequestUpdateExit(seconds); err != nil {
			t.Fatalf("RequestUpdateExit(%d): %v", seconds, err)
		}
	}
	want := []time.Duration{0, 0, 7 * time.Second, 30 * time.Second, 30 * time.Second, 30 * time.Second}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("delays = %v, want %v", got, want)
	}
}

func TestRequestUpdateExitWithoutCallback(t *testing.T) {
	b := &DesktopBridge{}
	if err := b.RequestUpdateExit(0); err == nil || !strings.Contains(err.Error(), "not configured") {
		t.Fatalf("RequestUpdateExit error = %v, want a clear not-configured error", err)
	}
}

func TestRequestUpdateExitPropagatesCallbackError(t *testing.T) {
	boom := errors.New("quit seam failed")
	b := &DesktopBridge{
		RequestUpdateExitFn: func(time.Duration) error { return boom },
	}
	if err := b.RequestUpdateExit(3); !errors.Is(err, boom) {
		t.Fatalf("RequestUpdateExit error = %v, want %v", err, boom)
	}
}

func TestPendingFileDropJSONNames(t *testing.T) {
	data, err := json.Marshal(PendingFileDrop{Paths: []string{`C:\a.mp4`}, Source: "launch"})
	if err != nil {
		t.Fatalf("json.Marshal: %v", err)
	}
	var decoded map[string]any
	if err := json.Unmarshal(data, &decoded); err != nil {
		t.Fatalf("json.Unmarshal: %v", err)
	}
	if _, ok := decoded["paths"]; !ok {
		t.Errorf("payload %s has no paths field", data)
	}
	if _, ok := decoded["source"]; !ok {
		t.Errorf("payload %s has no source field", data)
	}
	if len(decoded) != 2 {
		t.Errorf("payload %s has %d fields, want exactly paths and source", data, len(decoded))
	}
}

func TestCloseBehaviorBridge(t *testing.T) {
	empty := &DesktopBridge{}
	if got := empty.GetCloseBehavior(); got != "tray" {
		t.Fatalf("default GetCloseBehavior = %q, want tray", got)
	}
	if _, err := empty.SetCloseBehavior("quit"); err == nil {
		t.Fatal("expected error when SetCloseBehaviorFn is nil")
	}

	current := "tray"
	b := &DesktopBridge{
		GetCloseBehaviorFn: func() string { return current },
		SetCloseBehaviorFn: func(next string) (string, error) {
			current = next
			return current, nil
		},
	}
	if got, err := b.SetCloseBehavior("quit"); err != nil || got != "quit" {
		t.Fatalf("SetCloseBehavior(quit) = (%q, %v), want (quit, nil)", got, err)
	}
	if got := b.GetCloseBehavior(); got != "quit" {
		t.Fatalf("GetCloseBehavior = %q, want quit", got)
	}
}

func TestThemeBridge(t *testing.T) {
	empty := &DesktopBridge{}
	if got := empty.GetTheme(); got != "light" {
		t.Fatalf("default GetTheme = %q, want light", got)
	}
	if _, err := empty.SetTheme("dark"); err == nil {
		t.Fatal("expected error when SetThemeFn is nil")
	}

	current := "light"
	b := &DesktopBridge{
		GetThemeFn: func() string { return current },
		SetThemeFn: func(next string) (string, error) {
			current = next
			return current, nil
		},
	}
	if got, err := b.SetTheme("dark"); err != nil || got != "dark" {
		t.Fatalf("SetTheme(dark) = (%q, %v), want (dark, nil)", got, err)
	}
	if got := b.GetTheme(); got != "dark" {
		t.Fatalf("GetTheme = %q, want dark", got)
	}
	current = " SYSTEM "
	if got := b.GetTheme(); got != "system" {
		t.Fatalf("GetTheme normalized = %q, want system", got)
	}
	current = "unknown"
	if got := b.GetTheme(); got != "light" {
		t.Fatalf("GetTheme fallback = %q, want light", got)
	}
}

func TestRestartBackendBridge(t *testing.T) {
	empty := &DesktopBridge{}
	if err := empty.RestartBackend(); err == nil {
		t.Fatal("expected error when RestartBackendFn is nil")
	}

	called := false
	b := &DesktopBridge{
		RestartBackendFn: func() error {
			called = true
			return nil
		},
	}
	if err := b.RestartBackend(); err != nil {
		t.Fatalf("RestartBackend: %v", err)
	}
	if !called {
		t.Fatal("RestartBackendFn was not invoked")
	}

	boom := errors.New("restart failed")
	b.RestartBackendFn = func() error { return boom }
	if err := b.RestartBackend(); !errors.Is(err, boom) {
		t.Fatalf("RestartBackend error = %v, want %v", err, boom)
	}
}
