//go:build !windows

package download

import "os"

func replaceFileAtomic(src, dst string) error {
	return os.Rename(src, dst)
}
