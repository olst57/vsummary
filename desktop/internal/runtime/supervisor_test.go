//go:build windows

package runtime

import (
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"

	"vsummary/desktop/internal/config"
)

func testRepoRoot(t *testing.T) string {
	t.Helper()
	root := config.RepoRoot("")
	if _, err := os.Stat(filepath.Join(root, "desktop", "go.mod")); err != nil {
		t.Fatalf("cannot locate repository root from %q: %v", root, err)
	}
	return root
}

func newFakeBackendSupervisor(t *testing.T, python string) (*Supervisor, string) {
	t.Helper()
	repo := testRepoRoot(t)
	data := t.TempDir()
	// Port 0 lets fake_backend bind an ephemeral port inside the child. That
	// avoids the ProbePort TOCTOU window, which is real when the config and
	// runtime test packages run in parallel.
	sup := New(Options{
		Python:           python,
		PythonExplicit:   true,
		BackendModule:    "fake_backend",
		BackendRoot:      repo,
		DataRoot:         data,
		Port:             0,
		DesktopExe:       filepath.Join(repo, "desktop", "dist", "vsummary-POC.exe"),
		OrigLocalAppData: os.Getenv("LOCALAPPDATA"),
		Ring:             config.NewRing(500),
	})
	return sup, filepath.Join(data, "logs", "backend.log")
}

func waitBackendLog(t *testing.T, path string, wants ...string) string {
	t.Helper()
	deadline := time.Now().Add(20 * time.Second)
	for time.Now().Before(deadline) {
		data, err := os.ReadFile(path)
		if err == nil {
			content := string(data)
			ok := true
			for _, want := range wants {
				if !strings.Contains(content, want) {
					ok = false
					break
				}
			}
			if ok {
				return content
			}
		}
		time.Sleep(100 * time.Millisecond)
	}
	data, _ := os.ReadFile(path)
	t.Fatalf("backend log %q never contained %v; content:\n%s", path, wants, data)
	return ""
}

func pidAfter(t *testing.T, content, marker string) uint32 {
	t.Helper()
	idx := strings.Index(content, marker)
	if idx < 0 {
		t.Fatalf("%q missing from backend log", marker)
	}
	rest := content[idx+len(marker):]
	if end := strings.IndexAny(rest, "\r\n"); end >= 0 {
		rest = rest[:end]
	}
	fields := strings.Fields(rest)
	if len(fields) == 0 {
		t.Fatalf("no pid after %q", marker)
	}
	pid, err := strconv.ParseUint(fields[0], 10, 32)
	if err != nil {
		t.Fatalf("parse pid after %q: %v", marker, err)
	}
	return uint32(pid)
}

func requireLogOrder(t *testing.T, content, before, after string) {
	t.Helper()
	i := strings.Index(content, before)
	j := strings.Index(content, after)
	if i < 0 || j < 0 {
		t.Fatalf("missing log markers %q or %q", before, after)
	}
	if i > j {
		t.Fatalf("%q appears after %q in backend.log", before, after)
	}
}

func TestSupervisorStartKillReapsTree(t *testing.T) {
	python, err := usablePython()
	if err != nil {
		t.Skipf("Python unavailable: %v", err)
	}
	sup, logPath := newFakeBackendSupervisor(t, python)
	if err := sup.Start(); err != nil {
		t.Fatalf("Start: %v", err)
	}
	defer sup.Kill()

	content := waitBackendLog(t, logPath,
		"backend: started pid=",
		"backend: resumed pid=",
		"fake_backend LOCALAPPDATA=",
		"fake_backend child_pid=",
		"fake_backend grandchild_pid=",
	)
	requireLogOrder(t, content, "backend: started", "fake_backend child_pid=")
	requireLogOrder(t, content, "backend: started", "fake_backend grandchild_pid=")

	pids := []uint32{
		pidAfter(t, content, "backend: started pid="),
		pidAfter(t, content, "fake_backend child_pid="),
		pidAfter(t, content, "fake_backend grandchild_pid="),
	}
	for _, pid := range pids {
		if !processAlive(pid) {
			t.Fatalf("pid %d did not stay alive", pid)
		}
	}

	sup.Kill()
	waitForDeath(t, pids, 10*time.Second)
}

func TestShutdownBeforeStartDoesNotBurnOnce(t *testing.T) {
	python, err := usablePython()
	if err != nil {
		t.Skipf("Python unavailable: %v", err)
	}
	sup, logPath := newFakeBackendSupervisor(t, python)
	sup.Shutdown(10 * time.Millisecond)
	sup.Kill()

	if err := sup.Start(); err != nil {
		t.Fatalf("Start after early Shutdown/Kill: %v", err)
	}
	defer sup.Kill()
	content := waitBackendLog(t, logPath,
		"backend: started pid=",
		"fake_backend child_pid=",
		"fake_backend grandchild_pid=",
	)
	pids := []uint32{
		pidAfter(t, content, "backend: started pid="),
		pidAfter(t, content, "fake_backend child_pid="),
		pidAfter(t, content, "fake_backend grandchild_pid="),
	}
	sup.Kill()
	waitForDeath(t, pids, 10*time.Second)
}

func TestSupervisorDoubleStart(t *testing.T) {
	python, err := usablePython()
	if err != nil {
		t.Skipf("Python unavailable: %v", err)
	}
	sup, logPath := newFakeBackendSupervisor(t, python)
	if err := sup.Start(); err != nil {
		t.Fatalf("first Start: %v", err)
	}
	defer sup.Kill()
	if err := sup.Start(); err == nil {
		t.Fatal("second Start succeeded, want an error")
	}
	content := waitBackendLog(t, logPath,
		"backend: started pid=",
		"fake_backend child_pid=",
		"fake_backend grandchild_pid=",
	)
	pids := []uint32{
		pidAfter(t, content, "backend: started pid="),
		pidAfter(t, content, "fake_backend child_pid="),
		pidAfter(t, content, "fake_backend grandchild_pid="),
	}
	sup.Kill()
	waitForDeath(t, pids, 10*time.Second)
}

func TestSupervisorStartFailure(t *testing.T) {
	missing := filepath.Join(t.TempDir(), "missing-python.exe")
	sup, _ := newFakeBackendSupervisor(t, missing)
	if err := sup.Start(); err == nil {
		sup.Kill()
		t.Fatal("Start succeeded with a missing Python executable")
	}
	sup.mu.Lock()
	starting, cmd := sup.starting, sup.cmd
	sup.mu.Unlock()
	if starting || cmd != nil {
		t.Fatalf("failed Start left starting=%v cmd=%v", starting, cmd != nil)
	}
}

func TestSupervisorShutdownGracefulStdinEOF(t *testing.T) {
	python, err := usablePython()
	if err != nil {
		t.Skipf("Python unavailable: %v", err)
	}
	sup, logPath := newFakeBackendSupervisor(t, python)
	if err := sup.Start(); err != nil {
		t.Fatalf("Start: %v", err)
	}
	defer sup.Kill()

	content := waitBackendLog(t, logPath,
		"backend: started pid=",
		"fake_backend listening on",
		"fake_backend child_pid=",
		"fake_backend grandchild_pid=",
	)
	pids := []uint32{
		pidAfter(t, content, "backend: started pid="),
		pidAfter(t, content, "fake_backend child_pid="),
		pidAfter(t, content, "fake_backend grandchild_pid="),
	}

	start := time.Now()
	sup.Shutdown(5 * time.Second)
	elapsed := time.Since(start)
	if elapsed > 2*time.Second {
		t.Fatalf("graceful Shutdown took %s, want < 2s", elapsed)
	}
	if !sup.Exited() {
		t.Fatal("backend still running after graceful Shutdown")
	}

	data, err := os.ReadFile(logPath)
	if err != nil {
		t.Fatalf("read backend log: %v", err)
	}
	text := string(data)
	if !strings.Contains(text, "fake_backend graceful_shutdown_start") || !strings.Contains(text, "fake_backend graceful_shutdown_done") {
		t.Fatalf("backend.log is missing the graceful shutdown markers:\n%s", text)
	}
	requireLogOrder(t, text, "fake_backend graceful_shutdown_start", "fake_backend graceful_shutdown_done")
	if strings.Contains(text, "shutdown timed out") {
		t.Fatalf("graceful shutdown logged a timeout:\n%s", text)
	}
	waitForDeath(t, pids, 5*time.Second)
}

func TestSupervisorShutdownTimeoutKillsTree(t *testing.T) {
	python, err := usablePython()
	if err != nil {
		t.Skipf("Python unavailable: %v", err)
	}
	t.Setenv("FAKE_BACKEND_IGNORE_SHUTDOWN", "1")
	sup, logPath := newFakeBackendSupervisor(t, python)
	if err := sup.Start(); err != nil {
		t.Fatalf("Start: %v", err)
	}
	defer sup.Kill()

	content := waitBackendLog(t, logPath,
		"backend: started pid=",
		"fake_backend listening on",
		"fake_backend child_pid=",
		"fake_backend grandchild_pid=",
	)
	pids := []uint32{
		pidAfter(t, content, "backend: started pid="),
		pidAfter(t, content, "fake_backend child_pid="),
		pidAfter(t, content, "fake_backend grandchild_pid="),
	}
	for _, pid := range pids {
		if !processAlive(pid) {
			t.Fatalf("pid %d is not alive before Shutdown", pid)
		}
	}

	start := time.Now()
	sup.Shutdown(2 * time.Second)
	elapsed := time.Since(start)
	if elapsed < 1800*time.Millisecond {
		t.Fatalf("Shutdown returned after %s, want it to wait ~2s when the backend ignores stdin", elapsed)
	}
	if elapsed > 10*time.Second {
		t.Fatalf("Shutdown took %s, far beyond the 2s grace", elapsed)
	}
	data, err := os.ReadFile(logPath)
	if err != nil {
		t.Fatalf("read backend log: %v", err)
	}
	text := string(data)
	if !strings.Contains(text, "shutdown timed out") || !strings.Contains(text, "killing tree") {
		t.Fatalf("backend.log does not record the timeout kill:\n%s", text)
	}

	sup.Kill()
	waitForDeath(t, pids, 10*time.Second)
}
