//go:build windows

package runtime

import (
	"bufio"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"

	"golang.org/x/sys/windows"
)

const stillActive = 259

func processAlive(pid uint32) bool {
	if pid == 0 {
		return false
	}
	h, err := windows.OpenProcess(windows.PROCESS_QUERY_LIMITED_INFORMATION|windows.SYNCHRONIZE, false, pid)
	if err != nil {
		return false
	}
	defer windows.CloseHandle(h)
	var code uint32
	if err := windows.GetExitCodeProcess(h, &code); err != nil {
		return false
	}
	if code != stillActive {
		return false
	}
	event, err := windows.WaitForSingleObject(h, 0)
	return err == nil && event == uint32(windows.WAIT_TIMEOUT)
}

func waitForPids(t *testing.T, r io.Reader, want int) []uint32 {
	t.Helper()
	type line struct {
		text string
		err  error
	}
	ch := make(chan line, 32)
	go func() {
		scanner := bufio.NewScanner(r)
		for scanner.Scan() {
			ch <- line{text: scanner.Text()}
		}
		ch <- line{err: scanner.Err()}
		close(ch)
	}()

	var pids []uint32
	deadline := time.After(15 * time.Second)
	for len(pids) < want {
		select {
		case l, ok := <-ch:
			if !ok {
				t.Fatalf("helper output ended after pids %v", pids)
			}
			if l.err != nil {
				t.Fatalf("helper output: %v", l.err)
			}
			for _, prefix := range []string{"child=", "grandchild=", "child_pid="} {
				if strings.HasPrefix(l.text, prefix) {
					pid, err := strconv.ParseUint(strings.TrimSpace(strings.TrimPrefix(l.text, prefix)), 10, 32)
					if err != nil {
						t.Fatalf("parse pid from %q: %v", l.text, err)
					}
					pids = append(pids, uint32(pid))
				}
			}
		case <-deadline:
			t.Fatalf("timed out waiting for %d child pids; got %v", want, pids)
		}
	}
	return pids
}

func waitForDeath(t *testing.T, pids []uint32, timeout time.Duration) {
	t.Helper()
	deadline := time.Now().Add(timeout)
	for time.Now().Before(deadline) {
		alive := false
		for _, pid := range pids {
			if processAlive(pid) {
				alive = true
				break
			}
		}
		if !alive {
			return
		}
		time.Sleep(100 * time.Millisecond)
	}
	var survivors []uint32
	for _, pid := range pids {
		if processAlive(pid) {
			survivors = append(survivors, pid)
		}
	}
	t.Fatalf("processes still alive after %s: %v", timeout, survivors)
}

func usablePython() (string, error) {
	var candidates []string
	if p := os.Getenv("VSUMMARY_PYTHON"); p != "" {
		candidates = append(candidates, p)
	}
	for _, name := range []string{"python", "python3"} {
		if p, err := exec.LookPath(name); err == nil {
			candidates = append(candidates, p)
		}
	}
	globs := []string{
		filepath.Join(os.Getenv("LOCALAPPDATA"), "Programs", "Python", "Python*", "python.exe"),
		filepath.Join(os.Getenv("ProgramFiles"), "Python*", "python.exe"),
		filepath.Join(os.Getenv("ProgramFiles(x86)"), "Python*", "python.exe"),
	}
	for _, pattern := range globs {
		matches, _ := filepath.Glob(pattern)
		candidates = append(candidates, matches...)
	}
	seen := map[string]bool{}
	tried := make([]string, 0, len(candidates))
	for _, p := range candidates {
		key := strings.ToLower(p)
		if p == "" || seen[key] {
			continue
		}
		seen[key] = true
		tried = append(tried, p)
		out, err := exec.Command(p, "-c", "print(1)").CombinedOutput()
		if err == nil && strings.TrimSpace(string(out)) == "1" {
			return p, nil
		}
	}
	return "", fmt.Errorf("no usable Python runtime (tried %v)", tried)
}

const pythonTreeScript = `
import subprocess, sys, time
child = subprocess.Popen([sys.executable, "-c",
    "import subprocess,sys,time; g=subprocess.Popen([sys.executable,'-c','import time; time.sleep(600)']); print('grandchild='+str(g.pid), flush=True); time.sleep(600)"])
print("child=" + str(child.pid), flush=True)
time.sleep(600)
`

func TestJobObjectKillsPythonTree(t *testing.T) {
	python, err := usablePython()
	if err != nil {
		t.Skipf("Python unavailable: %v", err)
	}
	cmd := exec.Command(python, "-c", pythonTreeScript)
	cmd.SysProcAttr = sysProcAttr()
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		t.Fatalf("stdout pipe: %v", err)
	}
	var stderr strings.Builder
	cmd.Stderr = &stderr

	job, err := createKillOnCloseJob()
	if err != nil {
		t.Fatalf("create job: %v", err)
	}
	t.Cleanup(func() { _ = job.close() })

	if err := cmd.Start(); err != nil {
		t.Fatalf("start python: %v (stderr=%s)", err, stderr.String())
	}
	t.Cleanup(func() {
		if cmd.Process != nil {
			_ = cmd.Process.Kill()
		}
	})
	if err := job.assign(cmd.Process.Pid); err != nil {
		t.Fatalf("assign job: %v", err)
	}
	if err := resumeProcess(cmd.Process.Pid); err != nil {
		t.Fatalf("resume process: %v", err)
	}
	pids := waitForPids(t, stdout, 2)
	all := append([]uint32{uint32(cmd.Process.Pid)}, pids...)
	for _, pid := range all {
		if !processAlive(pid) {
			t.Fatalf("pid %d is not alive before closing the job", pid)
		}
	}

	if err := job.close(); err != nil {
		t.Fatalf("close job: %v", err)
	}
	waitForDeath(t, all, 10*time.Second)
	_ = cmd.Wait()
}

func TestJobObjectCloseKillsProcessTree(t *testing.T) {
	exe, err := os.Executable()
	if err != nil {
		t.Fatalf("os.Executable: %v", err)
	}
	cmd := exec.Command(exe, "-test.run=TestJobHelperProcess")
	cmd.Env = append(os.Environ(), "VSUMMARY_JOB_HELPER=2")
	cmd.SysProcAttr = sysProcAttr()
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		t.Fatalf("stdout pipe: %v", err)
	}
	var stderr strings.Builder
	cmd.Stderr = &stderr

	job, err := createKillOnCloseJob()
	if err != nil {
		t.Fatalf("create job: %v", err)
	}
	t.Cleanup(func() { _ = job.close() })

	if err := cmd.Start(); err != nil {
		t.Fatalf("start helper: %v (stderr=%s)", err, stderr.String())
	}
	t.Cleanup(func() {
		if cmd.Process != nil {
			_ = cmd.Process.Kill()
		}
	})
	if err := job.assign(cmd.Process.Pid); err != nil {
		t.Fatalf("assign job: %v", err)
	}
	if err := resumeProcess(cmd.Process.Pid); err != nil {
		t.Fatalf("resume process: %v", err)
	}
	pids := waitForPids(t, stdout, 2)
	all := append([]uint32{uint32(cmd.Process.Pid)}, pids...)
	for _, pid := range all {
		if !processAlive(pid) {
			t.Fatalf("pid %d is not alive before closing the job", pid)
		}
	}
	// Closing the handle must take the parent, child and grandchild.
	if err := job.close(); err != nil {
		t.Fatalf("close job: %v", err)
	}
	waitForDeath(t, all, 10*time.Second)
	_ = cmd.Wait()
}

func TestJobObjectKillLeavesNoResidue(t *testing.T) {
	exe, err := os.Executable()
	if err != nil {
		t.Fatalf("os.Executable: %v", err)
	}
	cmd := exec.Command(exe, "-test.run=TestJobHelperProcess")
	cmd.Env = append(os.Environ(), "VSUMMARY_JOB_HELPER=2")
	cmd.SysProcAttr = sysProcAttr()
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		t.Fatalf("stdout pipe: %v", err)
	}
	var stderr strings.Builder
	cmd.Stderr = &stderr

	job, err := createKillOnCloseJob()
	if err != nil {
		t.Fatalf("create job: %v", err)
	}
	t.Cleanup(func() { _ = job.close() })

	if err := cmd.Start(); err != nil {
		t.Fatalf("start helper: %v (stderr=%s)", err, stderr.String())
	}
	t.Cleanup(func() {
		if cmd.Process != nil {
			_ = cmd.Process.Kill()
		}
	})
	if err := job.assign(cmd.Process.Pid); err != nil {
		t.Fatalf("assign job: %v", err)
	}
	if err := resumeProcess(cmd.Process.Pid); err != nil {
		t.Fatalf("resume process: %v", err)
	}
	pids := waitForPids(t, stdout, 2)
	all := append([]uint32{uint32(cmd.Process.Pid)}, pids...)

	// Supervisor.Kill: close the job (kill-on-close), then kill the direct
	// child as a fallback. Nothing may survive either step.
	if err := job.close(); err != nil {
		t.Fatalf("close job: %v", err)
	}
	if err := cmd.Process.Kill(); err != nil && processAlive(uint32(cmd.Process.Pid)) {
		t.Fatalf("kill direct child: %v", err)
	}
	_ = cmd.Wait()
	waitForDeath(t, all, 10*time.Second)
}

func TestJobHelperProcess(t *testing.T) {
	depth := os.Getenv("VSUMMARY_JOB_HELPER")
	if depth == "" {
		return
	}
	n, err := strconv.Atoi(depth)
	if err != nil {
		fmt.Println("bad helper depth:", depth)
		os.Exit(2)
	}
	if n > 0 {
		exe, err := os.Executable()
		if err != nil {
			os.Exit(2)
		}
		cmd := exec.Command(exe, "-test.run=TestJobHelperProcess")
		cmd.Env = append(os.Environ(), fmt.Sprintf("VSUMMARY_JOB_HELPER=%d", n-1))
		cmd.Stdout = os.Stdout
		cmd.Stderr = os.Stderr
		if err := cmd.Start(); err != nil {
			fmt.Println("spawn failed:", err)
			os.Exit(2)
		}
		label := "child"
		if n == 1 {
			label = "grandchild"
		}
		fmt.Printf("%s=%d\n", label, cmd.Process.Pid)
	}
	time.Sleep(10 * time.Minute)
	os.Exit(0)
}
