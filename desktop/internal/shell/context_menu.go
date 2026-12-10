package shell

import (
	"net/url"
	"strings"

	"github.com/egoist/mygo"
)

type contextMenuEntry struct {
	id    string
	label string
}

var editableContextGroups = [][]contextMenuEntry{
	{
		{id: mygo.ContextMenuUndo, label: "撤销"},
		{id: mygo.ContextMenuRedo, label: "重做"},
	},
	{
		{id: mygo.ContextMenuCut, label: "剪切"},
		{id: mygo.ContextMenuCopy, label: "复制"},
		{id: mygo.ContextMenuPaste, label: "粘贴"},
		{id: mygo.ContextMenuDelete, label: "删除"},
	},
	{
		{id: mygo.ContextMenuSelectAll, label: "全选"},
	},
}

var selectionContextEntries = []contextMenuEntry{
	{id: mygo.ContextMenuCopy, label: "复制"},
	{id: mygo.ContextMenuSelectAll, label: "全选"},
}

func isExternalHTTPURL(raw string) bool {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return false
	}
	parsed, err := url.Parse(trimmed)
	if err != nil {
		return false
	}
	scheme := strings.ToLower(parsed.Scheme)
	return (scheme == "http" || scheme == "https") && parsed.Host != ""
}

func (a *App) handleContextMenu(e *mygo.ContextMenuEvent) {
	configureContextMenu(e, func(targetURL string) {
		go func() {
			if err := openInBrowser(targetURL); err != nil && a != nil && a.opts.Log != nil {
				a.opts.Log.Printf("context-menu: open external url failed: %v", err)
			}
		}()
	}, func(text string) {
		mygo.Clipboard.WriteText(text)
	})
}

// configureContextMenu replaces WebView2's default English browser context menu
// (Back / Refresh / Save as / Print / More tools) with a focused Chinese desktop
// menu: editable inputs keep text editing actions, text selections keep Copy /
// Select All, external links offer Open in Browser / Copy Link, and plain UI
// surfaces suppress the menu completely.
func configureContextMenu(
	e *mygo.ContextMenuEvent,
	openExternal func(string),
	writeClipboard func(string),
) {
	if e == nil {
		return
	}

	hasSelection := strings.TrimSpace(e.SelectionText) != ""
	externalLink := ""
	if isExternalHTTPURL(e.LinkURL) {
		externalLink = strings.TrimSpace(e.LinkURL)
	}

	if !e.Editable && !hasSelection && externalLink == "" {
		e.PreventDefault()
		e.Menu = nil
		return
	}

	var items []*mygo.MenuItem
	appendGroup := func(group []*mygo.MenuItem) {
		if len(group) == 0 {
			return
		}
		if len(items) > 0 {
			items = append(items, mygo.Separator())
		}
		items = append(items, group...)
	}

	findLocalized := func(id, label string) *mygo.MenuItem {
		if e.Menu == nil {
			return nil
		}
		item := e.Menu.ItemByID(id)
		if item == nil || item.Hidden {
			return nil
		}
		item.SetLabel(label)
		return item
	}

	if e.Editable {
		for _, specGroup := range editableContextGroups {
			var group []*mygo.MenuItem
			for _, spec := range specGroup {
				if item := findLocalized(spec.id, spec.label); item != nil {
					group = append(group, item)
				}
			}
			appendGroup(group)
		}
	} else if hasSelection {
		var group []*mygo.MenuItem
		for _, spec := range selectionContextEntries {
			if item := findLocalized(spec.id, spec.label); item != nil {
				group = append(group, item)
			}
		}
		if len(group) == 0 && writeClipboard != nil {
			text := e.SelectionText
			group = append(group, &mygo.MenuItem{
				ID:    mygo.ContextMenuCopy,
				Label: "复制",
				Click: func(*mygo.MenuItem, *mygo.Window) { writeClipboard(text) },
			})
		}
		appendGroup(group)
	}

	if externalLink != "" {
		var linkGroup []*mygo.MenuItem
		if openExternal != nil {
			urlToOpen := externalLink
			linkGroup = append(linkGroup, &mygo.MenuItem{
				ID:    "vsummary.openExternalLink",
				Label: "在浏览器中打开",
				Click: func(*mygo.MenuItem, *mygo.Window) { openExternal(urlToOpen) },
			})
		}
		if copyItem := findLocalized(mygo.ContextMenuCopyLink, "复制链接"); copyItem != nil {
			linkGroup = append(linkGroup, copyItem)
		} else if writeClipboard != nil {
			urlToCopy := externalLink
			linkGroup = append(linkGroup, &mygo.MenuItem{
				ID:    mygo.ContextMenuCopyLink,
				Label: "复制链接",
				Click: func(*mygo.MenuItem, *mygo.Window) { writeClipboard(urlToCopy) },
			})
		}
		appendGroup(linkGroup)
	}

	if len(items) == 0 {
		e.PreventDefault()
		e.Menu = nil
		return
	}

	e.Menu = mygo.NewMenu(items)
}
