package shell

import (
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"

	"vsummary/desktop/internal/config"
)

func TestLogBackendFailureTailLogsRecentLines(t *testing.T) {
	dataRoot := t.TempDir()
	logsDir := config.Subdir(dataRoot, "logs")
	if err := os.MkdirAll(logsDir, 0o755); err != nil {
		t.Fatalf("mkdir logs: %v", err)
	}
	var all []string
	for i := 1; i <= 40; i++ {
		all = append(all, fmt.Sprintf("xxx line-%d", i))
	}
	backendLog := filepath.Join(logsDir, "backend.log")
	if err := os.WriteFile(backendLog, []byte(strings.Join(all, "\n")+"\n"), 0o644); err != nil {
		t.Fatalf("write backend.log: %v", err)
	}

	ring := config.NewRing(100)
	logger, err := config.NewLogger(filepath.Join(logsDir, "desktop.log"), ring)
	if err != nil {
		t.Fatalf("new logger: %v", err)
	}
	defer logger.Close()

	app := New(Options{
		DataRoot: dataRoot,
		Log:      logger,
	})
	app.logBackendFailureTail(30)

	lines := ring.Last(50)
	joined := strings.Join(lines, "\n")
	if !strings.Contains(joined, "backend log tail (last 30 lines)") {
		t.Fatalf("expected tail header in log ring, got:\n%s", joined)
	}
	if !strings.Contains(joined, "line-40") || strings.Contains(joined, "line-10\n") {
		t.Fatalf("expected last 30 lines (11..40), got:\n%s", joined)
	}
}

func TestCollectTrayDiagnosticsOnWindows(t *testing.T) {
	if runtime.GOOS != "windows" {
		t.Skip("windows only")
	}
	diag, _ := collectTrayDiagnostics()
	if !strings.Contains(diag, "procIntegrity=") || !strings.Contains(diag, "activeConsoleSessionId=") {
		t.Fatalf("unexpected tray diagnostics: %q", diag)
	}
}
