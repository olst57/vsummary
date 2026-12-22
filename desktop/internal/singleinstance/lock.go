// Package singleinstance wraps mygo's single instance lock.
package singleinstance

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"net"
	"os"
	"path/filepath"
	"strconv"
	"sync"
	"time"

	"github.com/egoist/mygo"

	"vsummary/desktop/internal/config"
)

const (
	// defaultPeerWait bounds how long a secondary launch waits for a peer
	// holding the OS mutex either to accept forwarded args on mygo's socket
	// (concurrent launch) or to finish shutting down and release the mutex
	// (relaunch / update, slightly above the shell's 10s shutdown grace).
	defaultPeerWait     = 12 * time.Second
	defaultRetryInitial = 20 * time.Millisecond
	defaultRetryMax     = 100 * time.Millisecond
	forwardDialTimeout  = 500 * time.Millisecond
	forwardIOTimeout    = 2 * time.Second
)

var (
	activeMutexMu sync.Mutex
	activeMutex   *osMutex
)

type secondInstanceMessage struct {
	Args            []string `json:"args"`
	WorkingDir      string   `json:"workingDir"`
	ActivationToken string   `json:"activationToken,omitempty"`
}

type acquireDeps struct {
	acquireMutex func(scopeKey string) (*osMutex, bool, error)
	forward      func(args []string, workingDir string) bool
	requestMyGo  func() bool
	onSecond     func(func(args []string, workingDir string))
	args         func() []string
	workingDir   func() string
	maxWait      time.Duration
	initialDelay time.Duration
	maxDelay     time.Duration
	now          func() time.Time
	sleep        func(time.Duration)
}

// Acquire takes the lock for dataRoot. On Windows a named mutex is the
// authoritative guard so deep install paths (>55 chars, where mygo's Unix
// socket path can exceed the 100-byte limit and fail open) still block a
// second instance from contending on the same MySQL data directory.
// onSecond runs in the first instance when a later launch hands its command
// line over.
func Acquire(dataRoot string, log *config.Logger, onSecond func(args []string, workingDir string)) bool {
	return acquireWithDeps(dataRoot, log, onSecond, acquireDeps{
		acquireMutex: acquireOSMutex,
		forward: func(args []string, workingDir string) bool {
			return forwardToUnixSocket(mygoSocketPath(mygo.App.Name()), args, workingDir)
		},
		requestMyGo: mygo.App.RequestSingleInstanceLock,
		onSecond: func(fn func(args []string, workingDir string)) {
			mygo.App.OnSecondInstance(fn)
		},
		args: func() []string { return os.Args[1:] },
		workingDir: func() string {
			wd, _ := os.Getwd()
			return wd
		},
		maxWait:      defaultPeerWait,
		initialDelay: defaultRetryInitial,
		maxDelay:     defaultRetryMax,
		now:          time.Now,
		sleep:        time.Sleep,
	})
}

func acquireWithDeps(dataRoot string, log *config.Logger, onSecond func(args []string, workingDir string), deps acquireDeps) bool {
	if deps.now == nil {
		deps.now = time.Now
	}
	if deps.sleep == nil {
		deps.sleep = time.Sleep
	}
	if deps.initialDelay <= 0 {
		deps.initialDelay = defaultRetryInitial
	}
	if deps.maxDelay < deps.initialDelay {
		deps.maxDelay = deps.initialDelay
	}

	args := []string(nil)
	if deps.args != nil {
		args = deps.args()
	}

	mu, acquired, err := deps.acquireMutex(dataRoot)
	if err != nil {
		log.Printf("singleinstance: os mutex warning: %v", err)
	} else if !acquired {
		// Never call mygo.App.RequestSingleInstanceLock() without holding the OS
		// mutex: mygo's lock call can steal the socket lock during a concurrent
		// launch (causing both instances to exit), swallow a relaunch during
		// shutdown, or wait forever if the peer's socket never comes up.
		// Instead, forward directly over mygo's Unix socket in a bounded loop
		// while also retrying the OS mutex in case the peer is shutting down.
		wd := ""
		if deps.workingDir != nil {
			wd = deps.workingDir()
		}
		deadline := deps.now().Add(deps.maxWait)
		delay := deps.initialDelay
		for {
			if deps.forward != nil && deps.forward(args, wd) {
				log.Printf("singleinstance: forwarded args to running instance for %q; exiting args=%q", dataRoot, args)
				return false
			}
			remaining := deadline.Sub(deps.now())
			if remaining <= 0 {
				break
			}
			wait := delay
			if wait > remaining {
				wait = remaining
			}
			deps.sleep(wait)
			if delay < deps.maxDelay {
				delay = min(2*delay, deps.maxDelay)
			}
			retryMu, retryAcquired, retryErr := deps.acquireMutex(dataRoot)
			if retryErr != nil {
				log.Printf("singleinstance: os mutex retry warning: %v", retryErr)
				return false
			}
			if retryAcquired {
				mu = retryMu
				acquired = true
				log.Printf("singleinstance: acquired mutex for %q after previous instance exited", dataRoot)
				break
			}
		}
		if !acquired {
			log.Printf("singleinstance: another instance holds the mutex for %q (forward timed out after %s); exiting args=%q", dataRoot, deps.maxWait, args)
			return false
		}
	}

	if !deps.requestMyGo() {
		mu.Release()
		log.Printf("singleinstance: another instance holds the lock; exiting args=%q", args)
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
	deps.onSecond(func(secondArgs []string, workingDir string) {
		log.Printf("singleinstance: second instance args=%q workingDir=%q", secondArgs, workingDir)
		if onSecond != nil {
			onSecond(secondArgs, workingDir)
		}
	})
	return true
}

// mygoSocketPath mirrors mygo's singleInstanceSocket path calculation so a
// secondary instance can forward args without ever competing for mygo's lock.
func mygoSocketPath(appName string) string {
	sum := sha256.Sum256([]byte(appName))
	file := "mygo-" + strconv.Itoa(os.Getuid()) + "-" + hex.EncodeToString(sum[:6]) + ".sock"
	for _, dir := range []string{os.Getenv("XDG_RUNTIME_DIR"), os.TempDir(), "/tmp"} {
		if dir != "" && len(filepath.Join(dir, file)) < 100 {
			return filepath.Join(dir, file)
		}
	}
	return filepath.Join("/tmp", file)
}

// forwardToUnixSocket delivers args/workingDir to an already-listening mygo
// single-instance Unix socket using mygo's wire format without taking any lock.
func forwardToUnixSocket(socketPath string, args []string, workingDir string) bool {
	if socketPath == "" {
		return false
	}
	conn, err := net.DialTimeout("unix", socketPath, forwardDialTimeout)
	if err != nil {
		return false
	}
	defer conn.Close()

	allowForeground()

	token := os.Getenv("XDG_ACTIVATION_TOKEN")
	if token == "" {
		token = os.Getenv("DESKTOP_STARTUP_ID")
	}
	msg, err := json.Marshal(secondInstanceMessage{
		Args:            args,
		WorkingDir:      workingDir,
		ActivationToken: token,
	})
	if err != nil {
		return false
	}

	_ = conn.SetDeadline(time.Now().Add(forwardIOTimeout))
	if _, err = conn.Write(msg); err != nil {
		return false
	}
	if uc, ok := conn.(*net.UnixConn); ok {
		_ = uc.CloseWrite()
	}
	var ack [1]byte
	_, err = conn.Read(ack[:])
	if errors.Is(err, io.EOF) {
		err = nil
	}
	return err == nil
}
