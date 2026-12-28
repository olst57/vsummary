package shell

import (
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/egoist/mygo"
)

func TestCloseBehaviorDefaultsToTrayAndPersists(t *testing.T) {
	dataRoot := t.TempDir()
	app := New(Options{DataRoot: dataRoot})
	if got := app.CloseBehavior(); got != CloseBehaviorTray {
		t.Fatalf("default CloseBehavior = %q, want %q", got, CloseBehaviorTray)
	}

	got, err := app.SetCloseBehavior("quit")
	if err != nil {
		t.Fatalf("SetCloseBehavior(quit): %v", err)
	}
	if got != CloseBehaviorQuit {
		t.Fatalf("returned CloseBehavior = %q, want %q", got, CloseBehaviorQuit)
	}
	if _, err := app.SetCloseBehavior("bogus"); err == nil {
		t.Fatal("expected error for invalid close behavior")
	}

	// Reload from the same DataRoot: setting must persist across launches.
	reloaded := New(Options{DataRoot: dataRoot})
	if got := reloaded.CloseBehavior(); got != CloseBehaviorQuit {
		t.Fatalf("reloaded CloseBehavior = %q, want %q", got, CloseBehaviorQuit)
	}
	if path := reloaded.preferencesPath(); filepath.Base(path) != shellPreferencesFile {
		t.Fatalf("preferencesPath = %q, want %q", path, shellPreferencesFile)
	}
}

func TestHandleMainWindowCloseHonorsCloseBehavior(t *testing.T) {
	t.Run("tray hides window without quitting", func(t *testing.T) {
		app := New(Options{DataRoot: t.TempDir()})
		app.trayReady.Store(true)
		var (
			prevented bool
			hidden    bool
			quitRan   bool
		)
		app.shutdown = func(time.Duration) { quitRan = true }
		app.quitApp = func() { quitRan = true }

		app.handleMainWindowClose(
			func() { prevented = true },
			func() { hidden = true },
		)
		if !prevented || !hidden {
			t.Fatalf("prevented=%v hidden=%v, want both true", prevented, hidden)
		}
		if quitRan {
			t.Fatal("tray close behavior must not trigger quit")
		}
	})

	t.Run("quit hides immediately then runs graceful shutdown and quits", func(t *testing.T) {
		app := New(Options{DataRoot: t.TempDir()})
		app.trayReady.Store(true)
		if _, err := app.SetCloseBehavior(CloseBehaviorQuit); err != nil {
			t.Fatalf("SetCloseBehavior: %v", err)
		}

		var (
			mu        sync.Mutex
			events    []string
			prevented bool
		)
		quitDone := make(chan struct{})
		app.detachPage = func() {
			mu.Lock()
			events = append(events, "detach")
			mu.Unlock()
		}
		app.shutdown = func(grace time.Duration) {
			mu.Lock()
			events = append(events, "shutdown")
			mu.Unlock()
		}
		app.quitApp = func() {
			mu.Lock()
			events = append(events, "quit")
			mu.Unlock()
			close(quitDone)
		}

		app.handleMainWindowClose(
			func() { prevented = true },
			func() {
				mu.Lock()
				events = append(events, "hide")
				mu.Unlock()
			},
		)
		select {
		case <-quitDone:
		case <-time.After(2 * time.Second):
			t.Fatal("quit close behavior did not trigger graceful quit")
		}
		if !prevented {
			t.Fatal("expected PreventDefault so graceful shutdown completes before exit")
		}
		mu.Lock()
		defer mu.Unlock()
		if got := strings.Join(events, ","); got != "hide,detach,shutdown,quit" {
			t.Fatalf("events = %q, want hide,detach,shutdown,quit", got)
		}
	})
}

func TestNormalizeTheme(t *testing.T) {
	cases := map[string]string{
		"light":    ThemeLight,
		" DARK ":   ThemeDark,
		"System\n": ThemeSystem,
	}
	for input, want := range cases {
		got, err := NormalizeTheme(input)
		if err != nil || got != want {
			t.Fatalf("NormalizeTheme(%q) = (%q, %v), want (%q, nil)", input, got, err, want)
		}
	}
	if _, err := NormalizeTheme("sepia"); err == nil {
		t.Fatal("expected error for invalid theme")
	}
}

func TestThemePreferencesPersistAndPreserveSiblingFields(t *testing.T) {
	dataRoot := t.TempDir()
	// Legacy JSON with only closeBehavior must keep closeBehavior and default theme to light.
	legacyPath := filepath.Join(dataRoot, shellPreferencesFile)
	if err := os.WriteFile(legacyPath, []byte(`{"closeBehavior":"quit"}`+"\n"), 0o644); err != nil {
		t.Fatalf("seed legacy preferences: %v", err)
	}

	app := New(Options{DataRoot: dataRoot})
	app.setThemeSource = func(mygo.ThemeSource) {}
	app.runOnMain = func(fn func()) { fn() }
	app.isDarkTheme = func() bool { return app.Theme() == ThemeDark }
	app.isHighContrast = func() bool { return false }
	app.applyCaption = func(uintptr, bool, bool) {}

	if got := app.CloseBehavior(); got != CloseBehaviorQuit {
		t.Fatalf("legacy CloseBehavior = %q, want quit", got)
	}
	if got := app.Theme(); got != ThemeLight {
		t.Fatalf("legacy Theme = %q, want light", got)
	}

	if got, err := app.SetTheme("dark"); err != nil || got != ThemeDark {
		t.Fatalf("SetTheme(dark) = (%q, %v), want (dark, nil)", got, err)
	}
	if got := app.CloseBehavior(); got != CloseBehaviorQuit {
		t.Fatalf("CloseBehavior after SetTheme = %q, want quit", got)
	}

	if got, err := app.SetCloseBehavior("tray"); err != nil || got != CloseBehaviorTray {
		t.Fatalf("SetCloseBehavior(tray) = (%q, %v), want (tray, nil)", got, err)
	}
	if got := app.Theme(); got != ThemeDark {
		t.Fatalf("Theme after SetCloseBehavior = %q, want dark", got)
	}

	reloaded := New(Options{DataRoot: dataRoot})
	if got := reloaded.CloseBehavior(); got != CloseBehaviorTray {
		t.Fatalf("reloaded CloseBehavior = %q, want tray", got)
	}
	if got := reloaded.Theme(); got != ThemeDark {
		t.Fatalf("reloaded Theme = %q, want dark", got)
	}
}

func TestSetThemeAppliesOutsidePrefsLockAndMatchesHighContrast(t *testing.T) {
	app := New(Options{DataRoot: t.TempDir()})
	var (
		events     []string
		gotDark    bool
		gotHC      bool
		highContrast = false
	)
	app.setThemeSource = func(src mygo.ThemeSource) {
		// Reading Theme() inside the callback must not deadlock (prefsMu is unlocked).
		_ = app.Theme()
		events = append(events, "source:"+string(src))
	}
	app.runOnMain = func(fn func()) {
		events = append(events, "runOnMain")
		fn()
	}
	app.isDarkTheme = func() bool { return app.Theme() == ThemeDark }
	app.isHighContrast = func() bool { return highContrast }
	app.applyCaption = func(_ uintptr, isDark, hc bool) {
		gotDark, gotHC = isDark, hc
		events = append(events, "caption")
	}

	if _, err := app.SetTheme("dark"); err != nil {
		t.Fatalf("SetTheme(dark): %v", err)
	}
	if got := strings.Join(events, ","); got != "source:dark,runOnMain,caption" {
		t.Fatalf("events = %q, want source:dark,runOnMain,caption", got)
	}
	if !gotDark || gotHC {
		t.Fatalf("caption args = (isDark=%v, highContrast=%v), want (true, false)", gotDark, gotHC)
	}

	highContrast = true
	events = nil
	if _, err := app.SetTheme("light"); err != nil {
		t.Fatalf("SetTheme(light): %v", err)
	}
	if gotDark || !gotHC {
		t.Fatalf("caption args = (isDark=%v, highContrast=%v), want (false, true)", gotDark, gotHC)
	}

	// Write failure must not mutate in-memory theme or invoke apply callbacks.
	badRoot := filepath.Join(t.TempDir(), "blocker")
	if err := os.WriteFile(badRoot, []byte("file"), 0o644); err != nil {
		t.Fatalf("write blocker: %v", err)
	}
	failApp := New(Options{DataRoot: badRoot})
	events = nil
	failApp.setThemeSource = func(mygo.ThemeSource) { events = append(events, "source") }
	failApp.runOnMain = func(fn func()) { events = append(events, "runOnMain"); fn() }
	if got, err := failApp.SetTheme("dark"); err == nil || got != ThemeLight {
		t.Fatalf("failing SetTheme = (%q, %v), want (light, error)", got, err)
	}
	if len(events) != 0 {
		t.Fatalf("failing SetTheme invoked callbacks: %v", events)
	}
}

func TestSetThemeConcurrentUpdatesStayConsistent(t *testing.T) {
	dataRoot := t.TempDir()
	app := New(Options{DataRoot: dataRoot})
	app.setThemeSource = func(mygo.ThemeSource) {}
	app.runOnMain = func(fn func()) { fn() }
	app.isDarkTheme = func() bool { return app.Theme() == ThemeDark }
	app.isHighContrast = func() bool { return false }
	app.applyCaption = func(uintptr, bool, bool) {}

	var wg sync.WaitGroup
	for i := 0; i < 8; i++ {
		wg.Add(2)
		go func() {
			defer wg.Done()
			_, _ = app.SetTheme(ThemeDark)
		}()
		go func() {
			defer wg.Done()
			_, _ = app.SetCloseBehavior(CloseBehaviorQuit)
		}()
	}
	wg.Wait()

	reloaded := New(Options{DataRoot: dataRoot})
	if reloaded.Theme() != ThemeDark || reloaded.CloseBehavior() != CloseBehaviorQuit {
		t.Fatalf("reloaded = (theme=%q, close=%q), want (dark, quit)", reloaded.Theme(), reloaded.CloseBehavior())
	}
}
