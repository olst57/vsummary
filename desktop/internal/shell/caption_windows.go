//go:build windows

package shell

import (
	"unsafe"

	"golang.org/x/sys/windows"
)

var (
	dwmapiDLL                 = windows.NewLazySystemDLL("dwmapi.dll")
	procDwmSetWindowAttribute = dwmapiDLL.NewProc("DwmSetWindowAttribute")
)

// applyCaptionColors tints the native Windows 11 title bar to match the app
// toolbar palette. On Windows 10 or older builds where the attributes are
// unsupported, DwmSetWindowAttribute returns a non-zero HRESULT which is
// ignored silently so the shell falls back to mygo's standard light/dark bar.
func applyCaptionColors(hwnd uintptr, isDark, highContrast bool) {
	if hwnd == 0 || procDwmSetWindowAttribute.Find() != nil {
		return
	}
	bg, text := captionColors(isDark, highContrast)
	_, _, _ = procDwmSetWindowAttribute.Call(hwnd, dwmwaCaptionColor, uintptr(unsafe.Pointer(&bg)), unsafe.Sizeof(bg))
	_, _, _ = procDwmSetWindowAttribute.Call(hwnd, dwmwaTextColor, uintptr(unsafe.Pointer(&text)), unsafe.Sizeof(text))
}
