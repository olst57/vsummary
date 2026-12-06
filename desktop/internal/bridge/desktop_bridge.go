// Package bridge exposes the Go methods the mock page may call.
package bridge

import (
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"

	"github.com/egoist/mygo"
)

// DesktopBridge is bound as the "DesktopBridge" service.
type DesktopBridge struct {
	DataRoot string
	Retry    func() error
}

// PickMediaFiles opens the native multi-select media picker. Cancelling
// returns (nil, nil), which the page sees as null.
func (b *DesktopBridge) PickMediaFiles() ([]string, error) {
	return mygo.Dialog.Open(mygo.OpenDialogOptions{
		Title:    "选择媒体文件",
		Multiple: true,
		Filters: []mygo.FileFilter{{
			Name:       "媒体文件",
			Extensions: []string{"mp4", "mkv", "webm", "mov", "mp3", "m4a", "wav"},
		}},
	})
}

// RetryStartup asks the shell to rerun its startup sequence.
func (b *DesktopBridge) RetryStartup() error {
	if b.Retry == nil {
		return errors.New("retry is not configured")
	}
	return b.Retry()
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
	if err := exec.Command("explorer.exe", logsDir).Start(); err != nil {
		return fmt.Errorf("open logs dir %s: %w", logsDir, err)
	}
	return nil
}
