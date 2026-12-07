//go:build windows

package shell

import (
	"fmt"
	"strings"
	"syscall"
	"unsafe"

	"golang.org/x/sys/windows"
)

var (
	user32DLL                  = windows.NewLazySystemDLL("user32.dll")
	kernel32DLL                = windows.NewLazySystemDLL("kernel32.dll")
	procGetShellWindow         = user32DLL.NewProc("GetShellWindow")
	procFindWindowW            = user32DLL.NewProc("FindWindowW")
	procGetWindowThreadProcID  = user32DLL.NewProc("GetWindowThreadProcessId")
	procWTSGetActiveConsoleSID = kernel32DLL.NewProc("WTSGetActiveConsoleSessionId")
)

type tokenElevation struct {
	TokenIsElevated uint32
}

type processSecuritySummary struct {
	IntegrityName string
	IntegrityRID  uint32
	HasIntegrity  bool
	Elevated      bool
	HasElevated   bool
	SessionID     uint32
	HasSession    bool
	Err           string
}

func integrityLabelName(rid uint32) string {
	switch {
	case rid < 0x1000:
		return "Untrusted"
	case rid < 0x2000:
		return "Low"
	case rid < 0x3000:
		return "Medium"
	case rid < 0x4000:
		return "High"
	default:
		return "System"
	}
}

func inspectProcessSecurity(pid uint32) processSecuritySummary {
	var summary processSecuritySummary
	h, err := windows.OpenProcess(windows.PROCESS_QUERY_LIMITED_INFORMATION, false, pid)
	if err != nil {
		summary.Err = fmt.Sprintf("OpenProcess: %v", err)
		return summary
	}
	defer windows.CloseHandle(h)

	if err := windows.ProcessIdToSessionId(pid, &summary.SessionID); err == nil {
		summary.HasSession = true
	}

	var tok windows.Token
	if err := windows.OpenProcessToken(h, windows.TOKEN_QUERY, &tok); err != nil {
		summary.Err = fmt.Sprintf("OpenProcessToken: %v", err)
		return summary
	}
	defer tok.Close()

	var elev tokenElevation
	var retLen uint32
	if err := windows.GetTokenInformation(
		tok,
		windows.TokenElevation,
		(*byte)(unsafe.Pointer(&elev)),
		uint32(unsafe.Sizeof(elev)),
		&retLen,
	); err == nil {
		summary.Elevated = elev.TokenIsElevated != 0
		summary.HasElevated = true
	}

	var needed uint32
	err = windows.GetTokenInformation(tok, windows.TokenIntegrityLevel, nil, 0, &needed)
	if err == windows.ERROR_INSUFFICIENT_BUFFER && needed > 0 {
		buf := make([]byte, needed)
		if err := windows.GetTokenInformation(tok, windows.TokenIntegrityLevel, &buf[0], needed, &needed); err == nil {
			tml := (*windows.Tokenmandatorylabel)(unsafe.Pointer(&buf[0]))
			if tml.Label.Sid != nil && tml.Label.Sid.SubAuthorityCount() > 0 {
				count := tml.Label.Sid.SubAuthorityCount()
				rid := tml.Label.Sid.SubAuthority(uint32(count - 1))
				summary.IntegrityRID = rid
				summary.IntegrityName = integrityLabelName(rid)
				summary.HasIntegrity = true
			}
		}
	}
	return summary
}

func findShellTrayWindow() windows.Handle {
	cls, err := syscall.UTF16PtrFromString("Shell_TrayWnd")
	if err != nil {
		return 0
	}
	r, _, _ := procFindWindowW.Call(uintptr(unsafe.Pointer(cls)), 0)
	return windows.Handle(r)
}

func activeConsoleSessionID() uint32 {
	r, _, _ := procWTSGetActiveConsoleSID.Call()
	return uint32(r)
}

func windowProcessID(hwnd windows.Handle) uint32 {
	if hwnd == 0 {
		return 0
	}
	var pid uint32
	_, _, _ = procGetWindowThreadProcID.Call(uintptr(hwnd), uintptr(unsafe.Pointer(&pid)))
	return pid
}

func formatIntegrity(s processSecuritySummary) string {
	if !s.HasIntegrity {
		if s.Err != "" {
			return "unknown(" + s.Err + ")"
		}
		return "unknown"
	}
	return fmt.Sprintf("%s(0x%x)", s.IntegrityName, s.IntegrityRID)
}

// collectTrayDiagnostics inspects Win32 UIPI, session, and shell-window state
// so desktop.log explains why Shell_NotifyIconW refused the icon.
func collectTrayDiagnostics() (line string, uipiHint string) {
	selfPID := windows.GetCurrentProcessId()
	self := inspectProcessSecurity(selfPID)
	shellWnd, _, _ := procGetShellWindow.Call()
	trayWnd := findShellTrayWindow()
	consoleSID := activeConsoleSessionID()

	parts := []string{
		fmt.Sprintf("pid=%d", selfPID),
		fmt.Sprintf("procIntegrity=%s", formatIntegrity(self)),
	}
	if self.HasElevated {
		parts = append(parts, fmt.Sprintf("elevated=%v", self.Elevated))
	}
	if self.HasSession {
		parts = append(parts, fmt.Sprintf("sessionId=%d", self.SessionID))
	}
	parts = append(parts, fmt.Sprintf("activeConsoleSessionId=%d", consoleSID))
	parts = append(parts, fmt.Sprintf("shellWnd=0x%x", shellWnd))
	parts = append(parts, fmt.Sprintf("trayWnd=0x%x", trayWnd))

	explorerPID := windowProcessID(trayWnd)
	if explorerPID == 0 && shellWnd != 0 {
		explorerPID = windowProcessID(windows.Handle(shellWnd))
	}
	if explorerPID != 0 {
		exp := inspectProcessSecurity(explorerPID)
		parts = append(parts, fmt.Sprintf("explorerPid=%d", explorerPID))
		parts = append(parts, fmt.Sprintf("explorerIntegrity=%s", formatIntegrity(exp)))
		if self.HasIntegrity && self.IntegrityRID < 0x2000 {
			uipiHint = fmt.Sprintf(
				"tray: UIPI mismatch: process integrity=%s is below Medium(0x2000) (explorer=%s); check executable Mandatory Label (icacls) or launch outside a Low-integrity folder",
				formatIntegrity(self),
				formatIntegrity(exp),
			)
		} else if self.HasIntegrity && exp.HasIntegrity && self.IntegrityRID != exp.IntegrityRID {
			uipiHint = fmt.Sprintf(
				"tray: UIPI integrity mismatch: process=%s explorer=%s",
				formatIntegrity(self),
				formatIntegrity(exp),
			)
		}
	} else if self.HasIntegrity && self.IntegrityRID < 0x2000 {
		uipiHint = fmt.Sprintf(
			"tray: process integrity=%s is below Medium(0x2000); check executable Mandatory Label (icacls)",
			formatIntegrity(self),
		)
	}
	if self.HasSession && consoleSID != 0xFFFFFFFF && self.SessionID != consoleSID {
		parts = append(parts, "sessionMismatch=true")
	}

	return "tray: diagnostics " + strings.Join(parts, " "), uipiHint
}
