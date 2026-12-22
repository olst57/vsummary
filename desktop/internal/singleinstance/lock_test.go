package singleinstance

import (
	"encoding/json"
	"io"
	"net"
	"path/filepath"
	"sync/atomic"
	"testing"
	"time"
)

func TestAcquireForwardsImmediatelyWithoutCallingMyGoLock(t *testing.T) {
	var mygoCalled atomic.Int32
	var forwardCalls atomic.Int32
	var forwardedArgs []string
	var forwardedWD string

	ok := acquireWithDeps("C:\\data", nil, nil, acquireDeps{
		acquireMutex: func(string) (*osMutex, bool, error) {
			return nil, false, nil
		},
		forward: func(args []string, wd string) bool {
			forwardCalls.Add(1)
			forwardedArgs = append([]string(nil), args...)
			forwardedWD = wd
			return true
		},
		requestMyGo: func() bool {
			mygoCalled.Add(1)
			return true
		},
		onSecond:     func(func([]string, string)) {},
		args:         func() []string { return []string{"C:\\clip.mp4"} },
		workingDir:   func() string { return "C:\\work" },
		maxWait:      200 * time.Millisecond,
		initialDelay: 5 * time.Millisecond,
		maxDelay:     20 * time.Millisecond,
	})

	if ok {
		t.Fatal("Acquire returned true when another instance held the mutex")
	}
	if mygoCalled.Load() != 0 {
		t.Fatalf("requestMyGo was called %d time(s) on !acquired path; must never compete for mygo lock", mygoCalled.Load())
	}
	if forwardCalls.Load() != 1 {
		t.Fatalf("forward calls = %d, want 1", forwardCalls.Load())
	}
	if len(forwardedArgs) != 1 || forwardedArgs[0] != "C:\\clip.mp4" || forwardedWD != "C:\\work" {
		t.Fatalf("forwarded args=%q wd=%q, want [C:\\clip.mp4] C:\\work", forwardedArgs, forwardedWD)
	}
}

func TestAcquireConcurrentLaunchRetriesForwardWithoutDoubleExit(t *testing.T) {
	var mygoCalled atomic.Int32
	var forwardAttempts atomic.Int32

	ok := acquireWithDeps("C:\\data", nil, nil, acquireDeps{
		acquireMutex: func(string) (*osMutex, bool, error) {
			return nil, false, nil
		},
		forward: func([]string, string) bool {
			// Peer took OS mutex but finishes binding socket on the 3rd attempt.
			return forwardAttempts.Add(1) >= 3
		},
		requestMyGo: func() bool {
			mygoCalled.Add(1)
			return true
		},
		onSecond:     func(func([]string, string)) {},
		args:         func() []string { return nil },
		workingDir:   func() string { return "" },
		maxWait:      200 * time.Millisecond,
		initialDelay: time.Millisecond,
		maxDelay:     5 * time.Millisecond,
	})

	if ok {
		t.Fatal("second concurrent instance must exit after forwarding")
	}
	if mygoCalled.Load() != 0 {
		t.Fatalf("requestMyGo called %d time(s); concurrent second instance must never take mygo lock", mygoCalled.Load())
	}
	if forwardAttempts.Load() != 3 {
		t.Fatalf("forward attempts = %d, want 3", forwardAttempts.Load())
	}
}

func TestAcquireSucceedsWhenShuttingDownPeerReleasesMutex(t *testing.T) {
	var mutexAttempts atomic.Int32
	var mygoCalled atomic.Int32
	var registered atomic.Bool

	ok := acquireWithDeps("C:\\data", nil, func([]string, string) {}, acquireDeps{
		acquireMutex: func(string) (*osMutex, bool, error) {
			if mutexAttempts.Add(1) < 3 {
				return nil, false, nil
			}
			return &osMutex{}, true, nil
		},
		forward: func([]string, string) bool {
			// Peer already stopped its socket on quit.
			return false
		},
		requestMyGo: func() bool {
			mygoCalled.Add(1)
			return true
		},
		onSecond: func(func([]string, string)) {
			registered.Store(true)
		},
		args:         func() []string { return nil },
		workingDir:   func() string { return "" },
		maxWait:      200 * time.Millisecond,
		initialDelay: time.Millisecond,
		maxDelay:     5 * time.Millisecond,
	})

	if !ok {
		t.Fatal("relaunch should acquire the lock once shutting-down peer releases the OS mutex")
	}
	if mygoCalled.Load() != 1 {
		t.Fatalf("requestMyGo calls = %d, want 1", mygoCalled.Load())
	}
	if !registered.Load() {
		t.Fatal("onSecond callback was not registered after acquiring lock")
	}
}

func TestAcquireBoundsWaitWhenPeerSocketNeverAnswers(t *testing.T) {
	var mygoCalled atomic.Int32
	var forwardCalls atomic.Int32
	now := time.Unix(1000, 0)

	ok := acquireWithDeps("C:\\data", nil, nil, acquireDeps{
		acquireMutex: func(string) (*osMutex, bool, error) {
			return nil, false, nil
		},
		forward: func([]string, string) bool {
			forwardCalls.Add(1)
			return false
		},
		requestMyGo: func() bool {
			mygoCalled.Add(1)
			return true
		},
		onSecond:     func(func([]string, string)) {},
		args:         func() []string { return nil },
		workingDir:   func() string { return "" },
		maxWait:      50 * time.Millisecond,
		initialDelay: 10 * time.Millisecond,
		maxDelay:     20 * time.Millisecond,
		now:          func() time.Time { return now },
		sleep:        func(d time.Duration) { now = now.Add(d) },
	})

	if ok {
		t.Fatal("Acquire returned true when peer held mutex indefinitely")
	}
	if mygoCalled.Load() != 0 {
		t.Fatalf("requestMyGo calls = %d, want 0", mygoCalled.Load())
	}
	if forwardCalls.Load() < 2 {
		t.Fatalf("expected bounded retries before giving up, got %d forward attempt(s)", forwardCalls.Load())
	}
}

func TestForwardToUnixSocketMatchesMyGoWireProtocol(t *testing.T) {
	socketPath := filepath.Join(t.TempDir(), "test.sock")
	ln, err := net.Listen("unix", socketPath)
	if err != nil {
		t.Fatalf("listen unix: %v", err)
	}
	defer ln.Close()

	received := make(chan secondInstanceMessage, 1)
	go func() {
		conn, err := ln.Accept()
		if err != nil {
			return
		}
		defer conn.Close()
		var msg secondInstanceMessage
		if err := json.NewDecoder(io.LimitReader(conn, 1<<20)).Decode(&msg); err != nil {
			return
		}
		_, _ = conn.Write([]byte{1})
		received <- msg
	}()

	if !forwardToUnixSocket(socketPath, []string{"--open", "C:\\demo.mp4"}, "C:\\dir") {
		t.Fatal("forwardToUnixSocket returned false for live unix listener")
	}

	select {
	case msg := <-received:
		if len(msg.Args) != 2 || msg.Args[0] != "--open" || msg.Args[1] != "C:\\demo.mp4" {
			t.Fatalf("received args = %q, want [--open C:\\demo.mp4]", msg.Args)
		}
		if msg.WorkingDir != "C:\\dir" {
			t.Fatalf("received workingDir = %q, want C:\\dir", msg.WorkingDir)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("listener did not receive forwarded message")
	}
}
