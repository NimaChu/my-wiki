import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import JSZip from "jszip";

import { createLocalNoteBundle, deleteLocalNote, listLocalNotes, listOrderedLocalNotes, saveLocalNoteBundle, saveLocalNoteOrder } from "../scripts/core/note-service.mjs";
import { readMarkdownDocument, resolveMarkdownImageFile, saveMarkdownDocument } from "../scripts/core/dashboard-api.mjs";

test("local notes preserve portable Markdown and relative images outside the knowledge graph", async (context) => {
  const vault = await fs.mkdtemp(path.join(os.tmpdir(), "my-wiki-note-"));
  context.after(() => fs.rm(vault, { recursive: true, force: true }));
  const source = new JSZip();
  source.file("note.md", "# Field note\n\n![Diagram](assets/diagram.png)\n");
  source.file("assets/diagram.png", Buffer.from([0x89, 0x50, 0x4e, 0x47]));

  const saved = await saveLocalNoteBundle(vault, {
    title: "Field note",
    bytes: await source.generateAsync({ type: "nodebuffer" })
  });
  assert.match(saved.path, /^notes\/\d{4}-\d{2}-\d{2}-\d{6}-\d{3}--field-note\/note\.md$/);
  assert.deepEqual((await listLocalNotes(vault)).map(({ title }) => title), ["Field note"]);

  const document = await readMarkdownDocument(vault, saved.path);
  assert.match(document.body, /!\[Diagram\]\(assets\/diagram\.png\)/);
  assert.equal(await fs.readFile(await resolveMarkdownImageFile(vault, saved.path, "assets/diagram.png"), "hex"), "89504e47");

  const updated = await saveMarkdownDocument(vault, saved.path, "# Field note\n\nUpdated.\n", document.version);
  assert.match(updated.body, /Updated\./);
  const exported = await JSZip.loadAsync(await createLocalNoteBundle(vault, saved.path));
  assert.equal(await exported.file("note.md").async("string"), "# Field note\n\nUpdated.\n");
  assert.equal(Buffer.from(await exported.file("assets/diagram.png").async("uint8array")).toString("hex"), "89504e47");

  const removed = await deleteLocalNote(vault, saved.path);
  assert.equal(removed.directory, path.dirname(saved.path));
  assert.deepEqual(await listLocalNotes(vault), []);
  await assert.rejects(fs.stat(path.join(vault, removed.directory)), { code: "ENOENT" });
});

test("local note packages reject files outside note.md and assets", async (context) => {
  const vault = await fs.mkdtemp(path.join(os.tmpdir(), "my-wiki-note-invalid-"));
  context.after(() => fs.rm(vault, { recursive: true, force: true }));
  const source = new JSZip();
  source.file("note.md", "# Unsafe\n");
  source.file("script.js", "alert(1)");
  await assert.rejects(
    saveLocalNoteBundle(vault, { title: "Unsafe", bytes: await source.generateAsync({ type: "nodebuffer" }) }),
    /Unsupported note package entry/
  );
});

test("local note deletion cannot escape the notes directory", async (context) => {
  const vault = await fs.mkdtemp(path.join(os.tmpdir(), "my-wiki-note-delete-"));
  context.after(() => fs.rm(vault, { recursive: true, force: true }));
  await fs.writeFile(path.join(vault, "keep.md"), "keep", "utf8");
  await assert.rejects(deleteLocalNote(vault, "notes/../keep.md"), /Invalid local note path/);
  assert.equal(await fs.readFile(path.join(vault, "keep.md"), "utf8"), "keep");
});

test("quick notes sort by update date until moved, retain manual positions, and prepend new notes", async (context) => {
  const vault = await fs.mkdtemp(path.join(os.tmpdir(), "my-wiki-note-order-"));
  context.after(() => fs.rm(vault, { recursive: true, force: true }));
  const create = async (title) => {
    const zip = new JSZip();
    zip.file("note.md", `# ${title}\n`);
    return (await saveLocalNoteBundle(vault, { title, bytes: await zip.generateAsync({ type: "nodebuffer" }) })).path;
  };
  const first = await create("First");
  const second = await create("Second");
  const third = await create("Third");
  for (const [index, note] of [first, second, third].entries()) {
    const time = new Date(`2026-01-0${index + 1}T12:00:00.000Z`);
    await fs.utimes(path.join(vault, note), time, time);
  }

  assert.deepEqual(await listOrderedLocalNotes(vault), {
    notes: await listLocalNotes(vault)
  });
  assert.deepEqual((await listOrderedLocalNotes(vault)).notes.map(({ path }) => path), [third, second, first]);
  await saveLocalNoteOrder(vault, { paths: [first, second, third] });
  assert.deepEqual((await listOrderedLocalNotes(vault)).notes.map(({ path }) => path), [first, second, third]);

  const newer = new Date("2026-02-01T12:00:00.000Z");
  await fs.utimes(path.join(vault, third), newer, newer);
  assert.deepEqual((await listOrderedLocalNotes(vault)).notes.map(({ path }) => path), [first, second, third]);
  const fourth = await create("Fourth");
  assert.deepEqual((await listOrderedLocalNotes(vault)).notes.map(({ path }) => path), [fourth, first, second, third]);
  await fs.utimes(path.join(vault, second), new Date(), new Date());
  assert.deepEqual((await listOrderedLocalNotes(vault)).notes.map(({ path }) => path), [fourth, first, second, third]);

  await assert.rejects(saveLocalNoteOrder(vault, { paths: [first, first, second, third] }), /changed while sorting/);
  await deleteLocalNote(vault, first);
  assert.deepEqual((await listOrderedLocalNotes(vault)).notes.map(({ path }) => path), [fourth, second, third]);
});

test("existing captured notes are matched by original content, persist their binding, and detect image-only edits", async context => {
  const vault = await fs.mkdtemp(path.join(os.tmpdir(), "my-wiki-note-binding-"));
  context.after(() => fs.rm(vault, { recursive: true, force: true }));
  const zip = new JSZip();
  zip.file("note.md", "# Existing note\n\nOriginal evidence and ![Image](assets/image.png).\n");
  zip.file("assets/image.png", "first image");
  const bytes = await zip.generateAsync({ type: "nodebuffer" });
  const note = await saveLocalNoteBundle(vault, { title: "Existing note", bytes });
  for (const directory of ["references/originals", "references/sources"]) await fs.mkdir(path.join(vault, directory), { recursive: true });
  await fs.writeFile(path.join(vault, "references/originals/existing.zip"), bytes);
  await fs.writeFile(path.join(vault, "references/sources/existing.md"), '---\ntitle: Existing note\ntype: Reference\nstatus: stable\nworkflow_status: processed\noriginal_filename: Existing note.zip#note.md\nsnapshot_path: references/originals/existing.zip\n---\n\nEvidence.\n');
  assert.equal((await listOrderedLocalNotes(vault)).notes[0].ingestion.changed, false);
  await fs.writeFile(path.join(vault, path.dirname(note.path), "assets/image.png"), "changed image");
  const changed = (await listOrderedLocalNotes(vault)).notes[0];
  assert.equal(changed.ingestion.changed, true);
  assert.equal(changed.ingestion.originalPath, "references/originals/existing.zip");
  await fs.writeFile(path.join(vault, note.path), "# Renamed note\n\nNew text.\n");
  assert.equal((await listOrderedLocalNotes(vault)).notes[0].ingestion.originalPath, "references/originals/existing.zip");

  const other = new JSZip();
  other.file("note.md", "# Existing note\n\nDifferent evidence must not inherit this capture.\n");
  const duplicateTitle = await saveLocalNoteBundle(vault, { title: "Existing note", bytes: await other.generateAsync({ type: "nodebuffer" }) });
  assert.equal((await listOrderedLocalNotes(vault)).notes.find(item => item.path === duplicateTitle.path).ingestion, undefined);
});
