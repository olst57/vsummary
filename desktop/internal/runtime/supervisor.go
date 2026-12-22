// Package runtime starts and reaps the Python backend process.
package runtime

import (
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"vsummary/desktop/internal/config"
)

// Options describes one backend process.
type Options struct {
	Python           string
	PythonExplicit   bool
	BackendModule    string
	BackendRoot      string
	DataRoot         string
	Port             int
	MySQLHome        string
	DesktopExe       string
	OrigLocalAppData string
	Ring             *config.Ring
}

// Supervisor owns a single backend process and its Job Object.
type Supervisor struct {
	opts Options

	opMu     sync.Mutex
	mu       sync.Mutex
	starting bool
	cmd      *exec.Cmd
	job      *jobObject
	log      *config.Logger
	done     chan struct{}
	stdin    io.WriteCloser
	waitErr  error
	python   string
	mysql    string

	closeJobOnce sync.Once
	closeLogOnce sync.Once
}

// New returns a single-use supervisor.
func New(opts Options) *Supervisor {
	return &Supervisor{opts: opts}
}

// Args returns the Python command line (tests use it too).
func (s *Supervisor) Args() []string {
	s.mu.Lock()
	mysqlHome := s.mysql
	s.mu.Unlock()
	if mysqlHome == "" {
		mysqlHome = filepath.Join(s.opts.BackendRoot, "runtime", "mysql")
	}
	return []string{
		"-m", s.opts.BackendModule,
		"--host", "127.0.0.1",
		"--port", strconv.Itoa(s.opts.Port),
		"--managed-mysql-home", mysqlHome,
		"--managed-data-root", s.opts.DataRoot,
	}
}

// Start launches the backend, puts it in a kill-on-close Job Object and
// begins draining its stdout/stderr.
func (s *Supervisor) Start() error {
	s.opMu.Lock()
	defer s.opMu.Unlock()

	s.mu.Lock()
	if s.starting || s.cmd != nil {
		s.mu.Unlock()
		return errors.New("backend already started")
	}
	s.starting = true
	s.mu.Unlock()

	fail := func(err error) error {
		s.mu.Lock()
		s.starting = false
		s.mu.Unlock()
		return err
	}

	python, err := resolvePython(s.opts)
	if err != nil {
		return fail(err)
	}
	mysqlHome := filepath.Join(s.opts.BackendRoot, "runtime", "mysql")
	if s.opts.BackendModule != "fake_backend" {
		// Only the real backend needs MySQL; fake_backend must stay runnable
		// on machines without a MySQL install.
		if resolved, err := resolveMySQLHome(s.opts); err != nil {
			return fail(err)
		} else {
			mysqlHome = resolved
		}
	} else if s.opts.MySQLHome != "" {
		mysqlHome = filepath.Clean(s.opts.MySQLHome)
	}

	job, err := createKillOnCloseJob()
	if err != nil {
		return fail(fmt.Errorf("create job object: %w", err))
	}

	log, err := config.NewLogger(filepath.Join(s.opts.DataRoot, "logs", "backend.log"), s.opts.Ring)
	if err != nil {
		_ = job.close()
		return fail(fmt.Errorf("open backend log: %w", err))
	}

	s.mu.Lock()
	s.python, s.mysql = python, mysqlHome
	s.mu.Unlock()

	cmd := exec.Command(python, s.Args()...)
	cmd.Dir = s.opts.BackendRoot
	cmd.Env = BuildEnv(EnvOptions{
		BackendRoot:      s.opts.BackendRoot,
		DataRoot:         s.opts.DataRoot,
		OrigLocalAppData: s.opts.OrigLocalAppData,
		DesktopExe:       s.opts.DesktopExe,
		BackendModule:    s.opts.BackendModule,
	})
	cmd.SysProcAttr = sysProcAttr()
	cmd.Stdout = log
	cmd.Stderr = log

	stdin, err := cmd.StdinPipe()
	if err != nil {
		log.Printf("backend: stdin pipe: %v", err)
		_ = log.Close()
		_ = job.close()
		return fail(fmt.Errorf("open backend stdin pipe: %w", err))
	}

	if err := cmd.Start(); err != nil {
		_ = stdin.Close()
		log.Printf("backend: start failed: %v", err)
		_ = log.Close()
		_ = job.close()
		return fail(fmt.Errorf("start %s: %w", python, err))
	}
	pid := cmd.Process.Pid
	if err := job.assign(pid); err != nil {
		_ = stdin.Close()
		log.Printf("backend: AssignProcessToJobObject failed: %v", err)
		_ = cmd.Process.Kill()
		_ = cmd.Wait()
		_ = log.Close()
		_ = job.close()
		return fail(fmt.Errorf("assign backend to job object: %w", err))
	}
	// The process is still suspended here, so no backend child can exist
	// outside the Job Object. Log before resuming to make that ordering
	// visible in backend.log.
	log.Printf("backend: started pid=%d port=%d module=%s python=%s mysql=%s (suspended; job assigned)",
		pid, s.opts.Port, s.opts.BackendModule, python, mysqlHome)
	if err := resumeProcess(pid); err != nil {
		_ = stdin.Close()
		log.Printf("backend: resume failed: %v", err)
		_ = cmd.Process.Kill()
		_ = cmd.Wait()
		_ = log.Close()
		_ = job.close()
		return fail(fmt.Errorf("resume backend: %w", err))
	}
	log.Printf("backend: resumed pid=%d", pid)

	done := make(chan struct{})
	s.mu.Lock()
	s.cmd, s.job, s.log, s.done, s.stdin = cmd, job, log, done, stdin
	s.starting = false
	s.mu.Unlock()

	go func() {
		err := cmd.Wait()
		s.mu.Lock()
		s.waitErr = err
		s.mu.Unlock()
		if err != nil {
			log.Printf("backend: pid=%d exited: %v", pid, err)
		} else {
			log.Printf("backend: pid=%d exited: code 0", pid)
		}
		// Release handles even when the process exits unexpectedly without Shutdown().
		s.closeStdin()
		s.closeJob()
		s.closeLog()
		close(done)
	}()
	return nil
}

// Exited reports whether the process has already terminated.
func (s *Supervisor) Exited() bool {
	s.mu.Lock()
	done := s.done
	s.mu.Unlock()
	if done == nil {
		return false
	}
	select {
	case <-done:
		return true
	default:
		return false
	}
}

// ExitErr returns the error Wait reported, if any.
func (s *Supervisor) ExitErr() error {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.waitErr
}

// Shutdown asks the process to stop for up to grace, then kills the whole
// tree through the Job Object.
//
// The zero-console graceful path is the stdin control channel: the child was
// started with stdin as a pipe and VSUMMARY_SHUTDOWN_ON_STDIN_EOF=1, so a
// "shutdown\n" line followed by closing the write end makes the Python side
// shut down cleanly. os.Interrupt is only used as the old fallback when no
// stdin pipe exists (it is a no-op for a Windows child without a console).
func (s *Supervisor) Shutdown(grace time.Duration) {
	s.opMu.Lock()
	defer s.opMu.Unlock()

	s.mu.Lock()
	cmd, done, stdin := s.cmd, s.done, s.stdin
	s.stdin = nil
	s.mu.Unlock()
	if cmd == nil || cmd.Process == nil {
		if stdin != nil {
			_ = stdin.Close()
		}
		return
	}
	if done != nil {
		select {
		case <-done:
			if stdin != nil {
				_ = stdin.Close()
			}
			s.closeJob()
			s.closeLog()
			return
		default:
		}
	}
	if stdin != nil {
		if _, err := io.WriteString(stdin, "shutdown\n"); err != nil {
			s.logf("backend: write shutdown to stdin: %v (closing pipe still delivers EOF)", err)
		}
		if err := stdin.Close(); err != nil {
			s.logf("backend: close backend stdin: %v", err)
		}
	} else if err := cmd.Process.Signal(os.Interrupt); err != nil {
		s.logf("backend: interrupt signal: %v (expected on Windows without a console)", err)
	}
	if done != nil {
		timer := time.NewTimer(grace)
		defer timer.Stop()
		select {
		case <-done:
			s.closeJob()
			s.closeLog()
			return
		case <-timer.C:
			s.logf("backend: shutdown timed out after %s; killing tree", grace)
		}
	}
	s.Kill()
}

// Kill closes the Job Object (killing the whole tree) and kills the direct
// child as a fallback, then waits for it.
func (s *Supervisor) Kill() {
	s.mu.Lock()
	cmd, done := s.cmd, s.done
	s.mu.Unlock()
	if cmd == nil {
		return
	}

	s.closeStdin()
	s.closeJob()
	if cmd != nil && cmd.Process != nil {
		_ = cmd.Process.Kill()
	}
	if done != nil {
		select {
		case <-done:
		case <-time.After(5 * time.Second):
		}
	}
	s.closeLog()
}

func (s *Supervisor) closeStdin() {
	s.mu.Lock()
	stdin := s.stdin
	s.stdin = nil
	s.mu.Unlock()
	if stdin != nil {
		_ = stdin.Close()
	}
}

func (s *Supervisor) closeJob() {
	s.closeJobOnce.Do(func() {
		s.mu.Lock()
		job := s.job
		s.job = nil
		s.mu.Unlock()
		if job != nil {
			if err := job.close(); err != nil {
				s.logf("backend: close job: %v", err)
			}
		}
	})
}

func (s *Supervisor) closeLog() {
	s.closeLogOnce.Do(func() {
		s.mu.Lock()
		log := s.log
		s.log = nil
		s.mu.Unlock()
		if log != nil {
			_ = log.Close()
		}
	})
}

func (s *Supervisor) logf(format string, args ...any) {
	s.mu.Lock()
	log := s.log
	s.mu.Unlock()
	if log != nil {
		log.Printf(format, args...)
	}
}

// EnvOptions feeds BuildEnv.
type EnvOptions struct {
	BackendRoot      string
	DataRoot         string
	OrigLocalAppData string
	DesktopExe       string
	BackendModule    string
}

// BuildEnv returns the backend environment: snippet paths and all mutable
// state point into the project, while LOCALAPPDATA is restored to the
// system value for browser-profile readers.
func BuildEnv(o EnvOptions) []string {
	hfHome := filepath.Join(o.DataRoot, "cache", "huggingface")
	overrides := map[string]string{
		"PYTHONPATH":                     pythonPath(o),
		"VSUMMARY_DATA":                  o.DataRoot,
		"HF_HOME":                        hfHome,
		"HUGGINGFACE_HUB_CACHE":          filepath.Join(hfHome, "hub"),
		"VSUMMARY_DESKTOP_PID":           strconv.Itoa(os.Getpid()),
		"VSUMMARY_DESKTOP_EXE":           o.DesktopExe,
		"VSUMMARY_SHUTDOWN_ON_STDIN_EOF": "1",
		"TMP":                            filepath.Join(o.DataRoot, "temp"),
		"TEMP":                           filepath.Join(o.DataRoot, "temp"),
		"LOCALAPPDATA":                   o.OrigLocalAppData,
		"PYTHONDONTWRITEBYTECODE":        "1",
		"PYTHONUNBUFFERED":               "1",
		"PYTHONUTF8":                     "1",
		"PYTHONIOENCODING":               "utf-8:replace",
	}
	if _, exists := os.LookupEnv("OPENBLAS_NUM_THREADS"); !exists {
		overrides["OPENBLAS_NUM_THREADS"] = "1"
	}
	overrides["PATH"] = backendPATH(o.BackendRoot)
	return mergeEnv(os.Environ(), overrides)
}

func pythonPath(o EnvOptions) string {
	parts := []string{filepath.Join(o.BackendRoot, "src")}
	if o.BackendModule == "fake_backend" {
		parts = append(parts, filepath.Join(o.BackendRoot, "desktop", "testdata"))
	}
	return strings.Join(parts, string(os.PathListSeparator))
}

// backendPATH mirrors scripts/package/start.bat.tpl: CUDA runtime DLL dirs
// (runtime\Lib\site-packages\nvidia\*\bin, stable-sorted) come first, then the
// bundled runtime dirs, then the inherited system PATH.
func backendPATH(root string) string {
	dirs := nvidiaBinDirs(root)
	for _, rel := range []string{"runtime", filepath.Join("runtime", "Library", "bin"), filepath.Join("runtime", "Scripts")} {
		dirs = append(dirs, filepath.Join(root, rel))
	}
	if existing := os.Getenv("PATH"); existing != "" {
		dirs = append(dirs, existing)
	}
	return strings.Join(dirs, string(os.PathListSeparator))
}

// nvidiaBinDirs returns runtime\Lib\site-packages\nvidia\*\bin directories in
// a stable (lexicographic) order so PATH is reproducible across runs.
func nvidiaBinDirs(root string) []string {
	matches, err := filepath.Glob(filepath.Join(root, "runtime", "Lib", "site-packages", "nvidia", "*", "bin"))
	if err != nil {
		return nil
	}
	dirs := make([]string, 0, len(matches))
	for _, dir := range matches {
		if isDir(dir) {
			dirs = append(dirs, dir)
		}
	}
	sort.Strings(dirs)
	return dirs
}

func isDir(path string) bool {
	st, err := os.Stat(path)
	return err == nil && st.IsDir()
}

// mergeEnv replaces keys case-insensitively, as Windows does.
func mergeEnv(base []string, overrides map[string]string) []string {
	canonical := make(map[string]string, len(overrides))
	for k := range overrides {
		canonical[strings.ToLower(k)] = k
	}
	out := make([]string, 0, len(base)+len(overrides))
	seen := make(map[string]bool, len(overrides))
	for _, kv := range base {
		k, _, ok := strings.Cut(kv, "=")
		if !ok {
			continue
		}
		lower := strings.ToLower(k)
		if name, replaced := canonical[lower]; replaced {
			out = append(out, name+"="+overrides[name])
			seen[lower] = true
			continue
		}
		out = append(out, kv)
	}
	for lower, name := range canonical {
		if !seen[lower] {
			out = append(out, name+"="+overrides[name])
		}
	}
	return out
}
