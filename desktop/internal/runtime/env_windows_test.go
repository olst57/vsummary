//go:build windows

package runtime

import (
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
)

func envValue(env []string, key string) string {
	for _, kv := range env {
		k, v, ok := strings.Cut(kv, "=")
		if ok && strings.EqualFold(k, key) {
			return v
		}
	}
	return "\x00<missing>"
}

func TestBuildEnvRestoresLocalAppData(t *testing.T) {
	const origLocalAppData = `C:\Users\someone\AppData\Local`
	const root = `D:\repo`
	const data = `D:\repo\.vsummary`
	env := BuildEnv(EnvOptions{
		BackendRoot:      root,
		DataRoot:         data,
		OrigLocalAppData: origLocalAppData,
		DesktopExe:       `D:\repo\dist\vsummary-POC.exe`,
		BackendModule:    "fake_backend",
	})

	if got := envValue(env, "LOCALAPPDATA"); got != origLocalAppData {
		t.Fatalf("LOCALAPPDATA = %q, want the system value %q", got, origLocalAppData)
	}
	if got, want := envValue(env, "TMP"), filepath.Join(data, "temp"); got != want {
		t.Fatalf("TMP = %q, want %q", got, want)
	}
	if got, want := envValue(env, "TEMP"), filepath.Join(data, "temp"); got != want {
		t.Fatalf("TEMP = %q, want %q", got, want)
	}
	if got := envValue(env, "VSUMMARY_DATA"); got != data {
		t.Fatalf("VSUMMARY_DATA = %q, want %q", got, data)
	}
	if got := envValue(env, "PYTHONDONTWRITEBYTECODE"); got != "1" {
		t.Fatalf("PYTHONDONTWRITEBYTECODE = %q, want 1", got)
	}
	if got := envValue(env, "PYTHONUNBUFFERED"); got != "1" {
		t.Fatalf("PYTHONUNBUFFERED = %q, want 1", got)
	}
	if got := envValue(env, "VSUMMARY_SHUTDOWN_ON_STDIN_EOF"); got != "1" {
		t.Fatalf("VSUMMARY_SHUTDOWN_ON_STDIN_EOF = %q, want 1", got)
	}
	if got, want := envValue(env, "HF_HOME"), filepath.Join(data, "cache", "huggingface"); got != want {
		t.Fatalf("HF_HOME = %q, want %q", got, want)
	}
	if got, want := envValue(env, "HUGGINGFACE_HUB_CACHE"), filepath.Join(data, "cache", "huggingface", "hub"); got != want {
		t.Fatalf("HUGGINGFACE_HUB_CACHE = %q, want %q", got, want)
	}
	if got := envValue(env, "VSUMMARY_DESKTOP_PID"); got != strconv.Itoa(os.Getpid()) {
		t.Fatalf("VSUMMARY_DESKTOP_PID = %q, want %d", got, os.Getpid())
	}
	if got := envValue(env, "VSUMMARY_DESKTOP_EXE"); got != `D:\repo\dist\vsummary-POC.exe` {
		t.Fatalf("VSUMMARY_DESKTOP_EXE = %q", got)
	}
	pyPath := envValue(env, "PYTHONPATH")
	if !strings.Contains(pyPath, filepath.Join(root, "src")) {
		t.Fatalf("PYTHONPATH = %q, missing %s", pyPath, filepath.Join(root, "src"))
	}
	if !strings.Contains(pyPath, filepath.Join(root, "desktop", "testdata")) {
		t.Fatalf("PYTHONPATH = %q, missing fake_backend testdata", pyPath)
	}
}

func TestBuildEnvPATHOrderMatchesStartBat(t *testing.T) {
	root := t.TempDir()
	wantDirs := []string{
		filepath.Join(root, "runtime", "Lib", "site-packages", "nvidia", "alpha", "bin"),
		filepath.Join(root, "runtime", "Lib", "site-packages", "nvidia", "zeta", "bin"),
		filepath.Join(root, "runtime"),
		filepath.Join(root, "runtime", "Library", "bin"),
		filepath.Join(root, "runtime", "Scripts"),
	}
	// Create the nvidia dirs in reverse order to prove the output is sorted
	// rather than directory-enumeration order.
	for _, dir := range []string{wantDirs[1], wantDirs[0], wantDirs[2], wantDirs[3], wantDirs[4]} {
		if err := os.MkdirAll(dir, 0o755); err != nil {
			t.Fatalf("mkdir %s: %v", dir, err)
		}
	}

	systemPath := os.Getenv("PATH")
	env := BuildEnv(EnvOptions{
		BackendRoot:   root,
		DataRoot:      filepath.Join(root, ".vsummary"),
		BackendModule: "backend.local.http.server",
	})
	parts := strings.Split(envValue(env, "PATH"), string(os.PathListSeparator))
	if len(parts) < len(wantDirs)+1 {
		t.Fatalf("PATH has %d entries (%q), want at least %d", len(parts), parts, len(wantDirs)+1)
	}
	for i, want := range wantDirs {
		if parts[i] != want {
			t.Fatalf("PATH[%d] = %q, want %q (full PATH: %q)", i, parts[i], want, parts)
		}
	}
	if got := strings.Join(parts[len(wantDirs):], string(os.PathListSeparator)); got != systemPath {
		t.Fatalf("PATH tail = %q, want the inherited system PATH %q", got, systemPath)
	}

	// Stable across calls: same BackendRoot, same PATH.
	again := strings.Split(envValue(BuildEnv(EnvOptions{BackendRoot: root, DataRoot: filepath.Join(root, ".vsummary")}), "PATH"), string(os.PathListSeparator))
	if strings.Join(parts, "\x00") != strings.Join(again, "\x00") {
		t.Fatalf("PATH is not stable across BuildEnv calls:\nfirst:  %q\nsecond: %q", parts, again)
	}
}

func TestMergeEnvOverridesCaseInsensitively(t *testing.T) {
	env := mergeEnv([]string{"localappdata=C:\\old", "KEEP=1"}, map[string]string{
		"LOCALAPPDATA": `D:\new`,
	})
	if got := envValue(env, "LOCALAPPDATA"); got != `D:\new` {
		t.Fatalf("LOCALAPPDATA = %q", got)
	}
	if got := envValue(env, "KEEP"); got != "1" {
		t.Fatalf("KEEP = %q", got)
	}
	count := 0
	for _, kv := range env {
		if strings.HasPrefix(strings.ToLower(kv), "localappdata=") {
			count++
		}
	}
	if count != 1 {
		t.Fatalf("LOCALAPPDATA appears %d times", count)
	}
}

func TestBuildEnvSetsOpenBLASDefaultWithoutOverridingUserValue(t *testing.T) {
	opts := EnvOptions{
		BackendRoot:   `D:\repo`,
		DataRoot:      `D:\repo\.vsummary`,
		BackendModule: "backend.local.http.server",
	}

	// Unset in parent env -> defaults to 1 (disables OpenBLAS worker thread pool)
	// without injecting OMP_NUM_THREADS or MKL_NUM_THREADS.
	t.Setenv("OPENBLAS_NUM_THREADS", "")
	_ = os.Unsetenv("OPENBLAS_NUM_THREADS")
	t.Setenv("OMP_NUM_THREADS", "")
	_ = os.Unsetenv("OMP_NUM_THREADS")
	t.Setenv("MKL_NUM_THREADS", "")
	_ = os.Unsetenv("MKL_NUM_THREADS")

	env := BuildEnv(opts)
	if got := envValue(env, "OPENBLAS_NUM_THREADS"); got != "1" {
		t.Fatalf("OPENBLAS_NUM_THREADS = %q, want 1", got)
	}
	if got := envValue(env, "OMP_NUM_THREADS"); got != "\x00<missing>" {
		t.Fatalf("OMP_NUM_THREADS should not be injected, got %q", got)
	}
	if got := envValue(env, "MKL_NUM_THREADS"); got != "\x00<missing>" {
		t.Fatalf("MKL_NUM_THREADS should not be injected, got %q", got)
	}

	// Explicit user value in parent env must be preserved.
	t.Setenv("OPENBLAS_NUM_THREADS", "4")
	envCustom := BuildEnv(opts)
	if got := envValue(envCustom, "OPENBLAS_NUM_THREADS"); got != "4" {
		t.Fatalf("OPENBLAS_NUM_THREADS = %q, want user override 4", got)
	}
}
