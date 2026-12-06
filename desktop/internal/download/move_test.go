package download

import (
	"errors"
	"os"
	"path/filepath"
	"testing"
)

func writeFile(t *testing.T, path, content string) {
	t.Helper()
	if err := os.WriteFile(path, []byte(content), 0o644); err != nil {
		t.Fatalf("write %s: %v", path, err)
	}
}

func TestMoveFileRename(t *testing.T) {
	dir := t.TempDir()
	src := filepath.Join(dir, "a.txt")
	dst := filepath.Join(dir, "b.txt")
	writeFile(t, src, "hello")

	if err := moveFile(src, dst); err != nil {
		t.Fatalf("moveFile: %v", err)
	}
	if _, err := os.Stat(src); !os.IsNotExist(err) {
		t.Fatalf("source still exists: %v", err)
	}
	data, err := os.ReadFile(dst)
	if err != nil {
		t.Fatalf("read destination: %v", err)
	}
	if string(data) != "hello" {
		t.Fatalf("destination = %q", data)
	}
}

func TestMoveFileFallsBackOnLinkError(t *testing.T) {
	old := renameFile
	t.Cleanup(func() { renameFile = old })
	renameFile = func(src, dst string) error {
		return &os.LinkError{Op: "rename", Old: src, New: dst, Err: errors.New("EXDEV")}
	}

	dir := t.TempDir()
	src := filepath.Join(dir, "a.bin")
	dst := filepath.Join(dir, "b.bin")
	content := make([]byte, 3<<20)
	for i := range content {
		content[i] = byte(i % 251)
	}
	if err := os.WriteFile(src, content, 0o644); err != nil {
		t.Fatalf("write source: %v", err)
	}

	if err := moveFile(src, dst); err != nil {
		t.Fatalf("moveFile fallback: %v", err)
	}
	if _, err := os.Stat(src); !os.IsNotExist(err) {
		t.Fatalf("source still exists after copy fallback: %v", err)
	}
	got, err := os.ReadFile(dst)
	if err != nil {
		t.Fatalf("read fallback destination: %v", err)
	}
	if len(got) != len(content) {
		t.Fatalf("copied %d bytes, want %d", len(got), len(content))
	}
	for i := range got {
		if got[i] != content[i] {
			t.Fatalf("byte %d differs", i)
		}
	}
}

func TestMoveFileReturnsOtherErrors(t *testing.T) {
	old := renameFile
	t.Cleanup(func() { renameFile = old })
	renameFile = func(src, dst string) error { return errors.New("permission denied") }

	dir := t.TempDir()
	src := filepath.Join(dir, "a.txt")
	dst := filepath.Join(dir, "b.txt")
	writeFile(t, src, "x")

	if err := moveFile(src, dst); err == nil {
		t.Fatal("moveFile succeeded, want the rename error")
	}
	if _, err := os.Stat(src); err != nil {
		t.Fatalf("source was removed on a non-LinkError failure: %v", err)
	}
}

func TestMoveFileFallbackFailureKeepsExistingDestination(t *testing.T) {
	old := renameFile
	t.Cleanup(func() { renameFile = old })
	renameFile = func(src, dst string) error {
		return &os.LinkError{Op: "rename", Old: src, New: dst, Err: errors.New("EXDEV")}
	}

	dir := t.TempDir()
	src := filepath.Join(dir, "missing.bin")
	dst := filepath.Join(dir, "existing.bin")
	writeFile(t, dst, "keep me")

	if err := moveFile(src, dst); err == nil {
		t.Fatal("moveFile succeeded, want the copy error")
	}
	data, err := os.ReadFile(dst)
	if err != nil {
		t.Fatalf("existing destination was removed: %v", err)
	}
	if string(data) != "keep me" {
		t.Fatalf("existing destination = %q, want %q", data, "keep me")
	}
	matches, err := filepath.Glob(dst + ".part-*")
	if err != nil {
		t.Fatalf("glob part files: %v", err)
	}
	if len(matches) != 0 {
		t.Fatalf("leftover part files: %v", matches)
	}
}

func TestMoveFileFallbackReplacesExistingDestination(t *testing.T) {
	old := renameFile
	t.Cleanup(func() { renameFile = old })
	renameFile = func(src, dst string) error {
		return &os.LinkError{Op: "rename", Old: src, New: dst, Err: errors.New("EXDEV")}
	}

	dir := t.TempDir()
	src := filepath.Join(dir, "new.bin")
	dst := filepath.Join(dir, "existing.bin")
	writeFile(t, src, "new content")
	writeFile(t, dst, "old content")

	if err := moveFile(src, dst); err != nil {
		t.Fatalf("moveFile fallback: %v", err)
	}
	data, err := os.ReadFile(dst)
	if err != nil {
		t.Fatalf("read destination: %v", err)
	}
	if string(data) != "new content" {
		t.Fatalf("destination = %q, want %q", data, "new content")
	}
	if _, err := os.Stat(src); !os.IsNotExist(err) {
		t.Fatalf("source still exists after replace: %v", err)
	}
	matches, err := filepath.Glob(dst + ".part-*")
	if err != nil {
		t.Fatalf("glob part files: %v", err)
	}
	if len(matches) != 0 {
		t.Fatalf("leftover part files: %v", matches)
	}
}

func TestSanitize(t *testing.T) {
	cases := map[string]string{
		"..\\..\\evil.mp4":   "evil.mp4",
		`C:\temp\a:b?c*.mp4`: "a_b_c_.mp4",
		"":                   "download.bin",
		" .. ":               "download.bin",
		"正常 文件.mp4":          "正常 文件.mp4",
	}
	for in, want := range cases {
		if got := Sanitize(in); got != want {
			t.Errorf("Sanitize(%q) = %q, want %q", in, got, want)
		}
	}
}
