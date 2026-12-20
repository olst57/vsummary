// Package singleinstance wraps mygo's single instance lock.
package singleinstance

import (
	"os"
	"sync"

	"github.com/egoist/mygo"

	"vsummary/desktop/internal/config"
)

var (
	activeMutexMu sync.Mutex
	activeMutex   *osMutex
)

// Acquire takes the lock for dataRoot. On Windows a named mutex is the
// authoritative guard so deep install paths (>55 chars, where mygo's Unix
// socket path can exceed the 100-byte limit and fail open) still block a
// second instance from contending on the same MySQL data directory.
// onSecond runs in the first instance when a later launch hands its command
// line over.
func Acquire(dataRoot string, log *config.Logger, onSecond func(args []string, workingDir string)) bool {
	mu, acquired, err := acquireOSMutex(dataRoot)
	if err != nil {
		log.Printf("singleinstance: os mutex warning: %v", err)
	} else if !acquired {
		// Still give mygo's socket a chance to forward args/focus to the first instance.
		_ = mygo.App.RequestSingleInstanceLock()
		log.Printf("singleinstance: another instance holds the mutex for %q; exiting args=%q", dataRoot, os.Args[1:])
		return false
	}

	if !mygo.App.RequestSingleInstanceLock() {
		mu.Release()
		log.Printf("singleinstance: another instance holds the lock; exiting args=%q", os.Args[1:])
		return false
	}
	if mu != nil {
		activeMutexMu.Lock()
		if activeMutex != nil {
			activeMutex.Release()
		}
		activeMutex = mu
		activeMutexMu.Unlock()
	}
	mygo.App.OnSecondInstance(func(args []string, workingDir string) {
		log.Printf("singleinstance: second instance args=%q workingDir=%q", args, workingDir)
		if onSecond != nil {
			onSecond(args, workingDir)
		}
	})
	return true
}
