//go:build windows

package singleinstance

import (
	"path/filepath"
	"strings"
	"testing"
)

func TestAcquireOSMutexBlocksSecondInstanceEvenForLongPaths(t *testing.T) {
	longRoot := filepath.Join(t.TempDir(), strings.Repeat("very-long-install-dir-", 4), ".vsummary")
	if len(longRoot) < 90 {
		t.Fatalf("expected path >= 90 chars, got %d (%q)", len(longRoot), longRoot)
	}

	first, acquired, err := acquireOSMutex(longRoot)
	if err != nil {
		t.Fatalf("first acquire failed: %v", err)
	}
	if !acquired {
		t.Fatalf("expected first acquire to succeed")
	}
	defer first.Release()

	second, acquiredAgain, err := acquireOSMutex(longRoot)
	if err != nil {
		t.Fatalf("second acquire returned error: %v", err)
	}
	if acquiredAgain || second != nil {
		t.Fatalf("expected second acquire to be rejected while first holds mutex")
	}

	first.Release()

	third, acquiredAfterRelease, err := acquireOSMutex(longRoot)
	if err != nil {
		t.Fatalf("third acquire failed: %v", err)
	}
	if !acquiredAfterRelease {
		t.Fatalf("expected acquire to succeed after first release")
	}
	third.Release()
}
