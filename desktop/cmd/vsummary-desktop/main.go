// Command vsummary-desktop is the Stage 1 minimal desktop shell POC.
package main

import (
	"encoding/json"
	"errors"
	"fmt"
	stdlog "log"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"time"

	"github.com/egoist/mygo"

	"vsummary/desktop/internal/bridge"
	"vsummary/desktop/internal/config"
	"vsummary/desktop/internal/mockserver"
	"vsummary/desktop/internal/runtime"
	"vsummary/desktop/internal/shell"
	"vsummary/desktop/internal/singleinstance"
)

func main() {
	if err := run(); err != nil {
		fmt.Fprintf(os.Stderr, "vsummary-desktop: %v\n", err)
		os.Exit(1)
	}
}

func run() error {
	exe, err := os.Executable()
	if err != nil {
		exe = ""
	}
	opts, err := config.ParseArgs(os.Args[1:], exe)
	if err != nil {
		return err
	}
	opts.DesktopExe = exe
	// Capture the system value before this process redirects the variable.
	opts.OrigLocalAppData = os.Getenv("LOCALAPPDATA")
	// "Open with" and file-association launches append the file as a
	// positional argument, whose relative form is against our own cwd.
	launchBase, _ := os.Getwd()

	if err := config.PrepareDirs(opts.DataRoot); err != nil {
		return err
	}
	if err := config.ApplyProcessEnv(opts.DataRoot); err != nil {
		return err
	}

	ring := config.NewRing(500)
	log, err := config.NewLogger(filepath.Join(opts.DataRoot, "logs", "desktop.log"), ring)
	if err != nil {
		return fmt.Errorf("open desktop log: %w", err)
	}
	defer log.Close()
	// Route the standard logger (mygo uses it for WebView2/env diagnostics)
	// into the same project-local file. config.Logger already prefixes every
	// line with its own timestamp, so drop the standard logger's flags to
	// avoid double timestamps like "2026/12/06 13:00:00 2026-12-06 13:00:00.000 ...".
	stdlog.SetOutput(log)
	stdlog.SetFlags(0)

	mygo.App.SetName(config.AppName)
	mygo.App.SetVersion(config.AppVersion)
	mygo.App.SetPath(mygo.PathAppData, config.Subdir(opts.DataRoot, "appdata"))
	mygo.App.SetPath(mygo.PathUserData, config.Subdir(opts.DataRoot, "userdata"))
	mygo.App.SetPath(mygo.PathCache, config.Subdir(opts.DataRoot, "cache"))
	mygo.App.SetPath(mygo.PathLogs, config.Subdir(opts.DataRoot, "logs"))
	mygo.App.SetPath(mygo.PathTemp, config.Subdir(opts.DataRoot, "temp"))
	mygo.App.SetPath(mygo.PathDownloads, config.Subdir(opts.DataRoot, "downloads"))

	// Bind before Run; the retry callback is filled in once the shell exists.
	desktopBridge := &bridge.DesktopBridge{DataRoot: opts.DataRoot}
	mygo.Bind(desktopBridge)

	// mygo's single-instance socket must live inside the project and must not
	// follow --data-root. Unix socket paths are short; warn when the
	// project-local path may make mygo fall back to the system temp dir.
	runtimeDir := filepath.Join(opts.RepoRoot, ".vsummary", "runtime")
	if err := os.MkdirAll(runtimeDir, 0o700); err != nil {
		return fmt.Errorf("create single instance runtime dir: %w", err)
	}
	if err := os.Setenv("XDG_RUNTIME_DIR", runtimeDir); err != nil {
		return fmt.Errorf("set XDG_RUNTIME_DIR: %w", err)
	}
	socketName := fmt.Sprintf("mygo-%d-%s.sock", os.Getuid(), "000000000000")
	if socketPath := filepath.Join(runtimeDir, socketName); len(socketPath) >= 90 {
		log.Printf("warning: single instance socket path is %d chars (%q); mygo may fall back to the system temp directory", len(socketPath), socketPath)
	}

	// The single instance lock must be decided before any listener, window or
	// tray exists: a later launch exits without stealing a port.
	var app *shell.App
	if !singleinstance.Acquire(opts.DataRoot, log, func(args []string, workingDir string) {
		if app == nil {
			log.Printf("singleinstance: app not initialized yet; ignoring activation")
			return
		}
		// Forwarded args may still carry flags; ParseArgs keeps only the
		// positional file paths ("open with"). Fall back to the raw args
		// when that launch used an option this build does not know.
		launchArgs := args
		if parsed, err := config.ParseArgs(args, exe); err == nil {
			launchArgs = parsed.LaunchPaths
		} else {
			log.Printf("singleinstance: cannot parse forwarded args: %v", err)
		}
		if paths := launchMediaPaths(launchArgs, workingDir); len(paths) > 0 {
			app.EmitDroppedPaths(paths, "launch")
			return
		}
		app.ShowWindow()
	}) {
		return nil
	}

	// The real backend reads config/settings and secrets from <BackendRoot>\.env.
	// Seed it from .env.example on first run; fake_backend needs none. Never
	// overwrites and never blocks startup: a failure is logged and the backend's
	// own error (if any) reaches the diagnostics page.
	if opts.Mode == config.ModeLaunchBackend && opts.BackendModule != "fake_backend" {
		createdEnv, envErr := config.EnsureEnvFile(opts.BackendRoot)
		switch {
		case envErr != nil:
			log.Printf("warning: .env auto-init failed: %v", envErr)
		case createdEnv:
			log.Printf(".env: created from .env.example in %s", opts.BackendRoot)
		default:
			log.Printf(".env: already present (or no .env.example) in %s", opts.BackendRoot)
		}
	}

	var (
		mock      *mockserver.Server
		mockLn    net.Listener
		origin    string
		originErr error
	)
	// Diagnostics for the error page: the port the user asked for, and why a
	// different one ended up being used (empty when there was no fallback).
	preferredPort := opts.Port
	portFallbackReason := ""
	switch opts.Mode {
	case config.ModeMock:
		var actual int
		mockLn, actual, originErr = config.ListenMock(opts.Port)
		if originErr != nil {
			return fmt.Errorf("listen mock: %w", originErr)
		}
		opts.Port = actual
		origin = config.OriginForPort(actual)
		mock = mockserver.New(string(opts.Mode), actual, opts.VideoFile)
	case config.ModeAttach:
		origin, opts.StartupURL, opts.Port, originErr = config.ParseAttachURL(opts.AttachURL)
		if originErr != nil {
			return originErr
		}
	case config.ModeLaunchBackend:
		sel := config.SelectPort(opts.Port)
		if sel.ActualPort == 0 {
			return fmt.Errorf("select port: %s", sel.FallbackReason)
		}
		preferredPort = sel.PreferredPort
		portFallbackReason = sel.FallbackReason
		opts.Port = sel.ActualPort
		origin = config.OriginForPort(opts.Port)
		if portFallbackReason != "" {
			log.Printf("port: preferred=%d actual=%d fallback=%q; update the Chrome extension / MCP address",
				preferredPort, opts.Port, portFallbackReason)
		}
	}

	// The port, origin and fallback reason are final now; the page reads them
	// back through DesktopBridge.GetRuntimeInfo (Bind kept the pointer).
	desktopBridge.Version = config.AppVersion
	desktopBridge.Mode = string(opts.Mode)
	desktopBridge.Port = opts.Port
	desktopBridge.PreferredPort = preferredPort
	desktopBridge.PortFallbackReason = portFallbackReason
	desktopBridge.Origin = origin

	// First line of desktop.log: proves production build and trust setup.
	log.Printf("isDev=%v name=%q version=%q origins=%v dataRoot=%q repoRoot=%q",
		mygo.IsDev(), mygo.App.Name(), mygo.App.Version(), []string{origin}, opts.DataRoot, opts.RepoRoot)

	if runtimeStateFile, stateErr := writeBackendRuntimeState(opts.DataRoot, opts.Mode, preferredPort, opts.Port, origin, portFallbackReason); stateErr != nil {
		log.Printf("runtime state write failed: %v", stateErr)
	} else if runtimeStateFile != "" {
		defer func() {
			if err := os.Remove(runtimeStateFile); err == nil {
				log.Printf("runtime state cleared")
			}
		}()
	}

	if mock != nil {
		go func() {
			if err := mock.Serve(mockLn); err != nil && !errors.Is(err, http.ErrServerClosed) {
				log.Printf("mock server stopped: %v", err)
			}
		}()
	}

	newSupervisor := func() *runtime.Supervisor {
		return runtime.New(runtime.Options{
			Python:           opts.Python,
			PythonExplicit:   opts.PythonExplicit,
			BackendModule:    opts.BackendModule,
			BackendRoot:      opts.BackendRoot,
			DataRoot:         opts.DataRoot,
			Port:             opts.Port,
			MySQLHome:        opts.MySQLHome,
			DesktopExe:       opts.DesktopExe,
			OrigLocalAppData: opts.OrigLocalAppData,
			Ring:             ring,
		})
	}

	app = shell.New(shell.Options{
		Origin:             origin,
		StartupURL:         opts.StartupURL,
		Mode:               opts.Mode,
		Port:               opts.Port,
		PreferredPort:      preferredPort,
		PortFallbackReason: portFallbackReason,
		DataRoot:           opts.DataRoot,
		DownloadsDir:       config.Subdir(opts.DataRoot, "downloads"),
		NoTray:             opts.NoTray,
		LaunchBackend:      opts.Mode == config.ModeLaunchBackend,
		BackendModule:      opts.BackendModule,
		ExitAfter:          opts.ExitAfter,
		Log:                log,
		NewSupervisor:      newSupervisor,
	})
	desktopBridge.Retry = app.RetryStartup
	// The updater asks the shell to stop the backend and exit so the new
	// VSummary.exe can replace the running image.
	desktopBridge.RequestUpdateExitFn = func(delay time.Duration) error {
		app.QuitForUpdate(delay)
		return nil
	}
	desktopBridge.RestartBackendFn = app.RestartBackend
	desktopBridge.GetCloseBehaviorFn = app.CloseBehavior
	desktopBridge.SetCloseBehaviorFn = app.SetCloseBehavior
	desktopBridge.GetThemeFn = app.Theme
	desktopBridge.SetThemeFn = app.SetTheme
	// The bridge type mirrors shell.FileDropPayload; convert at the seam so
	// bridge does not depend on shell.
	desktopBridge.ConsumePendingDrop = func() *bridge.PendingFileDrop {
		if pending := app.ConsumePendingDrop(); pending != nil {
			return &bridge.PendingFileDrop{Paths: pending.Paths, Source: pending.Source}
		}
		return nil
	}

	app.Register()
	defer app.Shutdown(10 * time.Second)
	// A file-association launch queues the file until the app page loads;
	// EmitDroppedPaths buffers it and the page pulls it once its listeners
	// are registered. A launch without files does nothing here.
	if paths := launchMediaPaths(opts.LaunchPaths, launchBase); len(paths) > 0 {
		app.EmitDroppedPaths(paths, "launch")
	}
	return mygo.App.Run()
}

type backendRuntimeState struct {
	Version            int    `json:"version"`
	PID                int    `json:"pid"`
	Mode               string `json:"mode"`
	PreferredPort      int    `json:"preferredPort"`
	Port               int    `json:"port"`
	Origin             string `json:"origin"`
	PortFallbackReason string `json:"portFallbackReason,omitempty"`
	UpdatedAt          string `json:"updatedAt"`
}

func writeBackendRuntimeState(
	dataRoot string,
	mode config.Mode,
	preferredPort int,
	port int,
	origin string,
	fallbackReason string,
) (string, error) {
	if dataRoot == "" {
		return "", nil
	}
	dir := config.Subdir(dataRoot, "runtime")
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return "", err
	}
	target := filepath.Join(dir, "backend.json")
	payload, err := json.MarshalIndent(backendRuntimeState{
		Version:            1,
		PID:                os.Getpid(),
		Mode:               string(mode),
		PreferredPort:      preferredPort,
		Port:               port,
		Origin:             origin,
		PortFallbackReason: fallbackReason,
		UpdatedAt:          time.Now().Format(time.RFC3339),
	}, "", "  ")
	if err != nil {
		return "", err
	}
	payload = append(payload, '\n')
	tmp := target + ".tmp"
	if err := os.WriteFile(tmp, payload, 0o644); err != nil {
		return "", err
	}
	if err := os.Rename(tmp, target); err != nil {
		_ = os.Remove(tmp)
		return "", err
	}
	return target, nil
}
