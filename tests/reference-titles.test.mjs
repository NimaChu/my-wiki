import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import path from "node:path";
import os from "node:os";
import test from "node:test";
import { synchronizeReferenceTitle, isPlaceholderVideoTitle, videoTitleNeedsRepair } from "../scripts/core/reference-titles.mjs";
import { parseFrontmatter, scanVault, rawAttachmentIssues } from "../scripts/core/wiki-lib.mjs";
import { resolveReferencePathAlias } from "../scripts/core/reference-path-aliases.mjs";
import { listDocumentVersions, updateDocumentVersion, historicalEvidence, recoverDocumentTransactions } from "../scripts/core/document-versions.mjs";
import { checkMarkdownFormat } from "../scripts/core/markdown-format.mjs";
import { availableReferencePath } from "../scripts/core/reference-filenames.mjs";

const original = "references/originals/小红书视频.mp4";
const sourcePath = "references/sources/小红书视频.md";
const title = "企业 AI 助手的八层工程";
async function fixture(t) {
  const vault = await fs.mkdtemp(path.join(os.tmpdir(), "my-wiki-retitle-"));
  t.after(() => fs.rm(vault, { recursive: true, force: true }));
  for (const dir of ["references/originals", "references/sources", "references/assets/小红书视频", "concepts", ".my-wiki"]) await fs.mkdir(path.join(vault, dir), { recursive: true });
  await fs.writeFile(path.join(vault, original), "original video bytes");
  await fs.writeFile(path.join(vault, "references/assets/小红书视频/figure.png"), "image");
  await fs.writeFile(path.join(vault, sourcePath), `---\ntype: Reference\ntitle: 小红书视频\nsource_type: video\nstatus: stable\nworkflow_status: processed\nextraction_status: complete\nneeds_followup: false\nsnapshot_path: ${original}\noriginal_filename: 小红书视频.mp4\n---\n\n# 小红书视频\n\n## Capture\n\n# 小红书视频\n\nA transcript with readable evidence about enterprise AI assistants.\n\n![Figure](../assets/小红书视频/figure.png)\n`);
  await fs.writeFile(path.join(vault, "concepts/topic.md"), `---\ntype: Concept\ntitle: Topic\nsources:\n  - id: source-book\n    resource: /${sourcePath}\n---\n\n# Topic\n\n[Source](/${encodeURI(sourcePath)})\n\nClaim[^source-book].\n\n[^source-book]: [小红书视频](/${sourcePath})\n`);
  await fs.writeFile(path.join(vault, "references/sources/peer.md"), `---\ntype: Reference\ntitle: Peer\nrelated:\n  - "[Video](小红书视频.md)"\n---\n\n[Video](小红书视频.md)\n[Different](小红书视频 (2).md)\n`);
  await fs.writeFile(path.join(vault, ".my-wiki/originals-drive.json"), JSON.stringify({ version: 1, folders: [], placements: [{ path: original, folderId: "f", galaxy: "AI" }] }));
  return vault;
}

test("placeholder video titles are explicit repair issues, except an explicitly supplied title", () => {
  for (const value of ["", "小红书视频", "小红书视频 (2)", "Untitled video"]) assert.ok(isPlaceholderVideoTitle(value));
  assert.equal(videoTitleNeedsRepair({ title: "小红书视频", frontmatter: { source_type: "video" } }), true);
  assert.equal(videoTitleNeedsRepair({ title: "小红书视频", frontmatter: { source_type: "video", title_origin: "user" } }), false);
  assert.equal(isPlaceholderVideoTitle("小红书视频制作指南"), false);
});

test("retitling synchronizes original, Reference, headings, links and placement without moving assets", async t => {
  const vault = await fixture(t);
  const result = await synchronizeReferenceTitle({ vault, sourcePath, title });
  assert.equal(result.sourcePath, `references/sources/${title}.md`);
  assert.equal(result.originalPath, `references/originals/${title}.mp4`);
  const content = await fs.readFile(path.join(vault, result.sourcePath), "utf8");
  assert.equal(parseFrontmatter(content).title, title);
  assert.equal(parseFrontmatter(content).document_asset_base, "小红书视频");
  assert.equal(parseFrontmatter(content).workflow_status, "processed");
  assert.equal((content.match(new RegExp(`# ${title}`, "g")) || []).length, 2);
  assert.equal(await fs.readFile(path.join(vault, result.originalPath), "utf8"), "original video bytes");
  assert.equal(await resolveReferencePathAlias(vault, sourcePath), result.sourcePath);
  assert.equal(await resolveReferencePathAlias(vault, original), result.originalPath);
  assert.match(await fs.readFile(path.join(vault, "concepts/topic.md"), "utf8"), new RegExp(encodeURI(result.sourcePath)));
  const peer = await fs.readFile(path.join(vault, "references/sources/peer.md"), "utf8");
  assert.ok(peer.includes(`(${encodeURI(title)}.md)`));
  assert.ok(peer.includes("(小红书视频 (2).md)"));
  assert.equal(JSON.parse(await fs.readFile(path.join(vault, ".my-wiki/originals-drive.json"), "utf8")).placements[0].path, result.originalPath);
  assert.deepEqual(await rawAttachmentIssues(await scanVault(vault)), []);
  const concept = await fs.readFile(path.join(vault, "concepts/topic.md"), "utf8");
  assert.deepEqual(checkMarkdownFormat(concept, { sources: parseFrontmatter(concept).sources }).filter(issue => issue.severity === "error"), []);
  assert.ok(concept.includes(`[${title}](/${encodeURI(result.sourcePath)})`));
});

test("filename collisions never overwrite another video and a dry run changes nothing", async t => {
  const vault = await fixture(t);
  await fs.writeFile(path.join(vault, `references/originals/${title}.mp4`), "existing");
  const plan = await synchronizeReferenceTitle({ vault, sourcePath, title, apply: false });
  assert.equal(plan.originalPath, `references/originals/${title} (2).mp4`);
  assert.equal(await fs.readFile(path.join(vault, original), "utf8"), "original video bytes");
  assert.equal(await fs.stat(path.join(vault, ".my-wiki/title-renames")).catch(() => null), null);
  const result = await synchronizeReferenceTitle({ vault, sourcePath, title });
  assert.equal(result.originalPath, plan.originalPath);
  assert.equal(await fs.readFile(path.join(vault, `references/originals/${title}.mp4`), "utf8"), "existing");
});

test("rename failures roll back metadata, aliases and originals", async t => {
  const vault = await fixture(t);
  const before = await fs.readFile(path.join(vault, sourcePath), "utf8");
  await assert.rejects(synchronizeReferenceTitle({ vault, sourcePath, title, beforeCommit: () => { throw new Error("simulated crash"); } }), /simulated crash/);
  assert.equal(await fs.readFile(path.join(vault, sourcePath), "utf8"), before);
  assert.equal(await fs.readFile(path.join(vault, original), "utf8"), "original video bytes");
  assert.equal(await resolveReferencePathAlias(vault, original), original);
});

test("existing version history remains checksummed, downloadable and restorable after a rename", async t => {
  const vault = await fixture(t);
  const replacement = path.join(vault, "replacement.mp4");
  await fs.writeFile(replacement, "new video bytes");
  await updateDocumentVersion({ vault, original, filename: "replacement.mp4", temporary: replacement });
  const result = await synchronizeReferenceTitle({ vault, sourcePath, title });
  const history = await listDocumentVersions(vault, result.originalPath);
  assert.equal(history.versions.length, 1);
  assert.equal(history.current.number, 2);
  assert.equal(history.versions[0].filename, `${title}.mp4`);
  assert.equal((await listDocumentVersions(vault, original)).versions[0].id, history.versions[0].id);
  const evidence = await historicalEvidence(vault, result.originalPath, history.versions[0].id);
  assert.equal(await fs.readFile(evidence.files.find(item => item.path === result.originalPath).file, "utf8"), "original video bytes");
  assert.equal((await historicalEvidence(vault, original, history.versions[0].id)).manifest.original, result.originalPath);
  const restored = await updateDocumentVersion({ vault, original, restoreId: history.versions[0].id });
  assert.equal(restored.number, 3);
  assert.equal(await fs.readFile(path.join(vault, result.originalPath), "utf8"), "original video bytes");
  assert.equal(parseFrontmatter(await fs.readFile(path.join(vault, result.sourcePath), "utf8")).snapshot_path, result.originalPath);
});

test("interrupted title transactions recover the previous filenames, links and metadata on restart", async t => {
  const vault = await fixture(t);
  const before = await fs.readFile(path.join(vault, sourcePath), "utf8");
  const result = await synchronizeReferenceTitle({ vault, sourcePath, title });
  const directory = path.join(vault, ".my-wiki/title-renames");
  const [id] = await fs.readdir(directory);
  const file = path.join(directory, id, "journal.json");
  const journal = JSON.parse(await fs.readFile(file, "utf8"));
  await fs.writeFile(file, JSON.stringify({ ...journal, status: "prepared" }));
  await recoverDocumentTransactions(vault);
  assert.equal(await fs.readFile(path.join(vault, sourcePath), "utf8"), before);
  assert.equal(await fs.readFile(path.join(vault, original), "utf8"), "original video bytes");
  await assert.rejects(fs.stat(path.join(vault, result.sourcePath)), /ENOENT/);
  assert.equal(await resolveReferencePathAlias(vault, original), original);
});

test("later untitled uploads cannot reuse old evidence URLs after title synchronization", async t => {
  const vault = await fixture(t);
  const renamed = await synchronizeReferenceTitle({ vault, sourcePath, title });
  const nextSource = await availableReferencePath(path.join(vault, "references/sources"), "小红书视频.md");
  const nextOriginal = await availableReferencePath(path.join(vault, "references/originals"), "小红书视频.mp4");
  assert.equal(path.basename(nextSource), "小红书视频 (2).md");
  assert.equal(path.basename(nextOriginal), "小红书视频 (2).mp4");
  await fs.writeFile(nextSource, "New unrelated evidence");
  await fs.writeFile(nextOriginal, "New unrelated video");
  assert.equal(await resolveReferencePathAlias(vault, sourcePath), renamed.sourcePath);
  assert.equal(await resolveReferencePathAlias(vault, original), renamed.originalPath);
});
