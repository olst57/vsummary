package shell

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"

	"github.com/egoist/mygo"
)

const (
	// CloseBehaviorTray hides the main window to the system tray on close.
	CloseBehaviorTray = "tray"
	// CloseBehaviorQuit stops the backend cleanly and exits the application on close.
	CloseBehaviorQuit = "quit"

	// ThemeLight forces the light appearance across the native title bar and WebView2.
	ThemeLight = "light"
	// ThemeDark forces the dark appearance across the native title bar and WebView2.
	ThemeDark = "dark"
	// ThemeSystem follows the operating system appearance dynamically.
	ThemeSystem = "system"

	shellPreferencesFile = "shell-preferences.json"
)

type shellPreferences struct {
	CloseBehavior string `json:"closeBehavior"`
	Theme         string `json:"theme,omitempty"`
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

// NormalizeTheme validates and normalizes a theme preference.
func NormalizeTheme(raw string) (string, error) {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case ThemeLight:
		return ThemeLight, nil
	case ThemeDark:
		return ThemeDark, nil
	case ThemeSystem:
		return ThemeSystem, nil
	default:
		return "", fmt.Errorf("invalid theme %q: want %q, %q or %q", raw, ThemeLight, ThemeDark, ThemeSystem)
	}
}

func themeSourceFor(theme string) mygo.ThemeSource {
	switch theme {
	case ThemeDark:
		return mygo.ThemeDark
	case ThemeSystem:
		return mygo.ThemeSystem
	default:
		return mygo.ThemeLight
	}
}

func (a *App) preferencesPath() string {
	root := strings.TrimSpace(a.opts.DataRoot)
	if root == "" {
		return ""
	}
	return filepath.Join(root, shellPreferencesFile)
}

func (a *App) closeBehaviorLocked() string {
	if a.closeBehavior != CloseBehaviorQuit {
		return CloseBehaviorTray
	}
	return CloseBehaviorQuit
}

func (a *App) themeLocked() string {
	switch a.theme {
	case ThemeDark:
		return ThemeDark
	case ThemeSystem:
		return ThemeSystem
	default:
		return ThemeLight
	}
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
	a.prefsMu.Lock()
	if normalized, err := NormalizeCloseBehavior(prefs.CloseBehavior); err == nil {
		a.closeBehavior = normalized
	}
	if normalized, err := NormalizeTheme(prefs.Theme); err == nil {
		a.theme = normalized
	}
	a.prefsMu.Unlock()
}

// savePreferencesLocked atomically writes the complete preference snapshot.
// Callers must hold a.prefsMu so concurrent updates never clobber sibling fields.
func (a *App) savePreferencesLocked(prefs shellPreferences) error {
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
	defer a.prefsMu.RUnlock()
	return a.closeBehaviorLocked()
}

// SetCloseBehavior validates, updates and persists the window-close behavior.
func (a *App) SetCloseBehavior(raw string) (string, error) {
	normalized, err := NormalizeCloseBehavior(raw)
	if err != nil {
		return a.CloseBehavior(), err
	}
	a.prefsMu.Lock()
	prefs := shellPreferences{
		CloseBehavior: normalized,
		Theme:         a.themeLocked(),
	}
	if err := a.savePreferencesLocked(prefs); err != nil {
		current := a.closeBehaviorLocked()
		a.prefsMu.Unlock()
		return current, err
	}
	a.closeBehavior = normalized
	a.prefsMu.Unlock()
	a.opts.Log.Printf("preferences: closeBehavior=%s", normalized)
	return normalized, nil
}

// Theme returns the active shell theme preference ("light", "dark" or "system").
func (a *App) Theme() string {
	a.prefsMu.RLock()
	defer a.prefsMu.RUnlock()
	return a.themeLocked()
}

// SetTheme validates, persists and applies the shell theme preference.
// Lock order is strictly themeOpMu -> prefsMu; prefsMu is released before
// calling into mygo.Theme.SetSource or the UI thread so callbacks reading
// Theme() can never deadlock.
func (a *App) SetTheme(raw string) (string, error) {
	normalized, err := NormalizeTheme(raw)
	if err != nil {
		return a.Theme(), err
	}
	a.themeOpMu.Lock()
	defer a.themeOpMu.Unlock()

	a.prefsMu.Lock()
	prefs := shellPreferences{
		CloseBehavior: a.closeBehaviorLocked(),
		Theme:         normalized,
	}
	if err := a.savePreferencesLocked(prefs); err != nil {
		current := a.themeLocked()
		a.prefsMu.Unlock()
		return current, err
	}
	a.theme = normalized
	a.prefsMu.Unlock()

	a.opts.Log.Printf("preferences: theme=%s", normalized)
	a.applyThemeSource(themeSourceFor(normalized))
	a.syncWindowAppearance()
	return normalized, nil
}
