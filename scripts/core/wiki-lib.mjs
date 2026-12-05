import { promises as fs } from "node:fs";
import { createHash } from "node:crypto";
import path from "node:path";
import { fromMarkdown } from "mdast-util-from-markdown";
import { parseDocument, stringify as stringifyYaml } from "yaml";
import { TOOL_ROOT, resolveVaultPath } from "./vault-config.mjs";
import { unicodeReplacementReport } from "./content-integrity.mjs";
import { markdownOutsideCode } from "./markdown-code.mjs";
import {
  ASSETS_DIR,
  CONCEPTS_DIR,
  ORIGINALS_DIR,
  SOURCES_DIR,
  isConceptId,
  isSourceId,
  workflowStatus
} from "./vault-layout.mjs";

export const DEFAULT_VAULT = TOOL_ROOT;

function installationPort(value) {
  let hash = 0;
  for (const character of value.toLowerCase()) hash = ((hash * 31) + character.charCodeAt(0)) >>> 0;
  return 5173 + (hash % 400);
}

export const DASHBOARD_PORT = Number(process.env.MY_WIKI_DASHBOARD_PORT || installationPort(TOOL_ROOT));
export const DASHBOARD_URL = `http://127.0.0.1:${DASHBOARD_PORT}/`;
export const RELATION_TYPES = new Set([
  "supports",
  "challenges",
  "related_to",
  "applies_to",
  "company_of",
  "product_of"
]);
export const WIKI_UTILITY_IDS = new Set([
  "index",
  "log",
  "concepts/README",
  "concepts/Autodesk FlexSim 2026 Help",
  "concepts/FlexSim 2026 Ingest QA"
]);

const linkPattern = /\[\[([^\]|#]+)(?:#[^\]|]+)?(?:\|[^\]]+)?\]\]/g;

export function vaultPath() {
  return resolveVaultPath();
}

export function dashboardPath() {
  return process.env.MY_WIKI_DASHBOARD_PATH
    ? path.resolve(process.env.MY_WIKI_DASHBOARD_PATH)
    : path.join(TOOL_ROOT, "assets", "dashboard");
}

export async function exists(target) {
  try {
    await fs.access(target);
    return true;
  } catch {
    return false;
  }
}

export async function walkMarkdown(dir) {
  if (!(await exists(dir))) return [];
  const entries = await fs.readdir(dir, { withFileTypes: true });
  const files = await Promise.all(entries.map(async (entry) => {
    const full = path.join(dir, entry.name);
    if (entry.name === "node_modules" || entry.name === "dist") return [];
    if (entry.isDirectory()) return walkMarkdown(full);
    if (entry.isFile() && entry.name.endsWith(".md")) return [full];
    return [];
  }));
  return files.flat();
}

function frontmatterBounds(content) {
  const offset = content.charCodeAt(0) === 0xfeff ? 1 : 0;
  const start = content.slice(offset).match(/^---\r?\n/);
  if (!start) return null;
  const dataStart = offset + start[0].length;
  const rest = content.slice(dataStart);
  const end = rest.match(/\r?\n---(?=\r?\n|$)/);
  if (!end) return null;
  const dataEnd = dataStart + end.index;
  const blockEnd = dataEnd + end[0].length;
  return { dataStart, dataEnd, blockEnd };
}

export function stripFrontmatter(content) {
  const bounds = frontmatterBounds(content);
  if (!bounds) return content;
  return content.slice(bounds.blockEnd);
}

export function parseFrontmatter(content) {
  const bounds = frontmatterBounds(content);
  if (!bounds) return {};
  const source = content.slice(bounds.dataStart, bounds.dataEnd);
  const document = parseDocument(source, {
    logLevel: "silent",
    prettyErrors: false,
    schema: "core",
    uniqueKeys: false
  });
  if (document.errors.length === 0) {
    const parsed = document.toJS({ mapAsMap: false });
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  }

  // Keep malformed legacy notes visible to lint and repair instead of making
  // the entire vault unreadable. OKF audit reports the YAML parser errors.
  const data = {};
  let key = null;
  for (const line of source.split(/\r?\n/)) {
    const keyMatch = line.match(/^([A-Za-z0-9_-]+):\s*(.*)$/);
    if (keyMatch) {
      key = keyMatch[1];
      const raw = keyMatch[2].trim();
      data[key] = raw ? parseScalar(raw) : [];
      continue;
    }
    const item = line.match(/^\s*-\s+(.*)$/);
    if (item && key) {
      if (!Array.isArray(data[key])) data[key] = data[key] ? [data[key]] : [];
      data[key].push(parseScalar(item[1]));
    }
  }
  return data;
}

export function parseFrontmatterDocument(content) {
  const bounds = frontmatterBounds(content);
  if (!bounds) return { data: {}, errors: ["missing-frontmatter"], bounds: null };
  const document = parseDocument(content.slice(bounds.dataStart, bounds.dataEnd), {
    logLevel: "silent",
    prettyErrors: false,
    schema: "core",
    uniqueKeys: true
  });
  const parsed = document.errors.length === 0 ? document.toJS({ mapAsMap: false }) : {};
  return {
    data: parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {},
    errors: document.errors.map((error) => error.message),
    bounds
  };
}

export function stringifyFrontmatter(frontmatter) {
  const yaml = stringifyYaml(frontmatter, {
    blockQuote: "literal",
    defaultKeyType: "PLAIN",
    defaultStringType: "QUOTE_DOUBLE",
    lineWidth: 0,
    minContentWidth: 0,
    singleQuote: false
  }).trimEnd();
  return `---\n${yaml}\n---`;
}

const GUARDED_FRONTMATTER_FIELDS = new Set(["title", "universes", "universe", "group"]);

function frontmatterScalarIssue(value, { rejectTypographicWrapper = false } = {}) {
  const text = String(value || "").trim();
  if (!text) return "";
  if (/\\["']|["']\\/.test(text)) return "escaped-quote";
  if (/^\\|\\$/.test(text)) return "boundary-backslash";
  if (text.startsWith("[") && text.endsWith("]")) {
    for (const item of text.slice(1, -1).split(",")) {
      const reason = frontmatterScalarIssue(item, { rejectTypographicWrapper });
      if (reason) return reason;
    }
    return "";
  }
  const first = text[0];
  const last = text[text.length - 1];
  const firstQuote = first === '"' || first === "'";
  const lastQuote = last === '"' || last === "'";
  if (firstQuote !== lastQuote || (firstQuote && first !== last)) return "unbalanced-quote";
  if (rejectTypographicWrapper && unwrapTypographicQuoteWrapper(text) !== text) return "wrapped-quote";
  return "";
}

export function frontmatterMetadataIssues(scan, { paths } = {}) {
  const allowedPaths = paths ? new Set(paths) : null;
  const issues = [];
  for (const node of scan.nodes || []) {
    if (!isConceptId(node.id) || (allowedPaths && !allowedPaths.has(node.path))) continue;
    const bounds = frontmatterBounds(node.content);
    if (!bounds) continue;
    let key = "";
    for (const line of node.content.slice(bounds.dataStart, bounds.dataEnd).split(/\r?\n/)) {
      const keyMatch = line.match(/^([A-Za-z0-9_-]+):\s*(.*)$/);
      if (keyMatch) {
        key = keyMatch[1];
        const raw = keyMatch[2].trim();
        if (raw && GUARDED_FRONTMATTER_FIELDS.has(key)) {
          const reason = frontmatterScalarIssue(raw, { rejectTypographicWrapper: isGalaxyField(key) });
          if (reason) issues.push({ source: node.path, field: key, value: raw, reason });
        }
        continue;
      }
      const item = line.match(/^\s*-\s+(.*)$/);
      if (item && GUARDED_FRONTMATTER_FIELDS.has(key)) {
        const raw = item[1].trim();
        const reason = frontmatterScalarIssue(raw, { rejectTypographicWrapper: isGalaxyField(key) });
        if (reason) issues.push({ source: node.path, field: key, value: raw, reason });
      }
    }
  }
  return issues;
}

export function normalizeEscapedFrontmatterQuotes(content) {
  const bounds = frontmatterBounds(content);
  if (!bounds) return content;
  const newline = content.includes("\r\n") ? "\r\n" : "\n";
  const lines = content.slice(bounds.dataStart, bounds.dataEnd).split(/\r?\n/);
  let changed = false;
  let key = "";
  const normalized = lines.map((line) => {
    const keyMatch = line.match(/^([A-Za-z0-9_-]+):/);
    if (keyMatch) key = keyMatch[1];
    const match = line.match(/^(\s*(?:[A-Za-z0-9_-]+:\s*|-\s+))(.*)$/);
    if (!match) return line;
    const value = match[2].trim();
    const escaped = value.match(/^\\(["'])([\s\S]*)\\\1$/);
    if (escaped) {
      changed = true;
      return match[1] + escaped[1] + escaped[2] + escaped[1];
    }
    if (!isGalaxyField(key)) return line;
    const unwrapped = unwrapTypographicQuoteWrapper(value);
    if (unwrapped === value) return line;
    changed = true;
    return match[1] + JSON.stringify(unwrapped);
  });
  if (!changed) return content;
  return content.slice(0, bounds.dataStart) + normalized.join(newline) + content.slice(bounds.dataEnd);
}

export function parseScalar(value) {
  const cleaned = cleanValue(value);
  if (/^\[\[[\s\S]+\]\]$/.test(cleaned)) return cleaned;
  if (/^\[(.*)\]$/.test(cleaned)) {
    return cleaned
      .slice(1, -1)
      .split(",")
      .map((item) => cleanValue(item))
      .filter(Boolean);
  }
  if (/^-?\d+(?:\.\d+)?$/.test(cleaned)) return Number(cleaned);
  if (cleaned === "true") return true;
  if (cleaned === "false") return false;
  return cleaned;
}

export function cleanValue(value) {
  return String(value).trim().replace(/^["']|["']$/g, "");
}

export function asArray(value) {
  if (Array.isArray(value)) return value.map((item) => String(item));
  if (value === undefined || value === null || value === "") return [];
  return [String(value)];
}

export function extractLinks(content, { markdown = true } = {}) {
  const wikiLinks = Array.from(content.matchAll(linkPattern), (match) => match[1].trim());
  const markdownLinks = markdown ? Array.from(
    content.matchAll(/(?<!!)\[[^\]]*\]\(\s*(?:<([^>]+)>|((?:\\.|[^()\s]|\([^()]*\))+))(?:\s+["'][^"']*["'])?\s*\)/g),
    (match) => match[1] || match[2]
  ).filter((target) => {
    if (!target || /^(?:https?:|mailto:|data:|#)/i.test(target)) return false;
    return target.split("#")[0].split("?")[0].toLowerCase().endsWith(".md");
  }) : [];
  return Array.from(new Set([...wikiLinks, ...markdownLinks].filter(Boolean)));
}

export function extractFrontmatterLinks(frontmatter, keys = ["related", "sources", "relation_hints"]) {
  return keys.flatMap((key) => {
    const value = frontmatter[key];
    const items = Array.isArray(value) ? value : value === undefined || value === null ? [] : [value];
    return items.flatMap((item) => {
      if (item && typeof item === "object") {
        const resource = String(item.resource || "").trim();
        return resource ? [resource] : [];
      }
      return extractLinks(String(item));
    });
  });
}

export function slugify(value) {
  return String(value)
    .normalize("NFKD")
    .replace(/[^\p{L}\p{N}]+/gu, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80)
    .toLowerCase() || "untitled";
}

export function normalizeUniverseName(value) {
  const cleaned = unwrapGalaxyNameWrappers(String(value || "").trim())
    .trim()
    .replace(/^Wiki\s*\/\s*/i, "")
    .replace(/^FlexSim\s*\/\s*/i, "");
  if (/^flexsim$/i.test(cleaned)) return "FlexSim";
  if (/^ai$/i.test(cleaned)) return "AI";
  return cleaned;
}

function isGalaxyField(value) {
  return value === "universes" || value === "universe" || value === "group";
}

function unwrapTypographicQuoteWrapper(value) {
  const text = String(value || "").trim();
  const yamlQuoted = text.match(/^(["'])([\s\S]*)\1$/);
  const inner = yamlQuoted ? yamlQuoted[2].trim() : text;
  const unwrapped = unwrapGalaxyNameWrappers(inner);
  return unwrapped !== inner ? unwrapped : text;
}

function unwrapGalaxyNameWrappers(value) {
  let text = String(value || "").trim();
  for (let attempt = 0; attempt < 6; attempt += 1) {
    const escaped = text.match(/^\\(["'`])([\s\S]+)\\\1$/);
    const ascii = text.match(/^(["'`])([\s\S]+)\1$/);
    const typographic = text.match(/^(?:“([\s\S]+)”|‘([\s\S]+)’|「([\s\S]+)」|『([\s\S]+)』)$/);
    const next = escaped?.[2] ?? ascii?.[2] ?? typographic?.slice(1).find((item) => item !== undefined);
    if (next === undefined) break;
    text = String(next).trim();
  }
  return text;
}

export function inferWikiUniverse(title, tags = []) {
  const label = `${title || ""} ${asArray(tags).join(" ")}`.toLowerCase();
  if (/flexsim/i.test(label)) return "FlexSim";
  return "AI";
}

export function wikiUniverseNames(nodeOrFrontmatter = {}, title = "", tags = []) {
  const frontmatter = nodeOrFrontmatter.frontmatter || nodeOrFrontmatter;
  const nodeTitle = nodeOrFrontmatter.title || title || frontmatter.title || "";
  const nodeTags = nodeOrFrontmatter.tags || tags || frontmatter.tags || [];
  const explicit = [...asArray(frontmatter.universes), ...asArray(frontmatter.universe)]
    .map(normalizeUniverseName)
    .filter(Boolean);
  if (explicit.length > 0) return Array.from(new Set(explicit));
  const legacy = normalizeUniverseName(frontmatter.group || "");
  if (legacy && legacy.toLowerCase() !== "unknown") return [legacy];
  return [inferWikiUniverse(nodeTitle, nodeTags)];
}

export function isWikiKnowledgeNode(nodeOrId) {
  const id = typeof nodeOrId === "string" ? nodeOrId : nodeOrId?.id || "";
  return isConceptId(id) && !id.endsWith("/README") && !WIKI_UTILITY_IDS.has(id);
}

export function wikiTopicPeerMap(scan) {
  const topicIds = new Set((scan.nodes || []).filter(isWikiKnowledgeNode).map((node) => node.id));
  const peers = new Map(Array.from(topicIds, (id) => [id, new Set()]));
  const relations = [...(scan.edges || []), ...(scan.typedRelations || [])];

  for (const relation of relations) {
    if (
      relation.source === relation.target ||
      !topicIds.has(relation.source) ||
      !topicIds.has(relation.target)
    ) {
      continue;
    }
    peers.get(relation.source).add(relation.target);
    peers.get(relation.target).add(relation.source);
  }

  return peers;
}

export function universeGraphGroup(name) {
  return `Wiki / ${normalizeUniverseName(name)}`;
}

export function normalizeRawCollection(value, fallback = "general") {
  return slugify(String(value || fallback)).slice(0, 64) || fallback;
}

export function inferRawCollection({ collection = "", sourceUrl = "", sourceType = "", captureMethod = "" } = {}) {
  if (collection) return normalizeRawCollection(collection);
  if (sourceUrl) {
    try {
      const hostname = new URL(sourceUrl).hostname.toLowerCase().replace(/^(?:www|m)\./, "");
      if (hostname) return normalizeRawCollection(hostname.replace(/\./g, "-"));
    } catch {
      // Fall through to source metadata when the URL is incomplete.
    }
  }
  const source = `${sourceType} ${captureMethod}`.toLowerCase();
  if (source.includes("ima")) return "ima";
  if (/pdf|document|word|ppt|excel|archive/.test(source)) return "documents";
  if (/local|desktop|folder|offline/.test(source)) return "local-imports";
  return "general";
}

export function titleFromPath(filePath) {
  return path.basename(filePath, ".md");
}

export function yamlString(value) {
  return JSON.stringify(String(value ?? ""));
}

export function yamlList(values = []) {
  if (!values.length) return "";
  return values.map((value) => `  - ${yamlString(value)}`).join("\n");
}

export function relativeId(vault, filePath) {
  return path.relative(vault, filePath).replace(/\\/g, "/").replace(/\.md$/, "");
}

export function hashContent(value) {
  return createHash("sha256").update(value).digest("hex");
}

export function textPreview(content, limit = 1600) {
  return stripFrontmatter(content)
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/!\[[^\]]*\]\([^)]+\)/g, " ")
    .replace(/!\[\[[^\]]+\]\]/g, " ")
    .replace(/\[\[([^\]|]+)\|?([^\]]*)\]\]/g, (_, a, b) => b || a)
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/^#+\s+/gm, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, limit);
}

export function parseRelationHints(frontmatter) {
  return asArray(frontmatter.relation_hints)
    .map((hint) => {
      const match = String(hint).match(/^([a-z_]+)\s*:\s*(.+)$/i);
      if (!match) return null;
      const kind = match[1].toLowerCase();
      const target = extractLinks(match[2])[0] || match[2].trim();
      if (!RELATION_TYPES.has(kind)) return { kind, target, invalid: true, raw: hint };
      return { kind, target, invalid: false, raw: hint };
    })
    .filter(Boolean);
}

export async function scanVault(vault = vaultPath()) {
  const roots = [CONCEPTS_DIR, SOURCES_DIR, "templates", "_archive"];
  const rootFiles = (await Promise.all(["index.md", "log.md"].map(async (name) => {
    const file = path.join(vault, name);
    return await exists(file) ? file : null;
  }))).filter(Boolean);
  const files = [...rootFiles, ...(await Promise.all(roots.map((root) => walkMarkdown(path.join(vault, ...root.split("/")))))).flat()]
    .filter((file) => {
      const relative = path.relative(vault, file).replace(/\\/g, "/").toLowerCase();
      return !relative.startsWith(`${ASSETS_DIR}/`) && !relative.startsWith(`${ORIGINALS_DIR}/`);
    });
  const nodes = [];
  for (const file of files) {
    const content = await fs.readFile(file, "utf8");
    const frontmatter = parseFrontmatter(content);
    const id = relativeId(vault, file);
    const title = frontmatter.title && !String(frontmatter.title).includes("{{") ? String(frontmatter.title) : titleFromPath(file);
    const bodyLinks = extractLinks(stripFrontmatter(content), { markdown: isConceptId(id) });
    const frontmatterLinks = extractFrontmatterLinks(frontmatter);
    const links = Array.from(new Set([...bodyLinks, ...frontmatterLinks]));
    nodes.push({
      id,
      file,
      path: id + ".md",
      title,
      type: String(frontmatter.type || (isSourceId(id) ? "Reference" : isConceptId(id) ? "Concept" : "note")),
      status: isSourceId(id) ? workflowStatus(frontmatter, id) : String(frontmatter.status || "unknown"),
      tags: asArray(frontmatter.tags),
      aliases: asArray(frontmatter.aliases),
      sourceCount: Number(frontmatter.source_count || 0),
      links,
      bodyLinks,
      frontmatterLinks,
      relatedLinks: extractFrontmatterLinks(frontmatter, ["related"]),
      sourceLinks: extractFrontmatterLinks(frontmatter, ["sources"]),
      relations: parseRelationHints(frontmatter),
      frontmatter,
      content,
      excerpt: textPreview(content)
    });
  }

  const byTitle = new Map();
  const byBase = new Map();
  const byId = new Map();
  const byAlias = new Map();
  for (const node of nodes) {
    byTitle.set(node.title.toLowerCase(), node.id);
    byBase.set(path.basename(node.id).toLowerCase(), node.id);
    byId.set(node.id.toLowerCase(), node.id);
    for (const alias of node.aliases) byAlias.set(alias.toLowerCase(), node.id);
  }

  const resolve = (target, sourceId = "") => {
    let decoded = String(target || "").trim();
    try {
      decoded = decodeURIComponent(decoded);
    } catch {
      // Keep the literal path when a legacy link contains malformed escapes.
    }
    decoded = decoded.split("#")[0].split("?")[0].replace(/\\/g, "/");
    const pathLike = decoded.startsWith("/") || decoded.startsWith("./") || decoded.startsWith("../") || decoded.endsWith(".md");
    if (pathLike) {
      const rooted = decoded.startsWith("/")
        ? decoded.slice(1)
        : path.posix.normalize(path.posix.join(path.posix.dirname(sourceId), decoded));
      const normalizedPath = rooted.replace(/\.md$/, "").toLowerCase();
      return byId.get(normalizedPath) || null;
    }
    const normalized = decoded.replace(/\.md$/, "").toLowerCase();
    return byId.get(normalized) || byTitle.get(normalized) || byBase.get(normalized) || byAlias.get(normalized) || null;
  };

  const edges = [];
  const seenEdges = new Set();
  const unresolved = [];
  const typedRelations = [];
  const invalidRelations = [];

  for (const node of nodes) {
    for (const link of node.links) {
      const target = resolve(link, node.id);
      if (target) {
        const key = `${node.id}->${target}`;
        if (!seenEdges.has(key)) {
          seenEdges.add(key);
          edges.push({ source: node.id, target, kind: "wikilink" });
        }
      }
      else if (!node.id.startsWith("_archive/")) unresolved.push({ source: node.id, target: link });
    }
    for (const relation of node.relations) {
      if (relation.invalid) {
        invalidRelations.push({ source: node.id, relation: relation.raw, reason: "invalid-kind" });
        continue;
      }
      const target = resolve(relation.target, node.id);
      if (!target) {
        invalidRelations.push({ source: node.id, relation: relation.raw, reason: "unresolved-target" });
        continue;
      }
      typedRelations.push({ source: node.id, target, kind: relation.kind });
    }
  }

  const incoming = new Map(nodes.map((node) => [node.id, 0]));
  const outgoing = new Map(nodes.map((node) => [node.id, 0]));
  for (const edge of edges) {
    incoming.set(edge.target, (incoming.get(edge.target) || 0) + 1);
    outgoing.set(edge.source, (outgoing.get(edge.source) || 0) + 1);
  }

  return { vault, nodes, edges, typedRelations, invalidRelations, unresolved, incoming, outgoing, resolve };
}

export function processedRawIssues(scan) {
  return scan.nodes
    .filter((node) => isSourceId(node.id) && node.status === "processed")
    .flatMap((node) => {
      const issues = [];
      const relatedTargets = node.relatedLinks.map((link) => ({ link, target: scan.resolve(link, node.id) }));
      if (relatedTargets.length === 0) issues.push({ source: node.id, reason: "missing-related" });
      for (const item of relatedTargets.filter((item) => !item.target)) {
        issues.push({ source: node.id, reason: "unresolved-related", target: item.link });
      }
      const resolvedRelated = relatedTargets.map((item) => item.target).filter(Boolean);
      const hasWikiBacklink = scan.nodes.some((candidate) =>
        isConceptId(candidate.id) &&
        resolvedRelated.includes(candidate.id) &&
        candidate.links.some((link) => scan.resolve(link, candidate.id) === node.id)
      );
      if (resolvedRelated.length > 0 && !hasWikiBacklink) issues.push({ source: node.id, reason: "missing-wiki-backlink" });
      if (String(node.frontmatter.needs_followup || "") === "true") issues.push({ source: node.id, reason: "explicit-followup" });
      if (!rawHasReadableContent(node)) issues.push({ source: node.id, reason: "missing-readable-content" });
      const unicodeReplacementGate = unicodeReplacementReport(node.content, { captureOnly: true });
      if (unicodeReplacementGate.blocked) {
        issues.push({
          source: node.id,
          reason: "unicode-replacement-character",
          count: unicodeReplacementGate.count,
          pages: unicodeReplacementGate.pages
        });
      }
      return issues;
    });
}

export function rawHasReadableContent(node) {
  const sourceType = String(node.frontmatter.source_type || "").toLowerCase();
  const extraction = String(node.frontmatter.extraction_status || node.frontmatter.text_extraction || "").toLowerCase();
  if (extraction && extraction !== "complete") return false;
  if (extraction === "complete") {
    if (Number(node.frontmatter.extracted_characters || 0) > 0) return true;
    // URL capture can have a verified snapshot and body without a binary extractor's count.
    return sourceType === "webpage" && hasSubstantiveWebCapture(node.content);
  }
  if (!["pdf", "image", "document", "file"].includes(sourceType)) return true;
  const capture = markdownSection(node.content, "Capture");
  const meaningful = capture
    .replace(/The original source file is preserved[^.]*\./gi, "")
    .replace(/Read the original during knowledge maintenance\./gi, "")
    .replace(/Keep this source in needs-followup[^.]*\./gi, "")
    .replace(/[`>*#_\-\s]/g, "");
  return meaningful.length >= (sourceType === "pdf" ? 200 : 24);
}

function hasSubstantiveWebCapture(content) {
  const blocks = fromMarkdown(stripFrontmatter(content)).children;
  const heading = (node) => node.type === "heading" && node.depth === 2 ? node.children.map((item) => item.value || "").join("") : "";
  const index = blocks.findIndex((node) => heading(node) === "Capture");
  if (index < 0) return false;
  let characters = 0;
  function count(node) {
    if (node.type === "heading" || node.type === "definition") return;
    if (node.type === "paragraph" && /^(?:The original source file is preserved\b|Add source content here\.)/i.test(node.children[0]?.value || "")) return;
    if (["text", "inlineCode", "code"].includes(node.type)) characters += (node.value.match(/[\p{L}\p{N}]/gu) || []).length;
    else for (const child of node.children || []) count(child);
  }
  for (const block of blocks.slice(index + 1)) {
    if (["Images", "Extracted Claims", "Processing Notes"].includes(heading(block))) break;
    count(block);
    if (characters >= 24) return true;
  }
  return false;
}

function markdownSection(content, heading) {
  const body = stripFrontmatter(content);
  const marker = body.match(new RegExp(`^## ${heading}\\s*$`, "mi"));
  if (!marker || marker.index === undefined) return "";
  const tail = body.slice(marker.index + marker[0].length).replace(/^\s+/, "");
  const nextHeading = tail.search(/^##\s+/m);
  return nextHeading >= 0 ? tail.slice(0, nextHeading).trim() : tail.trim();
}

export function upsertFrontmatterValues(content, updates) {
  const bounds = frontmatterBounds(content);
  if (!bounds) return content;
  const newline = content.includes("\r\n") ? "\r\n" : "\n";
  const lines = content.slice(bounds.dataStart, bounds.dataEnd).split(/\r?\n/);
  const pending = new Map(Object.entries(updates));
  const output = [];

  for (let index = 0; index < lines.length; index += 1) {
    const match = lines[index].match(/^([A-Za-z0-9_-]+):/);
    if (!match || !pending.has(match[1])) {
      output.push(lines[index]);
      continue;
    }
    const key = match[1];
    while (index + 1 < lines.length && /^\s+-\s+/.test(lines[index + 1])) index += 1;
    output.push(...frontmatterValueLines(key, pending.get(key)));
    pending.delete(key);
  }

  for (const [key, value] of pending) output.push(...frontmatterValueLines(key, value));
  return `${content.slice(0, bounds.dataStart)}${output.join(newline)}${content.slice(bounds.dataEnd)}`;
}

function frontmatterValueLines(key, value) {
  if (Array.isArray(value)) {
    if (value.length === 0) return [`${key}: []`];
    return [`${key}:`, ...value.map((item) => `  - ${yamlString(item)}`)];
  }
  if (value === null || value === undefined || value === "") return [`${key}:`];
  if (typeof value === "number" || typeof value === "boolean") return [`${key}: ${value}`];
  return [`${key}: ${yamlString(value)}`];
}

export function rawLayoutIssues(scan) {
  return scan.nodes
    .filter((node) => isSourceId(node.id))
    .flatMap((node) => {
      const issues = [];
      const parts = node.id.split("/");
      if (parts[0] !== "references" || parts[1] !== "sources" || parts.length !== 3) {
        issues.push({ source: node.id, reason: "misplaced-source" });
      }
      return issues;
    });
}

function localAttachmentTarget(value, { literalPath = false } = {}) {
  const trimmed = String(value || "").trim();
  if (!trimmed || /^(?:https?:|data:|#|\/)/i.test(trimmed)) return "";
  const wrapped = trimmed.startsWith("<") && trimmed.includes(">");
  const raw = wrapped ? trimmed.slice(1, trimmed.indexOf(">")) : trimmed;
  const withoutAnchor = literalPath ? raw : raw.split("#")[0].split("?")[0];
  try {
    return decodeURIComponent(withoutAnchor).replace(/\\/g, "/");
  } catch {
    return withoutAnchor.replace(/\\/g, "/");
  }
}

export async function rawAttachmentIssues(scan, { allLocalImages = false } = {}) {
  const issues = [];
  const seen = new Set();
  for (const node of scan.nodes.filter((candidate) => isSourceId(candidate.id) || isConceptId(candidate.id))) {
    const references = [];
    if (isSourceId(node.id)) {
      for (const key of ["snapshot_path", "snapshot_markdown_path", "snapshot_html_path", "snapshot_json_path", "image_index_path"]) {
        const value = String(node.frontmatter[key] || "");
        if (value) references.push({ key, value, rootStyle: true });
      }
    }
    const content = /!\[|<img\b/i.test(node.content) ? markdownOutsideCode(node.content) : "";
    for (const match of content.matchAll(/!\[[^\]]*\]\(\s*(?:<([^>]+)>|([^\s)]+))(?:\s+["'][^"']*["'])?\s*\)/g)) {
      references.push({ key: "markdown-image", value: match[1] || match[2], rootStyle: false });
    }
    for (const match of content.matchAll(/<img\b[^>]*\bsrc\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s>]+))/gi)) {
      references.push({ key: "html-image", value: match[1] || match[2] || match[3], rootStyle: false });
    }

    for (const reference of references) {
      const target = localAttachmentTarget(reference.value, { literalPath: reference.rootStyle });
      if (!target) continue;
      const rootStyle = reference.rootStyle || /^(?:references|concepts|templates|_archive)\//.test(target);
      const resolved = rootStyle ? path.join(scan.vault, target) : path.resolve(path.dirname(node.file), target);
      const resolvedRelative = path.relative(scan.vault, resolved).replace(/\\/g, "/");
      const managedSyntax = /(?:^|\/)(?:assets|originals)(?:\/|$)/.test(target);
      const managedLocation = /^(?:references\/(?:assets|originals))(?:\/|$)/.test(resolvedRelative);
      if (!allLocalImages && !reference.rootStyle && !managedSyntax && !managedLocation) continue;
      const key = `${node.id}|${reference.key}|${resolved.toLowerCase()}`;
      if (seen.has(key)) continue;
      seen.add(key);
      if (!(await exists(resolved))) {
        issues.push({ source: node.id, field: reference.key, target: target.replace(/\\/g, "/") });
      }
    }
  }
  return issues;
}

export function statsFromScan(scan) {
  const inbox = scan.nodes.filter((node) => isSourceId(node.id) && node.status === "inbox").length;
  const imaPointers = scan.nodes.filter((node) => isSourceId(node.id) && node.status === "ima-pointer").length;
  const needsFollowup = scan.nodes.filter((node) => isSourceId(node.id) && node.status === "needs-followup").length;
  const wikiTopicPeers = wikiTopicPeerMap(scan);
  return {
    nodes: scan.nodes.length,
    edges: scan.edges.length,
    typedRelations: scan.typedRelations.length,
    rawSources: scan.nodes.filter((node) => isSourceId(node.id)).length,
    wikiPages: scan.nodes.filter((node) => isConceptId(node.id)).length,
    pendingRaw: inbox + imaPointers + needsFollowup,
    inbox,
    imaPointers,
    processed: scan.nodes.filter((node) => isSourceId(node.id) && node.status === "processed").length,
    needsFollowup,
    stale: scan.nodes.filter((node) => isSourceId(node.id) && node.status === "stale").length,
    unresolved: scan.unresolved.length,
    invalidRelations: scan.invalidRelations.length,
    rawLayoutIssues: rawLayoutIssues(scan).length,
    orphanedWiki: Array.from(wikiTopicPeers.values()).filter((peers) => peers.size === 0).length
  };
}

export async function appendLog(message, vault = vaultPath()) {
  const logPath = path.join(vault, "log.md");
  const date = new Date().toISOString().slice(0, 10);
  const entry = `* **Update**: ${message}`;
  let content = await exists(logPath) ? await fs.readFile(logPath, "utf8") : "# Knowledge Update Log\n";
  content = stripFrontmatter(content).replace(/^\s+/, "");
  const heading = `## ${date}`;
  if (content.includes(heading)) {
    content = content.replace(heading, `${heading}\n${entry}`);
  } else {
    const titleEnd = content.indexOf("\n");
    const title = titleEnd >= 0 ? content.slice(0, titleEnd) : "# Knowledge Update Log";
    const rest = titleEnd >= 0 ? content.slice(titleEnd).replace(/^\s+/, "") : "";
    content = `${title}\n\n${heading}\n${entry}${rest ? `\n\n${rest}` : ""}\n`;
  }
  await fs.writeFile(logPath, content.endsWith("\n") ? content : `${content}\n`, "utf8");
}
