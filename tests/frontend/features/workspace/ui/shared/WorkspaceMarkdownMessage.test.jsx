import { WorkspaceMarkdownMessage } from "@workspace/workspace/ui/shared/WorkspaceMarkdownMessage";
import { render } from "@src/testing/renderWorkspace";
import { fireEvent, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

describe("WorkspaceMarkdownMessage", () => {
  it("opens citation references with video locations when clicking transcript citations", () => {
    const onOpenCitationReference = vi.fn();

    render(
      <WorkspaceMarkdownMessage
        content="这里讲到了关键知识点。[1]"
        citations={[
          {
            id: "1",
            label: "Video 1",
            source_type: "transcript",
            slots: [
              {
                slot: 1,
                target_type: "video",
                video_id: "video-1",
                video_title: "Video 1",
                start_seconds: 42,
                end_seconds: 55,
              },
              {
                slot: 2,
                target_type: "transcript",
                video_title: "Video 1",
                text: "关键知识点对应的字幕",
              },
            ],
          },
        ]}
        onOpenCitationReference={onOpenCitationReference}
      />,
    );

    fireEvent.click(screen.getByRole("link", { name: "1" }));

    expect(onOpenCitationReference).toHaveBeenCalledWith({
      videoId: "video-1",
      seconds: 42,
      endSeconds: 55,
      matchedText: "关键知识点对应的字幕",
      chapterTitle: "Video 1",
      query: "",
    });
  });

  it("opens citation references for transcript segment citation anchors", () => {
    const onOpenCitationReference = vi.fn();

    render(
      <WorkspaceMarkdownMessage
        content="这里讲到了关键知识点。[2.1]"
        citations={[
          {
            id: "2.1",
            label: "Video 1",
            source_type: "transcript",
            slots: [
              {
                slot: 1,
                target_type: "video",
                video_title: "Video 1",
                start_seconds: 12,
                end_seconds: 18,
              },
              {
                slot: 2,
                target_type: "transcript",
                video_title: "Video 1",
                text: "关键知识点对应的精确字幕",
              },
            ],
          },
        ]}
        onOpenCitationReference={onOpenCitationReference}
      />,
    );

    fireEvent.click(screen.getByRole("link", { name: "2.1" }));

    expect(onOpenCitationReference).toHaveBeenCalledWith({
      seconds: 12,
      endSeconds: 18,
      matchedText: "关键知识点对应的精确字幕",
      chapterTitle: "Video 1",
      query: "",
    });
  });

  it("seeks and opens the transcript when clicking an AI summary image", () => {
    const onSeek = vi.fn();
    const onOpenTranscriptAtTime = vi.fn();

    render(
      <WorkspaceMarkdownMessage
        content="画面说明\n\n[[IMG:00:05]]"
        noteImageContext={{ seriesId: "series-1", videoId: "video-1", durationSeconds: 30 }}
        onSeek={onSeek}
        onOpenTranscriptAtTime={onOpenTranscriptAtTime}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "视频画面（00:05）" }));

    expect(onOpenTranscriptAtTime).toHaveBeenCalledWith({ seconds: 5 });
    expect(onSeek).not.toHaveBeenCalled();
  });

  it("keeps citations inside fenced and inline code literal while linking citations outside", () => {
    const citations = ["1", "2", "3", "4"].map((id) => ({
      id,
      label: `Video ${id}`,
      source_type: "transcript",
      slots: [{ target_type: "video", video_id: "video-1", start_seconds: 10, end_seconds: 12 }],
    }));

    render(
      <WorkspaceMarkdownMessage
        content={[
          "正文引用 [1]",
          "",
          "```js",
          'const literal = "见 [2]";',
          "```",
          "",
          "行内 `[3]` 保持原样，外面 [4] 变成链接。",
        ].join("\n")}
        citations={citations}
      />,
    );

    expect(screen.getByRole("link", { name: "1" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "4" })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "2" })).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "3" })).not.toBeInTheDocument();

    const codeBlocks = Array.from(document.querySelectorAll("code")).map((node) => node.textContent);
    expect(codeBlocks.some((text) => text.includes('"见 [2]"'))).toBe(true);
    expect(codeBlocks.some((text) => text === "[3]")).toBe(true);
  });

  it("does not rewrite math delimiters inside fenced or inline code", () => {
    const { container } = render(
      <WorkspaceMarkdownMessage
        content={[
          "行内公式 \\(x+1\\) 会渲染，而 `\\(y+2\\)` 保持原样。",
          "",
          "```md",
          "\\[a+b\\]",
          "[c=d]",
          "```",
        ].join("\n")}
      />,
    );

    expect(container.querySelectorAll(".katex").length).toBeGreaterThan(0);
    const codeBlocks = Array.from(container.querySelectorAll("code")).map((node) => node.textContent);
    expect(codeBlocks.some((text) => text.includes("\\(y+2\\)"))).toBe(true);
    expect(codeBlocks.some((text) => text.includes("\\[a+b\\]") && text.includes("[c=d]"))).toBe(true);
    // The code block's `$`-delimited math is not produced from the fenced content.
    expect(container.querySelector(".katex")?.textContent).toContain("x+1");
  });

  it("preserves code fences with CRLF endings, tilde fences, and longer backtick runs", () => {
    const citations = [{
      id: "1",
      label: "Video 1",
      source_type: "transcript",
      slots: [{ target_type: "video", video_id: "video-1", start_seconds: 10, end_seconds: 12 }],
    }];

    render(
      <WorkspaceMarkdownMessage
        content={"~~~\r\nliteral [1]\r\n~~~\r\n\r\n``code ` [1]``\r\n\r\n外面 [1]"}
        citations={citations}
      />,
    );

    expect(screen.getAllByRole("link", { name: "1" })).toHaveLength(1);
    const codeTexts = Array.from(document.querySelectorAll("code")).map((node) => node.textContent);
    expect(codeTexts.some((text) => text.includes("literal [1]"))).toBe(true);
    expect(codeTexts.some((text) => text.includes("code ` [1]"))).toBe(true);
  });

  it("leaves citations and math alone inside blockquoted and list-prefixed fenced code", () => {
    const citations = ["1", "2"].map((id) => ({
      id,
      label: `Video ${id}`,
      source_type: "transcript",
      slots: [{ target_type: "video", video_id: "video-1", start_seconds: 10, end_seconds: 12 }],
    }));

    render(
      <WorkspaceMarkdownMessage
        content={[
          "> ```js",
          '> const literal = "见 [2]";',
          "> \\[a+b\\]",
          "> ```",
          "",
          "1. ```js",
          '   const listed = "见 [2]";',
          "   ```",
          "",
          "外面 [1] 和 \\(x+1\\)",
        ].join("\n")}
        citations={citations}
      />,
    );

    // Only the outside citation is linked; both fenced code blocks stay literal.
    const links = screen.getAllByRole("link", { name: "1" });
    expect(links).toHaveLength(1);
    expect(screen.queryByRole("link", { name: "2" })).not.toBeInTheDocument();

    const codeTexts = Array.from(document.querySelectorAll("code")).map((node) => node.textContent);
    expect(codeTexts.some((text) => text.includes('const literal = "见 [2]"') && text.includes("\\[a+b\\]"))).toBe(true);
    expect(codeTexts.some((text) => text.includes('const listed = "见 [2]"'))).toBe(true);
    // Math outside renders; the blockquoted `\[...\]` did not become a formula.
    expect(document.querySelectorAll(".katex")).toHaveLength(1);
    expect(document.querySelector(".katex")?.textContent).toContain("x+1");
  });

  it("leaves citations and math alone inside indented code blocks", () => {
    const citations = ["1", "2"].map((id) => ({
      id,
      label: `Video ${id}`,
      source_type: "transcript",
      slots: [{ target_type: "video", video_id: "video-1", start_seconds: 10, end_seconds: 12 }],
    }));

    render(
      <WorkspaceMarkdownMessage
        content={[
          "    const x = arr[2];",
          "    \\[a+b\\]",
          "",
          "外面 [1] 和 \\(y+2\\)",
        ].join("\n")}
        citations={citations}
      />,
    );

    expect(screen.getAllByRole("link", { name: "1" })).toHaveLength(1);
    expect(screen.queryByRole("link", { name: "2" })).not.toBeInTheDocument();
    const codeTexts = Array.from(document.querySelectorAll("code")).map((node) => node.textContent);
    expect(codeTexts.some((text) => text.includes("const x = arr[2];") && text.includes("\\[a+b\\]"))).toBe(true);
    expect(document.querySelectorAll(".katex")).toHaveLength(1);
    expect(document.querySelector(".katex")?.textContent).toContain("y+2");
  });

  it("leaves citations and math alone inside multi-line inline code spans", () => {
    const citations = ["1", "2"].map((id) => ({
      id,
      label: `Video ${id}`,
      source_type: "transcript",
      slots: [{ target_type: "video", video_id: "video-1", start_seconds: 10, end_seconds: 12 }],
    }));

    render(
      <WorkspaceMarkdownMessage
        content={"Use `foo\nbar [2] \\(y+2\\)` here, outside [1] and \\(x+1\\)."}
        citations={citations}
      />,
    );

    expect(screen.getAllByRole("link", { name: "1" })).toHaveLength(1);
    expect(screen.queryByRole("link", { name: "2" })).not.toBeInTheDocument();
    const codeTexts = Array.from(document.querySelectorAll("code")).map((node) => node.textContent);
    expect(codeTexts.some((text) => text.includes("bar [2] \\(y+2\\)"))).toBe(true);
    expect(document.querySelectorAll(".katex")).toHaveLength(1);
    expect(document.querySelector(".katex")?.textContent).toContain("x+1");
  });

  it("does not rewrite note image markers inside code", () => {
    render(
      <WorkspaceMarkdownMessage
        content={[
          "```",
          "[[IMG:00:05]]",
          "```",
          "",
          "Inline `[[IMG:00:06]]` stays literal.",
          "",
          "[[IMG:00:10]]",
        ].join("\n")}
        noteImageContext={{ seriesId: "series-1", videoId: "video-1", durationSeconds: 30 }}
      />,
    );

    expect(screen.getByRole("button", { name: "视频画面（00:10）" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "视频画面（00:05）" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "视频画面（00:06）" })).not.toBeInTheDocument();
    const codeTexts = Array.from(document.querySelectorAll("code")).map((node) => node.textContent);
    expect(codeTexts.some((text) => text.includes("[[IMG:00:05]]"))).toBe(true);
    expect(codeTexts.some((text) => text === "[[IMG:00:06]]")).toBe(true);
  });

  it("retries loading a note frame image when the source changes", () => {
    const { container, rerender } = render(
      <WorkspaceMarkdownMessage
        content="[[IMG:00:05]]"
        noteImageContext={{ seriesId: "series-1", videoId: "video-1", durationSeconds: 30 }}
      />,
    );

    const firstImage = screen.getByRole("img", { name: "视频画面（00:05）" });
    expect(firstImage).toHaveAttribute("src", "/api/videos/series-1/video-1/frames/5.jpg");
    fireEvent.error(firstImage);
    expect(screen.getByText(/此处插图不可用：00:05/)).toBeInTheDocument();

    rerender(
      <WorkspaceMarkdownMessage
        content="[[IMG:00:05]]"
        noteImageContext={{ seriesId: "series-2", videoId: "video-1", durationSeconds: 30 }}
      />,
    );

    const nextImage = screen.getByRole("img", { name: "视频画面（00:05）" });
    expect(nextImage).toHaveAttribute("src", "/api/videos/series-2/video-1/frames/5.jpg");
    expect(container.textContent).not.toContain("此处插图不可用");
  });

  it("picks distinct sentinel characters when content already contains private-use U+E000", () => {
    const citations = [
      {
        id: "1",
        label: "Video 1",
        source_type: "transcript",
        slots: [{ target_type: "video", video_id: "video-1", start_seconds: 10, end_seconds: 12 }],
      },
    ];

    render(
      <WorkspaceMarkdownMessage
        content={"prefix \ue000 `code [1] \\(a+b\\)` and outside [1]"}
        citations={citations}
      />,
    );

    expect(screen.getAllByRole("link", { name: "1" })).toHaveLength(1);
    const codeTexts = Array.from(document.querySelectorAll("code")).map((node) => node.textContent);
    expect(codeTexts).toContain("code [1] \\(a+b\\)");
  });

  it("does not corrupt numeric markdown links, array indices, or year brackets when injecting citations", () => {
    const citations = [
      {
        id: "1",
        label: "Video 1",
        source_type: "transcript",
        slots: [{ target_type: "video", video_id: "video-1", start_seconds: 10, end_seconds: 12 }],
      },
    ];

    render(
      <WorkspaceMarkdownMessage
        content={"数组 a[0]、年份 [2024]、普通链接 [文档](https://example.com)、数字链接 [1](https://example.org/doc) 与真实引用 [1]。"}
        citations={citations}
      />,
    );

    const links = screen.getAllByRole("link");
    const docLink = links.find((a) => a.textContent === "文档");
    const numericExternalLink = links.find((a) => a.getAttribute("href") === "https://example.org/doc");
    const citationLinks = links.filter((a) => a.getAttribute("href") === "#citation-1");

    expect(docLink).toHaveAttribute("href", "https://example.com");
    expect(numericExternalLink).toBeTruthy();
    expect(numericExternalLink?.textContent).toBe("1");
    expect(citationLinks).toHaveLength(1);
  });
});
