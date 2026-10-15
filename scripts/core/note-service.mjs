import { createHash, randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import JSZip from "jszip";
import { scanVault } from "./wiki-lib.mjs";
import { resolveReferencePathAlias } from "./reference-path-aliases.mjs";

const NOTE_PATH = /^notes\/([^/]+)\/note\.md$/i;
const ASSET_PATH = /^assets\/(.+\.(?:png|jpe?g|gif|webp|svg))$/i;
const MAX_ENTRIES = 1000;
const MAX_UNCOMPRESSED_BYTES = 256 * 1024 * 1024;
const noteOrderFile = (vault) => path.join(vault, ".my-wiki", "quick-notes-order.json");
const orderLocks = new Map();
const archiveFingerprints = new Map();
const captureFile = (vault, note) => path.join(vault, ".my-wiki", "note-captures", `${createHash("sha256").update(note).digest("hex")}.json`);

export async function listLocalNotes(vault) {
  const root = path.join(vault, "notes");
  await fs.mkdir(root, { recursive: true });
  const entries = await fs.readdir(root, { withFileTypes: true });
  const notes = [];
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
    const file = path.join(root, entry.name, "note.md");
    const [content, stat] = await Promise.all([
      fs.readFile(file, "utf8").catch(() => ""),
      fs.stat(file).catch(() => null)
    ]);
    if (!stat?.isFile()) continue;
    notes.push({
      path: `notes/${entry.name}/note.md`,
      title: markdownTitle(content) || entry.name,
      updatedAt: stat.mtime.toISOString(),
      bytes: stat.size
    });
  }
  return notes.sort((left, right) => right.updatedAt.localeCompare(left.updatedAt) || right.path.localeCompare(left.path));
}

export async function listOrderedLocalNotes(vault) {
  const ordered = await withOrderLock(vault, async () => {
    const notes = await listLocalNotes(vault);
    const paths = await readLocalNoteOrder(vault);
    const result = applyLocalNoteOrder(notes, paths);
    if (paths.length && JSON.stringify(paths) !== JSON.stringify(result.map(note => note.path))) {
      await atomicJson(noteOrderFile(vault), { paths: result.map(note => note.path) });
    }
    return result;
  });
  return { notes: await noteCaptureStates(vault, ordered) };
}

export async function saveLocalNoteOrder(vault, { paths } = {}) {
  await withOrderLock(vault, async () => {
    const notes = await listLocalNotes(vault);
    const existing = new Set(notes.map((note) => note.path));
    if (!Array.isArray(paths) || paths.length !== notes.length ||
      new Set(paths).size !== notes.length || paths.some((item) => !existing.has(item))) {
      throw new Error("Notes changed while sorting; reload and try again");
    }
    await atomicJson(noteOrderFile(vault), { paths });
  });
  return listOrderedLocalNotes(vault);
}

async function withOrderLock(vault, work) {
  const key = path.resolve(vault);
  const previous = orderLocks.get(key) || Promise.resolve();
  const pending = previous.catch(() => {}).then(work);
  orderLocks.set(key, pending);
  try { return await pending; }
  finally { if (orderLocks.get(key) === pending) orderLocks.delete(key); }
}

async function atomicJson(file, value) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  const temporary = `${file}.${randomUUID()}.tmp`;
  try {
    await fs.writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`, { flag: "wx", mode: 0o600 });
    await fs.rename(temporary, file);
  } finally {
    await fs.rm(temporary, { force: true });
  }
}

async function readLocalNoteOrder(vault) {
  try {
    const stored = JSON.parse(await fs.readFile(noteOrderFile(vault), "utf8"));
    return stored.mode === "recent" ? [] : Array.isArray(stored.paths) ? stored.paths.filter((item) => isLocalNotePath(item)) : [];
  } catch (error) {
    if (error.code === "ENOENT" || error instanceof SyntaxError) return [];
    throw error;
  }
}

function applyLocalNoteOrder(notes, paths) {
  if (!paths.length) return notes;
  const positions = new Map(paths.map((item, index) => [item, index]));
  return [...notes].sort((left, right) => {
    const leftIndex = positions.get(left.path);
    const rightIndex = positions.get(right.path);
    if (leftIndex === undefined && rightIndex === undefined) return 0;
    if (leftIndex === undefined) return -1;
    if (rightIndex === undefined) return 1;
    return leftIndex - rightIndex;
  });
}

export async function recordLocalNoteCapture(vault, requested, originalPath) {
  if (!isLocalNotePath(requested) || !/^references\/originals\/[^\\\0]+\.zip$/i.test(originalPath) || originalPath.split("/").some(part => [".", ".."].includes(part))) throw new Error("Invalid local note capture path");
  await atomicJson(captureFile(vault, requested), { originalPath });
}

export async function localNoteCapture(vault, requested) {
  if (!isLocalNotePath(requested)) throw new Error("Invalid local note path");
  const notes = await listLocalNotes(vault);
  if (!notes.some(note => note.path === requested)) throw new Error("Local note not found");
  return (await noteCaptureStates(vault, notes)).find(note => note.path === requested)?.ingestion || null;
}

async function noteCaptureStates(vault, notes) {
  if (!notes.length) return notes;
  const scan = await scanVault(vault);
  const references = scan.nodes.filter(node => node.path.startsWith("references/sources/") && /\.zip$/i.test(node.frontmatter.snapshot_path || ""));
  const titleCounts = new Map();
  for (const note of notes) titleCounts.set(note.title, (titleCounts.get(note.title) || 0) + 1);
  const result = [];
  for (const note of notes) {
    const stored = await fs.readFile(captureFile(vault, note.path), "utf8").then(JSON.parse).catch(error => {
      if (error.code === "ENOENT" || error instanceof SyntaxError) return null;
      throw error;
    });
    let original = stored?.originalPath || references.find(node => node.frontmatter.local_note_path === note.path || node.frontmatter.source_path === note.path)?.frontmatter.snapshot_path || "";
    let revision;
    if (!original && titleCounts.get(note.title) === 1) {
      const candidates = references.filter(node => node.title === note.title && /\.zip#note\.md$/i.test(node.frontmatter.original_filename || ""));
      if (candidates.length) {
        revision = await localNoteFingerprint(vault, note.path);
        const matches = [];
        for (const candidate of candidates) if (await capturedFingerprint(vault, candidate.frontmatter.snapshot_path) === revision) matches.push(candidate.frontmatter.snapshot_path);
        if (new Set(matches).size === 1) original = matches[0];
      }
    }
    if (original) original = await resolveReferencePathAlias(vault, original);
    const captured = original ? await capturedFingerprint(vault, original) : "";
    if (!captured) { result.push(note); continue; }
    if (stored?.originalPath !== original) await recordLocalNoteCapture(vault, note.path, original);
    result.push({ ...note, ingestion: {
      originalPath: original,
      referencePaths: references.filter(node => node.frontmatter.snapshot_path === original).map(node => node.path),
      changed: (revision || await localNoteFingerprint(vault, note.path)) !== captured
    } });
  }
  return result;
}

async function localNoteFingerprint(vault, requested) {
  const root = path.join(vault, "notes", noteId(requested));
  const entries = [];
  async function walk(directory) {
    for (const entry of await fs.readdir(directory, { withFileTypes: true })) {
      if (entry.isSymbolicLink() || entry.name.startsWith(".")) continue;
      const file = path.join(directory, entry.name);
      if (entry.isDirectory()) await walk(file);
      else if (entry.isFile()) entries.push([path.relative(root, file).replace(/\\/g, "/"), await fs.readFile(file)]);
    }
  }
  await walk(root);
  return fingerprintEntries(entries);
}

function fingerprintEntries(entries) {
  const hash = createHash("sha256");
  for (const [name, buffer] of entries.sort(([a], [b]) => a.localeCompare(b))) hash.update(JSON.stringify([name, buffer.length])).update(buffer);
  return hash.digest("hex");
}

async function capturedFingerprint(vault, original) {
  if (!/^references\/originals\/[^\\\0]+\.zip$/i.test(original) || original.split("/").some(part => [".", ".."].includes(part))) return "";
  const file = path.join(vault, original);
  const stat = await fs.stat(file).catch(() => null);
  if (!stat?.isFile()) return "";
  const key = `${file}:${stat.mtimeMs}:${stat.ctimeMs}:${stat.size}`;
  if (archiveFingerprints.has(key)) return archiveFingerprints.get(key);
  let revision = "";
  try {
    const zip = await JSZip.loadAsync(await fs.readFile(file), { checkCRC32: true });
    const files = Object.values(zip.files).filter(entry => !entry.dir);
    if (!zip.file("note.md") || files.length > MAX_ENTRIES || files.some(entry => entry.name !== "note.md" && !ASSET_PATH.test(entry.name)) || files.reduce((total, entry) => total + Number(entry._data?.uncompressedSize || 0), 0) > MAX_UNCOMPRESSED_BYTES) return "";
    revision = fingerprintEntries(await Promise.all(files.map(async entry => [entry.name, await entry.async("nodebuffer")])));
  } catch { return ""; }
  if (archiveFingerprints.size > 128) archiveFingerprints.clear();
  archiveFingerprints.set(key, revision);
  return revision;
}

export async function saveLocalNoteBundle(vault, { title, bytes, existingPath = "" }) {
  const archive = await JSZip.loadAsync(bytes, { checkCRC32: true, createFolders: false });
  const entries = Object.values(archive.files).filter((entry) => !entry.dir);
  if (entries.length === 0 || entries.length > MAX_ENTRIES) throw new Error("The note package has an invalid number of files");
  const markdownEntry = archive.file("note.md");
  if (!markdownEntry) throw new Error("A standard note package must contain note.md at its root");
  const normalizedTitle = String(title || "").trim().slice(0, 200) || "Quick note";
  const markdown = await markdownEntry.async("string");
  let total = Buffer.byteLength(markdown, "utf8");
  const assets = [];
  for (const entry of entries) {
    const name = normalizeArchivePath(entry.name);
    if (name === "note.md") continue;
    if (!ASSET_PATH.test(name)) throw new Error(`Unsupported note package entry: ${entry.name}`);
    const buffer = await entry.async("nodebuffer");
    total += buffer.length;
    if (total > MAX_UNCOMPRESSED_BYTES) throw new Error("The expanded note package is too large");
    assets.push({ name, buffer });
  }

  const notesRoot = path.join(vault, "notes");
  await fs.mkdir(notesRoot, { recursive: true });
  const existingId = noteId(existingPath);
  const id = existingId || await uniqueNoteId(notesRoot, normalizedTitle);
  const target = path.join(notesRoot, id);
  const staging = path.join(notesRoot, `.note-${randomUUID()}`);
  const backup = path.join(notesRoot, `.backup-${randomUUID()}`);
  await fs.mkdir(staging, { recursive: true });
  try {
    const body = markdown.trim() ? markdown : `# ${normalizedTitle}\n`;
    await fs.writeFile(path.join(staging, "note.md"), body.endsWith("\n") ? body : `${body}\n`, "utf8");
    for (const asset of assets) {
      const file = path.resolve(staging, asset.name);
      if (!isWithin(staging, file)) throw new Error("Note package entry escapes its note directory");
      await fs.mkdir(path.dirname(file), { recursive: true });
      await fs.writeFile(file, asset.buffer, { flag: "wx" });
    }
    const targetExists = await fs.stat(target).then((stat) => stat.isDirectory()).catch(() => false);
    if (targetExists) await fs.rename(target, backup);
    try {
      await fs.rename(staging, target);
      await fs.rm(backup, { recursive: true, force: true });
    } catch (error) {
      if (targetExists) await fs.rename(backup, target).catch(() => {});
      throw error;
    }
  } finally {
    await fs.rm(staging, { recursive: true, force: true });
    await fs.rm(backup, { recursive: true, force: true });
  }
  return { path: `notes/${id}/note.md`, title: markdownTitle(markdown) || normalizedTitle };
}

export async function createLocalNoteBundle(vault, requested) {
  const id = noteId(requested);
  if (!id) throw new Error("Invalid local note path");
  const root = path.join(vault, "notes", id);
  const stat = await fs.stat(path.join(root, "note.md")).catch(() => null);
  if (!stat?.isFile()) throw new Error("Local note not found");
  const zip = new JSZip();
  await addDirectory(zip, root, root);
  return zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE", compressionOptions: { level: 6 } });
}

export async function deleteLocalNote(vault, requested) {
  const id = noteId(requested);
  if (!id) throw new Error("Invalid local note path");
  const notesRoot = path.join(vault, "notes");
  const target = path.join(notesRoot, id);
  const stat = await fs.lstat(target).catch(() => null);
  if (!stat) throw new Error("Local note not found");
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error("Invalid local note directory");
  await fs.rm(target, { recursive: true, force: false });
  await fs.rm(captureFile(vault, requested), { force: true });
  return { deleted: true, path: `notes/${id}/note.md`, directory: `notes/${id}` };
}

export function isLocalNotePath(value) {
  return Boolean(noteId(value));
}

function noteId(value) {
  const id = String(value || "").replace(/\\/g, "/").match(NOTE_PATH)?.[1] || "";
  return [".", ".."].includes(id) || /[\u0000-\u001f]/.test(id) ? "" : id;
}

async function uniqueNoteId(root, title) {
  const base = `${noteTimestamp()}--${slug(title) || "note"}`;
  for (let index = 0; index < 10_000; index += 1) {
    const candidate = index === 0 ? base : `${base}-${index + 1}`;
    if (!await fs.stat(path.join(root, candidate)).catch(() => null)) return candidate;
  }
  return `${base}-${randomUUID().slice(0, 8)}`;
}

function noteTimestamp(now = new Date()) {
  const date = [now.getFullYear(), now.getMonth() + 1, now.getDate()].map((value) => String(value).padStart(2, "0")).join("-");
  const time = [now.getHours(), now.getMinutes(), now.getSeconds()].map((value) => String(value).padStart(2, "0")).join("");
  return `${date}-${time}-${String(now.getMilliseconds()).padStart(3, "0")}`;
}

async function addDirectory(zip, root, current) {
  for (const entry of await fs.readdir(current, { withFileTypes: true })) {
    if (entry.isSymbolicLink() || entry.name.startsWith(".")) continue;
    const file = path.join(current, entry.name);
    if (entry.isDirectory()) await addDirectory(zip, root, file);
    else if (entry.isFile()) zip.file(path.relative(root, file).replace(/\\/g, "/"), await fs.readFile(file));
  }
}

function markdownTitle(content) {
  return String(content || "").match(/^#\s+(.+)$/m)?.[1]?.trim().slice(0, 200) || "";
}

function normalizeArchivePath(value) {
  const normalized = String(value || "").replace(/\\/g, "/").replace(/^\.\//, "");
  if (!normalized || normalized.startsWith("/") || normalized.split("/").includes("..")) throw new Error("Invalid note package path");
  return normalized;
}

function slug(value) {
  return String(value || "")
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80);
}

function isWithin(root, candidate) {
  const relative = path.relative(path.resolve(root), path.resolve(candidate));
  return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
}
