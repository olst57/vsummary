package shell

import "testing"

func TestRGBToColorRefByteOrder(t *testing.T) {
	// Win32 COLORREF is 0x00BBGGRR, not 0x00RRGGBB.
	if got := rgbToColorRef(0x12, 0x34, 0x56); got != 0x00563412 {
		t.Fatalf("rgbToColorRef(0x12,0x34,0x56) = 0x%08X, want 0x00563412", got)
	}
}

func TestCaptionColorsMatchWorkspaceTokens(t *testing.T) {
	lightBg, lightText := captionColors(false, false)
	if lightBg != 0x00FFFFFF {
		t.Errorf("light bg = 0x%08X, want 0x00FFFFFF (#ffffff)", lightBg)
	}
	if lightText != 0x0017191C {
		t.Errorf("light text = 0x%08X, want 0x0017191C (#1c1917)", lightText)
	}

	darkBg, darkText := captionColors(true, false)
	if darkBg != 0x00232520 {
		t.Errorf("dark bg = 0x%08X, want 0x00232520 (#202523)", darkBg)
	}
	if darkText != 0x00DEE6E8 {
		t.Errorf("dark text = 0x%08X, want 0x00DEE6E8 (#e8e6de)", darkText)
	}

	for _, isDark := range []bool{false, true} {
		hcBg, hcText := captionColors(isDark, true)
		if hcBg != dwmwaColorDefault || hcText != dwmwaColorDefault {
			t.Errorf("highContrast(isDark=%v) = (0x%08X, 0x%08X), want DWMWA_COLOR_DEFAULT (0x%08X)", isDark, hcBg, hcText, dwmwaColorDefault)
		}
	}
}
