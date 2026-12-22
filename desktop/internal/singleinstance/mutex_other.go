//go:build !windows

package singleinstance

type osMutex struct{}

func acquireOSMutex(_ string) (*osMutex, bool, error) {
	return &osMutex{}, true, nil
}

func (m *osMutex) Release() {}

func allowForeground() {}
