// Package singleinstance wraps mygo's single instance lock.
package singleinstance

import (
	"os"

	"github.com/egoist/mygo"

	"vsummary/desktop/internal/config"
)

// Acquire takes the lock. When another instance owns it, Acquire returns
// false and the caller should return before creating listeners or windows.
// onSecond runs in the first instance when a later launch hands its command
// line over.
func Acquire(log *config.Logger, onSecond func(args []string, workingDir string)) bool {
	if !mygo.App.RequestSingleInstanceLock() {
		log.Printf("singleinstance: another instance holds the lock; exiting args=%q", os.Args[1:])
		return false
	}
	mygo.App.OnSecondInstance(func(args []string, workingDir string) {
		log.Printf("singleinstance: second instance args=%q workingDir=%q", args, workingDir)
		if onSecond != nil {
			onSecond(args, workingDir)
		}
	})
	return true
}
