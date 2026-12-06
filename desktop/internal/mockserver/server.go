// Package mockserver serves the POC's loopback mock origin.
package mockserver

import (
	"archive/zip"
	"bytes"
	"fmt"
	"io"
	"mime"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"vsummary/desktop/assets"
)

// Server is the in-process mock origin.
type Server struct {
	Mode      string
	Port      int
	VideoFile string

	// HealthDelay is how long the very first /api/health request sleeps.
	HealthDelay time.Duration

	healthOnce sync.Once
	activeSSE  atomic.Int64
}

// New returns a mock server. HealthDelay defaults to 1.5s.
func New(mode string, port int, videoFile string) *Server {
	return &Server{
		Mode:        mode,
		Port:        port,
		VideoFile:   videoFile,
		HealthDelay: 1500 * time.Millisecond,
	}
}

// ActiveSSE reports how many /mock/sse handlers are running (tests).
func (s *Server) ActiveSSE() int64 { return s.activeSSE.Load() }

// Handler routes the mock endpoints.
func (s *Server) Handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("/api/health", s.handleHealth)
	mux.HandleFunc("/mock/video", s.handleVideo)
	mux.HandleFunc("/mock/sse", s.handleSSE)
	mux.HandleFunc("/mock/export.md", s.handleExportMarkdown)
	mux.HandleFunc("/mock/export.zip", s.handleExportZip)
	mux.HandleFunc("/", s.handleIndex)
	return mux
}

// Serve serves the handler on ln until it closes.
func (s *Server) Serve(ln net.Listener) error {
	srv := &http.Server{Handler: s.Handler()}
	return srv.Serve(ln)
}

func allowGet(w http.ResponseWriter, r *http.Request) bool {
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		w.Header().Set("Allow", "GET, HEAD")
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return false
	}
	return true
}

func (s *Server) handleHealth(w http.ResponseWriter, r *http.Request) {
	if !allowGet(w, r) {
		return
	}
	s.healthOnce.Do(func() { time.Sleep(s.HealthDelay) })
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	_, _ = io.WriteString(w, `{"status":"ok"}`)
}

func (s *Server) handleVideo(w http.ResponseWriter, r *http.Request) {
	if !allowGet(w, r) {
		return
	}
	if s.VideoFile == "" {
		w.Header().Set("Content-Type", "application/json; charset=utf-8")
		w.WriteHeader(http.StatusNotFound)
		_, _ = io.WriteString(w, `{"error":"no --video-file configured"}`)
		return
	}
	f, err := os.Open(s.VideoFile)
	if err != nil {
		w.Header().Set("Content-Type", "application/json; charset=utf-8")
		w.WriteHeader(http.StatusNotFound)
		fmt.Fprintf(w, `{"error":%q}`, err.Error())
		return
	}
	defer f.Close()
	st, err := f.Stat()
	if err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return
	}
	if st.IsDir() {
		http.Error(w, "video path is a directory", http.StatusBadRequest)
		return
	}
	ctype := mime.TypeByExtension(strings.ToLower(filepath.Ext(s.VideoFile)))
	if ctype == "" {
		if strings.EqualFold(filepath.Ext(s.VideoFile), ".mp4") {
			ctype = "video/mp4"
		} else {
			ctype = "application/octet-stream"
		}
	}
	w.Header().Set("Content-Type", ctype)
	w.Header().Set("Accept-Ranges", "bytes")
	http.ServeContent(w, r, filepath.Base(s.VideoFile), st.ModTime(), f)
}

func (s *Server) handleSSE(w http.ResponseWriter, r *http.Request) {
	if !allowGet(w, r) {
		return
	}
	flusher, ok := w.(http.Flusher)
	if !ok {
		http.Error(w, "streaming unsupported", http.StatusInternalServerError)
		return
	}
	w.Header().Set("Content-Type", "text/event-stream; charset=utf-8")
	w.Header().Set("Cache-Control", "no-cache")
	w.Header().Set("Connection", "keep-alive")
	w.WriteHeader(http.StatusOK)
	flusher.Flush()

	s.activeSSE.Add(1)
	defer s.activeSSE.Add(-1)

	ticker := time.NewTicker(200 * time.Millisecond)
	defer ticker.Stop()
	for n := 1; ; n++ {
		select {
		case <-r.Context().Done():
			return
		case <-ticker.C:
			fmt.Fprintf(w, "id: %d\ndata: {\"n\":%d,\"t\":\"%s\"}\n\n",
				n, n, time.Now().Format(time.RFC3339))
			flusher.Flush()
		}
	}
}

func (s *Server) handleExportMarkdown(w http.ResponseWriter, r *http.Request) {
	if !allowGet(w, r) {
		return
	}
	w.Header().Set("Content-Type", "text/markdown; charset=utf-8")
	w.Header().Set("Content-Disposition", `attachment; filename="poc-export.md"`)
	fmt.Fprintf(w, "# vsummary POC export\n\n- exported: %s\n- mode: %s\n- origin: http://127.0.0.1:%d\n",
		time.Now().Format(time.RFC3339), s.Mode, s.Port)
}

func (s *Server) handleExportZip(w http.ResponseWriter, r *http.Request) {
	if !allowGet(w, r) {
		return
	}
	var buf bytes.Buffer
	zw := zip.NewWriter(&buf)
	f, err := zw.Create("README.txt")
	if err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return
	}
	fmt.Fprintf(f, "vsummary POC zip export\nmode=%s\nport=%d\nexported=%s\n",
		s.Mode, s.Port, time.Now().Format(time.RFC3339))
	if err := zw.Close(); err != nil {
		http.Error(w, err.Error(), http.StatusInternalServerError)
		return
	}
	w.Header().Set("Content-Type", "application/zip")
	w.Header().Set("Content-Disposition", `attachment; filename="poc-export.zip"`)
	w.Header().Set("Content-Length", strconv.Itoa(buf.Len()))
	_, _ = w.Write(buf.Bytes())
}

func (s *Server) handleIndex(w http.ResponseWriter, r *http.Request) {
	if r.URL.Path != "/" {
		http.NotFound(w, r)
		return
	}
	if !allowGet(w, r) {
		return
	}
	html := strings.NewReplacer(
		"__POC_MODE__", s.Mode,
		"__POC_PORT__", strconv.Itoa(s.Port),
	).Replace(assets.MockHTML)
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	_, _ = io.WriteString(w, html)
}
