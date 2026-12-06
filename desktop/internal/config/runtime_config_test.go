package config

import (
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"
)

func writeTestFile(t *testing.T, path, content string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatalf("mkdir %s: %v", filepath.Dir(path), err)
	}
	if err := os.WriteFile(path, []byte(content), 0o644); err != nil {
		t.Fatalf("write %s: %v", path, err)
	}
}

func TestEnsureEnvFileCreatesFromExample(t *testing.T) {
	root := t.TempDir()
	const example = "VSUMMARY_FOO=bar\n# example only\n"
	writeTestFile(t, filepath.Join(root, ".env.example"), example)

	created, err := EnsureEnvFile(root)
	if err != nil {
		t.Fatalf("EnsureEnvFile: %v", err)
	}
	if !created {
		t.Fatal("created = false, want true on first run")
	}
	data, err := os.ReadFile(filepath.Join(root, ".env"))
	if err != nil {
		t.Fatalf("read .env: %v", err)
	}
	if string(data) != example {
		t.Fatalf(".env content = %q, want the .env.example copy %q", data, example)
	}

	// Idempotent: the second call must neither create nor rewrite.
	created, err = EnsureEnvFile(root)
	if err != nil {
		t.Fatalf("second EnsureEnvFile: %v", err)
	}
	if created {
		t.Fatal("created = true on second call, want false")
	}
	after, err := os.ReadFile(filepath.Join(root, ".env"))
	if err != nil {
		t.Fatalf("read .env after second call: %v", err)
	}
	if string(after) != example {
		t.Fatalf(".env changed on the second call: %q", after)
	}
}

func TestEnsureEnvFileNeverOverwritesExisting(t *testing.T) {
	root := t.TempDir()
	const existing = "VSUMMARY_FOO=keep-me\n"
	writeTestFile(t, filepath.Join(root, ".env.example"), "VSUMMARY_FOO=from-example\n")
	writeTestFile(t, filepath.Join(root, ".env"), existing)

	created, err := EnsureEnvFile(root)
	if err != nil {
		t.Fatalf("EnsureEnvFile: %v", err)
	}
	if created {
		t.Fatal("created = true although .env already existed")
	}
	data, err := os.ReadFile(filepath.Join(root, ".env"))
	if err != nil {
		t.Fatalf("read .env: %v", err)
	}
	if string(data) != existing {
		t.Fatalf(".env was overwritten: %q", data)
	}
}

func TestEnsureEnvFileWithoutExampleIsNoop(t *testing.T) {
	root := t.TempDir()
	created, err := EnsureEnvFile(root)
	if err != nil {
		t.Fatalf("EnsureEnvFile without .env.example: %v", err)
	}
	if created {
		t.Fatal("created = true without .env.example")
	}
	if _, err := os.Stat(filepath.Join(root, ".env")); !os.IsNotExist(err) {
		t.Fatalf(".env exists without .env.example (stat err = %v)", err)
	}
}

func TestEnsureEnvFileMissingBackendRootIsNoop(t *testing.T) {
	root := filepath.Join(t.TempDir(), "not-created-yet")
	created, err := EnsureEnvFile(root)
	if err != nil {
		t.Fatalf("EnsureEnvFile(missing root): %v", err)
	}
	if created {
		t.Fatal("created = true for a missing backend root without .env.example")
	}
}

func TestEnsureEnvFileRejectsEmptyRoot(t *testing.T) {
	if _, err := EnsureEnvFile("  "); err == nil {
		t.Fatal("EnsureEnvFile(\"\") succeeded, want an error")
	}
}

func TestParseArgsDetectsExplicitPython(t *testing.T) {
	explicit := filepath.Join(t.TempDir(), "python.exe")
	opts, err := ParseArgs([]string{"--launch-backend", "--python", explicit}, "")
	if err != nil {
		t.Fatalf("ParseArgs with explicit --python: %v", err)
	}
	if !opts.PythonExplicit {
		t.Fatal("PythonExplicit = false, want true when --python is given")
	}
	if opts.Python != explicit {
		t.Fatalf("Python = %q, want %q", opts.Python, explicit)
	}

	opts, err = ParseArgs([]string{"--mock"}, "")
	if err != nil {
		t.Fatalf("ParseArgs default: %v", err)
	}
	if opts.PythonExplicit {
		t.Fatal("PythonExplicit = true without --python")
	}
}

func TestParseArgsMySQLHome(t *testing.T) {
	home := filepath.Join(t.TempDir(), "runtime", "mysql")
	opts, err := ParseArgs([]string{"--launch-backend", "--mysql-home", home}, "")
	if err != nil {
		t.Fatalf("ParseArgs --mysql-home: %v", err)
	}
	if opts.MySQLHome != home {
		t.Fatalf("MySQLHome = %q, want %q", opts.MySQLHome, home)
	}

	opts, err = ParseArgs([]string{"--mock"}, "")
	if err != nil {
		t.Fatalf("ParseArgs default: %v", err)
	}
	if opts.MySQLHome != "" {
		t.Fatalf("MySQLHome = %q, want empty by default", opts.MySQLHome)
	}
}

func TestParseArgsMySQLHomeRelativeToCwd(t *testing.T) {
	wd, err := os.Getwd()
	if err != nil {
		t.Fatalf("Getwd: %v", err)
	}
	opts, err := ParseArgs([]string{"--launch-backend", "--mysql-home", filepath.Join("rel", "mysql")}, "")
	if err != nil {
		t.Fatalf("ParseArgs relative --mysql-home: %v", err)
	}
	want := filepath.Join(wd, "rel", "mysql")
	if opts.MySQLHome != want {
		t.Fatalf("MySQLHome = %q, want %q", opts.MySQLHome, want)
	}
}

// TestLoggerWriteTimestampsAndBuffersChildOutput pins the backend.log line
// format verify-poc.ps1 parses when it measures graceful shutdown latency:
// child stdout/stderr lines get the same timestamp prefix as Printf lines,
// fragmented pipe writes stay one line, and a trailing partial line is
// flushed by Close.
func TestLoggerWriteTimestampsAndBuffersChildOutput(t *testing.T) {
	path := filepath.Join(t.TempDir(), "backend.log")
	ring := NewRing(10)
	logger, err := NewLogger(path, ring)
	if err != nil {
		t.Fatalf("NewLogger: %v", err)
	}
	for _, chunk := range []string{
		"fake_backend graceful_shut",
		"down_start\nsecond line\nleftover-without-newline",
	} {
		if _, err := logger.Write([]byte(chunk)); err != nil {
			t.Fatalf("Write(%q): %v", chunk, err)
		}
	}
	if err := logger.Close(); err != nil {
		t.Fatalf("Close: %v", err)
	}

	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("ReadFile: %v", err)
	}
	want := []string{
		"fake_backend graceful_shutdown_start",
		"second line",
		"leftover-without-newline",
	}
	prefix := regexp.MustCompile(`^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\.\d{3} `)

	lines := strings.Split(strings.TrimSuffix(string(data), "\n"), "\n")
	if len(lines) != len(want) {
		t.Fatalf("backend.log has %d lines, want %d:\n%s", len(lines), len(want), data)
	}
	for i, line := range lines {
		if !prefix.MatchString(line) {
			t.Errorf("line %d has no timestamp prefix: %q", i, line)
		}
		if got := prefix.ReplaceAllString(line, ""); got != want[i] {
			t.Errorf("line %d = %q, want %q", i, got, want[i])
		}
	}

	ringLines := ring.Last(10)
	if len(ringLines) != len(want) {
		t.Fatalf("ring has %d lines, want %d: %v", len(ringLines), len(want), ringLines)
	}
	for i, line := range ringLines {
		if !prefix.MatchString(line) {
			t.Errorf("ring line %d has no timestamp prefix: %q", i, line)
		}
	}
}

func TestParseArgsCollectsLaunchPaths(t *testing.T) {
	opts, err := ParseArgs([]string{`C:\media\clip.mp4`, `relative.mp4`}, "")
	if err != nil {
		t.Fatalf("ParseArgs: %v", err)
	}
	want := []string{`C:\media\clip.mp4`, "relative.mp4"}
	if len(opts.LaunchPaths) != len(want) {
		t.Fatalf("LaunchPaths = %v, want %v", opts.LaunchPaths, want)
	}
	for i := range want {
		if opts.LaunchPaths[i] != want[i] {
			t.Errorf("LaunchPaths[%d] = %q, want %q", i, opts.LaunchPaths[i], want[i])
		}
	}
	if opts.Mode != ModeMock {
		t.Errorf("Mode = %v, want the default mock mode", opts.Mode)
	}
}

func TestParseArgsRejectsFlagShapedLaunchPath(t *testing.T) {
	if _, err := ParseArgs([]string{"clip.mp4", "--mock"}, ""); err == nil {
		t.Fatal("ParseArgs accepted a flag after a positional argument")
	}
}

func makeIntegratedPackRoot(t *testing.T) string {
	t.Helper()
	root := t.TempDir()
	writeTestFile(t, filepath.Join(root, "runtime", "python.exe"), "stub")
	if err := os.MkdirAll(filepath.Join(root, "src", "backend"), 0o755); err != nil {
		t.Fatalf("mkdir src/backend: %v", err)
	}
	return root
}

func TestDetectDefaultMode(t *testing.T) {
	pack := makeIntegratedPackRoot(t)
	exe := filepath.Join(pack, "VSummary.exe")
	if got := DetectDefaultMode(exe, ""); got != ModeLaunchBackend {
		t.Errorf("DetectDefaultMode(exe) = %v, want %v", got, ModeLaunchBackend)
	}
	if got := DetectDefaultMode("", pack); got != ModeLaunchBackend {
		t.Errorf("DetectDefaultMode(backendRoot) = %v, want %v", got, ModeLaunchBackend)
	}

	empty := t.TempDir()
	if got := DetectDefaultMode(filepath.Join(empty, "VSummary.exe"), empty); got != ModeMock {
		t.Errorf("DetectDefaultMode(empty) = %v, want %v", got, ModeMock)
	}
}

func TestParseArgsPackDefaultsToLaunchBackend(t *testing.T) {
	pack := makeIntegratedPackRoot(t)
	exe := filepath.Join(pack, "VSummary.exe")

	opts, err := ParseArgs(nil, exe)
	if err != nil {
		t.Fatalf("ParseArgs: %v", err)
	}
	if opts.Mode != ModeLaunchBackend {
		t.Fatalf("Mode = %v, want %v", opts.Mode, ModeLaunchBackend)
	}
	if opts.RepoRoot != pack {
		t.Errorf("RepoRoot = %q, want the pack root %q", opts.RepoRoot, pack)
	}
	if opts.BackendRoot != pack {
		t.Errorf("BackendRoot = %q, want the pack root %q", opts.BackendRoot, pack)
	}
	if want := filepath.Join(pack, ".vsummary"); opts.DataRoot != want {
		t.Errorf("DataRoot = %q, want %q", opts.DataRoot, want)
	}
}

func TestParseArgsExplicitMockWinsInPack(t *testing.T) {
	pack := makeIntegratedPackRoot(t)
	opts, err := ParseArgs([]string{"--mock"}, filepath.Join(pack, "VSummary.exe"))
	if err != nil {
		t.Fatalf("ParseArgs --mock: %v", err)
	}
	if opts.Mode != ModeMock {
		t.Fatalf("Mode = %v, want the explicit %v", opts.Mode, ModeMock)
	}
}

func TestRepoRootInPackDoesNotDependOnCwd(t *testing.T) {
	pack := makeIntegratedPackRoot(t)
	exe := filepath.Join(pack, "VSummary.exe")

	wd, err := os.Getwd()
	if err != nil {
		t.Fatalf("Getwd: %v", err)
	}
	if got := RepoRoot(exe); got != pack {
		t.Fatalf("RepoRoot(%q) = %q with cwd %q, want %q", exe, got, wd, pack)
	}
}
