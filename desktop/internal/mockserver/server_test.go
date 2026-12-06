package mockserver

import (
	"archive/zip"
	"bytes"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func newServer(t *testing.T, video string) *Server {
	t.Helper()
	s := New("mock", 4199, video)
	s.HealthDelay = 100 * time.Millisecond
	return s
}

func TestHealthFirstRequestDelayedThenOK(t *testing.T) {
	s := newServer(t, "")
	s.HealthDelay = 150 * time.Millisecond
	srv := httptest.NewServer(s.Handler())
	defer srv.Close()

	start := time.Now()
	resp, err := http.Get(srv.URL + "/api/health")
	if err != nil {
		t.Fatalf("first health: %v", err)
	}
	body, _ := io.ReadAll(resp.Body)
	resp.Body.Close()
	elapsed := time.Since(start)
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("status = %d, want 200", resp.StatusCode)
	}
	if string(body) != `{"status":"ok"}` {
		t.Fatalf("body = %q", body)
	}
	if elapsed < 120*time.Millisecond {
		t.Fatalf("first health returned after %s; the 150ms delay was skipped", elapsed)
	}

	start = time.Now()
	resp, err = http.Get(srv.URL + "/api/health")
	if err != nil {
		t.Fatalf("second health: %v", err)
	}
	resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("second status = %d", resp.StatusCode)
	}
	if elapsed := time.Since(start); elapsed > time.Second {
		t.Fatalf("second health took %s; only the first request may sleep", elapsed)
	}
}

func TestVideoRange(t *testing.T) {
	path := filepath.Join(t.TempDir(), "clip.mp4")
	content := bytes.Repeat([]byte("A"), 4096)
	if err := os.WriteFile(path, content, 0o644); err != nil {
		t.Fatalf("write video: %v", err)
	}
	s := newServer(t, path)
	srv := httptest.NewServer(s.Handler())
	defer srv.Close()

	req, _ := http.NewRequest(http.MethodGet, srv.URL+"/mock/video", nil)
	req.Header.Set("Range", "bytes=0-1023")
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatalf("range request: %v", err)
	}
	defer resp.Body.Close()
	data, _ := io.ReadAll(resp.Body)
	if resp.StatusCode != http.StatusPartialContent {
		t.Fatalf("status = %d, want 206", resp.StatusCode)
	}
	if got := resp.Header.Get("Content-Range"); got != "bytes 0-1023/4096" {
		t.Fatalf("Content-Range = %q", got)
	}
	if len(data) != 1024 {
		t.Fatalf("body size = %d, want 1024", len(data))
	}
	if ct := resp.Header.Get("Content-Type"); !strings.HasPrefix(ct, "video/mp4") {
		t.Fatalf("Content-Type = %q", ct)
	}
}

func TestVideoMissing(t *testing.T) {
	s := newServer(t, "")
	srv := httptest.NewServer(s.Handler())
	defer srv.Close()
	resp, err := http.Get(srv.URL + "/mock/video")
	if err != nil {
		t.Fatalf("video request: %v", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusNotFound {
		t.Fatalf("status = %d, want 404", resp.StatusCode)
	}
}

func TestSSEStreamsAndStopsOnDisconnect(t *testing.T) {
	s := newServer(t, "")
	srv := httptest.NewServer(s.Handler())
	defer srv.Close()

	resp, err := http.Get(srv.URL + "/mock/sse")
	if err != nil {
		t.Fatalf("sse connect: %v", err)
	}
	if ct := resp.Header.Get("Content-Type"); !strings.HasPrefix(ct, "text/event-stream") {
		resp.Body.Close()
		t.Fatalf("Content-Type = %q", ct)
	}
	buf := make([]byte, 256)
	n, err := resp.Body.Read(buf)
	if err != nil && err != io.EOF {
		resp.Body.Close()
		t.Fatalf("read sse: %v", err)
	}
	if !strings.Contains(string(buf[:n]), "data:") {
		resp.Body.Close()
		t.Fatalf("first chunk = %q", buf[:n])
	}
	resp.Body.Close()

	deadline := time.Now().Add(3 * time.Second)
	for s.ActiveSSE() != 0 && time.Now().Before(deadline) {
		time.Sleep(10 * time.Millisecond)
	}
	if got := s.ActiveSSE(); got != 0 {
		t.Fatalf("active SSE handlers = %d after disconnect", got)
	}
}

func TestExportHeaders(t *testing.T) {
	s := newServer(t, "")
	srv := httptest.NewServer(s.Handler())
	defer srv.Close()

	for _, tc := range []struct{ path, filename string }{
		{"/mock/export.md", `filename="poc-export.md"`},
		{"/mock/export.zip", `filename="poc-export.zip"`},
	} {
		resp, err := http.Get(srv.URL + tc.path)
		if err != nil {
			t.Fatalf("%s: %v", tc.path, err)
		}
		cd := resp.Header.Get("Content-Disposition")
		body, _ := io.ReadAll(resp.Body)
		resp.Body.Close()
		if !strings.Contains(cd, "attachment") || !strings.Contains(cd, tc.filename) {
			t.Fatalf("%s Content-Disposition = %q", tc.path, cd)
		}
		if len(body) == 0 {
			t.Fatalf("%s returned an empty body", tc.path)
		}
		switch tc.path {
		case "/mock/export.md":
			md := string(body)
			if !strings.Contains(md, "- mode: mock") {
				t.Fatalf("markdown export lost its mode: %q", md)
			}
			if !strings.Contains(md, "- origin: http://127.0.0.1:4199") {
				t.Fatalf("markdown export lost its origin: %q", md)
			}
			const prefix = "- exported: "
			idx := strings.Index(md, prefix)
			if idx < 0 {
				t.Fatalf("markdown export has no timestamp: %q", md)
			}
			stamp := md[idx+len(prefix):]
			if end := strings.IndexAny(stamp, "\r\n"); end >= 0 {
				stamp = stamp[:end]
			}
			if _, err := time.Parse(time.RFC3339, stamp); err != nil {
				t.Fatalf("markdown timestamp %q: %v", stamp, err)
			}
		case "/mock/export.zip":
			zr, err := zip.NewReader(bytes.NewReader(body), int64(len(body)))
			if err != nil {
				t.Fatalf("open zip export: %v", err)
			}
			found := false
			for _, f := range zr.File {
				if f.Name != "README.txt" {
					continue
				}
				found = true
				rc, err := f.Open()
				if err != nil {
					t.Fatalf("open README.txt: %v", err)
				}
				text, err := io.ReadAll(rc)
				rc.Close()
				if err != nil {
					t.Fatalf("read README.txt: %v", err)
				}
				if !strings.Contains(string(text), "mode=mock") || !strings.Contains(string(text), "port=4199") {
					t.Fatalf("README.txt = %q", text)
				}
			}
			if !found {
				t.Fatalf("zip export has no README.txt: %v", zr.File)
			}
		}
	}
}

func TestIndexServesHTML(t *testing.T) {
	s := newServer(t, "")
	srv := httptest.NewServer(s.Handler())
	defer srv.Close()
	resp, err := http.Get(srv.URL + "/")
	if err != nil {
		t.Fatalf("index: %v", err)
	}
	defer resp.Body.Close()
	body, _ := io.ReadAll(resp.Body)
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("status = %d", resp.StatusCode)
	}
	text := string(body)
	if !strings.Contains(text, "vsummary Desktop POC") || !strings.Contains(text, "mock") {
		t.Fatalf("index body does not look like mock.html: %.120q", text)
	}
	if strings.Contains(text, "__POC_MODE__") || strings.Contains(text, "__POC_PORT__") {
		t.Fatalf("index body still contains template placeholders")
	}
	if !strings.Contains(text, `const MODE = "mock"`) {
		t.Fatalf("index body does not contain the replaced mode")
	}
	if !strings.Contains(text, `const PORT = Number("4199")`) {
		t.Fatalf("index body does not contain the replaced port")
	}
}
