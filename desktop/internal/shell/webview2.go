package shell

import "github.com/egoist/mygo"

// webView2DownloadURL is Microsoft's Evergreen Bootstrapper for the WebView2
// Runtime.
const webView2DownloadURL = "https://go.microsoft.com/fwlink/p/?LinkId=2124703"

const (
	webView2MissingLog = "webview2: Microsoft Edge WebView2 Runtime is not installed"
	webView2GuideTitle = "缺少 WebView2 运行时"
	webView2Download   = "下载 WebView2 运行时"
	webView2Cancel     = "取消并退出"
)

// WebViewAction is the user's choice in the missing-WebView2 dialog.
type WebViewAction int

const (
	// WebViewActionDownload opens the official installer download page.
	WebViewActionDownload WebViewAction = iota
	// WebViewActionCancel exits without opening anything.
	WebViewActionCancel
)

// WebViewGuide is the native dialog shown when the WebView2 Runtime is
// missing.
type WebViewGuide struct {
	Title          string
	Message        string
	DownloadButton string
	CancelButton   string
}

func newWebViewGuide() WebViewGuide {
	return WebViewGuide{
		Title: webView2GuideTitle,
		Message: "VSummary 桌面版需要 Microsoft Edge WebView2 Runtime 才能运行。\n\n" +
			"请下载并安装 WebView2 运行时后重新打开 VSummary。\n\n" +
			"如果暂时不想安装，可以运行本目录下的 start.bat，在浏览器中使用。",
		DownloadButton: webView2Download,
		CancelButton:   webView2Cancel,
	}
}

// ensureWebViewAvailable checks for the system WebView2 Runtime before the
// main window is created. When it is missing it shows a native guide and
// exits gracefully; it never lets NewWindow panic.
func (a *App) ensureWebViewAvailable() bool {
	available := a.webViewAvailable
	if available == nil {
		available = mygo.WebViewAvailable
	}
	if available() {
		return true
	}

	a.opts.Log.Printf(webView2MissingLog)
	guide := newWebViewGuide()
	show := a.showWebViewDialog
	if show == nil {
		show = a.showDefaultWebViewDialog
	}
	action := show(guide)

	switch action {
	case WebViewActionDownload:
		a.opts.Log.Printf("webview2: user chose to download the runtime")
		open := a.openURL
		if open == nil {
			open = openInBrowser
		}
		if err := open(webView2DownloadURL); err != nil {
			a.opts.Log.Printf("webview2: opening the download URL failed: %v", err)
		}
	default:
		a.opts.Log.Printf("webview2: user chose to cancel")
	}

	a.quitting.Store(true)
	a.quitOnce.Do(func() { close(a.quitCh) })
	a.quitApplication()
	return false
}

func (a *App) showDefaultWebViewDialog(guide WebViewGuide) WebViewAction {
	result, err := mygo.Dialog.Message(mygo.MessageOptions{
		Type:          mygo.MessageWarning,
		Title:         guide.Title,
		Message:       guide.Message,
		Buttons:       []string{guide.DownloadButton, guide.CancelButton},
		DefaultButton: 0,
		CancelButton:  1,
	})
	if err != nil {
		a.opts.Log.Printf("webview2: guide dialog failed: %v", err)
		return WebViewActionCancel
	}
	if result.Button == 0 {
		return WebViewActionDownload
	}
	return WebViewActionCancel
}
