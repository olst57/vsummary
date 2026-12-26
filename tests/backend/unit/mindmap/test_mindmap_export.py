from __future__ import annotations

import unittest

from backend.video_summary.infrastructure.storage.mindmap_export import render_mindmap_markdown


class MindmapExportTests(unittest.TestCase):
    def test_export_renders_nested_markdown_list(self):
        node = {
            "id": "root",
            "title": "根节点",
            "summary": "",
            "children": [
                {
                    "id": "c1",
                    "title": "子节点1",
                    "summary": "这是摘要",
                    "children": [
                        {"id": "gc1", "title": "孙节点", "summary": "", "children": []},
                    ],
                },
                {"id": "c2", "title": "子节点2", "summary": "", "children": []},
            ],
        }
        result = render_mindmap_markdown(node)
        self.assertIn("- **根节点**", result)
        self.assertIn("  - **子节点1**", result)
        self.assertIn("    这是摘要", result)
        self.assertIn("    - **孙节点**", result)
        self.assertIn("  - **子节点2**", result)

    def test_export_handles_single_root_node(self):
        node = {"id": "root", "title": "唯一节点", "summary": "", "children": []}
        result = render_mindmap_markdown(node)
        self.assertEqual(result, "- **唯一节点**")

    def test_export_includes_node_summary(self):
        node = {
            "id": "root",
            "title": "根",
            "summary": "重要摘要内容",
            "children": [],
        }
        result = render_mindmap_markdown(node)
        self.assertIn("重要摘要内容", result)

    def test_export_flattens_multiline_title_and_indents_multiline_summary_without_blank_line_breaks(self):
        from backend.video_summary.library.usecases.series_exports import _render_mindmap_markdown

        node = {
            "id": "root",
            "title": "Line1\nLine2",
            "summary": "Para1\n\nPara2\n   \nPara3",
            "children": [
                {
                    "id": "c1",
                    "title": "Child\nTitle",
                    "summary": "S1\n\nS2",
                    "children": [],
                }
            ],
        }
        result = render_mindmap_markdown(node)
        self.assertEqual(result, _render_mindmap_markdown(node))
        self.assertEqual(
            result,
            "\n".join(
                [
                    "- **Line1 Line2**",
                    "  Para1",
                    "  Para2",
                    "  Para3",
                    "  - **Child Title**",
                    "    S1",
                    "    S2",
                ]
            ),
        )


class MindmapHtmlExportTests(unittest.TestCase):
    def test_html_export_renders_valid_html(self):
        from backend.video_summary.infrastructure.storage.mindmap_export import render_mindmap_html
        node = {"id": "root", "title": "TestTitle", "summary": "", "children": []}
        result = render_mindmap_html(node, "TestTitle")
        self.assertTrue(result.startswith("<!doctype html>"))
        self.assertIn("markmap-view", result)
        self.assertIn("TestTitle", result)

    def test_html_export_embeds_mindmap_data(self):
        from backend.video_summary.infrastructure.storage.mindmap_export import render_mindmap_html
        node = {"id": "root", "title": "Root Node", "summary": "A summary", "children": []}
        result = render_mindmap_html(node, "Root Node")
        self.assertIn('Root Node', result)
        self.assertIn('A summary', result)

    def test_html_export_handles_nested_children(self):
        from backend.video_summary.infrastructure.storage.mindmap_export import render_mindmap_html
        node = {"id": "root", "title": "Root", "summary": "", "children": [
            {"id": "c1", "title": "Child1", "summary": "", "children": []}
        ]}
        result = render_mindmap_html(node, "Root")
        self.assertIn('Child1', result)

    def test_html_export_escapes_node_titles_against_xss_and_angle_brackets(self):
        import json
        from backend.video_summary.infrastructure.storage.mindmap_export import render_mindmap_html

        raw_title = 'C++ vector<int> & <img src=x onerror=alert(1)> "quoted"'
        node = {
            "id": "root",
            "title": raw_title,
            "summary": "",
            "children": [
                {"id": "c1", "title": "Promise<string>", "summary": "", "children": []},
            ],
        }
        result = render_mindmap_html(node, "Test <script>")
        root_line = next(line for line in result.splitlines() if line.startswith("const root = "))
        parsed = json.loads(root_line[len("const root = ") : -1])
        self.assertNotIn("<img", parsed["content"])
        self.assertNotIn("<int>", parsed["content"])
        self.assertIn("&lt;int&gt;", parsed["content"])
        self.assertIn("&lt;img src=x onerror=alert(1)&gt;", parsed["content"])
        self.assertIn("&amp;", parsed["content"])
        self.assertEqual(parsed["payload"]["rawTitle"], raw_title)
        self.assertEqual(parsed["children"][0]["content"], "Promise&lt;string&gt;")
        self.assertEqual(parsed["children"][0]["payload"]["rawTitle"], "Promise<string>")

    def test_html_export_mounts_markmap_toolbar_into_document_body(self):
        from backend.video_summary.infrastructure.storage.mindmap_export import render_mindmap_html

        node = {"id": "root", "title": "Root", "summary": "", "children": []}
        result = render_mindmap_html(node, "Root")
        self.assertIn("const { el } = window.markmap.Toolbar.create(mm);", result)
        self.assertIn("document.body.append(el);", result)


if __name__ == "__main__":
    unittest.main()
