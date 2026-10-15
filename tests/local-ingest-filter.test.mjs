import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { ingestLocalFile, isIgnoredLocalEntry } from "../scripts/core/local-ingest.mjs";
import { captureSource } from "../scripts/core/capture-service.mjs";
import { referenceFilename } from "../scripts/core/reference-filenames.mjs";

test("local ingest ignores operating-system and dependency metadata", () => {
  for (const value of [
    ".DS_Store",
    "notes/.DS_Store",
    "notes/._diagram.png",
    "__MACOSX/notes.md",
    "node_modules/package/index.js",
    "Thumbs.db",
    "desktop.ini",
    "~$draft.docx"
  ]) {
    assert.equal(isIgnoredLocalEntry(value), true, value);
  }

  assert.equal(isIgnoredLocalEntry("notes/article.md"), false);
  assert.equal(isIgnoredLocalEntry("assets/diagram.png"), false);
});

test("single-file ingest rejects ignored browser folder entries before creating vault data", async (context) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "my-wiki-ingest-filter-"));
  const vault = path.join(root, "vault");
  const upload = path.join(root, ".DS_Store");
  await mkdir(vault, { recursive: true });
  await writeFile(upload, "Finder metadata", "utf8");
  context.after(() => rm(root, { recursive: true, force: true }));

  const result = await ingestLocalFile({
    vault,
    file: upload,
    filename: ".DS_Store",
    sourcePath: "uploaded-folder/.DS_Store",
    dependencyRoot: process.cwd()
  });

  assert.equal(result.count, 0);
  assert.deepEqual(result.items, []);
  assert.deepEqual(result.ignored, ["uploaded-folder/.DS_Store"]);
  assert.deepEqual(await readdir(path.join(vault, "raw")).catch(() => []), []);
});

test("recovered ingest reuses its preserved snapshot instead of creating a duplicate", async (context) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "my-wiki-ingest-recovery-"));
  const vault = path.join(root, "vault");
  const upload = path.join(root, "recovered.txt");
  const snapshotReference = "references/originals/2026-08-12--recovered.txt";
  const snapshot = path.join(vault, ...snapshotReference.split("/"));
  const evidence = "Substantive recovered evidence remains readable after a Dashboard restart.";
  await mkdir(path.dirname(snapshot), { recursive: true });
  await mkdir(path.join(vault, "concepts"), { recursive: true });
  await writeFile(upload, evidence, "utf8");
  await writeFile(snapshot, evidence, "utf8");
  await writeFile(path.join(vault, "log.md"), "# Log\n", "utf8");
  context.after(() => rm(root, { recursive: true, force: true }));
  let observedSnapshot = null;

  const result = await ingestLocalFile({
    vault,
    file: upload,
    filename: "recovered.txt",
    dependencyRoot: process.cwd(),
    snapshotReference,
    onSnapshot: (value) => { observedSnapshot = value; }
  });

  assert.equal(result.count, 1);
  assert.equal(observedSnapshot.relative, snapshotReference);
  assert.deepEqual(await readdir(path.join(vault, "references", "originals")), ["2026-08-12--recovered.txt"]);
  const note = await readFile(result.items[0].path, "utf8");
  assert.match(note, /^snapshot_path: "references\/originals\/2026-08-12--recovered\.txt"$/m);
});

test("captured raw evidence preserves an optional maintenance galaxy suggestion", async (context) => {
  const vault = await mkdtemp(path.join(os.tmpdir(), "my-wiki-galaxy-suggestion-"));
  context.after(() => rm(vault, { recursive: true, force: true }));
  await mkdir(path.join(vault, "concepts"), { recursive: true });

  const result = await captureSource({
    vault,
    title: "Linear algebra notes",
    content: "A vector space is closed under vector addition and scalar multiplication.",
    suggestedUniverse: "数学",
    shouldSnapshot: false
  });

  const note = await readFile(result.path, "utf8");
  assert.match(note, /^suggested_universe: "数学"$/m);
  assert.match(note, /^- Suggested galaxy: 数学$/m);
  assert.equal(result.suggestedUniverse, "数学");
});

test("local capture retains original filenames including authored dates and handles collisions", async (context) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "my-wiki-original-name-"));
  const vault = path.join(root, "vault");
  const filename = "2026.09.23 提示词的魔法.txt";
  const upload = path.join(root, filename);
  context.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(upload, "First original evidence contains substantive content.");
  const first = (await ingestLocalFile({ vault, file: upload, filename, dependencyRoot: process.cwd() })).items[0];
  await writeFile(upload, "Second original evidence contains different substantive content.");
  const second = (await ingestLocalFile({ vault, file: upload, filename, dependencyRoot: process.cwd() })).items[0];
  assert.equal(first.vaultRelative, "references/sources/2026.09.23 提示词的魔法.md");
  assert.equal(first.snapshot, `references/originals/${filename}`);
  assert.equal(second.vaultRelative, "references/sources/2026.09.23 提示词的魔法 (2).md");
  assert.equal(second.snapshot, "references/originals/2026.09.23 提示词的魔法 (2).txt");
  assert.match(await readFile(path.join(vault, first.snapshot), "utf8"), /^First original/);
  assert.match(await readFile(path.join(vault, second.snapshot), "utf8"), /^Second original/);
  assert.equal(referenceFilename("C:\\uploads\\CON.txt"), "_CON.txt");
  assert.equal(referenceFilename("folder/Title: a study?.pdf"), "Title- a study-.pdf");
  assert.ok(Buffer.byteLength(referenceFilename("数学".repeat(100) + ".pdf"), "utf8") <= 200);
});
