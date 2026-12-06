package download

import (
	"os"
	"path/filepath"
	"testing"

	"github.com/egoist/mygo"
)

func newTestHandler(t *testing.T) (*Handler, string) {
	t.Helper()
	dir := t.TempDir()
	return &Handler{
		DownloadsDir: dir,
		Save: func(string) (string, error) {
			t.Fatal("Save must not be called")
			return "", nil
		},
	}, dir
}

func TestFinishEmptyPathDoesNothing(t *testing.T) {
	h, _ := newTestHandler(t)
	h.finish(&mygo.Download{Path: ""})
}

func TestFinishOutsideDownloadsDoesNotRemove(t *testing.T) {
	h, _ := newTestHandler(t)
	outside := t.TempDir()
	path := filepath.Join(outside, "keep.bin")
	writeFile(t, path, "keep me")

	h.finish(&mygo.Download{Path: path})
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("outside file was removed: %v", err)
	}
	if string(data) != "keep me" {
		t.Fatalf("outside file = %q", data)
	}
}

func TestFinishMovesFileAndCleansTemp(t *testing.T) {
	h, dir := newTestHandler(t)
	tempDir, err := os.MkdirTemp(dir, "dl-*")
	if err != nil {
		t.Fatalf("mkdir temp: %v", err)
	}
	src := filepath.Join(tempDir, "export.md")
	writeFile(t, src, "# export")
	dst := filepath.Join(t.TempDir(), "saved.md")
	h.Save = func(name string) (string, error) {
		if name != "export.md" {
			t.Fatalf("Save default name = %q", name)
		}
		return dst, nil
	}

	h.finish(&mygo.Download{Path: src})
	data, err := os.ReadFile(dst)
	if err != nil {
		t.Fatalf("read saved file: %v", err)
	}
	if string(data) != "# export" {
		t.Fatalf("saved file = %q", data)
	}
	if _, err := os.Stat(tempDir); !os.IsNotExist(err) {
		t.Fatalf("temp dir still exists: %v", err)
	}
}

func TestFinishCancelCleansTemp(t *testing.T) {
	h, dir := newTestHandler(t)
	tempDir, err := os.MkdirTemp(dir, "dl-*")
	if err != nil {
		t.Fatalf("mkdir temp: %v", err)
	}
	src := filepath.Join(tempDir, "export.zip")
	writeFile(t, src, "zip")
	h.Save = func(string) (string, error) { return "", nil }

	h.finish(&mygo.Download{Path: src})
	if _, err := os.Stat(tempDir); !os.IsNotExist(err) {
		t.Fatalf("temp dir still exists: %v", err)
	}
}

func TestPreparePathUsesDownloadsSubdir(t *testing.T) {
	h, dir := newTestHandler(t)
	path, err := h.preparePath(`..\..\evil.mp4`)
	if err != nil {
		t.Fatalf("preparePath: %v", err)
	}
	if filepath.Dir(filepath.Dir(path)) != filepath.Clean(dir) {
		t.Fatalf("temp path %q is not directly below %q", path, dir)
	}
	if got := filepath.Base(path); got != "evil.mp4" {
		t.Fatalf("prepared name = %q", got)
	}
}

func TestSanitizeWindowsReservedNames(t *testing.T) {
	cases := map[string]string{
		"CON":            "_CON",
		"con.txt":        "_con.txt",
		"Lpt9.log":       "_Lpt9.log",
		"NUL.tar.gz":     "_NUL.tar.gz",
		"CON.":           "_CON",
		"CON .txt":       "_CON .txt",
		"aux ":           "_aux",
		"COM0":           "COM0",
		"trailing...   ": "trailing",
	}
	for in, want := range cases {
		if got := Sanitize(in); got != want {
			t.Errorf("Sanitize(%q) = %q, want %q", in, got, want)
		}
	}
}
