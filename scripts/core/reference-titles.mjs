import { promises as fs } from "node:fs";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { availableReferencePath, referenceFilename } from "./reference-filenames.mjs";
import { resolveReferencePathAlias } from "./reference-path-aliases.mjs";
import { atomicDocumentWrite, claimDocumentOperation, safeDocumentPath } from "./document-versions.mjs";
import { scanVault, parseFrontmatterDocument, stringifyFrontmatter, stripFrontmatter } from "./wiki-lib.mjs";
import { referenceAssetBase } from "./vault-layout.mjs";
import { unified } from "unified";
import remarkParse from "remark-parse";
import remarkGfm from "remark-gfm";
import { checkMarkdownFormat } from "./markdown-format.mjs";

const queues = new Map();
const hash = (value) => createHash("sha256").update(value).digest("hex").slice(0, 32);
const fail = (message) => Object.assign(new Error(message), { statusCode: 409 });
const slash = (value) => value.split(path.sep).join("/");
const parser = unified().use(remarkParse).use(remarkGfm);
const urlPath = (value) => encodeURI(value).replace(/[?#()]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`);
export const isPlaceholderVideoTitle = (value) => /^(?:小红书视频|小红书笔记|未命名(?:视频)?|untitled(?: video)?|xiaohongshu video)(?:\s*\(\d+\))?$/i.test(String(value || "").trim()) || !String(value || "").trim();
export const videoTitleNeedsRepair = (node) => node.frontmatter.source_type === "video" && node.frontmatter.title_origin !== "user" && isPlaceholderVideoTitle(node.title);

function replacePaths(content, mappings, markdown = false) {
  const changes = new Map();
  for (const [from, to] of mappings) for (const encode of [(s) => s, encodeURI, encodeURIComponent]) {
    changes.set(encode(from), markdown ? urlPath(to) : encode(to));
    if (from.endsWith(".md")) changes.set(encode(from.slice(0, -3)), markdown ? urlPath(to.slice(0, -3)) : encode(to.slice(0, -3)));
  }
  // Longest first; a single pass must not rewrite the same replacement twice.
  const pattern = [...changes.keys()].sort((a, b) => b.length - a.length).map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + '(?=$|[\\]\\[)"\'<>}|#?;\\n\\r\\t])').join("|");
  return pattern ? content.replace(new RegExp(pattern, "g"), (value) => changes.get(value)) : content;
}

function rewriteMarkdown(content, mappings, title) {
  const fixes = [];
  const visitText = (node) => {
    if (node.type === "code" || node.type === "inlineCode") return;
    if (node.type === "text" && node.position) {
      const start = node.position.start.offset, end = node.position.end.offset;
      let text = content.slice(start, end);
      for (const [from, to] of mappings) {
        // Legacy raw destinations with spaces are text nodes, not parsed links.
        text = text.replaceAll(`](/${from})`, `](/${urlPath(to)})`).replaceAll(`](${from})`, `](${urlPath(to)})`);
      }
      if (text !== content.slice(start, end)) fixes.push({ start, end, text });
    }
    for (const child of node.children || []) visitText(child);
  };
  visitText(parser.parse(content));
  for (const fix of fixes.sort((a, b) => b.start - a.start)) content = content.slice(0, fix.start) + fix.text + content.slice(fix.end);
  const changes = [];
  const visit = (node) => {
    if (["link", "image", "definition"].includes(node.type) && node.position) {
      const url = replacePaths(node.url, mappings, true);
      const start = node.position.start.offset, end = node.position.end.offset;
      let text = content.slice(start, end);
      const offset = node.type === "definition" ? text.indexOf("]:") + 2 : text.lastIndexOf("](") + 2;
      const index = text.indexOf(node.url, offset);
      if (url !== node.url && index < 0) throw fail("Cannot safely rewrite a Markdown evidence destination");
      if (url !== node.url) text = text.slice(0, index) + url + text.slice(index + node.url.length);
      const mappedReference = mappings.some(([from, to]) => !from.startsWith("references/originals/") && [from, to].some((value) => [value, `/${value}`, urlPath(value), `/${urlPath(value)}`].includes(node.url.split("#")[0])));
      if (node.type === "link" && mappedReference && isPlaceholderVideoTitle(node.children.map((part) => part.value || "").join(""))) text = text.replace(/^\[[^\]]*\]/, `[${title.replace(/[\[\]\\]/g, "\\$&")}]`);
      if (text !== content.slice(start, end)) changes.push({ start, end, text });
    } else for (const child of node.children || []) visit(child);
  };
  visit(parser.parse(content));
  for (const change of changes.sort((a, b) => b.start - a.start)) content = content.slice(0, change.start) + change.text + content.slice(change.end);
  return replacePaths(content, mappings);
}

function rewriteDocument(content, mappings, title) {
  const parsed = parseFrontmatterDocument(content);
  const body = rewriteMarkdown(stripFrontmatter(content), mappings, title);
  if (!parsed.bounds) return body;
  const transform = (value, key = "") => {
    if (typeof value === "string") return ["related", "relation_hints"].includes(key) ? rewriteMarkdown(value, mappings, title) : replacePaths(value, mappings);
    if (Array.isArray(value)) return value.map((item) => transform(item, key));
    if (value && typeof value === "object") {
      const result = Object.fromEntries(Object.entries(value).map(([name, item]) => [name, transform(item, name)]));
      if (typeof value.resource === "string" && isPlaceholderVideoTitle(value.title)) {
        let resource;
        try { resource = decodeURIComponent(value.resource).replace(/^\//, ""); } catch { resource = value.resource; }
        if (mappings.some(([from, to]) => [from, to].includes(resource) && /\.md$/.test(to))) result.title = title;
      }
      return result;
    }
    return value;
  };
  const data = transform(parsed.data);
  const changed = JSON.stringify(data) !== JSON.stringify(parsed.data);
  if (parsed.errors.length && body !== stripFrontmatter(content)) throw fail("Cannot retitle a document with malformed frontmatter");
  return (changed ? stringifyFrontmatter(data) : content.slice(0, parsed.bounds.blockEnd)) + body;
}

async function rollback(vault, journal) {
  for (const move of [...journal.moves].reverse()) {
    const from = await safeDocumentPath(vault, move.from), to = await safeDocumentPath(vault, move.to);
    const target = await fs.lstat(to).catch(() => null);
    if (!target) continue;
    const previous = await fs.lstat(from).catch(() => null);
    if (previous) {
      if (target.isFile() && previous.isFile() && target.ino === previous.ino && target.dev === previous.dev) { await fs.unlink(to); continue; }
      throw fail("Cannot recover a title rename over an occupied path");
    }
    await fs.mkdir(path.dirname(from), { recursive: true });
    await fs.rename(to, from);
  }
  for (const write of journal.writes) {
    const file = await safeDocumentPath(vault, write.path);
    if (write.before === null) await fs.rm(file, { force: true });
    else await atomicDocumentWrite(file, write.before);
  }
}

export async function recoverTitleTransactions(vault) {
  const root = await safeDocumentPath(vault, ".my-wiki/title-renames");
  for (const id of await fs.readdir(root).catch(() => [])) {
    if (!/^[a-f0-9-]{36}$/.test(id)) continue;
    const file = await safeDocumentPath(vault, `.my-wiki/title-renames/${id}/journal.json`);
    const journal = await fs.readFile(file, "utf8").then(JSON.parse).catch((error) => { if (error.code === "ENOENT") return null; throw error; });
    if (!journal || journal.status !== "prepared") continue;
    await rollback(vault, journal);
    await atomicDocumentWrite(file, JSON.stringify({ ...journal, status: "rolled-back" }));
  }
}

export function synchronizeReferenceTitle(options) {
  const key = path.resolve(options.vault);
  const task = (queues.get(key) || Promise.resolve()).catch(() => {}).then(() => retitle(options));
  queues.set(key, task);
  return task.finally(() => { if (queues.get(key) === task) queues.delete(key); });
}

async function retitle({ vault, sourcePath, title = "", apply = true, beforeCommit = () => {} }) {
  sourcePath = await resolveReferencePathAlias(vault, sourcePath);
  const scan = await scanVault(vault);
  const node = scan.nodes.find((item) => item.path === sourcePath && item.id.startsWith("references/sources/"));
  if (!node) throw fail("Reference not found for title synchronization");
  if (node.frontmatter.source_type !== "video") throw fail("Automatic filename synchronization is limited to video References");
  title = String(title || node.title).trim();
  if (isPlaceholderVideoTitle(title) || /[\r\n\0]/.test(title) || [...title].length > 200) throw fail("A meaningful single-line video title is required");
  if (node.frontmatter.title_origin === "user" && title !== node.title) throw fail("An explicitly supplied title must be preserved");
  const original = String(node.frontmatter.snapshot_path || "");
  if (!/^references\/originals\/[^/]+\.mp4$/i.test(original)) throw fail("Video Reference has no supported preserved original");
  const release = claimDocumentOperation(vault, original);
  let journal, journalFile;
  try {
    const oldStem = path.basename(sourcePath, ".md"), originalStem = path.basename(original, path.extname(original));
    const sourceName = referenceFilename(`${title}.md`), originalName = referenceFilename(`${title}.mp4`);
    const newSource = isPlaceholderVideoTitle(oldStem) && sourceName !== path.basename(sourcePath)
      ? slash(path.relative(vault, await availableReferencePath(path.join(vault, "references/sources"), sourceName))) : sourcePath;
    const newOriginal = isPlaceholderVideoTitle(originalStem) && originalName !== path.basename(original)
      ? slash(path.relative(vault, await availableReferencePath(path.join(vault, "references/originals"), originalName))) : original;
    const mappings = [[sourcePath, newSource], [original, newOriginal]];
    const moves = mappings.filter(([from, to]) => from !== to).map(([from, to]) => ({ from, to }));
    const writes = new Map();
    const addWrite = async (relative, after) => {
      const file = await safeDocumentPath(vault, relative);
      const before = await fs.readFile(file, "utf8").catch((error) => { if (error.code === "ENOENT") return null; throw error; });
      if (before !== after) writes.set(relative, { path: relative, before, after });
    };
    for (const item of scan.nodes) {
      const relativeMappings = mappings.map(([from, to]) => [path.posix.relative(path.posix.dirname(item.path), from), path.posix.relative(path.posix.dirname(item.path), to)]);
      const itemMappings = [...mappings, ...relativeMappings];
      if (item.path !== sourcePath && !itemMappings.some(([from]) => [from, from.replace(/\.md$/, "")].some((value) => [value, encodeURI(value), encodeURIComponent(value)].some((token) => item.content.includes(token))))) continue;
      let content = rewriteDocument(item.content, itemMappings, title);
      if (item.path === sourcePath) {
        const parsed = parseFrontmatterDocument(content);
        if (parsed.errors.length) throw fail("Cannot retitle malformed Reference frontmatter");
        const fm = { ...parsed.data, title, title_origin: ["user", "source"].includes(node.frontmatter.title_origin) ? node.frontmatter.title_origin : "agent", original_filename: path.basename(newOriginal), document_asset_base: referenceAssetBase(node.frontmatter, sourcePath) };
        if (!fm.description || /^Captured evidence for /i.test(fm.description)) fm.description = `Captured evidence for ${title}.`;
        let body = stripFrontmatter(content);
        // Reference and nested transcript headings may both retain the placeholder.
        body = body.replace(/^# ([^\r\n]+)$/gm, (line, heading) => isPlaceholderVideoTitle(heading) || heading === node.title ? `# ${title}` : line);
        content = stringifyFrontmatter(fm) + body;
      }
      if (content !== item.content) {
        if (item.id.startsWith("concepts/")) {
          const previous = new Set(checkMarkdownFormat(item.content, { sources: item.frontmatter.sources }).filter((issue) => issue.severity === "error").map((issue) => `${issue.code}:${issue.id || ""}`));
          const issues = checkMarkdownFormat(content, { sources: parseFrontmatterDocument(content).data.sources }).filter((issue) => issue.severity === "error" && !previous.has(`${issue.code}:${issue.id || ""}`));
          if (issues.length) throw fail(`Title synchronization would break Markdown citations: ${item.path}: ${issues.map((issue) => issue.code).join("; ")}`);
        }
        await addWrite(item.path, content);
      }
    }
    if (moves.length) {
      const aliasPath = ".my-wiki/reference-path-aliases.json";
      const oldAliases = await fs.readFile(await safeDocumentPath(vault, aliasPath), "utf8").then(JSON.parse).catch((error) => { if (error.code === "ENOENT") return { version: 1, paths: {} }; throw error; });
      if (oldAliases.version !== 1 || !oldAliases.paths || typeof oldAliases.paths !== "object" || Array.isArray(oldAliases.paths)) throw fail("Invalid saved evidence aliases");
      const aliases = { ...oldAliases.paths };
      for (const [from, to] of mappings) aliases[from] = to;
      await addWrite(aliasPath, JSON.stringify({ version: 1, paths: aliases }, null, 2));
      const drive = ".my-wiki/originals-drive.json";
      const state = await fs.readFile(await safeDocumentPath(vault, drive), "utf8").then(JSON.parse).catch((error) => { if (error.code === "ENOENT") return null; throw error; });
      if (state) { state.placements = state.placements.map((item) => ({ ...item, path: item.path === original ? newOriginal : item.path })); await addWrite(drive, JSON.stringify(state, null, 2)); }
    }
    const oldHistory = `.my-wiki/document-history/${hash(original)}`;
    const newHistory = `.my-wiki/document-history/${hash(newOriginal)}`;
    const history = await safeDocumentPath(vault, oldHistory);
    if (await fs.stat(history).catch(() => null)) {
      for (const pending of ["transaction.json", "archive-transaction.json", "archive-restore.json"]) if (await fs.stat(path.join(history, pending)).catch(() => null)) throw fail("Document history has an unfinished transaction; retry after recovery");
      for (const entry of await fs.readdir(history)) {
        const manifestPath = entry === "current.json" ? `${oldHistory}/${entry}` : /^[a-f0-9-]{36}$/.test(entry) ? `${oldHistory}/${entry}/manifest.json` : "";
        if (!manifestPath) continue;
        const manifest = JSON.parse(await fs.readFile(await safeDocumentPath(vault, manifestPath), "utf8"));
        const next = JSON.parse(replacePaths(JSON.stringify(manifest), mappings));
        next.filename = path.basename(newOriginal);
        if (entry === "current.json") next.title = title;
        await addWrite(manifestPath, JSON.stringify(next, null, 2));
        if (entry === "current.json") continue;
        for (const [from, to] of mappings) if (from !== to && manifest.files?.some((item) => item.path === from)) moves.push({ from: `${oldHistory}/${entry}/files/${from}`, to: `${oldHistory}/${entry}/files/${to}` });
      }
      if (oldHistory !== newHistory) moves.push({ from: oldHistory, to: newHistory });
    }
    if (!writes.size && !moves.length) return { sourcePath, originalPath: original, title, changed: false };
    for (const move of moves) {
      await safeDocumentPath(vault, move.from);
      const target = await safeDocumentPath(vault, move.to);
      if (await fs.lstat(target).catch(() => null)) throw fail(`Rename target is occupied: ${move.to}`);
    }
    const result = { sourcePath: newSource, originalPath: newOriginal, previousSourcePath: sourcePath, previousOriginalPath: original, title, changed: true, updatedFiles: writes.size };
    if (!apply) return { ...result, apply: false };
    for (const write of writes.values()) if (await fs.readFile(await safeDocumentPath(vault, write.path), "utf8").catch((error) => { if (error.code === "ENOENT") return null; throw error; }) !== write.before) throw fail("Knowledge changed while preparing title synchronization; retry");
    journalFile = await safeDocumentPath(vault, `.my-wiki/title-renames/${randomUUID()}/journal.json`);
    journal = { status: "prepared", writes: [...writes.values()], moves };
    await atomicDocumentWrite(journalFile, JSON.stringify(journal));
    for (const write of journal.writes) await atomicDocumentWrite(await safeDocumentPath(vault, write.path), write.after);
    await beforeCommit();
    for (const move of moves) {
      const from = await safeDocumentPath(vault, move.from), to = await safeDocumentPath(vault, move.to);
      await fs.mkdir(path.dirname(to), { recursive: true });
      if ((await fs.lstat(from)).isDirectory()) {
        if (await fs.lstat(to).catch(() => null)) throw fail(`Rename target is occupied: ${move.to}`);
        await fs.rename(from, to);
      } else {
        // link() is exclusive on every supported platform; rename() could overwrite a new upload.
        await fs.link(from, to);
        await fs.unlink(from);
      }
    }
    await atomicDocumentWrite(journalFile, JSON.stringify({ ...journal, status: "complete" }));
    journal = null;
    return result;
  } catch (error) {
    if (journal) { await rollback(vault, journal); await atomicDocumentWrite(journalFile, JSON.stringify({ ...journal, status: "rolled-back" })); }
    throw error;
  } finally { release(); }
}
