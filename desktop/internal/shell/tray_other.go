//go:build !windows

package shell

func collectTrayDiagnostics() (string, string) {
	return "", ""
}
