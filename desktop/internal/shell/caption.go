package shell

// DWM caption attribute constants (Windows 11 Build 22000+).
// DWMWA_BORDER_COLOR (34) is intentionally not overridden so Windows 11 keeps
// its native 1px focus/unfocus border feedback.
const (
	dwmwaCaptionColor = 35
	dwmwaTextColor    = 36
	dwmwaColorDefault = 0xFFFFFFFF
)

// rgbToColorRef packs 8-bit sRGB channels into a Win32 COLORREF (0x00BBGGRR).
func rgbToColorRef(r, g, b byte) uint32 {
	return uint32(r) | uint32(g)<<8 | uint32(b)<<16
}

// captionColors returns the DWMWA_CAPTION_COLOR and DWMWA_TEXT_COLOR values
// matching .workspace-toolbar-surface (--surface / --strong). When Windows
// high-contrast mode is active both revert to DWMWA_COLOR_DEFAULT so system
// accessibility colors win.
func captionColors(isDark, highContrast bool) (bg, text uint32) {
	if highContrast {
		return dwmwaColorDefault, dwmwaColorDefault
	}
	if isDark {
		// #202523 background, #e8e6de text
		return rgbToColorRef(0x20, 0x25, 0x23), rgbToColorRef(0xe8, 0xe6, 0xde)
	}
	// #ffffff background, #1c1917 text
	return rgbToColorRef(0xff, 0xff, 0xff), rgbToColorRef(0x1c, 0x19, 0x17)
}
