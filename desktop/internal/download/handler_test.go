package download

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"reflect"
	"testing"

	"github.com/egoist/mygo"
)

// newFinishedDownload creates a temp download below downloadsDir and returns
// the handler and the fake download, mirroring where finish() expects it.
func newFinishedDownload(t *testing.T, content []byte) (*Handler, *mygo.Download, string) {
	t.Helper()
	downloadsDir := filepath.Join(t.TempDir(), "downloads")
	if err := os.MkdirAll(downloadsDir, 0o755); err != nil {
		t.Fatalf("create downloads dir: %v", err)
	}
	tempDir, err := os.MkdirTemp(downloadsDir, "dl-*")
	if err != nil {
		t.Fatalf("create temp download dir: %v", err)
	}
	src := filepath.Join(tempDir, "report.pdf")
	if err := os.WriteFile(src, content, 0o644); err != nil {
		t.Fatalf("write temp download: %v", err)
	}
	return New(downloadsDir, nil), &mygo.Download{URL: "https://example.test/report.pdf", Path: src}, tempDir
}

func TestFinishCallsOnSavedOnceWithExactFields(t *testing.T) {
	handler, dl, tempDir := newFinishedDownload(t, []byte("hello"))
	dst := filepath.Join(t.TempDir(), "out", "report.pdf")
	if err := os.MkdirAll(filepath.Dir(dst), 0o755); err != nil {
		t.Fatalf("create destination dir: %v", err)
	}
	handler.Save = func(string) (string, error) { return dst, nil }

	var saved []SavedDownload
	handler.OnSaved = func(d SavedDownload) { saved = append(saved, d) }

	handler.finish(dl)

	want := SavedDownload{
		Path:  dst,
		Dir:   filepath.Dir(dst),
		Name:  "report.pdf",
		Bytes: int64(len("hello")),
	}
	if len(saved) != 1 {
		t.Fatalf("OnSaved calls = %d, want 1", len(saved))
	}
	if !reflect.DeepEqual(saved[0], want) {
		t.Fatalf("OnSaved = %+v, want %+v", saved[0], want)
	}
	if _, err := os.Stat(dst); err != nil {
		t.Errorf("saved file missing: %v", err)
	}
	if _, err := os.Stat(dl.Path); !os.IsNotExist(err) {
		t.Errorf("temp download still exists: %v", err)
	}
	if _, err := os.Stat(tempDir); !os.IsNotExist(err) {
		t.Errorf("temp dir still exists: %v", err)
	}
}

func TestFinishDoesNotCallOnSavedOnCancel(t *testing.T) {
	handler, dl, _ := newFinishedDownload(t, []byte("hello"))
	handler.Save = func(string) (string, error) { return "", nil }

	called := 0
	handler.OnSaved = func(SavedDownload) { called++ }

	handler.finish(dl)

	if called != 0 {
		t.Fatalf("OnSaved calls = %d, want 0", called)
	}
}

func TestFinishDoesNotCallOnSavedOnSaveError(t *testing.T) {
	handler, dl, _ := newFinishedDownload(t, []byte("hello"))
	handler.Save = func(string) (string, error) { return "", errors.New("dialog failed") }

	called := 0
	handler.OnSaved = func(SavedDownload) { called++ }

	handler.finish(dl)

	if called != 0 {
		t.Fatalf("OnSaved calls = %d, want 0", called)
	}
}

func TestFinishDoesNotCallOnSavedWhenMoveFails(t *testing.T) {
	handler, dl, _ := newFinishedDownload(t, []byte("hello"))
	// A destination below a missing directory cannot be renamed or copied.
	dst := filepath.Join(t.TempDir(), "missing", "report.pdf")
	handler.Save = func(string) (string, error) { return dst, nil }

	called := 0
	handler.OnSaved = func(SavedDownload) { called++ }

	handler.finish(dl)

	if called != 0 {
		t.Fatalf("OnSaved calls = %d, want 0", called)
	}
}

func TestSavedDownloadJSONNames(t *testing.T) {
	data, err := json.Marshal(SavedDownload{Path: `C:\out\a.mp4`, Dir: `C:\out`, Name: "a.mp4", Bytes: 3})
	if err != nil {
		t.Fatalf("json.Marshal: %v", err)
	}
	var decoded map[string]any
	if err := json.Unmarshal(data, &decoded); err != nil {
		t.Fatalf("json.Unmarshal: %v", err)
	}
	for _, key := range []string{"path", "dir", "name", "bytes"} {
		if _, ok := decoded[key]; !ok {
			t.Errorf("payload %s has no %q field", data, key)
		}
	}
}

func TestCleanupStaleTempDirsRemovesOnlyDownloadStagingDirs(t *testing.T) {
	downloadsDir := filepath.Join(t.TempDir(), "downloads")
	if err := os.MkdirAll(downloadsDir, 0o755); err != nil {
		t.Fatalf("create downloads dir: %v", err)
	}
	staleDir, err := os.MkdirTemp(downloadsDir, "dl-*")
	if err != nil {
		t.Fatalf("create stale dir: %v", err)
	}
	if err := os.WriteFile(filepath.Join(staleDir, "partial.bin"), []byte("x"), 0o644); err != nil {
		t.Fatalf("write partial file: %v", err)
	}
	keepDir := filepath.Join(downloadsDir, "user-folder")
	if err := os.MkdirAll(keepDir, 0o755); err != nil {
		t.Fatalf("create keep dir: %v", err)
	}
	keepFile := filepath.Join(downloadsDir, "dl-not-a-dir.txt")
	if err := os.WriteFile(keepFile, []byte("keep"), 0o644); err != nil {
		t.Fatalf("write keep file: %v", err)
	}

	handler := New(downloadsDir, nil)
	handler.CleanupStaleTempDirs()

	if _, err := os.Stat(staleDir); !os.IsNotExist(err) {
		t.Fatalf("stale dir %q still exists (err=%v)", staleDir, err)
	}
	if _, err := os.Stat(keepDir); err != nil {
		t.Fatalf("unrelated dir %q should remain: %v", keepDir, err)
	}
	if _, err := os.Stat(keepFile); err != nil {
		t.Fatalf("unrelated file %q should remain: %v", keepFile, err)
	}
}
