import { fromMarkdown } from "mdast-util-from-markdown";

export function splitMarkdownCode(markdown) {
  if (!/[`~]/.test(markdown)) return [{ text: markdown, code: false }];
  const parts = [];
  let offset = 0;
  function visit(node) {
    if (node.type === "code" || node.type === "inlineCode") {
      const { start, end } = node.position;
      if (start.offset > offset) parts.push({ text: markdown.slice(offset, start.offset), code: false });
      parts.push({ text: markdown.slice(start.offset, end.offset), code: true });
      offset = end.offset;
      return;
    }
    for (const child of node.children || []) visit(child);
  }
  visit(fromMarkdown(markdown));
  parts.push({ text: markdown.slice(offset), code: false });
  return parts;
}

export function markdownOutsideCode(markdown) {
  return splitMarkdownCode(markdown).map((part) => part.code ? "\n" : part.text).join("");
}
