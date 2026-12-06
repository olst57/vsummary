package runtime

import (
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func touchFile(t *testing.T, path string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatalf("mkdir %s: %v", filepath.Dir(path), err)
	}
	if err := os.WriteFile(path, []byte{}, 0o644); err != nil {
		t.Fatalf("write %s: %v", path, err)
	}
}

func makeMySQLHome(t *testing.T, dir string) string {
	t.Helper()
	touchFile(t, filepath.Join(dir, "bin", "mysqld.exe"))
	if err := os.MkdirAll(filepath.Join(dir, "share"), 0o755); err != nil {
		t.Fatalf("mkdir %s: %v", filepath.Join(dir, "share"), err)
	}
	return dir
}

func isolatedOptions(t *testing.T) Options {
	t.Helper()
	t.Setenv("PATH", t.TempDir())
	t.Setenv("VSUMMARY_MYSQL_HOME", "")
	t.Setenv("ProgramFiles", t.TempDir())
	return Options{BackendRoot: t.TempDir()}
}

// requirePreflightError unwraps err as *PreflightError and checks the shared
// Chinese "Python runtime unavailable" kind.
func requirePreflightError(t *testing.T, err error) *PreflightError {
	t.Helper()
	if err == nil {
		t.Fatal("resolvePython succeeded, want a *PreflightError")
	}
	var preflight *PreflightError
	if !errors.As(err, &preflight) {
		t.Fatalf("error type = %T (%v), want *PreflightError", err, err)
	}
	if preflight.Kind != "Python 运行时不可用" {
		t.Fatalf("PreflightError.Kind = %q, want %q", preflight.Kind, "Python 运行时不可用")
	}
	if preflight.Hint != pythonHint {
		t.Fatalf("PreflightError.Hint = %q, want pythonHint", preflight.Hint)
	}
	return preflight
}

func TestResolvePythonExplicitWinsVerbatim(t *testing.T) {
	opts := isolatedOptions(t)
	// A bundled runtime exists, but the explicit value must not be replaced
	// by it. The explicit file intentionally is an empty, non-runnable file:
	// preflight only checks existence, not whether it can actually run.
	touchFile(t, filepath.Join(opts.BackendRoot, "runtime", "python.exe"))
	explicit := filepath.Join(t.TempDir(), "custom-python.exe")
	touchFile(t, explicit)
	opts.Python = explicit
	opts.PythonExplicit = true

	got, err := resolvePython(opts)
	if err != nil {
		t.Fatalf("resolvePython: %v", err)
	}
	if got != explicit {
		t.Fatalf("resolvePython = %q, want the explicit --python %q", got, opts.Python)
	}
}

func TestResolvePythonExplicitAbsoluteMissingIsFatal(t *testing.T) {
	opts := isolatedOptions(t)
	// The bundled runtime and PATH python exist; a broken explicit --python
	// must still be fatal instead of falling back to either of them.
	touchFile(t, filepath.Join(opts.BackendRoot, "runtime", "python.exe"))
	binDir := t.TempDir()
	touchFile(t, filepath.Join(binDir, "python.exe"))
	t.Setenv("PATH", binDir)

	missing := filepath.Join(t.TempDir(), "nope", "python.exe")
	opts.Python = missing
	opts.PythonExplicit = true

	_, err := resolvePython(opts)
	requirePreflightError(t, err)
	msg := err.Error()
	for _, want := range []string{"--python", missing, "文件不存在", "修复建议"} {
		if !strings.Contains(msg, want) {
			t.Fatalf("error %q missing %q", msg, want)
		}
	}
	if strings.Contains(msg, "PATH 中找不到") {
		t.Fatalf("path error %q must be reported as a missing file, not a PATH lookup", msg)
	}
}

func TestResolvePythonExplicitRelativePathMissingIsFatal(t *testing.T) {
	opts := isolatedOptions(t)
	explicit := filepath.Join(".", "nope", "python.exe")
	if _, statErr := os.Stat(explicit); statErr == nil {
		t.Skipf("%s unexpectedly exists in the test working directory", explicit)
	}
	opts.Python = explicit
	opts.PythonExplicit = true

	_, err := resolvePython(opts)
	requirePreflightError(t, err)
	msg := err.Error()
	for _, want := range []string{"--python", explicit, "文件不存在"} {
		if !strings.Contains(msg, want) {
			t.Fatalf("error %q missing %q", msg, want)
		}
	}
}

func TestResolvePythonExplicitBareNameMissingIsFatal(t *testing.T) {
	opts := isolatedOptions(t)
	opts.Python = "vsummary-no-such-python-4f2c"
	opts.PythonExplicit = true
	// isolatedOptions points PATH at an empty directory, so the lookup fails.

	_, err := resolvePython(opts)
	requirePreflightError(t, err)
	msg := err.Error()
	for _, want := range []string{"--python", "vsummary-no-such-python-4f2c", "PATH"} {
		if !strings.Contains(msg, want) {
			t.Fatalf("error %q missing %q", msg, want)
		}
	}
	if strings.Contains(msg, "文件不存在") {
		t.Fatalf("bare-name error %q must be reported as a PATH lookup failure", msg)
	}
}

func TestResolvePythonExplicitBareNameUsesPATHResolution(t *testing.T) {
	opts := isolatedOptions(t)
	binDir := t.TempDir()
	python := filepath.Join(binDir, "python.exe")
	touchFile(t, python)
	t.Setenv("PATH", binDir)
	opts.Python = "python"
	opts.PythonExplicit = true

	got, err := resolvePython(opts)
	if err != nil {
		t.Fatalf("resolvePython: %v", err)
	}
	if !strings.EqualFold(got, python) {
		t.Fatalf("resolvePython = %q, want the resolved PATH path %q", got, python)
	}
}

func TestResolvePythonBundledRuntimeBeforeVenv(t *testing.T) {
	opts := isolatedOptions(t)
	bundled := filepath.Join(opts.BackendRoot, "runtime", "python.exe")
	venv := filepath.Join(opts.BackendRoot, ".venv", "Scripts", "python.exe")
	touchFile(t, venv)
	touchFile(t, bundled)

	got, err := resolvePython(opts)
	if err != nil {
		t.Fatalf("resolvePython: %v", err)
	}
	if got != bundled {
		t.Fatalf("resolvePython = %q, want bundled runtime %q", got, bundled)
	}
}

func TestResolvePythonVenvFallback(t *testing.T) {
	opts := isolatedOptions(t)
	venv := filepath.Join(opts.BackendRoot, ".venv", "Scripts", "python.exe")
	touchFile(t, venv)

	got, err := resolvePython(opts)
	if err != nil {
		t.Fatalf("resolvePython: %v", err)
	}
	if got != venv {
		t.Fatalf("resolvePython = %q, want venv %q", got, venv)
	}
}

func TestResolvePythonPATHFallback(t *testing.T) {
	opts := isolatedOptions(t)
	binDir := t.TempDir()
	python := filepath.Join(binDir, "python.exe")
	touchFile(t, python)
	t.Setenv("PATH", binDir)

	got, err := resolvePython(opts)
	if err != nil {
		t.Fatalf("resolvePython: %v", err)
	}
	if !strings.EqualFold(got, python) {
		t.Fatalf("resolvePython = %q, want PATH python %q", got, python)
	}
}

func TestResolvePythonMissingReturnsChinesePreflightError(t *testing.T) {
	opts := isolatedOptions(t)
	_, err := resolvePython(opts)
	if err == nil {
		t.Fatal("resolvePython succeeded with no interpreter, want an error")
	}
	var preflight *PreflightError
	if !errors.As(err, &preflight) {
		t.Fatalf("error type = %T, want *PreflightError", err)
	}
	msg := err.Error()
	for _, want := range []string{"Python", "未找到", "修复建议"} {
		if !strings.Contains(msg, want) {
			t.Fatalf("error %q missing %q", msg, want)
		}
	}
	if !strings.Contains(msg, filepath.Join(opts.BackendRoot, "runtime", "python.exe")) {
		t.Fatalf("error %q does not list the bundled path it tried", msg)
	}
}

func TestResolveMySQLExplicitValid(t *testing.T) {
	opts := isolatedOptions(t)
	home := makeMySQLHome(t, filepath.Join(t.TempDir(), "mysql"))
	opts.MySQLHome = home

	got, err := resolveMySQLHome(opts)
	if err != nil {
		t.Fatalf("resolveMySQLHome: %v", err)
	}
	if got != home {
		t.Fatalf("resolveMySQLHome = %q, want explicit %q", got, home)
	}
}

func TestResolveMySQLExplicitInvalidIsFatal(t *testing.T) {
	opts := isolatedOptions(t)
	// A bundled, env and PATH candidate all exist, but an explicit
	// --mysql-home must never be silently replaced.
	makeMySQLHome(t, filepath.Join(opts.BackendRoot, "runtime", "mysql"))
	opts.MySQLHome = t.TempDir()

	_, err := resolveMySQLHome(opts)
	if err == nil {
		t.Fatal("resolveMySQLHome accepted an invalid explicit --mysql-home")
	}
	var preflight *PreflightError
	if !errors.As(err, &preflight) {
		t.Fatalf("error type = %T, want *PreflightError", err)
	}
	if !strings.Contains(err.Error(), "--mysql-home") || !strings.Contains(err.Error(), "修复建议") {
		t.Fatalf("error %q must mention --mysql-home and a fix hint", err)
	}
}

func TestResolveMySQLBundledRuntimeBeforeEnv(t *testing.T) {
	opts := isolatedOptions(t)
	bundled := makeMySQLHome(t, filepath.Join(opts.BackendRoot, "runtime", "mysql"))
	envHome := makeMySQLHome(t, filepath.Join(t.TempDir(), "env-mysql"))
	t.Setenv("VSUMMARY_MYSQL_HOME", envHome)

	got, err := resolveMySQLHome(opts)
	if err != nil {
		t.Fatalf("resolveMySQLHome: %v", err)
	}
	if got != bundled {
		t.Fatalf("resolveMySQLHome = %q, want bundled %q before env %q", got, bundled, envHome)
	}
}

func TestResolveMySQLEnvFallback(t *testing.T) {
	opts := isolatedOptions(t)
	envHome := makeMySQLHome(t, filepath.Join(t.TempDir(), "env-mysql"))
	t.Setenv("VSUMMARY_MYSQL_HOME", envHome)

	got, err := resolveMySQLHome(opts)
	if err != nil {
		t.Fatalf("resolveMySQLHome: %v", err)
	}
	if got != envHome {
		t.Fatalf("resolveMySQLHome = %q, want VSUMMARY_MYSQL_HOME %q", got, envHome)
	}
}

func TestResolveMySQLPATHLookup(t *testing.T) {
	opts := isolatedOptions(t)
	home := makeMySQLHome(t, filepath.Join(t.TempDir(), "mysql"))
	t.Setenv("PATH", filepath.Join(home, "bin"))

	got, err := resolveMySQLHome(opts)
	if err != nil {
		t.Fatalf("resolveMySQLHome: %v", err)
	}
	if got != home {
		t.Fatalf("resolveMySQLHome = %q, want PATH install root %q", got, home)
	}
}

func TestResolveMySQLProgramFilesPicksNewestValid(t *testing.T) {
	opts := isolatedOptions(t)
	programFiles := t.TempDir()
	t.Setenv("ProgramFiles", programFiles)
	old := makeMySQLHome(t, filepath.Join(programFiles, "MySQL", "MySQL Server 8.4"))
	newest := makeMySQLHome(t, filepath.Join(programFiles, "MySQL", "MySQL Server 8.10"))
	// Newer name but missing share: must be skipped, not selected.
	touchFile(t, filepath.Join(programFiles, "MySQL", "MySQL Server 9.0", "bin", "mysqld.exe"))

	got, err := resolveMySQLHome(opts)
	if err != nil {
		t.Fatalf("resolveMySQLHome: %v", err)
	}
	if got != newest {
		t.Fatalf("resolveMySQLHome = %q, want newest valid %q (not %q)", got, newest, old)
	}
}

func TestResolveMySQLMissingReturnsChinesePreflightError(t *testing.T) {
	opts := isolatedOptions(t)
	_, err := resolveMySQLHome(opts)
	if err == nil {
		t.Fatal("resolveMySQLHome succeeded with no MySQL home, want an error")
	}
	var preflight *PreflightError
	if !errors.As(err, &preflight) {
		t.Fatalf("error type = %T, want *PreflightError", err)
	}
	msg := err.Error()
	for _, want := range []string{"MySQL", "未找到", "修复建议", "VSUMMARY_MYSQL_HOME"} {
		if !strings.Contains(msg, want) {
			t.Fatalf("error %q missing %q", msg, want)
		}
	}
}

func TestVersionPartsSortsNumeric(t *testing.T) {
	eightFour := versionParts("MySQL Server 8.4")
	eightTen := versionParts("MySQL Server 8.10")
	if len(eightFour) != 2 || len(eightTen) != 2 {
		t.Fatalf("versionParts = %v / %v, want two components each", eightFour, eightTen)
	}
	if eightTen[1] <= eightFour[1] {
		t.Fatalf("8.10 must sort above 8.4, got %v vs %v", eightTen, eightFour)
	}
}
