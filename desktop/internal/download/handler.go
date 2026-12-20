// Package download takes over WebView2 downloads so that every byte first
// lands inside the project's data root.
package download

import (
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"

	"github.com/egoist/mygo"

	"vsummary/desktop/internal/config"
)

// Handler is the download interceptor.
type Handler struct {
	DownloadsDir string
	Log          *config.Logger
	// Save is replaceable for tests; it defaults to the native save dialog.
	Save func(defaultName string) (string, error)
	// OnSaved is called once after a download was moved to its final path.
	// A cancelled or failed download never calls it.
	OnSaved func(SavedDownload)
}

// SavedDownload describes a download that reached its final path.
type SavedDownload struct {
	Path  string `json:"path"`
	Dir   string `json:"dir"`
	Name  string `json:"name"`
	Bytes int64  `json:"bytes"`
}

// New returns a handler storing temporary files under downloadsDir.
func New(downloadsDir string, log *config.Logger) *Handler {
	return &Handler{
		DownloadsDir: downloadsDir,
		Log:          log,
		Save: func(name string) (string, error) {
			return mygo.Dialog.Save(mygo.SaveDialogOptions{DefaultPath: name})
		},
	}
}

// CleanupStaleTempDirs removes leftover "dl-*" staging directories created by
// previous sessions that exited abnormally before completing a download.
func (h *Handler) CleanupStaleTempDirs() {
	if strings.TrimSpace(h.DownloadsDir) == "" {
		return
	}
	entries, err := os.ReadDir(h.DownloadsDir)
	if err != nil {
		return
	}
	for _, entry := range entries {
		if !entry.IsDir() || !strings.HasPrefix(entry.Name(), "dl-") {
			continue
		}
		target := filepath.Join(h.DownloadsDir, entry.Name())
		if err := os.RemoveAll(target); err != nil {
			h.Log.Printf("download: cleanup stale temp dir %q failed: %v", target, err)
		}
	}
}

// Attach registers the download listeners on page.
func (h *Handler) Attach(page *mygo.Page) {
	h.CleanupStaleTempDirs()
	if page == nil {
		return
	}
	page.OnWillDownload(func(e *mygo.DownloadEvent) {
		path, err := h.preparePath(e.SuggestedName)
		if err != nil {
			h.Log.Printf("download: cannot create temp dir below %q: %v", h.DownloadsDir, err)
			e.PreventDefault()
			return
		}
		e.Path = path
		h.Log.Printf("download: started url=%q -> %q", e.URL, e.Path)
	})
	page.OnDownloadDone(func(d *mygo.Download) {
		if d == nil {
			return
		}
		if d.Err != nil {
			h.Log.Printf("download: failed url=%q path=%q: %v", d.URL, d.Path, d.Err)
			h.cleanupTemp(d.Path)
			return
		}
		go h.finish(d)
	})
}

func (h *Handler) preparePath(suggested string) (string, error) {
	dir, err := os.MkdirTemp(h.DownloadsDir, "dl-*")
	if err != nil {
		return "", err
	}
	return filepath.Join(dir, Sanitize(suggested)), nil
}

func (h *Handler) finish(d *mygo.Download) {
	tempDir, ok := h.safeTempDir(d.Path)
	if !ok {
		return
	}
	dst, err := h.Save(filepath.Base(d.Path))
	if err != nil {
		h.Log.Printf("download: save dialog failed temp=%q: %v", d.Path, err)
		h.cleanupTemp(d.Path)
		return
	}
	if dst == "" {
		h.Log.Printf("download: canceled temp=%q", d.Path)
		h.cleanupTemp(d.Path)
		return
	}
	var size int64 = -1
	if st, statErr := os.Stat(d.Path); statErr == nil {
		size = st.Size()
	}
	if err := moveFile(d.Path, dst); err != nil {
		h.Log.Printf("download: move %q -> %q failed: %v", d.Path, dst, err)
		h.cleanupTemp(d.Path)
		return
	}
	if h.OnSaved != nil {
		h.OnSaved(SavedDownload{
			Path:  dst,
			Dir:   filepath.Dir(dst),
			Name:  filepath.Base(dst),
			Bytes: size,
		})
	}
	h.Log.Printf("download: saved src=%q dst=%q bytes=%d", d.Path, dst, size)
	_ = os.RemoveAll(tempDir)
}

func (h *Handler) cleanupTemp(path string) {
	if tmpDir, ok := h.safeTempDir(path); ok {
		_ = os.RemoveAll(tmpDir)
	}
}

// safeTempDir returns the temporary directory of a finished download, but
// only when the path lies strictly below DownloadsDir. Callers must never
// RemoveAll a path this function rejects.
func (h *Handler) safeTempDir(path string) (string, bool) {
	if path == "" {
		h.Log.Printf("download: empty download path; refusing to clean up")
		return "", false
	}
	tmpDir := filepath.Dir(path)
	rel, err := filepath.Rel(h.DownloadsDir, tmpDir)
	if err != nil || rel == "" || rel == "." || filepath.IsAbs(rel) ||
		rel == ".." || strings.HasPrefix(rel, ".."+string(os.PathSeparator)) {
		h.Log.Printf("download: temp dir %q is not below %q (rel=%q err=%v); refusing to clean up", tmpDir, h.DownloadsDir, rel, err)
		return "", false
	}
	return tmpDir, true
}

var reservedNames = map[string]bool{
	"CON": true, "PRN": true, "AUX": true, "NUL": true,
	"COM1": true, "COM2": true, "COM3": true, "COM4": true, "COM5": true,
	"COM6": true, "COM7": true, "COM8": true, "COM9": true,
	"LPT1": true, "LPT2": true, "LPT3": true, "LPT4": true, "LPT5": true,
	"LPT6": true, "LPT7": true, "LPT8": true, "LPT9": true,
}

// Sanitize turns a suggested name into a bare file name without separators
// or characters Windows rejects.
func Sanitize(name string) string {
	name = strings.ReplaceAll(name, `\`, "/")
	name = filepath.Base(name)
	name = strings.Map(func(r rune) rune {
		switch r {
		case '<', '>', ':', '"', '/', '\\', '|', '?', '*':
			return '_'
		}
		if r < 32 {
			return -1
		}
		return r
	}, name)
	name = strings.TrimRight(name, " .")
	if name == "" || name == "." || name == ".." {
		return "download.bin"
	}
	base, _, _ := strings.Cut(name, ".")
	base = strings.TrimRight(base, " .")
	if reservedNames[strings.ToUpper(base)] {
		name = "_" + name
	}
	return name
}

// renameFile is a seam so tests can force the cross-device branch.
var renameFile = os.Rename

// moveFile renames src to dst, falling back to a streaming copy when the
// rename fails with an *os.LinkError (EXDEV and friends). It never reads
// the whole file into memory.
func moveFile(src, dst string) error {
	err := renameFile(src, dst)
	if err == nil {
		return nil
	}
	var linkErr *os.LinkError
	if !errors.As(err, &linkErr) {
		return err
	}
	if cerr := copyFileAtomic(src, dst); cerr != nil {
		return fmt.Errorf("rename failed (%v); copy failed: %w", err, cerr)
	}
	if rerr := os.Remove(src); rerr != nil {
		return fmt.Errorf("copied to %q but could not remove %q: %w", dst, src, rerr)
	}
	return nil
}

// copyFileAtomic streams src into a sibling temp file and replaces dst only
// after the copy, Sync and Close succeeded. A failed copy never truncates or
// removes an existing dst.
func copyFileAtomic(src, dst string) error {
	in, err := os.Open(src)
	if err != nil {
		return err
	}
	defer in.Close()
	out, err := os.CreateTemp(filepath.Dir(dst), filepath.Base(dst)+".part-*")
	if err != nil {
		return err
	}
	tmp := out.Name()
	closed := false
	cleanup := func() {
		if !closed {
			_ = out.Close()
		}
		_ = os.Remove(tmp)
	}
	buf := make([]byte, 1<<20)
	if _, err := io.CopyBuffer(out, in, buf); err != nil {
		cleanup()
		return err
	}
	if err := out.Sync(); err != nil {
		cleanup()
		return err
	}
	if err := out.Close(); err != nil {
		closed = true
		cleanup()
		return err
	}
	closed = true
	if err := replaceFileAtomic(tmp, dst); err != nil {
		cleanup()
		return err
	}
	return nil
}
