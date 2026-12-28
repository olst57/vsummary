// Package shell owns the mygo window, tray and startup sequence.
package shell

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/egoist/mygo"

	"vsummary/desktop/assets"
	"vsummary/desktop/internal/config"
	"vsummary/desktop/internal/download"
	"vsummary/desktop/internal/runtime"
)

// FileDropPayload is the payload of the vsummary:file-drop page event.
type FileDropPayload struct {
	Paths  []string `json:"paths"`
	Source string   `json:"source"` // "drop" | "launch"
}

var fileDropEvent = mygo.NewEvent[FileDropPayload]("vsummary:file-drop")

var downloadSavedEvent = mygo.NewEvent[download.SavedDownload]("vsummary:download-saved")

// dropEmitFunc delivers one drop payload. Tests replace it because a real
// mygo.Window cannot be built without a running app.
type dropEmitFunc func(payload FileDropPayload) error

// Options configures the shell.
type Options struct {
	Origin        string
	StartupURL    string
	Mode          config.Mode
	Port          int
	DataRoot      string
	DownloadsDir  string
	NoTray        bool
	LaunchBackend bool
	// BackendModule is the Python module the supervisor launches. The startup
	// page check is skipped for the fake backend, which only serves /api/health.
	BackendModule string
	ExitAfter     time.Duration
	Log           *config.Logger

	// PreferredPort is the port asked for on the command line while Port is
	// the one actually used; PortFallbackReason explains why they differ.
	// Both are display-only for the error page, so their zero values are safe.
	PreferredPort      int
	PortFallbackReason string

	// NewSupervisor builds a fresh backend supervisor on each start/retry.
	// The port and origin must stay the same: TrustedOrigins is fixed when
	// the first window is created.
	NewSupervisor func() *runtime.Supervisor
}

// App is the desktop shell.
type App struct {
	opts Options

	winMu sync.Mutex
	win   *mygo.Window

	// trayMu guards tray: the tray registration goroutine, the window's
	// close handler and the quit path all touch it from different goroutines.
	trayMu sync.Mutex
	tray   *mygo.Tray

	trayReady atomic.Bool
	quitting  atomic.Bool
	quitOnce  sync.Once
	quitCh    chan struct{}

	// updateQuitOnce serializes QuitForUpdate requests so repeated clicks
	// cannot start more than one graceful exit sequence.
	updateQuitOnce sync.Once
	// quitApp is a test seam; nil means mygo.App.Quit.
	quitApp func()
	// shutdown is a test seam for QuitForUpdate; nil means App.Shutdown.
	shutdown func(time.Duration)
	// detachPage is a test seam; nil hides the window and navigates WebView2 to blank HTML.
	detachPage func()

	// restarting serializes RestartBackend calls so concurrent clicks cannot
	// tear down and spawn overlapping supervisors.
	restarting atomic.Bool
	// startBackendFn / waitHealthyFn are test seams for RestartBackend.
	startBackendFn func() error
	waitHealthyFn  func(time.Duration) error

	// WebView2 guard seams: nil means the production implementation.
	webViewAvailable  func() bool
	showWebViewDialog func(WebViewGuide) WebViewAction
	openURL           func(string) error

	retryCh chan struct{}

	// splashStageSeq is the generation of the newest splash stage request. A
	// stage goroutine only writes while its own generation is still the
	// newest, so a late one can neither overwrite a newer stage line nor the
	// page loaded after it.
	splashStageSeq atomic.Uint64

	// splashStageEval overrides how a stage write reaches the page. Its zero
	// value means "evaluate in the window's WebView"; only tests set it.
	splashStageEval splashStageEvalFunc

	// dropMu guards dropReady and pendingDrop. A drop that arrives before the
	// app page finished loading is buffered so the startup gesture is not lost.
	dropMu      sync.Mutex
	dropReady   bool
	pendingDrop *FileDropPayload
	// dropEmit is only set by tests.
	dropEmit dropEmitFunc
	// showWindow is only set by tests; nil means App.ShowWindow.
	showWindow func()

	// Window layout and theme seams. Screen, Theme and NewWindow all need a
	// running mygo app, so tests replace them to exercise onReady in isolation.
	primaryWorkArea func() mygo.Rectangle
	isDarkTheme     func() bool
	isHighContrast  func() bool
	setThemeSource  func(mygo.ThemeSource)
	runOnMain       func(func())
	applyCaption    func(hwnd uintptr, isDark, highContrast bool)
	newWindow       func(mygo.WindowOptions) *mygo.Window

	// startupHTTPClient is a test seam for the startup page probe; nil means a
	// client with a short timeout.
	startupHTTPClient *http.Client
	// showErrorFn observes the startup failure cause without needing a window.
	// It is only set by tests; production renders the diagnostics page.
	showErrorFn func(error)

	backendOpMu sync.Mutex
	supMu       sync.Mutex
	sup         *runtime.Supervisor

	// themeOpMu serializes SetTheme's lock-outside apply steps (never held
	// inside prefsMu; strict order themeOpMu -> prefsMu).
	themeOpMu     sync.Mutex
	prefsMu       sync.RWMutex
	closeBehavior string
	theme         string
}

// New returns a shell; call Register then mygo.App.Run.
func New(opts Options) *App {
	app := &App{
		opts:          opts,
		quitCh:        make(chan struct{}),
		retryCh:       make(chan struct{}, 1),
		closeBehavior: CloseBehaviorTray,
		theme:         ThemeLight,
	}
	app.loadPreferences()
	return app
}

// Default initial window geometry, in DIPs. The work area is measured in DIPs
// too, so a 150% display reports roughly 1280x688 DIP for a 1920x1080 screen.
const (
	initialWindowWidth  = 1280
	initialWindowHeight = 800
	initialMinWidth     = 960
	initialMinHeight    = 600
	// workAreaMargin keeps the window clear of the taskbar and screen edges
	// when the work area is tighter than the preferred size.
	workAreaMargin = 24
)

// initialWindowBounds computes the window size and minimum size that fit the
// primary display's work area. A zero work area (unknown display) falls back
// to the defaults, and the minimums never exceed the computed size, so a tiny
// display cannot produce a window whose minimum is larger than the screen.
func initialWindowBounds(workArea mygo.Rectangle) (width, height, minWidth, minHeight int) {
	width, height = initialWindowWidth, initialWindowHeight
	minWidth, minHeight = initialMinWidth, initialMinHeight
	if workArea.Width <= 0 || workArea.Height <= 0 {
		return
	}
	availableWidth, availableHeight := workArea.Width, workArea.Height
	if availableWidth > workAreaMargin {
		availableWidth -= workAreaMargin
	}
	if availableHeight > workAreaMargin {
		availableHeight -= workAreaMargin
	}
	if width > availableWidth {
		width = availableWidth
	}
	if height > availableHeight {
		height = availableHeight
	}
	if minWidth > width {
		minWidth = width
	}
	if minHeight > height {
		minHeight = height
	}
	return
}

// windowBackgroundColor returns the M4 canvas color painted before the page
// renders, matching the splash page in both themes.
func windowBackgroundColor(isDark bool) string {
	if isDark {
		return "#191d1c"
	}
	return "#f1f5f9"
}

// workArea reads the primary display's work area through the test seam.
func (a *App) workArea() mygo.Rectangle {
	if a.primaryWorkArea != nil {
		return a.primaryWorkArea()
	}
	return mygo.Screen.PrimaryDisplay().WorkArea
}

// darkTheme reads the system theme through the test seam.
func (a *App) darkTheme() bool {
	if a.isDarkTheme != nil {
		return a.isDarkTheme()
	}
	return mygo.Theme.IsDark()
}

// highContrast reads the OS high-contrast setting through the test seam.
func (a *App) highContrast() bool {
	if a.isHighContrast != nil {
		return a.isHighContrast()
	}
	return mygo.Theme.Preferences().HighContrast
}

func (a *App) applyThemeSource(source mygo.ThemeSource) {
	if a.setThemeSource != nil {
		a.setThemeSource(source)
		return
	}
	mygo.Theme.SetSource(source)
}

func (a *App) execOnMain(fn func()) {
	if a.runOnMain != nil {
		a.runOnMain(fn)
		return
	}
	mygo.RunOnMain(fn)
}

func (a *App) applyCaptionColors(hwnd uintptr, isDark, highContrast bool) {
	if a.applyCaption != nil {
		a.applyCaption(hwnd, isDark, highContrast)
		return
	}
	applyCaptionColors(hwnd, isDark, highContrast)
}

// syncWindowAppearance atomically updates the window background and Windows 11
// caption palette on the UI thread inside a single runOnMain turn.
func (a *App) syncWindowAppearance() {
	a.execOnMain(func() {
		win := a.windowSnapshot()
		if win == nil || win.IsDestroyed() {
			if a.applyCaption != nil {
				a.applyCaption(0, a.darkTheme(), a.highContrast())
			}
			return
		}
		isDark := a.darkTheme()
		highContrast := a.highContrast()
		win.SetBackgroundColor(windowBackgroundColor(isDark))
		a.applyCaptionColors(win.NativeHandle(), isDark, highContrast)
	})
}

// Register wires mygo lifecycle hooks. It must run before App.Run.
func (a *App) Register() {
	a.applyThemeSource(themeSourceFor(a.Theme()))
	mygo.Theme.OnUpdated(func() {
		a.syncWindowAppearance()
	})
	mygo.App.WhenReady(a.onReady)
	mygo.App.OnBeforeQuit(func(e *mygo.QuitEvent) {
		a.quitting.Store(true)
		a.quitOnce.Do(func() { close(a.quitCh) })
		if e.SessionEnding {
			// The OS may end the process as soon as this returns.
			a.KillBackend()
		}
	})
	mygo.App.OnQuitCanceled(func() {
		a.quitting.Store(false)
	})
	if a.opts.ExitAfter > 0 {
		delay := a.opts.ExitAfter
		mygo.App.WhenReady(func() {
			time.AfterFunc(delay, func() {
				a.opts.Log.Printf("exit-after=%s elapsed; shutting down", delay)
				a.quitting.Store(true)
				// Same close as OnBeforeQuit / QuitFromTray: without it the
				// startup goroutine waits on quitCh forever.
				a.quitOnce.Do(func() { close(a.quitCh) })
				go func() {
					a.Shutdown(3 * time.Second)
					mygo.App.Quit()
				}()
			})
		})
	}
}

func (a *App) onReady() {
	if !a.ensureWebViewAvailable() {
		return
	}
	width, height, minWidth, minHeight := initialWindowBounds(a.workArea())
	newWindow := a.newWindow
	if newWindow == nil {
		newWindow = mygo.NewWindow
	}
	win := newWindow(mygo.WindowOptions{
		Title:           config.AppTitle,
		Width:           width,
		Height:          height,
		MinWidth:        minWidth,
		MinHeight:       minHeight,
		Hidden:          true,
		BackgroundColor: windowBackgroundColor(a.darkTheme()),
		StateKey:        "main",
		Page: mygo.PageOptions{
			TrustedOrigins:       []string{a.opts.Origin},
			BackgroundThrottling: mygo.ThrottlingOff,
			Autoplay:             mygo.AutoplayAllow,
		},
	})
	if win == nil {
		// Without a window there is no page and no tray: staying alive would
		// keep the single-instance lock for a process the user cannot see or
		// quit. Exit now so the next launch works.
		a.opts.Log.Printf("window creation failed; exiting")
		a.quitting.Store(true)
		a.quitOnce.Do(func() { close(a.quitCh) })
		a.quitApplication()
		return
	}
	a.winMu.Lock()
	a.win = win
	a.winMu.Unlock()

	if err := win.SetIcon(assets.AppIconPNG); err != nil {
		a.opts.Log.Printf("window icon: %v", err)
	}
	a.syncWindowAppearance()

	win.OnReadyToShow(func() { win.Show() })
	win.OnClose(func(e *mygo.CloseEvent) {
		a.handleMainWindowClose(e.PreventDefault, win.Hide)
	})
	win.OnFileDrop(func(e *mygo.FileDropEvent) {
		if e == nil {
			return
		}
		a.EmitDroppedPaths(e.Paths, "drop")
	})

	page := win.Page()
	handler := download.New(a.opts.DownloadsDir, a.opts.Log)
	handler.OnSaved = func(saved download.SavedDownload) {
		a.opts.Log.Printf("download: saved event path=%q dir=%q bytes=%d", saved.Path, saved.Dir, saved.Bytes)
		win := a.windowSnapshot()
		if win == nil || win.IsDestroyed() {
			a.opts.Log.Printf("download: window is gone; dropping saved event for %q", saved.Path)
			return
		}
		if err := downloadSavedEvent.Emit(win, saved); err != nil {
			a.opts.Log.Printf("download: emit saved event for %q failed: %v", saved.Path, err)
		}
	}
	handler.Attach(page)
	page.OnContextMenu(a.handleContextMenu)
	page.LoadHTML(assets.SplashHTML, "")

	if !a.opts.NoTray {
		a.setupTray(win)
	} else {
		a.opts.Log.Printf("tray: disabled (--no-tray); close will exit")
	}
	go a.startupLoop()
}

// ShowWindow restores and focuses the main window (second instance).
func (a *App) ShowWindow() {
	if a.quitting.Load() {
		return
	}
	a.winMu.Lock()
	win := a.win
	a.winMu.Unlock()
	if win == nil {
		a.opts.Log.Printf("second instance arrived before the window exists; scheduling show")
		mygo.App.WhenReady(a.ShowWindow)
		return
	}
	// Restore alone does not show a hidden window; Show alone does not
	// clear the minimized state.
	win.Show()
	win.Restore()
	win.Focus()
}

func (a *App) windowSnapshot() *mygo.Window {
	a.winMu.Lock()
	defer a.winMu.Unlock()
	return a.win
}

// NormalizeDroppedPaths trims, drops empty entries, cleans and de-duplicates
// dropped paths, keeping the first occurrence order.
func NormalizeDroppedPaths(paths []string) []string {
	if len(paths) == 0 {
		return nil
	}
	seen := make(map[string]struct{}, len(paths))
	normalized := make([]string, 0, len(paths))
	for _, path := range paths {
		path = strings.TrimSpace(path)
		if path == "" {
			continue
		}
		path = filepath.Clean(path)
		if _, ok := seen[path]; ok {
			continue
		}
		seen[path] = struct{}{}
		normalized = append(normalized, path)
	}
	if len(normalized) == 0 {
		return nil
	}
	return normalized
}

// EmitDroppedPaths publishes dropped or launched paths to the page. Before the
// app page is ready only the newest batch is buffered; the page pulls it with
// ConsumePendingDrop once its listeners are registered. Empty input just shows
// the window when one exists.
func (a *App) EmitDroppedPaths(paths []string, source string) {
	if source == "" {
		source = "drop"
	}
	normalized := NormalizeDroppedPaths(paths)
	if len(normalized) == 0 {
		a.showWindowIfExists()
		return
	}
	payload := FileDropPayload{Paths: normalized, Source: source}

	a.dropMu.Lock()
	if !a.dropReady {
		a.pendingDrop = &payload
		a.dropMu.Unlock()
		a.showWindowIfExists()
		return
	}
	a.dropMu.Unlock()
	a.showWindowIfExists()
	a.sendDrop(payload)
}

// ConsumePendingDrop marks the page ready and atomically takes the pending
// drop (newest batch wins). It returns nil when nothing is pending.
func (a *App) ConsumePendingDrop() *FileDropPayload {
	a.dropMu.Lock()
	a.dropReady = true
	payload := a.pendingDrop
	a.pendingDrop = nil
	a.dropMu.Unlock()
	return payload
}

// showWindowIfExists raises the window, but never schedules a deferred show:
// on a cold start the window does not exist yet and OnReadyToShow must be the
// only thing that makes it visible.
func (a *App) showWindowIfExists() {
	if a.windowSnapshot() == nil {
		return
	}
	if a.showWindow != nil {
		a.showWindow()
		return
	}
	a.ShowWindow()
}

// resetDropReadiness makes drops buffer again while the page is rebuilt.
func (a *App) resetDropReadiness() {
	a.dropMu.Lock()
	a.dropReady = false
	a.dropMu.Unlock()
}

func (a *App) sendDrop(payload FileDropPayload) {
	if a.dropEmit != nil {
		if err := a.dropEmit(payload); err != nil {
			a.opts.Log.Printf("file-drop: emit failed: %v", err)
		}
		return
	}
	win := a.windowSnapshot()
	if win == nil || win.IsDestroyed() {
		a.opts.Log.Printf("file-drop: window is gone; buffering %d path(s)", len(payload.Paths))
		a.dropMu.Lock()
		a.pendingDrop = &payload
		a.dropMu.Unlock()
		return
	}
	if err := fileDropEvent.Emit(win, payload); err != nil {
		a.opts.Log.Printf("file-drop: emit %d path(s) failed: %v", len(payload.Paths), err)
		return
	}
	a.opts.Log.Printf("file-drop: emitted %d path(s) source=%s", len(payload.Paths), payload.Source)
}

func (a *App) page() *mygo.Page {
	win := a.windowSnapshot()
	if win == nil || win.IsDestroyed() {
		return nil
	}
	return win.Page()
}

func (a *App) startupLoop() {
	for {
		if a.quitting.Load() {
			return
		}
		if a.opts.LaunchBackend {
			a.setSplashStage(splashStageStarting)
			if err := a.startBackend(); err != nil {
				a.opts.Log.Printf("backend start failed: %v", err)
				a.showError(err)
				if !a.waitRetry() {
					return
				}
				continue
			}
		}
		a.setSplashStage(splashStageWaitingHealth)
		if err := a.runWaitHealthy(45 * time.Second); err != nil {
			a.opts.Log.Printf("startup failed: %v", err)
			a.logBackendFailureTail(30)
			a.showError(err)
			if !a.waitRetry() {
				return
			}
			continue
		}
		target := a.opts.StartupURL
		if target == "" {
			target = a.opts.Origin
		}
		// A healthy API does not mean the page exists: the Python backend only
		// mounts the frontend when src/frontend/dist/index.html is present.
		// Probe the target so a missing build shows the diagnostics page
		// instead of a raw JSON 404.
		a.setSplashStage(splashStageVerifying)
		if !a.verifyStartupTarget(target) {
			if !a.waitRetry() {
				return
			}
			continue
		}
		a.opts.Log.Printf("startup ready origin=%s url=%s", a.opts.Origin, target)
		// The window is about to leave the splash page: retire any stage
		// writer still retrying so it cannot write into the loaded app.
		a.invalidateSplashStage()
		if p := a.page(); p != nil {
			if err := p.LoadURL(target); err != nil {
				a.opts.Log.Printf("LoadURL(%s) failed: %v", target, err)
			}
		}
		return
	}
}

func (a *App) logBackendFailureTail(maxLines int) {
	if a.opts.DataRoot == "" || maxLines <= 0 {
		return
	}
	backendLog := filepath.Join(config.Subdir(a.opts.DataRoot, "logs"), "backend.log")
	data, err := os.ReadFile(backendLog)
	if err != nil {
		return
	}
	rawLines := strings.Split(strings.ReplaceAll(string(data), "\r\n", "\n"), "\n")
	lines := make([]string, 0, len(rawLines))
	for _, line := range rawLines {
		trimmed := strings.TrimRight(line, " \t\r")
		if trimmed != "" {
			lines = append(lines, trimmed)
		}
	}
	if len(lines) == 0 {
		return
	}
	if len(lines) > maxLines {
		lines = lines[len(lines)-maxLines:]
	}
	a.opts.Log.Printf("startup failed: backend log tail (last %d lines):\n%s", len(lines), strings.Join(lines, "\n"))
}

func (a *App) waitRetry() bool {
	for {
		select {
		case <-a.quitCh:
			return false
		case <-a.retryCh:
			a.opts.Log.Printf("RetryStartup requested")
			// Leave the stale error page right away: the new round can take
			// up to 45s and must not look like a frozen failure screen.
			a.showSplash()
			return !a.quitting.Load()
		case <-time.After(250 * time.Millisecond):
			if a.quitting.Load() {
				return false
			}
		}
	}
}

func (a *App) waitHealthy(timeout time.Duration) error {
	client := &http.Client{Timeout: 3 * time.Second}
	deadline := time.Now().Add(timeout)
	for {
		if a.quitting.Load() {
			return errors.New("application is quitting")
		}
		if sup := a.currentSupervisor(); sup != nil && sup.Exited() {
			return fmt.Errorf("backend exited during startup: %v", sup.ExitErr())
		}
		remaining := time.Until(deadline)
		if remaining <= 0 {
			return fmt.Errorf("health check timed out after %s", timeout)
		}
		ctx, cancel := context.WithTimeout(context.Background(), min(3*time.Second, remaining))
		req, err := http.NewRequestWithContext(ctx, http.MethodGet, a.opts.Origin+"/api/health", nil)
		if err != nil {
			cancel()
			return err
		}
		resp, err := client.Do(req)
		if err == nil {
			ok := false
			if resp.StatusCode == http.StatusOK {
				var body struct {
					Status string `json:"status"`
				}
				if decErr := json.NewDecoder(io.LimitReader(resp.Body, 4096)).Decode(&body); decErr == nil && body.Status == "ok" {
					ok = true
				}
			}
			_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 4096))
			resp.Body.Close()
			cancel()
			if ok {
				return nil
			}
		} else {
			cancel()
		}
		select {
		case <-a.quitCh:
			return errors.New("application is quitting")
		case <-time.After(50 * time.Millisecond):
		}
	}
}

// verifyStartupTarget blocks the page load when the target is not actually
// served. The Python backend mounts the frontend only when
// src/frontend/dist/index.html exists; pointing WebView2 at the API root in
// that state shows a raw JSON 404. The fake backend serves only /api/health,
// so it is exempt.
func (a *App) verifyStartupTarget(target string) bool {
	if !a.opts.LaunchBackend || a.opts.BackendModule == "fake_backend" {
		return true
	}
	if err := a.checkStartupTarget(target); err != nil {
		a.opts.Log.Printf("startup target check failed: %v", err)
		a.showError(err)
		return false
	}
	return true
}

// checkStartupTarget performs the startup page probe and returns an
// actionable Chinese error when the page is missing or unreachable.
func (a *App) checkStartupTarget(target string) error {
	client := a.startupHTTPClient
	if client == nil {
		client = &http.Client{Timeout: 5 * time.Second}
	}
	req, err := http.NewRequest(http.MethodGet, target, nil)
	if err != nil {
		return fmt.Errorf("无法访问启动页面 %s：%w。请确认 src/frontend/dist/index.html 已构建（npm --prefix src/frontend run build）或使用完整安装包。", target, err)
	}
	resp, err := client.Do(req)
	if err != nil {
		return fmt.Errorf("无法访问启动页面 %s：%w。请确认 src/frontend/dist/index.html 已构建（npm --prefix src/frontend run build）或使用完整安装包。", target, err)
	}
	defer resp.Body.Close()
	_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 4096))
	if resp.StatusCode < http.StatusBadRequest {
		return nil
	}
	if resp.StatusCode == http.StatusNotFound {
		return errors.New("启动页面不存在（HTTP 404）：未找到 src/frontend/dist/index.html。请先构建前端（npm --prefix src/frontend run build），或改用包含前端资源的完整安装包。")
	}
	return fmt.Errorf("启动页面返回 HTTP %d（%s）：请确认 src/frontend/dist/index.html 已构建，或改用包含前端资源的完整安装包。", resp.StatusCode, target)
}

// Splash stage lines shown while the origin is polled.
const (
	splashStageStarting      = "正在启动本地服务…"
	splashStageWaitingHealth = "正在等待健康检查…"
	splashStageVerifying     = "正在确认启动页面…"
)

// Splash stage write policy. LoadHTML is asynchronous, so #stage may appear a
// few frames late: the retry stays short and bounded, and every wait can be
// cut short by a quit so shutdown never sleeps through the retry budget.
const (
	splashStageAttempts    = 5
	splashStageRetryDelay  = 100 * time.Millisecond
	splashStageEvalTimeout = time.Second
)

// errSplashStageNoPage means the window is gone: there is nothing to update,
// so the stage writer stops instead of retrying.
var errSplashStageNoPage = errors.New("shell: no page for the splash stage")

// splashStageEvalFunc writes one stage update into the splash page and reports
// whether #stage existed yet. Production always evaluates in the window's
// WebView; tests substitute it to observe, stall or fail the write.
type splashStageEvalFunc func(ctx context.Context, script string) (applied bool, err error)

// showSplash loads the startup page again, leaving a stale error page.
func (a *App) showSplash() {
	// The reload resets #stage to its default line: retire writers from the
	// previous round so none of them repaints the old stage over the new page.
	a.invalidateSplashStage()
	// The page is being rebuilt: buffer new drops until it pulls again.
	a.resetDropReadiness()
	if p := a.page(); p != nil {
		p.LoadHTML(assets.SplashHTML, "")
	}
}

// setSplashStage publishes a new stage line for the splash page and returns at
// once. The write itself runs on its own goroutine: the WebView can take
// seconds to become ready, and startBackend/waitHealthy must never wait for it.
func (a *App) setSplashStage(text string) {
	// Taking the sequence number here (not in the goroutine) orders the
	// requests: the last call always owns the highest number.
	seq := a.splashStageSeq.Add(1)
	go a.applySplashStage(seq, text)
}

// invalidateSplashStage retires every in-flight stage update. Anything that
// navigates away from the splash page calls it before loading, so a stage
// writer that is still retrying cannot overwrite the app or error page.
func (a *App) invalidateSplashStage() {
	a.splashStageSeq.Add(1)
}

// splashStageIsCurrent reports whether seq is still the newest stage request
// and the app is not quitting. A stale writer stops before every attempt.
func (a *App) splashStageIsCurrent(seq uint64) bool {
	if a.quitting.Load() {
		return false
	}
	return a.splashStageSeq.Load() == seq
}

// applySplashStage writes one stage update, retrying briefly while the
// asynchronous LoadHTML has not created #stage yet. It gives up as soon as the
// update is superseded, the page is gone, the app is quitting or the element
// never appears: retries are bounded, never endless.
func (a *App) applySplashStage(seq uint64, text string) {
	if !a.splashStageIsCurrent(seq) {
		return
	}
	quoted, err := json.Marshal(text)
	if err != nil {
		return
	}
	// Eval runs its code as the body of an async function, so it needs an
	// explicit return to report whether the element existed yet.
	script := fmt.Sprintf("var el = document.getElementById('stage'); if (!el) { return false; } el.textContent = %s; return true;", quoted)
	for attempt := 0; attempt < splashStageAttempts; attempt++ {
		if !a.splashStageIsCurrent(seq) {
			return
		}
		applied, err := a.evalSplashStage(script)
		if errors.Is(err, errSplashStageNoPage) {
			// The window is gone (or not created yet): nothing to write, and
			// no point burning the retry budget on it.
			return
		}
		if err == nil && applied {
			return
		}
		if attempt == splashStageAttempts-1 {
			// Last attempt failed: report it once instead of waiting again.
			break
		}
		if !a.waitSplashRetry(seq) {
			return
		}
	}
	a.opts.Log.Printf("splash: stage %q was not applied", text)
}

// evalSplashStage performs one write attempt on the splash page.
func (a *App) evalSplashStage(script string) (bool, error) {
	ctx, cancel := context.WithTimeout(context.Background(), splashStageEvalTimeout)
	defer cancel()
	if eval := a.splashStageEval; eval != nil {
		return eval(ctx, script)
	}
	p := a.page()
	if p == nil {
		return false, errSplashStageNoPage
	}
	result, err := p.EvalContext(ctx, script)
	if err != nil {
		return false, err
	}
	applied, ok := result.(bool)
	if !ok {
		// Unexpected result shape: treat the write as done instead of
		// retrying something that already reached the page.
		return true, nil
	}
	return applied, nil
}

// waitSplashRetry waits one retry interval. It returns false the moment the app
// starts quitting or a newer stage superseded this one.
func (a *App) waitSplashRetry(seq uint64) bool {
	timer := time.NewTimer(splashStageRetryDelay)
	defer timer.Stop()
	select {
	case <-a.quitCh:
		return false
	case <-timer.C:
	}
	return a.splashStageIsCurrent(seq)
}

func (a *App) showError(cause error) {
	// The error page replaces the splash: retire stage writers first so a
	// delayed update cannot repaint a line over the failure page.
	a.invalidateSplashStage()
	// The app page is not (or no longer) there: buffer new drops for a retry.
	a.resetDropReadiness()
	if a.showErrorFn != nil {
		a.showErrorFn(cause)
		return
	}
	p := a.page()
	if p == nil {
		return
	}
	// The ring holds desktop.log and the backend's stdout/stderr merged, so
	// the page shows both sides of a failed start.
	p.LoadHTML(ErrorPageHTML(
		a.opts.Mode,
		a.opts.PreferredPort,
		a.opts.Port,
		a.opts.PortFallbackReason,
		a.opts.Origin,
		a.opts.DataRoot,
		config.AppVersion,
		cause,
		a.opts.Log.Last(100),
	), "")
}

// RetryStartup asks the startup goroutine to run again.
func (a *App) RetryStartup() error {
	select {
	case a.retryCh <- struct{}{}:
	default:
	}
	return nil
}

func (a *App) startBackend() error {
	if a.opts.NewSupervisor == nil {
		return errors.New("no backend supervisor configured")
	}
	a.backendOpMu.Lock()
	defer a.backendOpMu.Unlock()

	a.supMu.Lock()
	old := a.sup
	a.sup = nil
	a.supMu.Unlock()
	if old != nil {
		old.Shutdown(3 * time.Second)
	}
	if a.quitting.Load() {
		return errors.New("application is quitting")
	}
	sup := a.opts.NewSupervisor()
	if err := sup.Start(); err != nil {
		return err
	}
	if a.quitting.Load() {
		sup.Shutdown(3 * time.Second)
		return errors.New("application is quitting")
	}
	a.supMu.Lock()
	a.sup = sup
	a.supMu.Unlock()
	return nil
}

func (a *App) currentSupervisor() *runtime.Supervisor {
	a.supMu.Lock()
	defer a.supMu.Unlock()
	return a.sup
}

// Shutdown stops the current backend without quitting the app.
func (a *App) Shutdown(grace time.Duration) {
	a.backendOpMu.Lock()
	defer a.backendOpMu.Unlock()

	a.supMu.Lock()
	sup := a.sup
	a.sup = nil
	a.supMu.Unlock()
	if sup != nil {
		started := time.Now()
		a.opts.Log.Printf("shutting down backend (grace=%s)", grace)
		sup.Shutdown(grace)
		exitStatus := "0"
		if err := sup.ExitErr(); err != nil {
			exitStatus = err.Error()
		}
		a.opts.Log.Printf("shutdown complete: backend exit=%s grace=%s total=%s", exitStatus, grace, time.Since(started).Round(time.Millisecond))
	}
}

// KillBackend kills the backend tree synchronously (session ending).
func (a *App) KillBackend() {
	a.supMu.Lock()
	sup := a.sup
	a.sup = nil
	a.supMu.Unlock()
	if sup != nil {
		sup.Kill()
	}
}

// handleMainWindowClose decides whether clicking the window close button hides
// to the tray or performs a full graceful exit.
func (a *App) handleMainWindowClose(preventDefault func(), hide func()) {
	if a.quitting.Load() {
		return
	}
	if !a.trayReady.Load() {
		a.opts.Log.Printf("main window close: no usable tray; exiting")
		return
	}
	if a.CloseBehavior() == CloseBehaviorQuit {
		a.opts.Log.Printf("main window close: quitting completely")
		if preventDefault != nil {
			preventDefault()
		}
		if hide != nil {
			hide()
		}
		a.startGracefulQuit()
		return
	}
	if preventDefault != nil {
		preventDefault()
	}
	if hide != nil {
		hide()
	}
	a.opts.Log.Printf("main window hidden to tray")
}

// detachPageForQuit hides the main window and navigates WebView2 off the local
// backend origin so paused <video> 206 streams and SSE connections close
// immediately from the client side instead of blocking Uvicorn's flow.drain()
// until timeout_graceful_shutdown.
func (a *App) detachPageForQuit() {
	if a.detachPage != nil {
		a.detachPage()
		return
	}
	win := a.windowSnapshot()
	if win == nil || win.IsDestroyed() {
		return
	}
	win.Hide()
	if p := win.Page(); p != nil {
		p.LoadHTML("<!doctype html><html></html>", "")
	}
}

func (a *App) startGracefulQuit() {
	a.quitting.Store(true)
	owned := false
	a.quitOnce.Do(func() {
		close(a.quitCh)
		owned = true
	})
	if !owned {
		return
	}
	go func() {
		a.destroyTray()
		a.detachPageForQuit()
		// Give the backend its 10s grace window to stop MySQL cleanly.
		a.shutdownBackend(10 * time.Second)
		a.quitApplication()
	}()
}

// QuitFromTray performs the tray's quit path. It is idempotent: once any quit
// path has claimed quitOnce, repeated clicks wait on the in-flight shutdown
// rather than starting a second goroutine that would call Quit() immediately.
func (a *App) QuitFromTray() {
	a.opts.Log.Printf("tray: quit requested")
	a.startGracefulQuit()
}

// clampUpdateDelay keeps an updater-requested delay inside [0, 30s].
func clampUpdateDelay(delay time.Duration) time.Duration {
	if delay < 0 {
		return 0
	}
	if delay > 30*time.Second {
		return 30 * time.Second
	}
	return delay
}

// QuitForUpdate gracefully stops the backend and exits the shell so the
// updater can replace VSummary.exe. It is idempotent: only the first request
// starts the exit sequence.
func (a *App) QuitForUpdate(delay time.Duration) {
	delay = clampUpdateDelay(delay)
	a.opts.Log.Printf("update: graceful exit requested (delay=%s)", delay)

	a.updateQuitOnce.Do(func() {
		go func() {
			if a.quitting.Load() {
				// Another quit path is already stopping the app.
				return
			}
			if delay > 0 {
				timer := time.NewTimer(delay)
				defer timer.Stop()
				select {
				case <-a.quitCh:
					// Another quit path already started; do not wait out the
					// rest of this delay or run a second shutdown.
					return
				case <-timer.C:
				}
			}

			a.quitting.Store(true)
			owned := false
			a.quitOnce.Do(func() {
				close(a.quitCh)
				owned = true
			})
			if !owned {
				// A concurrent quit path owns the shutdown sequence.
				return
			}
			a.destroyTray()
			a.detachPageForQuit()
			a.shutdownBackend(10 * time.Second)
			a.quitApplication()
		}()
	})
}

func (a *App) shutdownBackend(grace time.Duration) {
	if a.shutdown != nil {
		a.shutdown(grace)
		return
	}
	a.Shutdown(grace)
}

func (a *App) runStartBackend() error {
	if a.startBackendFn != nil {
		return a.startBackendFn()
	}
	return a.startBackend()
}

func (a *App) runWaitHealthy(timeout time.Duration) error {
	if a.waitHealthyFn != nil {
		return a.waitHealthyFn(timeout)
	}
	return a.waitHealthy(timeout)
}

// RestartBackend gracefully stops the supervised Python backend (and its
// managed MySQL) and starts a fresh instance on the same port without closing
// the window. Newly installed or uninstalled runtime addons take effect when
// the new backend initializes.
func (a *App) RestartBackend() error {
	if a.quitting.Load() {
		return errors.New("application is quitting")
	}
	if !a.opts.LaunchBackend {
		return errors.New("backend restart is only available in managed desktop mode")
	}
	if !a.restarting.CompareAndSwap(false, true) {
		return errors.New("backend restart is already in progress")
	}
	defer a.restarting.Store(false)

	started := time.Now()
	a.opts.Log.Printf("restart-backend: requested")
	a.shutdownBackend(10 * time.Second)
	if a.quitting.Load() {
		return errors.New("application is quitting")
	}
	if err := a.runStartBackend(); err != nil {
		a.opts.Log.Printf("restart-backend: start failed: %v", err)
		return fmt.Errorf("restart backend start: %w", err)
	}
	if err := a.runWaitHealthy(45 * time.Second); err != nil {
		a.opts.Log.Printf("restart-backend: health check failed: %v", err)
		a.logBackendFailureTail(30)
		return fmt.Errorf("restart backend health check: %w", err)
	}
	a.opts.Log.Printf("restart-backend: ready in %s", time.Since(started).Round(time.Millisecond))
	return nil
}

func (a *App) quitApplication() {
	if a.quitApp != nil {
		a.quitApp()
		return
	}
	mygo.App.Quit()
}

// setTray publishes the current tray icon.
func (a *App) setTray(tray *mygo.Tray) {
	a.trayMu.Lock()
	a.tray = tray
	a.trayMu.Unlock()
}

// currentTray returns the current tray icon, if any.
func (a *App) currentTray() *mygo.Tray {
	a.trayMu.Lock()
	defer a.trayMu.Unlock()
	return a.tray
}

// destroyTray removes and forgets the current tray icon.
func (a *App) destroyTray() {
	a.trayReady.Store(false)
	a.trayMu.Lock()
	tray := a.tray
	a.tray = nil
	a.trayMu.Unlock()
	if tray != nil {
		tray.Destroy()
	}
}
