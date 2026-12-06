package runtime

import (
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
)

// PreflightError is a user facing startup diagnostic. Kind names the missing
// runtime, Cause says what was wrong, and Hint tells the user how to fix it.
// Error() always contains both the cause and the hint so the shell's error
// page can print it verbatim.
type PreflightError struct {
	Kind  string
	Cause string
	Hint  string
}

func (e *PreflightError) Error() string {
	kind := strings.TrimSpace(e.Kind)
	if kind == "" {
		kind = "运行时预检失败"
	}
	cause := strings.TrimSpace(e.Cause)
	hint := strings.TrimSpace(e.Hint)
	switch {
	case cause == "" && hint == "":
		return kind
	case hint == "":
		return fmt.Sprintf("%s：%s", kind, cause)
	case cause == "":
		return fmt.Sprintf("%s；修复建议：%s", kind, hint)
	default:
		return fmt.Sprintf("%s：%s；修复建议：%s", kind, cause, hint)
	}
}

const (
	pythonHint = `请安装 Python 3.12+，或使用整合包内置的 runtime\python.exe，或用 --python 显式指定解释器路径`
	mysqlHint  = `请使用整合包内置的 runtime\mysql，或设置环境变量 VSUMMARY_MYSQL_HOME，或用 --mysql-home 指定包含 bin\mysqld.exe 与 share 的 MySQL 8.4 目录`
)

// resolvePython returns the interpreter Start must run.
//
// Order: explicit --python (validated, never silently replaced) ->
// <BackendRoot>\runtime\python.exe -> <BackendRoot>\.venv\Scripts\python.exe ->
// PATH's python.
func resolvePython(opts Options) (string, error) {
	if opts.PythonExplicit {
		return resolveExplicitPython(strings.TrimSpace(opts.Python))
	}

	candidates := []string{
		filepath.Join(opts.BackendRoot, "runtime", "python.exe"),
		filepath.Join(opts.BackendRoot, ".venv", "Scripts", "python.exe"),
	}
	tried := make([]string, 0, len(candidates)+1)
	for _, candidate := range candidates {
		tried = append(tried, candidate)
		if isFile(candidate) {
			return candidate, nil
		}
	}
	if found, err := exec.LookPath("python"); err == nil {
		return found, nil
	}
	tried = append(tried, `PATH 中的 "python"`)
	return "", &PreflightError{
		Kind:  "Python 运行时不可用",
		Cause: "未找到可用的 Python；已尝试：" + strings.Join(tried, "、"),
		Hint:  pythonHint,
	}
}

// resolveExplicitPython validates an explicit --python value. A path value
// (absolute, containing a separator, or starting with ".") must name an
// existing file and is returned verbatim: its runnability is not probed here.
// A bare command name must be findable on PATH and the resolved full path is
// used. A failed explicit value is fatal; it never falls back to the bundled
// runtime, .venv, or PATH's "python".
func resolveExplicitPython(explicit string) (string, error) {
	if explicit == "" {
		return "", &PreflightError{
			Kind:  "Python 运行时不可用",
			Cause: "--python 为空",
			Hint:  pythonHint,
		}
	}
	if !looksLikePythonPath(explicit) {
		found, err := exec.LookPath(explicit)
		if err != nil {
			return "", &PreflightError{
				Kind:  "Python 运行时不可用",
				Cause: fmt.Sprintf("显式 --python \"%s\" 无效：PATH 中找不到该命令", explicit),
				Hint:  pythonHint,
			}
		}
		return found, nil
	}
	if !isFile(explicit) {
		return "", &PreflightError{
			Kind:  "Python 运行时不可用",
			Cause: fmt.Sprintf("显式 --python \"%s\" 无效：文件不存在", explicit),
			Hint:  pythonHint,
		}
	}
	return explicit, nil
}

// looksLikePythonPath reports whether an explicit --python value is a path
// rather than a bare command name to look up on PATH.
func looksLikePythonPath(explicit string) bool {
	return filepath.IsAbs(explicit) ||
		strings.ContainsAny(explicit, `\/`) ||
		strings.HasPrefix(explicit, ".")
}

// resolveMySQLHome returns the MySQL installation root (the directory that
// contains bin\mysqld.exe and share) the backend should manage.
//
// Order: explicit --mysql-home (strictly validated) -> <BackendRoot>\runtime\mysql
// -> VSUMMARY_MYSQL_HOME -> the parent of PATH's mysqld.exe -> the newest
// %ProgramFiles%\MySQL\MySQL Server * that validates.
func resolveMySQLHome(opts Options) (string, error) {
	if explicit := strings.TrimSpace(opts.MySQLHome); explicit != "" {
		if validMySQLHome(explicit) {
			return filepath.Clean(explicit), nil
		}
		return "", &PreflightError{
			Kind:  "MySQL 运行时不可用",
			Cause: fmt.Sprintf("显式 --mysql-home %q 无效（缺少 bin\\mysqld.exe 或 share 目录）", explicit),
			Hint:  mysqlHint,
		}
	}

	var tried []string
	candidates := []struct {
		dir    string
		source string
	}{
		{filepath.Join(opts.BackendRoot, "runtime", "mysql"), "整合包 runtime\\mysql"},
		{os.Getenv("VSUMMARY_MYSQL_HOME"), "环境变量 VSUMMARY_MYSQL_HOME"},
		{mysqlHomeFromPATH("mysqld.exe"), "PATH 中的 mysqld.exe"},
	}
	for _, candidate := range candidates {
		if strings.TrimSpace(candidate.dir) == "" {
			continue
		}
		tried = append(tried, fmt.Sprintf("%s (%s)", candidate.dir, candidate.source))
		if validMySQLHome(candidate.dir) {
			return filepath.Clean(candidate.dir), nil
		}
	}

	for _, dir := range programFilesMySQLHomes() {
		tried = append(tried, fmt.Sprintf("%s (%%ProgramFiles%%\\MySQL)", dir))
		if validMySQLHome(dir) {
			return filepath.Clean(dir), nil
		}
	}

	cause := "未找到 MySQL 8.4 安装"
	if len(tried) > 0 {
		cause += "；已检查：" + strings.Join(tried, "、")
	}
	return "", &PreflightError{
		Kind:  "MySQL 运行时不可用",
		Cause: cause,
		Hint:  mysqlHint,
	}
}

// mysqlHomeFromPATH finds mysqld.exe through PATH; its install root is either
// the executable's own directory (root on PATH) or the parent of the bin
// directory (bin on PATH).
func mysqlHomeFromPATH(name string) string {
	found, err := exec.LookPath(name)
	if err != nil {
		return ""
	}
	exeDir := filepath.Dir(found)
	if validMySQLHome(exeDir) {
		return exeDir
	}
	parent := filepath.Dir(exeDir)
	if validMySQLHome(parent) {
		return parent
	}
	return exeDir
}

// programFilesMySQLHomes returns every %ProgramFiles%\MySQL\MySQL Server *
// directory, newest version first.
func programFilesMySQLHomes() []string {
	programFiles := os.Getenv("ProgramFiles")
	if strings.TrimSpace(programFiles) == "" {
		return nil
	}
	matches, err := filepath.Glob(filepath.Join(programFiles, "MySQL", "MySQL Server *"))
	if err != nil {
		return nil
	}
	dirs := make([]string, 0, len(matches))
	for _, match := range matches {
		if isDir(match) {
			dirs = append(dirs, match)
		}
	}
	sort.SliceStable(dirs, func(i, j int) bool {
		vi := versionParts(filepath.Base(dirs[i]))
		vj := versionParts(filepath.Base(dirs[j]))
		for k := 0; k < len(vi) && k < len(vj); k++ {
			if vi[k] != vj[k] {
				return vi[k] > vj[k]
			}
		}
		if len(vi) != len(vj) {
			return len(vi) > len(vj)
		}
		return dirs[i] > dirs[j]
	})
	return dirs
}

// versionParts extracts the numeric components of a "MySQL Server 8.4"
// style directory name so 8.10 sorts above 8.4.
func versionParts(name string) []int {
	var parts []int
	var current strings.Builder
	flush := func() {
		if current.Len() == 0 {
			return
		}
		n, err := strconv.Atoi(current.String())
		if err == nil {
			parts = append(parts, n)
		}
		current.Reset()
	}
	for _, r := range name {
		if r >= '0' && r <= '9' {
			current.WriteRune(r)
			continue
		}
		flush()
	}
	flush()
	return parts
}

func validMySQLHome(dir string) bool {
	if strings.TrimSpace(dir) == "" {
		return false
	}
	return isFile(filepath.Join(dir, "bin", "mysqld.exe")) && isDir(filepath.Join(dir, "share"))
}

func isFile(path string) bool {
	st, err := os.Stat(path)
	return err == nil && !st.IsDir()
}
