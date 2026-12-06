//go:build !windows

package runtime

import "syscall"

type jobObject struct{}

func createKillOnCloseJob() (*jobObject, error) { return &jobObject{}, nil }

func (j *jobObject) assign(pid int) error { return nil }

func (j *jobObject) close() error { return nil }

func sysProcAttr() *syscall.SysProcAttr { return &syscall.SysProcAttr{} }

func resumeProcess(pid int) error { return nil }
