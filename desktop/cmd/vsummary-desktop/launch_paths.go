package main

import (
	"os"
	"path/filepath"
	"strings"
)

// launchMediaPaths turns positional launch arguments ("open with" and file
// associations) into absolute paths of existing regular files. Relative
// arguments resolve against base (the working directory the OS forwarded).
// Flag-shaped or missing arguments are ignored; the shell normalizes and
// dedupes the result again before emitting the file-drop event.
func launchMediaPaths(args []string, base string) []string {
	if len(args) == 0 {
		return nil
	}
	paths := make([]string, 0, len(args))
	for _, arg := range args {
		arg = strings.TrimSpace(arg)
		if arg == "" || strings.HasPrefix(arg, "-") {
			continue
		}
		path := arg
		if !filepath.IsAbs(path) {
			path = filepath.Join(base, path)
		}
		path = filepath.Clean(path)
		info, err := os.Stat(path)
		if err != nil || !info.Mode().IsRegular() {
			continue
		}
		paths = append(paths, path)
	}
	return paths
}
