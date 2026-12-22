package shell

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/egoist/mygo"

	"vsummary/desktop/internal/config"
)

func TestRetryStartupIsNonBlocking(t *testing.T) {
	// No window, no logger, no supervisor: RetryStartup only posts a signal.
	app := New(Options{})

	done := make(chan error, 1)
	go func() {
		if err := app.RetryStartup(); err != nil {
			done <- err
			return
		}
		// The retry channel has room for one signal: the second call must
		// fall through instead of blocking on a full channel.
		done <- app.RetryStartup()
	}()

	select {
	case err := <-done:
		if err != nil {
			t.Fatalf("RetryStartup returned %v", err)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("RetryStartup blocked; it must post the signal without waiting")
	}

	// A third call after the queue is full is still non-blocking.
	select {
	case <-time.After(100 * time.Millisecond):
	}
	if err := app.RetryStartup(); err != nil {
		t.Fatalf("RetryStartup returned %v", err)
	}
}

func TestRetrySignalWakesTheStartupLoop(t *testing.T) {
	app := New(Options{})
	if err := app.RetryStartup(); err != nil {
		t.Fatalf("RetryStartup: %v", err)
	}
	select {
	case <-app.retryCh:
	case <-time.After(time.Second):
		t.Fatal("no retry signal was queued")
	}
}

func TestQuitClosesQuitChannelOnce(t *testing.T) {
	app := New(Options{})
	app.quitOnce.Do(func() { close(app.quitCh) })
	// A second closer must not panic: quitOnce guards every path.
	app.quitOnce.Do(func() { close(app.quitCh) })
	select {
	case <-app.quitCh:
	default:
		t.Fatal("quit channel was not closed")
	}
}

func logLine(stamp time.Time, text string) string {
	return stamp.Format("2006-01-02 15:04:05.000") + " " + text
}

const refusalText = `mygo: the notification area did not take the tray icon "vsummary Desktop POC"`

func TestNewLogLines(t *testing.T) {
	if got := newLogLines(nil, []string{"a", "b"}); len(got) != 2 {
		t.Errorf("empty before: got %v", got)
	}
	if got := newLogLines([]string{"a", "b"}, []string{"a", "b"}); len(got) != 0 {
		t.Errorf("identical windows: got %v", got)
	}
	if got := newLogLines([]string{"a", "b"}, []string{"a", "b", "c"}); len(got) != 1 || got[0] != "c" {
		t.Errorf("appended line: got %v", got)
	}
	// The ring drops its oldest line: only the appended line is new.
	if got := newLogLines([]string{"a", "b"}, []string{"b", "c"}); len(got) != 1 || got[0] != "c" {
		t.Errorf("wrapped window: got %v", got)
	}
	if got := newLogLines([]string{"a"}, nil); got != nil {
		t.Errorf("empty after: got %v", got)
	}
}

func TestTrayRefusedInDetectsThisRound(t *testing.T) {
	started := time.Now()
	before := []string{logLine(started.Add(-time.Minute), "desktop: ready")}
	after := append(append([]string{}, before...), logLine(started.Add(100*time.Millisecond), refusalText))

	if !trayRefusedIn(before, after, started) {
		t.Fatal("refusal from this round was not detected")
	}
}

func TestTrayRefusedInIgnoresPreviousRound(t *testing.T) {
	started := time.Now()
	old := logLine(started.Add(-time.Minute), refusalText)
	before := []string{old}
	after := append(append([]string{}, before...), logLine(started.Add(100*time.Millisecond), "tray: created"))

	if trayRefusedIn(before, after, started) {
		t.Fatal("an old refusal must not fail a healthy re-registration")
	}
}

func TestTrayRefusedInIgnoresStaleTimestamp(t *testing.T) {
	started := time.Now()
	// Not in the before window (the ring wrapped) but clearly older.
	after := []string{logLine(started.Add(-30*time.Second), refusalText)}

	if trayRefusedIn(nil, after, started) {
		t.Fatal("a refusal older than this round must be ignored")
	}
}

func TestTrayRefusedInHandlesStdlibTimestamps(t *testing.T) {
	started := time.Now()
	// mygo logs through the stdlib logger, whose prefix uses slashes.
	line := started.Format("2006/01/02 15:04:05") + " " + refusalText
	if !trayRefusedIn(nil, []string{line}, started) {
		t.Fatal("stdlib-formatted refusal was not detected")
	}
}

func TestTrayRefusedInIgnoresOtherLines(t *testing.T) {
	started := time.Now()
	after := []string{
		logLine(started.Add(time.Millisecond), "tray: created"),
		"backend: started pid=1",
	}
	if trayRefusedIn(nil, after, started) {
		t.Fatal("unrelated lines must not count as a refusal")
	}
}

func TestLogLineTime(t *testing.T) {
	now := time.Now()
	for _, layout := range trayTimestamps {
		prefix := now.Format(layout)
		stamp, ok := logLineTime(prefix + " hello")
		if !ok {
			t.Fatalf("layout %q did not parse", layout)
		}
		// The layouts differ in precision, so compare the rendered prefix.
		if got := stamp.Format(layout); got != prefix {
			t.Errorf("layout %q parsed %q, want %q", layout, got, prefix)
		}
	}
	if _, ok := logLineTime("backend: started pid=1"); ok {
		t.Error("a line without a timestamp must not parse")
	}
	if _, ok := logLineTime(""); ok {
		t.Error("an empty line must not parse")
	}
}

func TestSplashStageConstantsAreSet(t *testing.T) {
	stages := []string{splashStageStarting, splashStageWaitingHealth, splashStageVerifying}
	seen := make(map[string]bool, len(stages))
	for _, stage := range stages {
		if strings.TrimSpace(stage) == "" {
			t.Error("splash stage text must not be empty")
		}
		if seen[stage] {
			t.Errorf("duplicate splash stage text %q", stage)
		}
		seen[stage] = true
	}
}

// stageScriptText is the JSON-quoted form of text as it lands in the stage
// script, so the assertions below match the writer exactly.
func stageScriptText(t *testing.T, text string) string {
	t.Helper()
	quoted, err := json.Marshal(text)
	if err != nil {
		t.Fatalf("json.Marshal(%q): %v", text, err)
	}
	return string(quoted)
}

// stageRecorder counts the writes a stage update reached the page with.
type stageRecorder struct {
	mu    sync.Mutex
	calls int
	last  string
}

func (r *stageRecorder) eval(_ context.Context, script string) (bool, error) {
	r.mu.Lock()
	r.calls++
	r.last = script
	r.mu.Unlock()
	return true, nil
}

func (r *stageRecorder) snapshot() (int, string) {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.calls, r.last
}

func TestSetSplashStageReturnsImmediately(t *testing.T) {
	// No window: page() is nil, so there is nothing to evaluate. The call must
	// publish the update and return instead of polling for a splash page.
	app := New(Options{})

	done := make(chan struct{})
	go func() {
		app.setSplashStage(splashStageStarting)
		close(done)
	}()

	select {
	case <-done:
	case <-time.After(250 * time.Millisecond):
		t.Fatal("setSplashStage blocked; it must only publish the update")
	}
	if got := app.splashStageSeq.Load(); got == 0 {
		t.Error("setSplashStage must take a new sequence number")
	}
}

func TestSetSplashStageConcurrentCallsReturnImmediately(t *testing.T) {
	app := New(Options{})
	const calls = 64

	done := make(chan struct{})
	go func() {
		var wg sync.WaitGroup
		for i := 0; i < calls; i++ {
			wg.Add(1)
			go func() {
				defer wg.Done()
				app.setSplashStage(splashStageStarting)
			}()
		}
		wg.Wait()
		close(done)
	}()

	select {
	case <-done:
	case <-time.After(2 * time.Second):
		t.Fatal("concurrent setSplashStage calls blocked")
	}
	// One number per request keeps the sequence a monotonic count of the
	// stages published, so the newest call always owns the highest number.
	if got := app.splashStageSeq.Load(); got != calls {
		t.Fatalf("sequence after %d calls = %d, want %d", calls, got, calls)
	}
}

func TestApplySplashStageDropsSupersededSequence(t *testing.T) {
	tests := []struct {
		name    string
		current uint64
		seq     uint64
		want    bool
	}{
		{name: "newest sequence applies", current: 2, seq: 2, want: true},
		{name: "older sequence is dropped", current: 2, seq: 1, want: false},
		{name: "invalidated sequence is dropped", current: 3, seq: 2, want: false},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			app := New(Options{})
			rec := &stageRecorder{}
			app.splashStageEval = rec.eval
			app.splashStageSeq.Store(tc.current)

			app.applySplashStage(tc.seq, splashStageStarting)

			calls, _ := rec.snapshot()
			if applied := calls > 0; applied != tc.want {
				t.Fatalf("sequence %d with newest %d: applied=%v, want %v", tc.seq, tc.current, applied, tc.want)
			}
		})
	}
}

func TestApplySplashStageAppliesNewestSequence(t *testing.T) {
	app := New(Options{})
	rec := &stageRecorder{}
	app.splashStageEval = rec.eval

	seq := app.splashStageSeq.Add(1)
	app.applySplashStage(seq, splashStageWaitingHealth)

	calls, last := rec.snapshot()
	if calls != 1 {
		t.Fatalf("stage writes = %d, want 1", calls)
	}
	if want := stageScriptText(t, splashStageWaitingHealth); !strings.Contains(last, want) {
		t.Fatalf("stage script %q does not carry %s", last, want)
	}
}

func TestLateSplashStageGoroutineDoesNotOverwriteNewerStage(t *testing.T) {
	// starting -> waitingHealth. The "starting" goroutine is only scheduled
	// after the newer stage already landed: the old text must never repaint
	// the page.
	app := New(Options{})
	var (
		mu      sync.Mutex
		scripts []string
	)
	app.splashStageEval = func(_ context.Context, script string) (bool, error) {
		mu.Lock()
		scripts = append(scripts, script)
		mu.Unlock()
		return true, nil
	}

	oldSeq := app.splashStageSeq.Add(1) // starting takes its number
	newSeq := app.splashStageSeq.Add(1) // waitingHealth takes a newer one
	app.applySplashStage(newSeq, splashStageWaitingHealth)

	done := make(chan struct{})
	go func() {
		defer close(done)
		app.applySplashStage(oldSeq, splashStageStarting)
	}()
	select {
	case <-done:
	case <-time.After(2 * time.Second):
		t.Fatal("the stale stage writer did not return")
	}

	mu.Lock()
	defer mu.Unlock()
	if len(scripts) != 1 {
		t.Fatalf("stage writes = %d (%v), want only the newest stage", len(scripts), scripts)
	}
	if want := stageScriptText(t, splashStageWaitingHealth); !strings.Contains(scripts[0], want) {
		t.Fatalf("last stage write %q is not the newest stage", scripts[0])
	}
}

func TestApplySplashStageIsBoundedWhenStageElementIsMissing(t *testing.T) {
	// #stage absent means the window already left the splash page: retry a
	// few frames, then stop instead of polling forever.
	app := New(Options{})
	var calls atomic.Int64
	app.splashStageEval = func(context.Context, string) (bool, error) {
		calls.Add(1)
		return false, nil
	}

	start := time.Now()
	app.applySplashStage(app.splashStageSeq.Add(1), splashStageStarting)
	elapsed := time.Since(start)

	if got := calls.Load(); got != splashStageAttempts {
		t.Fatalf("write attempts = %d, want the bounded %d", got, splashStageAttempts)
	}
	if limit := time.Duration(splashStageAttempts) * splashStageRetryDelay; elapsed > limit+time.Second {
		t.Fatalf("retry took %s; the budget must stay bounded (%s)", elapsed, limit)
	}
}

func TestApplySplashStageStopsWithoutWindow(t *testing.T) {
	app := New(Options{})

	start := time.Now()
	app.applySplashStage(app.splashStageSeq.Add(1), splashStageStarting)

	if elapsed := time.Since(start); elapsed > 50*time.Millisecond {
		t.Fatalf("no-window stage write took %s; it must stop before retrying", elapsed)
	}
}

func TestApplySplashStageStopsOnQuit(t *testing.T) {
	// The writer is waiting between retries when the app quits: it must stop
	// at once instead of sleeping through the rest of the retry budget.
	app := New(Options{})
	var calls atomic.Int64
	firstAttempt := make(chan struct{}, 1)
	app.splashStageEval = func(context.Context, string) (bool, error) {
		if calls.Add(1) == 1 {
			firstAttempt <- struct{}{}
		}
		return false, nil // #stage missing: the retry loop is waiting
	}

	done := make(chan struct{})
	go func() {
		defer close(done)
		app.applySplashStage(app.splashStageSeq.Add(1), splashStageStarting)
	}()
	select {
	case <-firstAttempt:
	case <-time.After(2 * time.Second):
		t.Fatal("the stage writer never reached the page")
	}

	start := time.Now()
	app.quitOnce.Do(func() { close(app.quitCh) })

	select {
	case <-done:
		if elapsed := time.Since(start); elapsed > 100*time.Millisecond {
			t.Fatalf("stage writer needed %s after quit; it must stop immediately", elapsed)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("the stage writer did not stop after quit")
	}

	settled := calls.Load()
	if settled >= splashStageAttempts {
		t.Fatalf("write attempts = %d after quit; the retry loop kept going", settled)
	}
	// Nothing may resume once the quit channel is closed.
	time.Sleep(2 * splashStageRetryDelay)
	if got := calls.Load(); got != settled {
		t.Fatalf("stage writer resumed after quit (%d -> %d attempts)", settled, got)
	}
}

func TestInvalidateSplashStageRetiresPendingUpdate(t *testing.T) {
	app := New(Options{})
	rec := &stageRecorder{}
	app.splashStageEval = rec.eval

	seq := app.splashStageSeq.Add(1)
	app.invalidateSplashStage()
	if got := app.splashStageSeq.Load(); got <= seq {
		t.Fatalf("invalidate left the sequence at %d, want a newer one than %d", got, seq)
	}
	app.applySplashStage(seq, splashStageStarting)

	if calls, _ := rec.snapshot(); calls != 0 {
		t.Fatalf("stage writes = %d after invalidate, want 0", calls)
	}
}

func TestShowErrorRetiresPendingStageUpdate(t *testing.T) {
	// showError replaces the splash page; a stage writer still in flight must
	// not repaint it. The window is absent here, so only the sequence moves.
	app := New(Options{})
	seq := app.splashStageSeq.Add(1)

	app.showError(errors.New("boom"))

	if got := app.splashStageSeq.Load(); got <= seq {
		t.Fatalf("showError left the sequence at %d, want a newer one than %d", got, seq)
	}
}

func TestShowSplashRetiresPreviousRoundStageUpdate(t *testing.T) {
	// Reloading the splash resets #stage; a writer from the previous round
	// must not repaint its own stage line over the fresh page.
	app := New(Options{})
	rec := &stageRecorder{}
	app.splashStageEval = rec.eval
	seq := app.splashStageSeq.Add(1)

	app.showSplash()
	app.applySplashStage(seq, splashStageWaitingHealth)

	if got := app.splashStageSeq.Load(); got <= seq {
		t.Fatalf("showSplash left the sequence at %d, want a newer one than %d", got, seq)
	}
	if calls, _ := rec.snapshot(); calls != 0 {
		t.Fatalf("stage writes = %d after showSplash, want 0", calls)
	}
}

func equalStrings(got, want []string) bool {
	if len(got) != len(want) {
		return false
	}
	for i := range got {
		if got[i] != want[i] {
			return false
		}
	}
	return true
}

func TestNormalizeDroppedPaths(t *testing.T) {
	got := NormalizeDroppedPaths([]string{
		"  C:\\media\\a.mp4  ",
		"",
		"C:/media/a.mp4",
		"C:\\media\\b.mp4",
		"   ",
		"C:\\media\\b.mp4",
	})
	want := []string{
		filepath.Clean(`C:\media\a.mp4`),
		filepath.Clean(`C:\media\b.mp4`),
	}
	if !equalStrings(got, want) {
		t.Fatalf("NormalizeDroppedPaths = %v, want %v", got, want)
	}

	if got := NormalizeDroppedPaths([]string{"", "  "}); got != nil {
		t.Errorf("all-empty paths = %v, want nil", got)
	}
	if got := NormalizeDroppedPaths(nil); got != nil {
		t.Errorf("nil paths = %v, want nil", got)
	}
	if got := NormalizeDroppedPaths([]string{`C:\media\`}); !equalStrings(got, []string{filepath.Clean(`C:\media\`)}) {
		t.Errorf("trailing separator = %v, want the cleaned path", got)
	}
}

func TestEmitDroppedPathsBuffersNewestBatchUntilReady(t *testing.T) {
	app := New(Options{})

	app.EmitDroppedPaths([]string{"C:\\old.mp4"}, "launch")
	if app.pendingDrop == nil {
		t.Fatal("the first batch was not buffered")
	}
	if app.dropReady {
		t.Fatal("a drop before LoadURL must not mark the page ready")
	}

	app.EmitDroppedPaths([]string{"C:\\new.mp4"}, "drop")
	if app.pendingDrop == nil {
		t.Fatal("the second batch was not buffered")
	}
	if want := []string{filepath.Clean(`C:\new.mp4`)}; !equalStrings(app.pendingDrop.Paths, want) {
		t.Fatalf("pending paths = %v, want only the newest batch %v", app.pendingDrop.Paths, want)
	}
	if app.pendingDrop.Source != "drop" {
		t.Errorf("pending source = %q", app.pendingDrop.Source)
	}
}

func TestConsumePendingDropTakesNewestBatchOnce(t *testing.T) {
	app := New(Options{})
	app.EmitDroppedPaths([]string{"C:\\old.mp4"}, "launch")
	app.EmitDroppedPaths([]string{"C:\\new.mp4"}, "drop")

	pending := app.ConsumePendingDrop()
	if pending == nil {
		t.Fatal("ConsumePendingDrop returned nil, want the buffered batch")
	}
	if want := []string{filepath.Clean(`C:\new.mp4`)}; !equalStrings(pending.Paths, want) {
		t.Errorf("pending paths = %v, want only the newest batch %v", pending.Paths, want)
	}
	if pending.Source != "drop" {
		t.Errorf("pending source = %q", pending.Source)
	}
	if !app.dropReady {
		t.Fatal("ConsumePendingDrop did not mark the page ready")
	}
	if app.pendingDrop != nil {
		t.Fatalf("pending drop = %+v after consume, want nil", app.pendingDrop)
	}
	if again := app.ConsumePendingDrop(); again != nil {
		t.Fatalf("second ConsumePendingDrop = %+v, want nil", again)
	}
}

func TestConsumePendingDropThenEmitSendsRealtime(t *testing.T) {
	app := New(Options{})
	app.EmitDroppedPaths([]string{"C:\\launch.mp4"}, "launch")
	if pending := app.ConsumePendingDrop(); pending == nil {
		t.Fatal("the launch batch was not consumed")
	}

	var got []FileDropPayload
	app.dropEmit = func(payload FileDropPayload) error {
		got = append(got, payload)
		return nil
	}
	app.EmitDroppedPaths([]string{"C:\\live.mp4"}, "drop")

	if len(got) != 1 {
		t.Fatalf("emitted batches = %d, want the live batch", len(got))
	}
	if want := []string{filepath.Clean(`C:\live.mp4`)}; !equalStrings(got[0].Paths, want) {
		t.Errorf("emitted paths = %v, want %v", got[0].Paths, want)
	}
	if got[0].Source != "drop" {
		t.Errorf("emitted source = %q", got[0].Source)
	}
	if app.pendingDrop != nil {
		t.Errorf("a ready page must not buffer, pending = %+v", app.pendingDrop)
	}
}

func TestEmitDroppedPathsEmitsWhenReady(t *testing.T) {
	app := New(Options{})
	app.dropReady = true

	var got []FileDropPayload
	app.dropEmit = func(payload FileDropPayload) error {
		got = append(got, payload)
		return nil
	}
	app.EmitDroppedPaths([]string{" C:\\a.mp4 ", "C:/a.mp4", ""}, "")

	if len(got) != 1 {
		t.Fatalf("emitted batches = %d, want 1", len(got))
	}
	if want := []string{filepath.Clean(`C:\a.mp4`)}; !equalStrings(got[0].Paths, want) {
		t.Errorf("emitted paths = %v, want %v", got[0].Paths, want)
	}
	if got[0].Source != "drop" {
		t.Errorf("empty source = %q, want the drop default", got[0].Source)
	}
	if app.pendingDrop != nil {
		t.Errorf("a ready page must not buffer, pending = %+v", app.pendingDrop)
	}
}

func TestEmitDroppedPathsShowsWindowWhenReady(t *testing.T) {
	app := New(Options{})
	app.dropReady = true
	app.win = &mygo.Window{}

	shows := 0
	app.showWindow = func() { shows++ }

	var got []FileDropPayload
	app.dropEmit = func(payload FileDropPayload) error {
		got = append(got, payload)
		return nil
	}

	app.EmitDroppedPaths([]string{`C:\open-with.mp4`}, "launch")

	if shows != 1 {
		t.Fatalf("showWindow calls = %d, want 1 (must restore/show hidden or minimized window on Open With)", shows)
	}
	if len(got) != 1 || got[0].Source != "launch" {
		t.Fatalf("emitted = %+v, want 1 launch batch", got)
	}
}

func TestEmitDroppedPathsEmptyDoesNotEmit(t *testing.T) {
	app := New(Options{})
	app.dropReady = true

	emitted := 0
	app.dropEmit = func(FileDropPayload) error {
		emitted++
		return nil
	}
	app.EmitDroppedPaths([]string{"   ", ""}, "launch")

	if emitted != 0 {
		t.Fatalf("empty paths emitted %d batch(es), want 0", emitted)
	}
	if app.pendingDrop != nil {
		t.Fatalf("empty paths buffered %+v, want nothing", app.pendingDrop)
	}
}

func TestEmitDroppedPathsColdStartBuffersWithoutShowing(t *testing.T) {
	app := New(Options{})
	shows := 0
	app.showWindow = func() { shows++ }

	app.EmitDroppedPaths([]string{"C:\\launch.mp4"}, "launch")

	if app.pendingDrop == nil {
		t.Fatal("a cold-start drop was not buffered")
	}
	if shows != 0 {
		t.Fatalf("cold start showed the window %d time(s); OnReadyToShow must own visibility", shows)
	}

	app.EmitDroppedPaths(nil, "")
	if shows != 0 {
		t.Fatalf("empty paths showed the window %d time(s) without a window", shows)
	}
}

func TestShowSplashAndShowErrorResetDropReadiness(t *testing.T) {
	app := New(Options{})
	app.EmitDroppedPaths([]string{"C:\\pending.mp4"}, "launch")
	app.dropReady = true

	app.showSplash()
	if app.dropReady {
		t.Error("showSplash left the page marked ready")
	}
	if app.pendingDrop == nil {
		t.Error("showSplash dropped the buffered batch")
	}

	app.dropReady = true
	app.showError(errors.New("boom"))
	if app.dropReady {
		t.Error("showError left the page marked ready")
	}
	if app.pendingDrop == nil {
		t.Error("showError dropped the buffered batch")
	}
}

func TestConsumePendingDropConcurrentWithEmit(t *testing.T) {
	app := New(Options{})
	app.dropEmit = func(FileDropPayload) error { return nil }

	const rounds = 32
	var wg sync.WaitGroup
	for i := 0; i < rounds; i++ {
		wg.Add(2)
		go func(i int) {
			defer wg.Done()
			app.EmitDroppedPaths([]string{fmt.Sprintf(`C:\drop-%d.mp4`, i)}, "drop")
		}(i)
		go func() {
			defer wg.Done()
			_ = app.ConsumePendingDrop()
		}()
	}
	wg.Wait()

	// No emitter is left: the last batch (if any) must drain, leaving nothing
	// behind and the page marked ready for realtime drops.
	_ = app.ConsumePendingDrop()
	if app.pendingDrop != nil {
		t.Fatalf("pending drop = %+v after concurrent drain", app.pendingDrop)
	}
	if !app.dropReady {
		t.Fatal("a consumed page must stay ready")
	}
}

func TestFileDropPayloadJSONNames(t *testing.T) {
	data, err := json.Marshal(FileDropPayload{Paths: []string{`C:\a.mp4`}, Source: "drop"})
	if err != nil {
		t.Fatalf("json.Marshal: %v", err)
	}
	var decoded map[string]any
	if err := json.Unmarshal(data, &decoded); err != nil {
		t.Fatalf("json.Unmarshal: %v", err)
	}
	if _, ok := decoded["paths"]; !ok {
		t.Errorf("payload %s has no paths field", data)
	}
	if _, ok := decoded["source"]; !ok {
		t.Errorf("payload %s has no source field", data)
	}
}

func TestClampUpdateDelay(t *testing.T) {
	tests := []struct {
		in   time.Duration
		want time.Duration
	}{
		{in: -time.Second, want: 0},
		{in: 0, want: 0},
		{in: time.Second, want: time.Second},
		{in: 30 * time.Second, want: 30 * time.Second},
		{in: 31 * time.Second, want: 30 * time.Second},
		{in: time.Hour, want: 30 * time.Second},
	}
	for _, tc := range tests {
		if got := clampUpdateDelay(tc.in); got != tc.want {
			t.Errorf("clampUpdateDelay(%s) = %s, want %s", tc.in, got, tc.want)
		}
	}
}

func TestQuitForUpdateShutsDownThenQuits(t *testing.T) {
	app := New(Options{})
	var (
		mu            sync.Mutex
		order         []string
		shutdownCalls int
		graceSeen     time.Duration
	)
	quitDone := make(chan struct{})
	app.shutdown = func(grace time.Duration) {
		mu.Lock()
		order = append(order, "shutdown")
		shutdownCalls++
		graceSeen = grace
		mu.Unlock()
	}
	app.quitApp = func() {
		mu.Lock()
		order = append(order, "quit")
		mu.Unlock()
		close(quitDone)
	}

	app.QuitForUpdate(0)
	select {
	case <-quitDone:
	case <-time.After(2 * time.Second):
		t.Fatal("QuitForUpdate did not quit")
	}

	if !app.quitting.Load() {
		t.Error("quitting = false, want true")
	}
	select {
	case <-app.quitCh:
	default:
		t.Error("quit channel is still open")
	}
	mu.Lock()
	defer mu.Unlock()
	if got := strings.Join(order, ","); got != "shutdown,quit" {
		t.Fatalf("order = %q, want shutdown then quit", got)
	}
	if shutdownCalls != 1 {
		t.Errorf("shutdown calls = %d, want 1", shutdownCalls)
	}
	if graceSeen != 10*time.Second {
		t.Errorf("shutdown grace = %s, want 10s", graceSeen)
	}
}

func TestQuitForUpdateIsIdempotent(t *testing.T) {
	app := New(Options{})
	app.shutdown = func(time.Duration) {}
	quitCalls := make(chan struct{}, 8)
	app.quitApp = func() { quitCalls <- struct{}{} }

	var wg sync.WaitGroup
	for i := 0; i < 8; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			app.QuitForUpdate(0)
		}()
	}
	wg.Wait()

	select {
	case <-quitCalls:
	case <-time.After(2 * time.Second):
		t.Fatal("QuitForUpdate never quit")
	}
	select {
	case <-quitCalls:
		t.Fatal("a second fix-up quit ran; QuitForUpdate must be idempotent")
	case <-time.After(100 * time.Millisecond):
	}
}

func TestQuitForUpdateDoesNotWaitAfterEarlierQuit(t *testing.T) {
	app := New(Options{})
	app.shutdown = func(time.Duration) {}
	quitCalled := make(chan struct{}, 1)
	app.quitApp = func() { quitCalled <- struct{}{} }

	app.QuitForUpdate(30 * time.Second)
	app.quitOnce.Do(func() { close(app.quitCh) })

	select {
	case <-quitCalled:
		t.Fatal("QuitForUpdate quit again after another quit path already ran")
	case <-time.After(100 * time.Millisecond):
	}
}

func TestQuitForUpdateLogsRequest(t *testing.T) {
	ring := config.NewRing(10)
	logger, err := config.NewLogger(filepath.Join(t.TempDir(), "desktop.log"), ring)
	if err != nil {
		t.Fatalf("NewLogger: %v", err)
	}
	defer logger.Close()

	app := New(Options{Log: logger})
	app.shutdown = func(time.Duration) {}
	quitDone := make(chan struct{})
	app.quitApp = func() { close(quitDone) }

	app.QuitForUpdate(-time.Second)
	select {
	case <-quitDone:
	case <-time.After(2 * time.Second):
		t.Fatal("QuitForUpdate did not quit")
	}

	want := "update: graceful exit requested (delay=0s)"
	for _, line := range ring.Last(20) {
		if strings.Contains(line, want) {
			return
		}
	}
	t.Fatalf("desktop log has no %q line: %v", want, ring.Last(20))
}

func TestQuitFromTrayShutsDownThenQuits(t *testing.T) {
	app := New(Options{})
	var (
		mu        sync.Mutex
		order     []string
		graceSeen time.Duration
	)
	quitDone := make(chan struct{})
	app.shutdown = func(grace time.Duration) {
		mu.Lock()
		order = append(order, "shutdown")
		graceSeen = grace
		mu.Unlock()
	}
	app.quitApp = func() {
		mu.Lock()
		order = append(order, "quit")
		mu.Unlock()
		close(quitDone)
	}

	app.QuitFromTray()
	select {
	case <-quitDone:
	case <-time.After(2 * time.Second):
		t.Fatal("QuitFromTray did not quit")
	}

	mu.Lock()
	defer mu.Unlock()
	if got := strings.Join(order, ","); got != "shutdown,quit" {
		t.Fatalf("order = %q, want shutdown,quit", got)
	}
	if graceSeen != 10*time.Second {
		t.Errorf("shutdown grace = %s, want 10s", graceSeen)
	}
}

func TestQuitFromTrayIsIdempotentWhileShutdownInFlight(t *testing.T) {
	app := New(Options{})
	shutdownStarted := make(chan struct{})
	releaseShutdown := make(chan struct{})
	var shutdownCalls atomic.Int32
	quitCalls := make(chan struct{}, 4)

	app.shutdown = func(time.Duration) {
		if shutdownCalls.Add(1) == 1 {
			close(shutdownStarted)
			<-releaseShutdown
		}
	}
	app.quitApp = func() { quitCalls <- struct{}{} }

	app.QuitFromTray()
	<-shutdownStarted

	// Reproducing rapid / repeated tray Quit clicks while the first 10s
	// shutdown is still in flight: must NOT call quitApp early or run a
	// second shutdown.
	app.QuitFromTray()
	app.QuitFromTray()

	select {
	case <-quitCalls:
		t.Fatal("second QuitFromTray called quitApp before first shutdown completed")
	case <-time.After(100 * time.Millisecond):
	}

	close(releaseShutdown)
	select {
	case <-quitCalls:
	case <-time.After(2 * time.Second):
		t.Fatal("first QuitFromTray never called quitApp after shutdown finished")
	}
	select {
	case <-quitCalls:
		t.Fatal("QuitFromTray called quitApp more than once")
	case <-time.After(100 * time.Millisecond):
	}
	if got := shutdownCalls.Load(); got != 1 {
		t.Fatalf("shutdown calls = %d, want 1", got)
	}
}

func TestQuitFromTrayIgnoredAfterQuitForUpdate(t *testing.T) {
	app := New(Options{})
	var shutdownCalls atomic.Int32
	quitCalls := make(chan struct{}, 2)
	app.shutdown = func(time.Duration) { shutdownCalls.Add(1) }
	app.quitApp = func() { quitCalls <- struct{}{} }

	app.QuitForUpdate(0)
	select {
	case <-quitCalls:
	case <-time.After(2 * time.Second):
		t.Fatal("QuitForUpdate did not quit")
	}

	app.QuitFromTray()
	select {
	case <-quitCalls:
		t.Fatal("QuitFromTray ran after QuitForUpdate already claimed quitOnce")
	case <-time.After(100 * time.Millisecond):
	}
	if got := shutdownCalls.Load(); got != 1 {
		t.Fatalf("shutdown calls = %d, want 1", got)
	}
}

func TestInitialWindowBounds(t *testing.T) {
	tests := []struct {
		name                               string
		workArea                           mygo.Rectangle
		width, height, minWidth, minHeight int
	}{
		{
			name:     "1080p at 100% keeps the preferred size",
			workArea: mygo.Rectangle{Width: 1920, Height: 1040},
			width:    1280, height: 800, minWidth: 960, minHeight: 600,
		},
		{
			name:     "1080p at 150% leaves a margin inside the work area",
			workArea: mygo.Rectangle{Width: 1280, Height: 688},
			width:    1256, height: 664, minWidth: 960, minHeight: 600,
		},
		{
			name:     "ultra small display shrinks the minimums with the window",
			workArea: mygo.Rectangle{Width: 800, Height: 600},
			width:    776, height: 576, minWidth: 776, minHeight: 576,
		},
		{
			name:     "tiny work area ignores the margin instead of going negative",
			workArea: mygo.Rectangle{Width: 20, Height: 20},
			width:    20, height: 20, minWidth: 20, minHeight: 20,
		},
		{
			name:     "unknown work area falls back to the defaults",
			workArea: mygo.Rectangle{},
			width:    1280, height: 800, minWidth: 960, minHeight: 600,
		},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			width, height, minWidth, minHeight := initialWindowBounds(tc.workArea)
			if width != tc.width || height != tc.height || minWidth != tc.minWidth || minHeight != tc.minHeight {
				t.Fatalf("initialWindowBounds(%+v) = (%d, %d, %d, %d), want (%d, %d, %d, %d)",
					tc.workArea, width, height, minWidth, minHeight,
					tc.width, tc.height, tc.minWidth, tc.minHeight)
			}
			if tc.workArea.Width > 0 && tc.workArea.Height > 0 {
				if width > tc.workArea.Width || height > tc.workArea.Height {
					t.Fatalf("window %dx%d exceeds work area %dx%d", width, height, tc.workArea.Width, tc.workArea.Height)
				}
				if minWidth > width || minHeight > height {
					t.Fatalf("minimum %dx%d exceeds window %dx%d", minWidth, minHeight, width, height)
				}
			}
		})
	}
}

func TestWindowBackgroundColor(t *testing.T) {
	if got := windowBackgroundColor(false); got != "#f1f5f9" {
		t.Errorf("light background = %q, want #f1f5f9", got)
	}
	if got := windowBackgroundColor(true); got != "#191d1c" {
		t.Errorf("dark background = %q, want #191d1c", got)
	}
}

func TestOnReadyWithoutWindowQuitsApplication(t *testing.T) {
	app := New(Options{})
	app.webViewAvailable = func() bool { return true }
	app.primaryWorkArea = func() mygo.Rectangle {
		return mygo.Rectangle{Width: 1920, Height: 1040}
	}
	app.isDarkTheme = func() bool { return true }
	var got mygo.WindowOptions
	app.newWindow = func(opts mygo.WindowOptions) *mygo.Window {
		got = opts
		return nil
	}
	quitCalled := make(chan struct{}, 1)
	app.quitApp = func() { quitCalled <- struct{}{} }

	app.onReady()

	select {
	case <-quitCalled:
	case <-time.After(time.Second):
		t.Fatal("onReady did not quit after NewWindow returned nil")
	}
	if !app.quitting.Load() {
		t.Error("quitting = false, want true after a failed window creation")
	}
	select {
	case <-app.quitCh:
	default:
		t.Error("quit channel is still open after a failed window creation")
	}
	if got.Width != 1280 || got.Height != 800 {
		t.Errorf("window size = %dx%d, want 1280x800", got.Width, got.Height)
	}
	if got.MinWidth != 960 || got.MinHeight != 600 {
		t.Errorf("minimum size = %dx%d, want 960x600", got.MinWidth, got.MinHeight)
	}
	if got.BackgroundColor != "#191d1c" {
		t.Errorf("background = %q, want the dark canvas #191d1c", got.BackgroundColor)
	}
}

func TestVerifyStartupTargetSkipsFakeBackend(t *testing.T) {
	app := New(Options{LaunchBackend: true, BackendModule: "fake_backend"})
	var cause error
	app.showErrorFn = func(err error) { cause = err }

	// Port 0 is never a valid listener: a probe here would fail if it ran.
	if !app.verifyStartupTarget("http://127.0.0.1:0/") {
		t.Fatal("fake_backend must not be probed")
	}
	if cause != nil {
		t.Fatalf("fake_backend produced a startup error: %v", cause)
	}
}

func TestVerifyStartupTargetSkipsModesWithoutABackend(t *testing.T) {
	app := New(Options{LaunchBackend: false, BackendModule: "backend.local.http.app"})
	var cause error
	app.showErrorFn = func(err error) { cause = err }

	if !app.verifyStartupTarget("http://127.0.0.1:0/") {
		t.Fatal("the probe must not run when the shell does not launch a backend")
	}
	if cause != nil {
		t.Fatalf("no-backend mode produced a startup error: %v", cause)
	}
}

func TestVerifyStartupTargetAcceptsHealthyPage(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/html")
		_, _ = w.Write([]byte("<!doctype html><title>VSummary</title>"))
	}))
	defer server.Close()

	app := New(Options{LaunchBackend: true, BackendModule: "backend.local.http.app"})
	var cause error
	app.showErrorFn = func(err error) { cause = err }

	if !app.verifyStartupTarget(server.URL + "/") {
		t.Fatal("a healthy page must pass the startup probe")
	}
	if cause != nil {
		t.Fatalf("healthy page produced a startup error: %v", cause)
	}
}

func TestVerifyStartupTargetReportsMissingFrontendOn404(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(http.NotFound))
	defer server.Close()

	app := New(Options{LaunchBackend: true, BackendModule: "backend.local.http.app"})
	app.dropReady = true
	var cause error
	app.showErrorFn = func(err error) { cause = err }

	if app.verifyStartupTarget(server.URL + "/") {
		t.Fatal("a 404 page must fail the startup probe")
	}
	if cause == nil {
		t.Fatal("a 404 page did not route to showError")
	}
	for _, want := range []string{"404", "src/frontend/dist/index.html", "npm --prefix src/frontend run build"} {
		if !strings.Contains(cause.Error(), want) {
			t.Errorf("error %q does not mention %q", cause, want)
		}
	}
	if app.dropReady {
		t.Error("showError must reset drop readiness for the retry")
	}
}

func TestVerifyStartupTargetReportsOtherHTTPFailures(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.Error(w, "boom", http.StatusInternalServerError)
	}))
	defer server.Close()

	app := New(Options{LaunchBackend: true, BackendModule: "backend.local.http.app"})
	var cause error
	app.showErrorFn = func(err error) { cause = err }

	if app.verifyStartupTarget(server.URL + "/") {
		t.Fatal("an HTTP 500 page must fail the startup probe")
	}
	if cause == nil || !strings.Contains(cause.Error(), "HTTP 500") {
		t.Fatalf("error = %v, want it to mention HTTP 500", cause)
	}
}

func TestVerifyStartupTargetReportsUnreachablePage(t *testing.T) {
	// Ask for a listener and close it: connecting to that address is refused
	// immediately instead of waiting for a timeout.
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("listen: %v", err)
	}
	addr := listener.Addr().String()
	if err := listener.Close(); err != nil {
		t.Fatalf("close listener: %v", err)
	}

	app := New(Options{LaunchBackend: true, BackendModule: "backend.local.http.app"})
	var cause error
	app.showErrorFn = func(err error) { cause = err }

	if app.verifyStartupTarget("http://" + addr + "/") {
		t.Fatal("an unreachable page must fail the startup probe")
	}
	if cause == nil {
		t.Fatal("an unreachable page did not route to showError")
	}
	for _, want := range []string{"无法访问启动页面", "src/frontend/dist/index.html"} {
		if !strings.Contains(cause.Error(), want) {
			t.Errorf("error %q does not mention %q", cause, want)
		}
	}
}

func TestRestartBackendRunsShutdownStartAndHealthInOrder(t *testing.T) {
	app := New(Options{LaunchBackend: true})
	var events []string
	var graceGot time.Duration
	app.shutdown = func(grace time.Duration) {
		graceGot = grace
		events = append(events, "shutdown")
	}
	app.startBackendFn = func() error {
		events = append(events, "start")
		return nil
	}
	app.waitHealthyFn = func(timeout time.Duration) error {
		events = append(events, "healthy")
		return nil
	}

	if err := app.RestartBackend(); err != nil {
		t.Fatalf("RestartBackend: %v", err)
	}
	if graceGot != 10*time.Second {
		t.Fatalf("shutdown grace = %s, want 10s", graceGot)
	}
	want := "shutdown,start,healthy"
	if got := strings.Join(events, ","); got != want {
		t.Fatalf("events = %q, want %q", got, want)
	}
}

func TestRestartBackendGuardsModeConcurrencyAndErrors(t *testing.T) {
	unmanaged := New(Options{LaunchBackend: false})
	if err := unmanaged.RestartBackend(); err == nil || !strings.Contains(err.Error(), "managed desktop mode") {
		t.Fatalf("unmanaged RestartBackend = %v, want managed desktop mode error", err)
	}

	app := New(Options{LaunchBackend: true})
	entered := make(chan struct{})
	release := make(chan struct{})
	app.shutdown = func(time.Duration) {
		close(entered)
		<-release
	}
	app.startBackendFn = func() error { return nil }
	app.waitHealthyFn = func(time.Duration) error { return nil }

	firstDone := make(chan error, 1)
	go func() {
		firstDone <- app.RestartBackend()
	}()
	<-entered

	if err := app.RestartBackend(); err == nil || !strings.Contains(err.Error(), "already in progress") {
		t.Fatalf("concurrent RestartBackend = %v, want already in progress error", err)
	}
	close(release)
	if err := <-firstDone; err != nil {
		t.Fatalf("first RestartBackend = %v, want nil", err)
	}

	// Health check failure propagates error and releases the restarting guard.
	app.shutdown = func(time.Duration) {}
	app.waitHealthyFn = func(time.Duration) error { return errors.New("boom") }
	if err := app.RestartBackend(); err == nil || !strings.Contains(err.Error(), "boom") {
		t.Fatalf("failed RestartBackend = %v, want boom", err)
	}
	app.waitHealthyFn = func(time.Duration) error { return nil }
	if err := app.RestartBackend(); err != nil {
		t.Fatalf("subsequent RestartBackend after failure = %v, want nil", err)
	}
}

func TestWaitHealthyPollsRetriesHandlesTimeoutQuitAndSeam(t *testing.T) {
	var hits atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/api/health" {
			http.NotFound(w, r)
			return
		}
		if hits.Add(1) < 3 {
			http.Error(w, "starting", http.StatusServiceUnavailable)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"status":"ok"}`))
	}))
	defer srv.Close()

	app := New(Options{Origin: srv.URL})
	if err := app.runWaitHealthy(2 * time.Second); err != nil {
		t.Fatalf("runWaitHealthy returned %v, want nil", err)
	}
	if got := hits.Load(); got != 3 {
		t.Fatalf("health probes = %d, want 3", got)
	}

	// Verify runWaitHealthy delegates to waitHealthyFn seam when installed.
	seamCalled := false
	appSeam := New(Options{})
	appSeam.waitHealthyFn = func(timeout time.Duration) error {
		seamCalled = true
		if timeout != 7*time.Second {
			t.Fatalf("waitHealthyFn timeout = %s, want 7s", timeout)
		}
		return nil
	}
	if err := appSeam.runWaitHealthy(7 * time.Second); err != nil {
		t.Fatalf("runWaitHealthy seam returned %v, want nil", err)
	}
	if !seamCalled {
		t.Fatal("runWaitHealthy did not delegate to waitHealthyFn")
	}

	// Timeout returns error cleanly.
	always503 := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		http.Error(w, "not ready", http.StatusServiceUnavailable)
	}))
	defer always503.Close()
	appTimeout := New(Options{Origin: always503.URL})
	if err := appTimeout.waitHealthy(120 * time.Millisecond); err == nil || !strings.Contains(err.Error(), "timed out") {
		t.Fatalf("waitHealthy timeout = %v, want timed out error", err)
	}

	// Quit channel interrupts wait loop promptly.
	appQuit := New(Options{Origin: always503.URL})
	close(appQuit.quitCh)
	if err := appQuit.waitHealthy(2 * time.Second); err == nil || !strings.Contains(err.Error(), "quitting") {
		t.Fatalf("waitHealthy quit = %v, want quitting error", err)
	}
}
