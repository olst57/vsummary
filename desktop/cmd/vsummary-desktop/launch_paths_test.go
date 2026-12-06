package main

import (
	"os"
	"path/filepath"
	"testing"
)

func TestLaunchMediaPathsResolvesExistingFiles(t *testing.T) {
	base := t.TempDir()
	file := filepath.Join(base, "clip.mp4")
	if err := os.WriteFile(file, []byte("x"), 0o644); err != nil {
		t.Fatalf("write %s: %v", file, err)
	}
	dir := filepath.Join(base, "folder")
	if err := os.Mkdir(dir, 0o755); err != nil {
		t.Fatalf("mkdir %s: %v", dir, err)
	}

	got := launchMediaPaths([]string{file, "clip.mp4", "--port", "4173", "missing.mp4", dir, "  "}, base)
	want := []string{file, file}
	if len(got) != len(want) {
		t.Fatalf("launchMediaPaths = %v, want %v", got, want)
	}
	for i := range want {
		if got[i] != want[i] {
			t.Errorf("launchMediaPaths[%d] = %q, want %q", i, got[i], want[i])
		}
	}
}

func TestLaunchMediaPathsEmpty(t *testing.T) {
	if got := launchMediaPaths(nil, t.TempDir()); got != nil {
		t.Fatalf("launchMediaPaths(nil) = %v, want nil", got)
	}
}
