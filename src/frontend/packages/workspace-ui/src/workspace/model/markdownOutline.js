import { toString } from "mdast-util-to-string";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import remarkParse from "remark-parse";
import { unified } from "unified";

const THINK_BLOCK_PATTERN = /<think>([\s\S]*?)(?:<\/think>|$)/gi;
const parser = unified().use(remarkParse).use(remarkGfm).use(remarkMath);

export function splitThinkBlocks(content) {
  if (typeof content !== "string" || !content) {
    return [];
  }
  const parts = [];
  let cursor = 0;
  let match;
  THINK_BLOCK_PATTERN.lastIndex = 0;
  while ((match = THINK_BLOCK_PATTERN.exec(content)) !== null) {
    if (match.index > cursor) {
      parts.push({ type: "answer", content: content.slice(cursor, match.index) });
    }
    parts.push({ type: "think", content: match[1] ?? "", isOpen: !match[0].toLowerCase().endsWith("</think>") });
    cursor = THINK_BLOCK_PATTERN.lastIndex;
  }
  if (cursor < content.length) {
    parts.push({ type: "answer", content: content.slice(cursor) });
  }
  return parts.filter((part) => part.content.trim());
}

export function collectOutlineHeadings(markdown) {
  if (typeof markdown !== "string" || !markdown.trim()) {
    return [];
  }
  const headings = [];
  const tree = parser.parse(markdown);
  visit(tree, (node) => {
    if (node.type !== "heading" || (node.depth !== 2 && node.depth !== 3)) {
      return;
    }
    const label = toString(node).trim();
    const line = node.position?.start?.line;
    if (!label || !Number.isInteger(line)) {
      return;
    }
    headings.push({ label, depth: node.depth, line });
  });
  return headings;
}

export function buildMarkdownOutline(content, idPrefix) {
  if (typeof content !== "string" || !content.trim() || !idPrefix) {
    return { items: [], headingIds: [] };
  }

  const parts = splitThinkBlocks(content);
  const answerSegments = parts.length
    ? parts.filter((part) => part.type === "answer")
    : [{ type: "answer", content }];

  const headingIds = [];
  const items = [];
  answerSegments.forEach((segment) => {
    collectOutlineHeadings(segment.content).forEach(({ label, depth }) => {
      const id = `${idPrefix}-${items.length}`;
      headingIds.push(id);
      items.push({ id, label, depth });
    });
  });
  return { items, headingIds };
}

function visit(node, callback) {
  if (!node || typeof node !== "object") {
    return;
  }
  callback(node);
  if (Array.isArray(node.children)) {
    node.children.forEach((child) => visit(child, callback));
  }
}
