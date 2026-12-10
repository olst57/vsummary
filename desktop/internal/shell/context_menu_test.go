package shell

import (
	"reflect"
	"testing"

	"github.com/egoist/mygo"
)

func menuLabels(m *mygo.Menu) []string {
	if m == nil {
		return nil
	}
	var out []string
	for _, it := range m.Items() {
		if it.Type == mygo.MenuItemSeparator {
			out = append(out, "---")
			continue
		}
		out = append(out, it.Label)
	}
	return out
}

func TestConfigureContextMenuSuppressesBlankSurface(t *testing.T) {
	ev := &mygo.ContextMenuEvent{
		Menu: mygo.NewMenu([]*mygo.MenuItem{
			{ID: mygo.ContextMenuBack, Label: "Back"},
			{ID: mygo.ContextMenuReload, Label: "Refresh"},
			{ID: mygo.ContextMenuPrint, Label: "Print"},
			{ID: mygo.ContextMenuInspect, Label: "Inspect"},
		}),
	}
	configureContextMenu(ev, nil, nil)
	if !ev.DefaultPrevented() {
		t.Fatalf("expected blank surface context menu to be prevented")
	}
	if ev.Menu != nil {
		t.Fatalf("expected ev.Menu to be nil when prevented, got %v", menuLabels(ev.Menu))
	}
}

func TestConfigureContextMenuEditableKeepsLocalizedEditingOnly(t *testing.T) {
	ev := &mygo.ContextMenuEvent{
		Editable: true,
		Menu: mygo.NewMenu([]*mygo.MenuItem{
			{ID: mygo.ContextMenuBack, Label: "Back"},
			{ID: mygo.ContextMenuUndo, Label: "Undo"},
			{ID: mygo.ContextMenuRedo, Label: "Redo", Disabled: true},
			{ID: mygo.ContextMenuCut, Label: "Cut"},
			{ID: mygo.ContextMenuCopy, Label: "Copy"},
			{ID: mygo.ContextMenuPaste, Label: "Paste"},
			{ID: mygo.ContextMenuDelete, Label: "Delete"},
			{ID: mygo.ContextMenuSelectAll, Label: "Select all"},
			{ID: mygo.ContextMenuPrint, Label: "Print"},
			{ID: mygo.ContextMenuEmoji, Label: "Emoji"},
		}),
	}
	configureContextMenu(ev, nil, nil)
	if ev.DefaultPrevented() {
		t.Fatalf("editable context menu should not be prevented")
	}
	want := []string{"撤销", "重做", "---", "剪切", "复制", "粘贴", "删除", "---", "全选"}
	if got := menuLabels(ev.Menu); !reflect.DeepEqual(got, want) {
		t.Fatalf("editable labels = %v, want %v", got, want)
	}
	if redo := ev.Menu.ItemByID(mygo.ContextMenuRedo); redo == nil || !redo.Disabled {
		t.Fatalf("expected Redo disabled state to be preserved")
	}
}

func TestConfigureContextMenuSelectionKeepsCopyAndSelectAll(t *testing.T) {
	ev := &mygo.ContextMenuEvent{
		SelectionText: "docker pull nginx:alpine",
		Menu: mygo.NewMenu([]*mygo.MenuItem{
			{ID: mygo.ContextMenuCopy, Label: "Copy"},
			{ID: mygo.ContextMenuSearchWeb, Label: "Search web"},
			{ID: mygo.ContextMenuSelectAll, Label: "Select all"},
			{ID: mygo.ContextMenuPrint, Label: "Print"},
		}),
	}
	configureContextMenu(ev, nil, nil)
	if ev.DefaultPrevented() {
		t.Fatalf("selection context menu should not be prevented")
	}
	want := []string{"复制", "全选"}
	if got := menuLabels(ev.Menu); !reflect.DeepEqual(got, want) {
		t.Fatalf("selection labels = %v, want %v", got, want)
	}
}

func TestConfigureContextMenuExternalLinkActions(t *testing.T) {
	var openedURL string
	var copiedText string
	ev := &mygo.ContextMenuEvent{
		LinkURL: "https://www.bilibili.com/video/BV1test",
		Menu: mygo.NewMenu([]*mygo.MenuItem{
			{ID: mygo.ContextMenuOpenLinkInNewWindow, Label: "Open link"},
			{ID: mygo.ContextMenuReload, Label: "Refresh"},
		}),
	}
	configureContextMenu(ev, func(u string) { openedURL = u }, func(s string) { copiedText = s })
	if ev.DefaultPrevented() {
		t.Fatalf("external link context menu should not be prevented")
	}
	want := []string{"在浏览器中打开", "复制链接"}
	if got := menuLabels(ev.Menu); !reflect.DeepEqual(got, want) {
		t.Fatalf("link labels = %v, want %v", got, want)
	}
	ev.Menu.Items()[0].Click(ev.Menu.Items()[0], nil)
	ev.Menu.Items()[1].Click(ev.Menu.Items()[1], nil)
	if openedURL != "https://www.bilibili.com/video/BV1test" {
		t.Fatalf("openedURL = %q, want bilibili url", openedURL)
	}
	if copiedText != "https://www.bilibili.com/video/BV1test" {
		t.Fatalf("copiedText = %q, want bilibili url", copiedText)
	}
}

func TestConfigureContextMenuIgnoresNonHTTPLinks(t *testing.T) {
	ev := &mygo.ContextMenuEvent{
		LinkURL: "javascript:void(0)",
		Menu: mygo.NewMenu([]*mygo.MenuItem{
			{ID: mygo.ContextMenuReload, Label: "Refresh"},
		}),
	}
	configureContextMenu(ev, nil, nil)
	if !ev.DefaultPrevented() {
		t.Fatalf("non-HTTP link without selection should be suppressed")
	}
}
