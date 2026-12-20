package shell

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
)

const (
	// CloseBehaviorTray hides the main window to the system tray on close.
	CloseBehaviorTray = "tray"
	// CloseBehaviorQuit stops the backend cleanly and exits the application on close.
	CloseBehaviorQuit = "quit"

	shellPreferencesFile = "shell-preferences.json"
)

type shellPreferences struct {
	CloseBehavior string `json:"closeBehavior"`
}

// NormalizeCloseBehavior validates and normalizes a close-behavior preference.
func NormalizeCloseBehavior(raw string) (string, error) {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case CloseBehaviorTray:
		return CloseBehaviorTray, nil
	case CloseBehaviorQuit:
		return CloseBehaviorQuit, nil
	default:
		return "", fmt.Errorf("invalid close behavior %q: want %q or %q", raw, CloseBehaviorTray, CloseBehaviorQuit)
	}
}

func (a *App) preferencesPath() string {
	root := strings.TrimSpace(a.opts.DataRoot)
	if root == "" {
		return ""
	}
	return filepath.Join(root, shellPreferencesFile)
}

func (a *App) loadPreferences() {
	path := a.preferencesPath()
	if path == "" {
		return
	}
	raw, err := os.ReadFile(path)
	if err != nil {
		return
	}
	var prefs shellPreferences
	if err := json.Unmarshal(raw, &prefs); err != nil {
		return
	}
	if normalized, err := NormalizeCloseBehavior(prefs.CloseBehavior); err == nil {
		a.prefsMu.Lock()
		a.closeBehavior = normalized
		a.prefsMu.Unlock()
	}
}

func (a *App) savePreferences(prefs shellPreferences) error {
	path := a.preferencesPath()
	if path == "" {
		return nil
	}
	dir := filepath.Dir(path)
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return fmt.Errorf("create preferences dir: %w", err)
	}
	payload, err := json.MarshalIndent(prefs, "", "  ")
	if err != nil {
		return fmt.Errorf("marshal preferences: %w", err)
	}
	tmpFile, err := os.CreateTemp(dir, ".shell-preferences-*.tmp")
	if err != nil {
		return fmt.Errorf("create preferences temp file: %w", err)
	}
	tmpPath := tmpFile.Name()
	if _, err := tmpFile.Write(append(payload, '\n')); err != nil {
		_ = tmpFile.Close()
		_ = os.Remove(tmpPath)
		return fmt.Errorf("write preferences temp file: %w", err)
	}
	if err := tmpFile.Close(); err != nil {
		_ = os.Remove(tmpPath)
		return fmt.Errorf("close preferences temp file: %w", err)
	}
	if err := os.Rename(tmpPath, path); err != nil {
		_ = os.Remove(tmpPath)
		return fmt.Errorf("replace preferences file: %w", err)
	}
	return nil
}

// CloseBehavior returns the active window-close behavior ("tray" or "quit").
func (a *App) CloseBehavior() string {
	a.prefsMu.RLock()
	behavior := a.closeBehavior
	a.prefsMu.RUnlock()
	if behavior != CloseBehaviorQuit {
		return CloseBehaviorTray
	}
	return CloseBehaviorQuit
}

// SetCloseBehavior validates, updates and persists the window-close behavior.
func (a *App) SetCloseBehavior(raw string) (string, error) {
	normalized, err := NormalizeCloseBehavior(raw)
	if err != nil {
		return a.CloseBehavior(), err
	}
	a.prefsMu.Lock()
	if err := a.savePreferences(shellPreferences{CloseBehavior: normalized}); err != nil {
		current := a.closeBehavior
		a.prefsMu.Unlock()
		if current != CloseBehaviorQuit {
			current = CloseBehaviorTray
		}
		return current, err
	}
	a.closeBehavior = normalized
	a.prefsMu.Unlock()
	a.opts.Log.Printf("preferences: closeBehavior=%s", normalized)
	return normalized, nil
}
