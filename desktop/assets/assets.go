// Package assets embeds the POC's static files.
//
// This package declaration is the only file outside the Stage 1 allowed
// list: Go's embed directive cannot reach a parent directory, so the asset
// files keep their spec paths (desktop/assets/*) and this file declares the
// package that embeds them.
package assets

import _ "embed"

// SplashHTML is the startup splash shown while the origin is polled.
//
//go:embed splash.html
var SplashHTML string

// MockHTML is the mock console served at GET /.
//
//go:embed mock.html
var MockHTML string

// TrayPNG is the tray icon copied from the extension's icon-32.png.
//
//go:embed tray.png
var TrayPNG []byte

// AppIconPNG is the 256x256 transparent window/taskbar icon rasterized from
// assets/logo.svg in the fixed indigo brand color (#6366F1).
//
//go:embed app-icon.png
var AppIconPNG []byte
