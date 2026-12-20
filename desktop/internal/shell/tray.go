package shell

import (
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"

	"github.com/egoist/mygo"

	"vsummary/desktop/assets"
	"vsummary/desktop/internal/config"
)

const (
	// trayRefusalMarker is what mygo logs when the notification area keeps
	// the icon it was offered (explorer not up yet, low integrity, ...).
	trayRefusalMarker = "notification area did not take the tray icon"

	// trayObservationDelay is how long after NewTray the refusal line may
	// appear: NewTray only posts wmAppTrayAdd, so the message loop calls
	// Shell_NotifyIconW later. Bounds cannot be used instead: a healthy icon
	// in the overflow has empty bounds while its flyout is closed.
	trayObservationDelay = 750 * time.Millisecond

	// trayLogWindow is how many ring lines each attempt inspects.
	trayLogWindow = 200
)

// trayRetryBackoffs are the waits before each re-registration; the length is
// the number of retries, so two retries make three attempts in total.
var trayRetryBackoffs = []time.Duration{time.Second, 2 * time.Second}

// trayTimestamps are the prefixes a log line may carry: config.Logger writes
// "2006-01-02 15:04:05.000", while mygo's stdlib logging adds its own
// "2006/01/02 15:04:05".
var trayTimestamps = []string{
	"2006-01-02 15:04:05.000",
	"2006-01-02 15:04:05",
	"2006/01/02 15:04:05",
}

// setupTray registers the tray icon in the background; Register has no
// timeout budget of its own.
func (a *App) setupTray(win *mygo.Window) {
	go a.registerTray(win)
}

// registerTray creates the tray icon, verifies the notification area took it
// and re-registers with backoff when it did not.
func (a *App) registerTray(win *mygo.Window) {
	attempts := len(trayRetryBackoffs) + 1
	before := a.opts.Log.Last(trayLogWindow)
	loggedDiag := false
	for attempt := 0; attempt < attempts; attempt++ {
		if a.quitting.Load() {
			return
		}
		started := time.Now()
		tray, err := mygo.NewTray(mygo.TrayOptions{
			ID:      "main",
			Icon:    assets.TrayPNG,
			ToolTip: config.AppTitle,
		})
		if err != nil {
			a.opts.Log.Printf("tray: creation failed (attempt %d/%d): %v", attempt+1, attempts, err)
			a.destroyTray()
			if !a.waitTrayRetry(attempt, attempts) {
				break
			}
			continue
		}
		a.setTray(tray)
		a.wireTray(tray, win)

		if !a.waitTrayObservation() {
			a.destroyTray()
			return
		}
		after := a.opts.Log.Last(trayLogWindow)
		if !trayRefusedIn(before, after, started) {
			a.trayReady.Store(true)
			a.opts.Log.Printf("tray: created (attempt %d/%d)", attempt+1, attempts)
			return
		}
		// Refused: drop this icon before the next attempt, which logs again
		// because mygo only reports a refusal once per tray object.
		a.destroyTray()
		a.opts.Log.Printf("tray: notification area refused icon (attempt %d/%d)", attempt+1, attempts)
		if !loggedDiag {
			loggedDiag = true
			if diag, hint := collectTrayDiagnostics(); diag != "" {
				a.opts.Log.Printf("%s", diag)
				if hint != "" {
					a.opts.Log.Printf("%s", hint)
				}
			}
		}
		before = after
		if !a.waitTrayRetry(attempt, attempts) {
			break
		}
	}
	a.destroyTray()
	a.trayReady.Store(false)
	a.opts.Log.Printf("tray: no usable tray after %d attempts; closing the window exits", attempts)
}

// waitTrayObservation waits out the observation window; false means quitting.
func (a *App) waitTrayObservation() bool {
	select {
	case <-a.quitCh:
		return false
	case <-time.After(trayObservationDelay):
		return true
	}
}

// waitTrayRetry waits the backoff before the next attempt; false means this
// was the last attempt or the app is quitting.
func (a *App) waitTrayRetry(attempt, attempts int) bool {
	if attempt+1 >= attempts {
		return false
	}
	backoff := trayRetryBackoffs[attempt]
	a.opts.Log.Printf("tray: retrying registration in %s", backoff)
	select {
	case <-a.quitCh:
		return false
	case <-time.After(backoff):
		return true
	}
}

// wireTray attaches the click and context-menu handlers.
func (a *App) wireTray(tray *mygo.Tray, win *mygo.Window) {
	show := func(*mygo.MenuItem, *mygo.Window) {
		win.Show()
		win.Restore()
		win.Focus()
	}
	tray.OnClick(func() {
		win.Show()
		win.Restore()
		win.Focus()
	})
	tray.OnRightClick(func() {
		menu := mygo.NewMenu([]*mygo.MenuItem{
			{Label: "显示主窗口", Click: show},
			{Label: "在浏览器中打开", Click: func(*mygo.MenuItem, *mygo.Window) {
				if err := openInBrowser(a.browserURL()); err != nil {
					a.opts.Log.Printf("tray: open in browser failed: %v", err)
				}
			}},
			{Label: "打开数据目录", Click: func(*mygo.MenuItem, *mygo.Window) {
				if err := openDirectory(a.opts.DataRoot); err != nil {
					a.opts.Log.Printf("tray: open data dir failed: %v", err)
				}
			}},
			{Label: "打开日志目录", Click: func(*mygo.MenuItem, *mygo.Window) {
				if err := openDirectory(config.Subdir(a.opts.DataRoot, "logs")); err != nil {
					a.opts.Log.Printf("tray: open logs dir failed: %v", err)
				}
			}},
			mygo.Separator(),
			{Label: "退出", Click: func(*mygo.MenuItem, *mygo.Window) {
				a.QuitFromTray()
			}},
		})
		// The option Menu would pop up on right click by itself and
		// OnRightClick fires too; set it only for this popup.
		tray.SetMenu(menu)
		tray.PopUpMenu()
		tray.SetMenu(nil)
	})
}

// browserURL is the address the tray hands to the default browser.
func (a *App) browserURL() string {
	if a.opts.StartupURL != "" {
		return a.opts.StartupURL
	}
	return a.opts.Origin
}

// openInBrowser asks the shell's default browser to open url.
func openInBrowser(url string) error {
	if strings.TrimSpace(url) == "" {
		return errors.New("no URL to open")
	}
	// rundll32 hands the URL to the registered handler, so a default browser
	// other than Edge/IE still gets it (start would open a console window).
	cmd := exec.Command("rundll32", "url.dll,FileProtocolHandler", url)
	if err := cmd.Start(); err != nil {
		return fmt.Errorf("rundll32 url.dll,FileProtocolHandler %s: %w", url, err)
	}
	go func() { _ = cmd.Wait() }()
	return nil
}

// openDirectory shows dir in Explorer, creating it first when missing.
func openDirectory(dir string) error {
	if strings.TrimSpace(dir) == "" {
		return errors.New("no directory to open")
	}
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return fmt.Errorf("create %s: %w", dir, err)
	}
	cmd := exec.Command("explorer.exe", filepath.Clean(dir))
	if err := cmd.Start(); err != nil {
		return fmt.Errorf("explorer.exe %s: %w", dir, err)
	}
	go func() { _ = cmd.Wait() }()
	return nil
}

// trayRefusedIn reports whether the lines added between before and after
// contain a notification-area refusal from this attempt. Only lines that are
// new since before are considered, so an old refusal cannot fail a healthy
// re-registration; lines carrying a timestamp are additionally required to
// be no older than started.
func trayRefusedIn(before, after []string, started time.Time) bool {
	for _, line := range newLogLines(before, after) {
		if !strings.Contains(line, trayRefusalMarker) {
			continue
		}
		if stamp, ok := logLineTime(line); ok && stamp.Before(started.Add(-time.Second)) {
			continue
		}
		return true
	}
	return false
}

// logLineTime parses the timestamp prefix a log line may carry.
func logLineTime(line string) (time.Time, bool) {
	for _, layout := range trayTimestamps {
		if len(line) < len(layout) {
			continue
		}
		// The layouts are the same width, so the prefix slice is exact.
		if stamp, err := time.ParseInLocation(layout, line[:len(layout)], time.Local); err == nil {
			return stamp, true
		}
	}
	return time.Time{}, false
}

// newLogLines returns the lines after is longer than before, using the
// longest suffix of before that is a prefix of after as the overlap.
func newLogLines(before, after []string) []string {
	if len(after) == 0 {
		return nil
	}
	limit := len(before)
	if len(after) < limit {
		limit = len(after)
	}
	for overlap := limit; overlap > 0; overlap-- {
		match := true
		for i := 0; i < overlap; i++ {
			if before[len(before)-overlap+i] != after[i] {
				match = false
				break
			}
		}
		if match {
			return after[overlap:]
		}
	}
	return after
}
