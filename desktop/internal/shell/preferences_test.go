package shell

import (
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"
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
