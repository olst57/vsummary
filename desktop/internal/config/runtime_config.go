// Package config parses the POC command line and owns the project-local
// runtime directories, logging and port selection.
package config

import (
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"
)

// Brand is the product name the spec's placeholders resolve to.
const Brand = "vsummary"

// AppName is the mygo application name; it also names the WebView2 folder.
// Release builds override it with -ldflags -X.
var AppName = Brand + "-POC"

// AppTitle is the main window title.
// Release builds override it with -ldflags -X.
var AppTitle = Brand + " Desktop POC"

// AppVersion is the POC version string.
// Release builds override it with -ldflags -X.
var AppVersion = "0.1.0-poc"

// Mode is how the shell obtains its origin.
type Mode string

// Startup modes.
const (
	ModeMock          Mode = "mock"
	ModeAttach        Mode = "attach"
	ModeLaunchBackend Mode = "launch-backend"
)

// subdirs are the project-local runtime directories created before mygo runs.
var subdirs = []string{
	"appdata", "localappdata", "userdata", "cache",
	"logs", "temp", "downloads", "webview2",
}

// Options is the parsed command line plus the environment snapshot taken
// before the Go process redirects its own environment.
type Options struct {
	Mode           Mode
	Port           int
	AttachURL      string
	StartupURL     string
	BackendRoot    string
	BackendModule  string
	VideoFile      string
	Python         string
	PythonExplicit bool
	MySQLHome      string
	NoTray         bool
	DataRoot       string
	RepoRoot       string
	ExitAfter      time.Duration
	DesktopExe     string

	// LaunchPaths holds positional arguments the OS passed when the app was
	// started for a file ("open with" or a file association). The flag parser
	// stops at the first positional argument, so these must all be trailing
	// and must not look like flags. The shell resolves and forwards them to
	// the page as a "launch" file drop.
	LaunchPaths []string

	// OrigLocalAppData is the value of LOCALAPPDATA before ApplyProcessEnv.
	// The Python backend gets it back so browser-profile readers keep working.
	OrigLocalAppData string
}

// ParseArgs parses args. exePath is os.Executable(), used to find the repo.
func ParseArgs(args []string, exePath string) (*Options, error) {
	fs := flag.NewFlagSet("vsummary-desktop", flag.ContinueOnError)
	fs.SetOutput(io.Discard)

	mock := fs.Bool("mock", false, "serve the mock origin in-process")
	attachURL := fs.String("attach-url", "", "load an already running origin")
	launchBackend := fs.Bool("launch-backend", false, "start the Python backend")
	backendRoot := fs.String("backend-root", "", "repository root given to the backend")
	backendModule := fs.String("backend-module", "backend.local.http.server", "Python module to run")
	port := fs.Int("port", 4173, "preferred loopback port")
	videoFile := fs.String("video-file", "", "video file served at /mock/video")
	mockVideo := fs.String("mock-video", "", "alias of --video-file")
	python := fs.String("python", "python", "Python executable")
	mysqlHome := fs.String("mysql-home", "", "MySQL home (default: auto-detect)")
	noTray := fs.Bool("no-tray", false, "do not create a tray icon")
	dataRoot := fs.String("data-root", "", "data directory (default <repo>\\.vsummary)")
	exitAfter := fs.Int("exit-after", 0, "quit automatically after N seconds (tests only)")

	if err := fs.Parse(args); err != nil {
		return nil, err
	}
	// Positional arguments are media paths forwarded by the OS ("open with",
	// file associations). A flag-shaped one means a misplaced option, which
	// stays a usage error.
	launchPaths := make([]string, 0, fs.NArg())
	for _, arg := range fs.Args() {
		if strings.HasPrefix(arg, "-") {
			return nil, fmt.Errorf("unexpected argument: %q", arg)
		}
		launchPaths = append(launchPaths, arg)
	}
	pythonExplicit := false
	modeExplicit := false
	fs.Visit(func(f *flag.Flag) {
		switch f.Name {
		case "python":
			pythonExplicit = true
		case "mock", "attach-url", "launch-backend":
			modeExplicit = true
		}
	})

	modes := 0
	for _, on := range []bool{*mock, *launchBackend, *attachURL != ""} {
		if on {
			modes++
		}
	}
	if modes > 1 {
		return nil, errors.New("choose exactly one of --mock, --attach-url or --launch-backend")
	}

	if *port < 0 || *port > 65535 {
		return nil, fmt.Errorf("invalid --port %d", *port)
	}
	if *exitAfter < 0 {
		return nil, errors.New("--exit-after must not be negative")
	}

	repo := RepoRoot(exePath)
	root := *dataRoot
	if root == "" {
		root = filepath.Join(repo, ".vsummary")
	} else if !filepath.IsAbs(root) {
		root = filepath.Join(mustGetwd(), root)
	}
	root = filepath.Clean(root)

	video := *videoFile
	if video == "" {
		video = *mockVideo
	}
	backend := *backendRoot
	if backend == "" {
		backend = repo
	} else if !filepath.IsAbs(backend) {
		backend = filepath.Join(mustGetwd(), backend)
	}
	backend = filepath.Clean(backend)

	selected := ModeMock
	switch {
	case *attachURL != "":
		selected = ModeAttach
	case *launchBackend:
		selected = ModeLaunchBackend
	case !modeExplicit:
		selected = DetectDefaultMode(exePath, backend)
	}

	mysql := *mysqlHome
	if mysql != "" && !filepath.IsAbs(mysql) {
		mysql = filepath.Join(mustGetwd(), mysql)
	}
	mysql = filepath.Clean(mysql)
	if mysql == "." {
		mysql = ""
	}

	return &Options{
		Mode:           selected,
		Port:           *port,
		AttachURL:      *attachURL,
		BackendRoot:    backend,
		BackendModule:  *backendModule,
		VideoFile:      video,
		Python:         *python,
		PythonExplicit: pythonExplicit,
		MySQLHome:      mysql,
		NoTray:         *noTray,
		DataRoot:       root,
		RepoRoot:       repo,
		ExitAfter:      time.Duration(*exitAfter) * time.Second,
		LaunchPaths:    launchPaths,
	}, nil
}

func mustGetwd() string {
	wd, err := os.Getwd()
	if err != nil {
		return "."
	}
	return wd
}

// DetectDefaultMode returns the mode for an argument-less launch. An
// integrated pack ships runtime\python.exe and src\backend next to the exe,
// so double-clicking VSummary.exe starts the managed backend instead of the
// development mock. Anything else keeps the POC default.
func DetectDefaultMode(exePath, backendRoot string) Mode {
	if exePath != "" && hasPackRuntime(filepath.Dir(exePath)) {
		return ModeLaunchBackend
	}
	if backendRoot != "" && hasPackRuntime(backendRoot) {
		return ModeLaunchBackend
	}
	return ModeMock
}

func hasPackRuntime(dir string) bool {
	if dir == "" {
		return false
	}
	python := filepath.Join(dir, "runtime", "python.exe")
	if st, err := os.Stat(python); err != nil || st.IsDir() {
		return false
	}
	backend := filepath.Join(dir, "src", "backend")
	if st, err := os.Stat(backend); err != nil || !st.IsDir() {
		return false
	}
	return true
}

// isIntegratedPackRoot reports whether dir is the root of an extracted
// release (runtime + backend) rather than a source checkout.
func isIntegratedPackRoot(dir string) bool {
	if !hasPackRuntime(dir) {
		return false
	}
	if _, err := os.Stat(filepath.Join(dir, "desktop", "go.mod")); err == nil {
		return false
	}
	return true
}

// RepoRoot finds the repository root. A dist/<exe> layout means the parent
// of dist only when it is this repository; otherwise walk up looking for
// desktop/go.mod with module vsummary/desktop, then the cwd.
func RepoRoot(exePath string) string {
	if exePath != "" {
		dir := filepath.Dir(exePath)
		// A release exe sits directly in the integrated pack root. Its cwd
		// can be System32 or the desktop, so it must never fall through to
		// the cwd branch.
		if isIntegratedPackRoot(dir) {
			return dir
		}
		if strings.EqualFold(filepath.Base(dir), "dist") {
			parent := filepath.Dir(dir)
			if st, err := os.Stat(parent); err == nil && st.IsDir() {
				// <repo>/dist/<exe>: parent is the repo.
				if isRepoRoot(parent) {
					return parent
				}
				// <repo>/desktop/dist/<exe>: parent is desktop.
				if isRepoRoot(filepath.Dir(parent)) {
					return filepath.Dir(parent)
				}
			}
		}
		if root, ok := findRepoUpward(dir); ok {
			return root
		}
	}
	if root, ok := findRepoUpward(mustGetwd()); ok {
		return root
	}
	return mustGetwd()
}

// isRepoRoot reports whether dir is the root of this repository, identified
// by desktop/go.mod declaring module vsummary/desktop.
func isRepoRoot(dir string) bool {
	data, err := os.ReadFile(filepath.Join(dir, "desktop", "go.mod"))
	if err != nil {
		return false
	}
	return strings.Contains(string(data), "module vsummary/desktop")
}

func findRepoUpward(start string) (string, bool) {
	dir := start
	for i := 0; i < 5; i++ {
		if isRepoRoot(dir) {
			return dir, true
		}
		parent := filepath.Dir(dir)
		if parent == dir {
			break
		}
		dir = parent
	}
	return "", false
}

// Subdir returns <dataRoot>/<name>.
func Subdir(dataRoot, name string) string {
	return filepath.Join(dataRoot, name)
}

// PrepareDirs creates the data root and every runtime subdirectory.
func PrepareDirs(dataRoot string) error {
	for _, name := range append([]string{""}, subdirs...) {
		dir := Subdir(dataRoot, name)
		if err := os.MkdirAll(dir, 0o755); err != nil {
			return fmt.Errorf("create %s: %w", dir, err)
		}
	}
	return nil
}

// ApplyProcessEnv redirects the Go process (and its children) into the
// project. LOCALAPPDATA must be redirected because mygo's WebView2
// environment hard-codes os.Getenv("LOCALAPPDATA")/<AppName>/WebView2.
func ApplyProcessEnv(dataRoot string) error {
	values := map[string]string{
		"LOCALAPPDATA":              Subdir(dataRoot, "localappdata"),
		"WEBVIEW2_USER_DATA_FOLDER": Subdir(dataRoot, "webview2"),
		"TMP":                       Subdir(dataRoot, "temp"),
		"TEMP":                      Subdir(dataRoot, "temp"),
	}
	for k, v := range values {
		if err := os.Setenv(k, v); err != nil {
			return fmt.Errorf("set %s: %w", k, err)
		}
	}
	return nil
}

// ListenMock binds the mock server. It prefers port and falls back to
// 127.0.0.1:0 when the port is taken. The listener is returned kept open.
func ListenMock(port int) (net.Listener, int, error) {
	ln, err := net.Listen("tcp", net.JoinHostPort("127.0.0.1", strconv.Itoa(port)))
	if err == nil {
		return ln, portOf(ln), nil
	}
	ln, err = net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		return nil, 0, err
	}
	return ln, portOf(ln), nil
}

// ProbePort returns the port the backend may use: the preferred one when it
// is free, otherwise an ephemeral one. The probe listener is closed before
// returning so the Python process can bind it.
func ProbePort(port int) (int, error) {
	ln, err := net.Listen("tcp", net.JoinHostPort("127.0.0.1", strconv.Itoa(port)))
	if err != nil {
		ln, err = net.Listen("tcp", "127.0.0.1:0")
		if err != nil {
			return 0, err
		}
	}
	actual := portOf(ln)
	if err := ln.Close(); err != nil {
		return 0, err
	}
	return actual, nil
}

// PortSelection is the result of SelectPort: the port the caller asked for
// and the one that can actually be used, plus a human readable explanation
// when they differ.
type PortSelection struct {
	PreferredPort  int
	ActualPort     int
	FallbackReason string
}

// SelectPort returns the preferred loopback port when it is free and an
// ephemeral loopback port otherwise. It never returns an error: when even the
// ephemeral bind fails, ActualPort is 0 and FallbackReason explains why.
//
// When the preferred port is taken, a short (<=500ms) health probe against
// http://127.0.0.1:<preferred>/api/health tells a likely VSummary instance
// apart from an unknown program; either way the reason is recorded so the
// diagnostics page can warn that the Chrome extension / MCP address changed.
func SelectPort(preferred int) PortSelection {
	sel := PortSelection{PreferredPort: preferred, ActualPort: preferred}
	if preferred < 0 || preferred > 65535 {
		free, err := freeLoopbackPort()
		if err != nil {
			sel.ActualPort = 0
			sel.FallbackReason = fmt.Sprintf("首选端口 %d 不是合法端口（0-65535），且无法分配回退端口：%v", preferred, err)
			return sel
		}
		sel.ActualPort = free
		sel.FallbackReason = fmt.Sprintf("首选端口 %d 不是合法端口（0-65535），已改用空闲端口 %d", preferred, free)
		return sel
	}

	ln, err := net.Listen("tcp", net.JoinHostPort("127.0.0.1", strconv.Itoa(preferred)))
	if err == nil {
		actual := portOf(ln)
		_ = ln.Close()
		sel.ActualPort = actual
		sel.FallbackReason = ""
		return sel
	}

	owner := "未知程序"
	if looksLikeVSummaryHealth(preferred) {
		owner = "疑似 VSummary 实例"
	}
	free, freeErr := freeLoopbackPort()
	if freeErr != nil {
		sel.ActualPort = 0
		sel.FallbackReason = fmt.Sprintf("首选端口 %d 被%s占用，且无法分配回退端口：%v", preferred, owner, freeErr)
		return sel
	}
	sel.ActualPort = free
	sel.FallbackReason = fmt.Sprintf(
		"首选端口 %d 被%s占用，已回退到空闲端口 %d；Chrome 插件 / MCP 地址需从 http://127.0.0.1:%d 改为 http://127.0.0.1:%d",
		preferred, owner, free, preferred, free,
	)
	return sel
}

// looksLikeVSummaryHealth reports whether GET /api/health on the port returns
// 200 with {"status":"ok"} within 500ms.
func looksLikeVSummaryHealth(port int) bool {
	client := &http.Client{Timeout: 500 * time.Millisecond}
	resp, err := client.Get(fmt.Sprintf("http://127.0.0.1:%d/api/health", port))
	if err != nil {
		return false
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return false
	}
	body, err := io.ReadAll(io.LimitReader(resp.Body, 4096))
	if err != nil {
		return false
	}
	var health struct {
		Status string `json:"status"`
	}
	if err := json.Unmarshal(body, &health); err == nil && strings.EqualFold(health.Status, "ok") {
		return true
	}
	return strings.Contains(strings.ReplaceAll(string(body), " ", ""), `"status":"ok"`)
}

func freeLoopbackPort() (int, error) {
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		return 0, err
	}
	port := portOf(ln)
	if err := ln.Close(); err != nil {
		return 0, err
	}
	return port, nil
}

// EnsureEnvFile creates <backendRoot>\.env from <backendRoot>\.env.example on
// first run. It never overwrites an existing .env: the destination is opened
// with O_EXCL, the example content is copied, and a partial file is removed
// when the copy fails. It is idempotent; created reports whether this call
// created the file.
//
// A missing .env.example is not an error: there is simply nothing to seed.
func EnsureEnvFile(backendRoot string) (created bool, err error) {
	if strings.TrimSpace(backendRoot) == "" {
		return false, errors.New("backendRoot is empty")
	}
	envPath := filepath.Join(backendRoot, ".env")
	if _, statErr := os.Stat(envPath); statErr == nil {
		return false, nil
	} else if !errors.Is(statErr, os.ErrNotExist) {
		return false, fmt.Errorf("stat %s: %w", envPath, statErr)
	}

	examplePath := filepath.Join(backendRoot, ".env.example")
	content, readErr := os.ReadFile(examplePath)
	if readErr != nil {
		if errors.Is(readErr, os.ErrNotExist) {
			return false, nil
		}
		return false, fmt.Errorf("read %s: %w", examplePath, readErr)
	}

	f, openErr := os.OpenFile(envPath, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o644)
	if openErr != nil {
		// Lost a race with another first-run process, or a stale file
		// appeared: existing .env always wins.
		if _, statErr := os.Stat(envPath); statErr == nil {
			return false, nil
		}
		return false, fmt.Errorf("create %s: %w", envPath, openErr)
	}
	cleanup := func() {
		_ = f.Close()
		_ = os.Remove(envPath)
	}
	if _, err := f.Write(content); err != nil {
		cleanup()
		return false, fmt.Errorf("write %s: %w", envPath, err)
	}
	if err := f.Sync(); err != nil {
		cleanup()
		return false, fmt.Errorf("sync %s: %w", envPath, err)
	}
	if err := f.Close(); err != nil {
		_ = os.Remove(envPath)
		return false, fmt.Errorf("close %s: %w", envPath, err)
	}
	return true, nil
}

func portOf(ln net.Listener) int {
	if addr, ok := ln.Addr().(*net.TCPAddr); ok {
		return addr.Port
	}
	return 0
}

// OriginForPort returns the normalized loopback origin.
func OriginForPort(port int) string {
	return fmt.Sprintf("http://127.0.0.1:%d", port)
}

// ParseAttachURL normalizes an attach URL. origin is scheme://host[:port]
// without a default port, startupURL keeps path, query and fragment, and
// port is the effective TCP port (80/443 when the URL omits it).
func ParseAttachURL(raw string) (origin string, startupURL string, port int, err error) {
	u, err := url.Parse(raw)
	if err != nil {
		return "", "", 0, fmt.Errorf("parse --attach-url: %w", err)
	}
	if u.Scheme != "http" && u.Scheme != "https" {
		return "", "", 0, fmt.Errorf("--attach-url must be http or https, got %q", u.Scheme)
	}
	if u.Host == "" {
		return "", "", 0, errors.New("--attach-url has no host")
	}
	scheme := strings.ToLower(u.Scheme)
	defaultPort := 80
	if scheme == "https" {
		defaultPort = 443
	}
	if p := u.Port(); p != "" {
		port, err = strconv.Atoi(p)
		if err != nil {
			return "", "", 0, fmt.Errorf("invalid port in --attach-url: %w", err)
		}
	} else {
		port = defaultPort
	}
	if port <= 0 || port > 65535 {
		return "", "", 0, fmt.Errorf("invalid port in --attach-url: %d", port)
	}

	host := u.Hostname()
	hostPort := host
	if strings.Contains(host, ":") {
		hostPort = "[" + host + "]"
	}
	if port != defaultPort {
		hostPort += ":" + strconv.Itoa(port)
	}
	origin = scheme + "://" + hostPort

	normalized := *u
	normalized.Scheme = scheme
	normalized.Host = hostPort
	if normalized.Path == "" {
		normalized.Path = "/"
	}
	return origin, normalized.String(), port, nil
}

// ParseOrigin normalizes an attach URL to scheme://host[:port] and returns
// the port (80/443 when the URL omits it).
func ParseOrigin(raw string) (string, int, error) {
	origin, _, port, err := ParseAttachURL(raw)
	return origin, port, err
}

// Ring is a bounded in-memory log buffer shown on the startup error page.
type Ring struct {
	mu    sync.Mutex
	lines []string
	max   int
}

// NewRing returns a ring keeping at most max lines.
func NewRing(max int) *Ring {
	if max <= 0 {
		max = 500
	}
	return &Ring{max: max}
}

// Add appends one line, trimming the oldest.
func (r *Ring) Add(line string) {
	if r == nil {
		return
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	r.lines = append(r.lines, line)
	if len(r.lines) > r.max {
		r.lines = r.lines[len(r.lines)-r.max:]
	}
}

// Last returns up to n recent lines.
func (r *Ring) Last(n int) []string {
	if r == nil {
		return nil
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	if n <= 0 || n > len(r.lines) {
		n = len(r.lines)
	}
	out := make([]string, n)
	copy(out, r.lines[len(r.lines)-n:])
	return out
}

// logTimeLayout is the timestamp prefix on every backend.log line; the verify
// script parses it to measure start-to-shutdown latency.
const logTimeLayout = "2006-01-02 15:04:05.000"

// Logger writes timestamped lines to a file and mirrors them into a ring.
type Logger struct {
	mu   sync.Mutex
	file *os.File
	ring *Ring
	// pending holds the tail of the last child-output write that had no
	// newline yet, so partial lines are timestamped when they complete.
	pending string
}

// NewLogger opens path for appending.
func NewLogger(path string, ring *Ring) (*Logger, error) {
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return nil, err
	}
	f, err := os.OpenFile(path, os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0o644)
	if err != nil {
		return nil, err
	}
	return &Logger{file: f, ring: ring}, nil
}

// writeLineLocked prefixes and persists one complete line. Caller holds mu.
func (l *Logger) writeLineLocked(line string) {
	line = time.Now().Format(logTimeLayout) + " " + line
	if l.file != nil {
		_, _ = l.file.WriteString(line + "\n")
	}
	l.ring.Add(line)
}

// Printf writes one log line.
func (l *Logger) Printf(format string, args ...any) {
	if l == nil {
		return
	}
	l.mu.Lock()
	l.writeLineLocked(fmt.Sprintf(format, args...))
	l.mu.Unlock()
}

const maxPendingLogLineBytes = 16 * 1024

// Write implements io.Writer so child stdout/stderr lands in the file and in
// the shared ring, with the same timestamp prefix as Printf lines. Bytes are
// buffered until a newline so fragmented pipe writes stay one logical line.
func (l *Logger) Write(p []byte) (int, error) {
	if l == nil {
		return len(p), nil
	}
	l.mu.Lock()
	normalized := strings.ReplaceAll(string(p), "\r\n", "\n")
	normalized = strings.ReplaceAll(normalized, "\r", "\n")
	l.pending += normalized
	for {
		i := strings.IndexByte(l.pending, '\n')
		if i < 0 {
			break
		}
		line := l.pending[:i]
		l.pending = l.pending[i+1:]
		if strings.TrimSpace(line) != "" {
			l.writeLineLocked(line)
		}
	}
	if len(l.pending) > maxPendingLogLineBytes {
		if strings.TrimSpace(l.pending) != "" {
			l.writeLineLocked(l.pending)
		}
		l.pending = ""
	}
	l.mu.Unlock()
	return len(p), nil
}

// Last returns the recent log lines (file and child output).
func (l *Logger) Last(n int) []string {
	if l == nil {
		return nil
	}
	return l.ring.Last(n)
}

// Close closes the file; later writes are ignored.
func (l *Logger) Close() error {
	if l == nil {
		return nil
	}
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.pending != "" {
		if strings.TrimSpace(l.pending) != "" {
			l.writeLineLocked(l.pending)
		}
		l.pending = ""
	}
	if l.file == nil {
		return nil
	}
	err := l.file.Close()
	l.file = nil
	return err
}
