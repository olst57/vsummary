//go:build windows

package singleinstance

import (
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"path/filepath"
	"strings"

	"golang.org/x/sys/windows"
)

type osMutex struct {
	handle windows.Handle
}

var (
	user32DLL                    = windows.NewLazySystemDLL("user32.dll")
	procAllowSetForegroundWindow = user32DLL.NewProc("AllowSetForegroundWindow")
)

func allowForeground() {
	const asfwAny = ^uintptr(0)
	_, _, _ = procAllowSetForegroundWindow.Call(asfwAny)
}

func acquireOSMutex(scopeKey string) (*osMutex, bool, error) {
	name := mutexNameForScope(scopeKey)
	ptr, err := windows.UTF16PtrFromString(name)
	if err != nil {
		return nil, false, err
	}
	handle, err := windows.CreateMutex(nil, false, ptr)
	if handle == 0 {
		return nil, false, err
	}
	if errors.Is(err, windows.ERROR_ALREADY_EXISTS) {
		_ = windows.CloseHandle(handle)
		return nil, false, nil
	}
	return &osMutex{handle: handle}, true, nil
}

func (m *osMutex) Release() {
	if m == nil || m.handle == 0 {
		return
	}
	_ = windows.CloseHandle(m.handle)
	m.handle = 0
}

func mutexNameForScope(scopeKey string) string {
	normalized := strings.ToLower(filepath.Clean(strings.TrimSpace(scopeKey)))
	sum := sha256.Sum256([]byte(normalized))
	return `Local\VSummarySingleInstance-` + hex.EncodeToString(sum[:16])
}
