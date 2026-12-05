import { parseFragment } from "parse5";

export const htmlAttribute = (node, name) => node.attrs?.find((item) => item.name === name)?.value || "";
export const safeFootnoteId = (value) => /^[A-Za-z0-9_.:-]{1,128}$/.test(value);
export const footnoteRole = (node) => {
  const role = htmlAttribute(node, "role");
  return ["doc-noteref", "doc-footnote", "doc-backlink"].includes(role) ? role : "";
};
const omitted = new Set(["script", "style", "svg", "noscript", "template"]);
const children = (node) => node.childNodes || [];
const text = (node) => node.nodeName === "#text" ? node.value : node.tagName === "br" ? "\n" : omitted.has(node.tagName) ? "" : children(node).map(text).join("");
const backtickFence = (value, minimum) => "`".repeat(Array.from(value.matchAll(/`+/g)).reduce((size, [run]) => Math.max(size, run.length + 1), minimum));

function visit(node, fn) {
  if (omitted.has(node.tagName) || fn(node) === false) return;
  for (const child of children(node)) visit(child, fn);
}

function fencedCode(node) {
  const code = children(node).find((child) => child.tagName === "code");
  const language = htmlAttribute(code || node, "class").match(/(?:^|\s)language-([A-Za-z0-9_+.-]+)(?=\s|$)/)?.[1] || "";
  const value = text(node);
  const fence = backtickFence(value, 3);
  return `${fence}${language}\n${value}\n${fence}`;
}

function tableRows(node) {
  const groups = children(node).flatMap((child) => ["thead", "tbody", "tfoot"].includes(child.tagName) ? children(child) : [child]);
  const rows = groups.filter((row) => row.tagName === "tr").map((row) => children(row).filter((cell) => ["th", "td"].includes(cell.tagName)));
  if (!rows.length || !rows[0].length || rows.some((row) => row.length !== rows[0].length)) return null;
  // GFM cannot represent spans, nested tables or block content inside a cell.
  const unsupported = new Set(["table", "pre", "ul", "ol", "blockquote", "dl"]);
  for (const cell of rows.flat()) {
    if (["colspan", "rowspan"].some((key) => htmlAttribute(cell, key) && htmlAttribute(cell, key) !== "1")) return null;
    let bad = false;
    visit(cell, (part) => { if (part !== cell && unsupported.has(part.tagName)) bad = true; });
    if (bad) return null;
  }
  return rows;
}

export function protectWebMarkdownStructure(html, convert) {
  const tree = parseFragment(html, { sourceCodeLocationInfo: true });
  const tags = new Map(), targets = new Map();
  visit(tree, (node) => {
    if (node.tagName === "pre") return false;
    const role = footnoteRole(node), id = htmlAttribute(node, "id"), href = htmlAttribute(node, "href");
    if (id) tags.set(id, tags.has(id) ? null : node);
    if (role === "doc-noteref" && node.tagName === "a" && href.startsWith("#") && safeFootnoteId(href.slice(1))) {
      const key = href.slice(1);
      if (!targets.has(key)) targets.set(key, []);
      targets.get(key).push(node);
    }
  });
  const references = new Map(), definitions = new Map();
  for (const [id, anchors] of targets) {
    const target = tags.get(id);
    if (!target || footnoteRole(target) !== "doc-footnote" || !target.sourceCodeLocation?.endTag) continue;
    let supported = true;
    visit(target, (node) => { if (["pre", "table", "img"].includes(node.tagName) || footnoteRole(node) === "doc-noteref") supported = false; });
    if (!supported || !children(target).some((node) => node.tagName !== "span" && text(node).trim())) continue;
    // Numeric suffixes avoid source-ID collisions and punctuation in labels.
    const label = `web-note-${definitions.size + 1}`;
    definitions.set(target, label);
    for (const anchor of anchors) references.set(anchor, label);
  }

  const protectedValues = [];
  const definitionTokens = new Map(), referenceTokens = new Map();
  let prefix = "MYWIKIWEBBLOCK";
  while (html.includes(prefix)) prefix += "X";
  const protect = (value) => `${prefix}${protectedValues.push(value) - 1}END`;
  const tokenPattern = new RegExp(`${prefix}(\\d+)END`, "g");
  function render(start, end, nodes, { note = "", table = false } = {}) {
    const replacements = [];
    for (const root of nodes) visit(root, (node) => {
      const location = node.sourceCodeLocation;
      if (!location) return;
      const replace = (value) => { replacements.push({ start: location.startOffset, end: location.endOffset, value }); return false; };
      if (references.has(node)) {
        const label = references.get(node);
        referenceTokens.set(protectedValues.length, { label, fallback: convert(html.slice(location.startOffset, location.endOffset)) });
        return replace(protect(`[^${label}]`));
      }
      if (definitions.has(node)) {
        const label = definitions.get(node);
        const body = convert(render(location.startTag.endOffset, location.endTag.startOffset, children(node), { note: label })).trim();
        const [first = "", ...rest] = body.split("\n");
        const token = protect(`[^${label}]: ${first}${rest.length ? "\n" + rest.map((line) => line ? `    ${line}` : "").join("\n") : ""}`);
        definitionTokens.set(label, token);
        return replace(`\n\n${token}\n\n`);
      }
      if (note) {
        const isBacklink = (part) => footnoteRole(part) === "doc-backlink" && references.get(tags.get(htmlAttribute(part, "href").slice(1))) === note;
        if (isBacklink(node)) return replace("");
        if (node.tagName === "span" && /^\s*\[?\d+\]?\s*$/.test(text(node))) {
          let label = false;
          visit(node, (part) => { if (isBacklink(part)) label = true; });
          if (label) return replace("");
        }
      }
      if (node.tagName === "pre") {
        let image = false;
        visit(node, (part) => { if (part.tagName === "img") image = true; });
        if (!image) return replace(`\n\n${protect(fencedCode(node))}\n\n`);
      }
      if (table && node.tagName === "code") {
        const value = text(node).replace(/\n/g, " ");
        if (!value) return;
        const fence = backtickFence(value, 1);
        const edge = /^[ `]|[ `]$/.test(value) ? " " : "";
        return replace(protect(`${fence}${edge}${value.replace(/\|/g, "\\|")}${edge}${fence}`));
      }
      if (node.tagName === "table" && location.endTag) {
        const rows = tableRows(node);
        if (!rows) return;
        const line = (cells) => `| ${cells.join(" | ")} |`;
        const rendered = rows.map((row) => row.map((cell) => {
          const cellLocation = cell.sourceCodeLocation;
          if (!cellLocation?.startTag) return "";
          const value = convert(render(cellLocation.startTag.endOffset, cellLocation.endTag?.startOffset ?? cellLocation.endOffset, children(cell), { table: true }));
          return value.replace(/\s*\n\s*/g, " ").replace(/\|/g, "\\|").trim();
        }));
        const head = rows[0].some((cell) => cell.tagName === "th") ? rendered.shift() : rows[0].map(() => "");
        const caption = children(node).find((child) => child.tagName === "caption");
        const captionText = caption?.sourceCodeLocation && convert(render(caption.sourceCodeLocation.startTag.endOffset, caption.sourceCodeLocation.endTag?.startOffset ?? caption.sourceCodeLocation.endOffset, children(caption)));
        const table = [line(head), line(head.map(() => "---")), ...rendered.map(line)].join("\n");
        return replace(`\n\n${protect(captionText ? `${captionText}\n\n${table}` : table)}\n\n`);
      }
    });
    let offset = start, output = "";
    for (const item of replacements.sort((a, b) => a.start - b.start)) {
      if (item.start < offset || item.end > end) continue;
      output += html.slice(offset, item.start) + item.value;
      offset = item.end;
    }
    return output + html.slice(offset, end);
  }

  function restore(markdown) {
    // A footer trim may remove a definition. Keep the original link in that case.
    const live = new Set([...definitionTokens].filter(([, token]) => markdown.includes(token)).map(([label]) => label));
    const expand = (value, limit) => value.replace(tokenPattern, (token, index) => {
      index = Number(index);
      if (index >= limit) return token;
      const ref = referenceTokens.get(index);
      return expand(ref && !live.has(ref.label) ? ref.fallback : protectedValues[index], index);
    });
    return expand(markdown, protectedValues.length);
  }
  return { html: render(0, html.length, children(tree)), restore };
}
