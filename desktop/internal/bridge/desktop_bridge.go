// Package bridge exposes the Go methods the mock page may call.
package bridge

import (
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"

	"github.com/egoist/mygo"
)

// DesktopBridge is bound as the "DesktopBridge" service.
type DesktopBridge struct {
	DataRoot string
	Retry    func() error

	// Version, Mode, Port, PreferredPort, PortFallbackReason and Origin are
	// filled by main.go once the port is known; GetRuntimeInfo reports them.
	Version            string
	Mode               string
	Port               int
	PreferredPort      int
	PortFallbackReason string
	Origin             string

	// Test seams: nil means the real implementation.
	OpenDialog       func(opts mygo.OpenDialogOptions) ([]string, error)
	ShowNotification func(opts mygo.NotificationOptions) error
	RevealPath       func(name string, args ...string) error
	// ConsumePendingDrop is wired by main.go to shell.App.ConsumePendingDrop.
	ConsumePendingDrop func() *PendingFileDrop
	// RequestUpdateExitFn is wired by main.go to shell.App.QuitForUpdate.
	RequestUpdateExitFn func(delay time.Duration) error
	// RestartBackendFn is wired by main.go to shell.App.RestartBackend.
	RestartBackendFn func() error
	// GetCloseBehaviorFn / SetCloseBehaviorFn are wired by main.go to shell.App.
	GetCloseBehaviorFn func() string
	SetCloseBehaviorFn func(behavior string) (string, error)
	// GetThemeFn / SetThemeFn are wired by main.go to shell.App.
	GetThemeFn func() string
	SetThemeFn func(theme string) (string, error)
}

// RuntimeInfo is the read-only runtime description exposed to the page.
type RuntimeInfo struct {
	IsDesktop          bool   `json:"isDesktop"`
	Version            string `json:"version"`
	Mode               string `json:"mode"`
	Port               int    `json:"port"`
	PreferredPort      int    `json:"preferredPort"`
	PortFallbackReason string `json:"portFallbackReason"`
	Origin             string `json:"origin"`
	DataRoot           string `json:"dataRoot"`
}

// PendingFileDrop is a drop buffered before the page registered its listeners.
// It mirrors shell.FileDropPayload on the JavaScript boundary.
type PendingFileDrop struct {
	Paths  []string `json:"paths"`
	Source string   `json:"source"`
}

// mediaExtensions matches src/backend/local/desktop_media_picker.py.
var mediaExtensions = []string{
	"mp4", "mov", "mkv", "avi", "webm", "m4v",
	"mp3", "wav", "m4a", "aac", "flac", "ogg", "opus", "wma",
}

func mediaFilters() []mygo.FileFilter {
	return []mygo.FileFilter{{
		Name:       "媒体文件",
		Extensions: append([]string(nil), mediaExtensions...),
	}}
}

// PickMediaFiles opens the native multi-select media picker. Cancelling
// returns (nil, nil), which the page sees as null.
func (b *DesktopBridge) PickMediaFiles() ([]string, error) {
	return b.openDialog(mygo.OpenDialogOptions{
		Title:    "选择媒体文件",
		Multiple: true,
		Filters:  mediaFilters(),
	})
}

// PickSingleMediaFile opens the native single-select media picker. Cancelling
// returns ("", nil).
func (b *DesktopBridge) PickSingleMediaFile(title string) (string, error) {
	title = strings.TrimSpace(title)
	if title == "" {
		title = "选择媒体文件"
	}
	paths, err := b.openDialog(mygo.OpenDialogOptions{
		Title:    title,
		Multiple: false,
		Filters:  mediaFilters(),
	})
	if err != nil {
		return "", err
	}
	if len(paths) == 0 {
		return "", nil
	}
	return paths[0], nil
}

// PickDirectory opens the native directory picker. Cancelling returns
// ("", nil).
func (b *DesktopBridge) PickDirectory(title string) (string, error) {
	title = strings.TrimSpace(title)
	if title == "" {
		title = "选择文件夹"
	}
	paths, err := b.openDialog(mygo.OpenDialogOptions{
		Title:     title,
		Directory: true,
		Multiple:  false,
	})
	if err != nil {
		return "", err
	}
	if len(paths) == 0 {
		return "", nil
	}
	return paths[0], nil
}

// RevealInFolder selects a file in Explorer, or opens a directory in it.
func (b *DesktopBridge) RevealInFolder(path string) error {
	cleaned := strings.TrimSpace(path)
	if cleaned == "" {
		return errors.New("reveal: path is empty")
	}
	cleaned = filepath.Clean(cleaned)
	info, err := os.Stat(cleaned)
	if err != nil {
		if os.IsNotExist(err) {
			return fmt.Errorf("reveal: %s does not exist", cleaned)
		}
		return fmt.Errorf("reveal: stat %s: %w", cleaned, err)
	}
	if info.IsDir() {
		return b.revealPath("explorer.exe", cleaned)
	}
	return b.revealPath("explorer.exe", "/select,"+cleaned)
}

// Notify shows a native notification. An empty title defaults to "VSummary";
// an empty title and body is an error.
func (b *DesktopBridge) Notify(title, body string) error {
	title = strings.TrimSpace(title)
	body = strings.TrimSpace(body)
	if title == "" && body == "" {
		return errors.New("notification: title and body are both empty")
	}
	if title == "" {
		title = "VSummary"
	}
	opts := mygo.NotificationOptions{Title: title, Body: body}
	if b.ShowNotification != nil {
		return b.ShowNotification(opts)
	}
	if err := mygo.NewNotification(opts).Show(); err != nil {
		return fmt.Errorf("notification: %w", err)
	}
	return nil
}

// GetRuntimeInfo returns the read-only runtime description for the page.
func (b *DesktopBridge) GetRuntimeInfo() RuntimeInfo {
	return RuntimeInfo{
		IsDesktop:          true,
		Version:            b.Version,
		Mode:               b.Mode,
		Port:               b.Port,
		PreferredPort:      b.PreferredPort,
		PortFallbackReason: b.PortFallbackReason,
		Origin:             b.Origin,
		DataRoot:           b.DataRoot,
	}
}

// ConsumePendingFileDrop returns the drop buffered before the page was ready.
// It returns (nil, nil) when nothing is pending or no source is configured.
func (b *DesktopBridge) ConsumePendingFileDrop() (*PendingFileDrop, error) {
	if b.ConsumePendingDrop == nil {
		return nil, nil
	}
	pending := b.ConsumePendingDrop()
	if pending == nil {
		return nil, nil
	}
	return pending, nil
}

func (b *DesktopBridge) openDialog(opts mygo.OpenDialogOptions) ([]string, error) {
	if b.OpenDialog != nil {
		return b.OpenDialog(opts)
	}
	return mygo.Dialog.Open(opts)
}

func (b *DesktopBridge) revealPath(name string, args ...string) error {
	if b.RevealPath != nil {
		return b.RevealPath(name, args...)
	}
	cmd := exec.Command(name, args...)
	if err := cmd.Start(); err != nil {
		return fmt.Errorf("reveal: start %s: %w", name, err)
	}
	go func() { _ = cmd.Wait() }()
	return nil
}

// RetryStartup asks the shell to rerun its startup sequence.
func (b *DesktopBridge) RetryStartup() error {
	if b.Retry == nil {
		return errors.New("retry is not configured")
	}
	return b.Retry()
}

// RequestUpdateExit asks the shell to stop gracefully and exit for an
// update. The delay is clamped to [0, 30] seconds.
func (b *DesktopBridge) RequestUpdateExit(delaySeconds int) error {
	if delaySeconds < 0 {
		delaySeconds = 0
	}
	if delaySeconds > 30 {
		delaySeconds = 30
	}
	if b.RequestUpdateExitFn == nil {
		return errors.New("request update exit is not configured")
	}
	return b.RequestUpdateExitFn(time.Duration(delaySeconds) * time.Second)
}

// RestartBackend gracefully restarts the supervised Python backend without
// closing the desktop window so newly installed/removed runtime addons take effect.
func (b *DesktopBridge) RestartBackend() error {
	if b.RestartBackendFn == nil {
		return errors.New("restart backend is not configured")
	}
	return b.RestartBackendFn()
}

// GetCloseBehavior returns the active window-close behavior ("tray" or "quit").
func (b *DesktopBridge) GetCloseBehavior() string {
	if b.GetCloseBehaviorFn == nil {
		return "tray"
	}
	behavior := strings.ToLower(strings.TrimSpace(b.GetCloseBehaviorFn()))
	if behavior == "quit" {
		return "quit"
	}
	return "tray"
}

// SetCloseBehavior updates and persists the window-close behavior ("tray" or "quit").
func (b *DesktopBridge) SetCloseBehavior(behavior string) (string, error) {
	if b.SetCloseBehaviorFn == nil {
		return "", errors.New("set close behavior is not configured")
	}
	return b.SetCloseBehaviorFn(behavior)
}

// GetTheme returns the active shell theme preference ("light", "dark" or "system").
func (b *DesktopBridge) GetTheme() string {
	if b.GetThemeFn == nil {
		return "light"
	}
	switch strings.ToLower(strings.TrimSpace(b.GetThemeFn())) {
	case "dark":
		return "dark"
	case "system":
		return "system"
	default:
		return "light"
	}
}

// SetTheme updates, persists and applies the shell theme preference ("light", "dark" or "system").
func (b *DesktopBridge) SetTheme(theme string) (string, error) {
	if b.SetThemeFn == nil {
		return "", errors.New("set theme is not configured")
	}
	return b.SetThemeFn(theme)
}

// OpenLogsDir shows <DataRoot>\logs in Explorer, creating it first so the
// button works even before the first log line exists.
func (b *DesktopBridge) OpenLogsDir() error {
	if strings.TrimSpace(b.DataRoot) == "" {
		return errors.New("data root is not configured")
	}
	logsDir := filepath.Join(b.DataRoot, "logs")
	if err := os.MkdirAll(logsDir, 0o755); err != nil {
		return fmt.Errorf("create logs dir %s: %w", logsDir, err)
	}
	cmd := exec.Command("explorer.exe", logsDir)
	if err := cmd.Start(); err != nil {
		return fmt.Errorf("open logs dir %s: %w", logsDir, err)
	}
	go func() { _ = cmd.Wait() }()
	return nil
}
