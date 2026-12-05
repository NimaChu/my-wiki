import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { archiveDocument, documentArchivePlan, restoreArchivedDocument } from "../scripts/core/document-archive.mjs";
import { documentVersionContext, historicalEvidence, listDocumentVersions, recoverDocumentTransactions, updateDocumentVersion } from "../scripts/core/document-versions.mjs";
import { parseFrontmatter, scanVault } from "../scripts/core/wiki-lib.mjs";
import { auditOkfWiki } from "../scripts/core/okf-lib.mjs";

const original = "references/originals/book.md";
const reference = "references/sources/book.md";
const concept = "concepts/topic.md";
const other = "references/sources/other.md";
const conceptText = (sources, body = "Old claim from Book.") => `---\ntype: Concept\ntitle: Topic\ndescription: A reusable topic.\nstatus: stable\nuniverses: [AI]\nsources:\n${sources.map((resource, i) => `  - id: source-${i}\n    resource: /${resource}`).join("\n")}\n---\n\n# Topic\n\n${body}\n`;
async function fixture(t, mode = "none") {
  const vault = await fs.mkdtemp(path.join(os.tmpdir(), "my-wiki-archive-"));
  t.after(() => fs.rm(vault, { recursive: true, force: true }));
  for (const dir of ["references/originals", "references/sources", "references/assets/book", "concepts"]) await fs.mkdir(path.join(vault, dir), { recursive: true });
  await fs.writeFile(path.join(vault, original), "Original evidence");
  await fs.writeFile(path.join(vault, reference), `---\ntitle: Book\ntype: Reference\nstatus: stable\nworkflow_status: processed\nsnapshot_path: ${original}\nextraction_status: complete\nneeds_followup: false\nrelated:\n  - "[Topic](/concepts/topic.md)"\n---\n\n# Book\n\nOriginal evidence. ![Figure](../assets/book/figure.png)\n`);
  await fs.writeFile(path.join(vault, "references/assets/book/figure.png"), "image");
  if (mode !== "none") await fs.writeFile(path.join(vault, concept), conceptText(mode === "mixed" ? [reference, other] : [reference]));
  if (mode === "mixed") await fs.writeFile(path.join(vault, other), "---\ntitle: Other\ntype: Reference\nstatus: stable\nworkflow_status: processed\n---\n\n# Other\n\nRemaining evidence.\n");
  return vault;
}

test("unrelated document archives directly into history and restores for maintenance", async t => {
  const vault = await fixture(t);
  const result = await archiveDocument({ vault, original });
  assert.equal(result.archived, true);
  await assert.rejects(fs.stat(path.join(vault, original)), /ENOENT/);
  await assert.rejects(fs.stat(path.join(vault, reference)), /ENOENT/);
  const history = await listDocumentVersions(vault);
  assert.equal(history.versions.length, 1);
  assert.equal(history.versions[0].kind, "document-archive");
  assert.equal((await restoreArchivedDocument(vault, original, result.id)).status, "inbox");
  assert.equal(await fs.readFile(path.join(vault, original), "utf8"), "Original evidence");
  assert.equal(parseFrontmatter(await fs.readFile(path.join(vault, reference), "utf8")).workflow_status, "inbox");
  await assert.rejects(restoreArchivedDocument(vault, original, result.id), /already active/);
});

test("sole-source Concepts and their entities leave active graph but remain in document history", async t => {
  const vault = await fixture(t, "sole");
  await fs.writeFile(path.join(vault, "index.md"), "# Index\n\n[Topic](/concepts/topic.md)\n");
  const result = await archiveDocument({ vault, original });
  assert.deepEqual(result.archivedConcepts, [concept]);
  const scan = await scanVault(vault);
  assert.equal(scan.nodes.some(node => node.path === concept), false);
  assert.equal(scan.unresolved.length, 0);
  assert.doesNotMatch(await fs.readFile(path.join(vault, "index.md"), "utf8"), /\/concepts\/topic/);
  const history = await historicalEvidence(vault, original, result.id);
  const preserved = history.files.find(item => item.path === concept);
  assert.match(await fs.readFile(preserved.file, "utf8"), /Old claim from Book/);
  await restoreArchivedDocument(vault, original, result.id);
  await assert.rejects(fs.stat(path.join(vault, concept)), /ENOENT/);
  assert.doesNotMatch(await fs.readFile(path.join(vault, reference), "utf8"), /\/concepts\/topic/);
});

test("mixed-source Concepts rebuild in an isolated workspace with the chosen Agent", async t => {
  const vault = await fixture(t, "mixed");
  await fs.writeFile(path.join(vault, concept), (await fs.readFile(path.join(vault, concept), "utf8")).replace("status: stable", "status: stable\nverified:\n  - by: human:Reviewer\n    at: 2026-10-01T00:00:00Z"));
  const before = await fs.readFile(path.join(vault, concept), "utf8");
  const runner = { run: async options => {
    assert.notEqual(options.vault, vault);
    assert.equal(options.provider, "qoder");
    assert.equal(options.model, "powerful");
    await assert.rejects(fs.stat(path.join(options.vault, reference)), /ENOENT/);
    await assert.rejects(fs.stat(path.join(options.vault, original)), /ENOENT/);
    assert.equal(await fs.readFile(path.join(vault, concept), "utf8"), before);
    await fs.writeFile(path.join(options.vault, concept), conceptText([other], "Remaining evidence supports the topic."));
    return { summary: "Rebuilt", remainingIssues: [] };
  } };
  const result = await archiveDocument({ vault, original, provider: "qoder", model: "powerful", agentRunner: runner });
  assert.deepEqual(result.archivedConcepts, []);
  assert.match(await fs.readFile(path.join(vault, concept), "utf8"), /Remaining evidence supports/);
  assert.doesNotMatch(await fs.readFile(path.join(vault, concept), "utf8"), /Old claim|sources\/book/);
  assert.equal((await scanVault(vault)).unresolved.length, 0);
  const fm = parseFrontmatter(await fs.readFile(path.join(vault, concept), "utf8"));
  assert.deepEqual(fm.verified, []);
  assert.equal(fm.generated.by, "qoder/powerful");
  assert.equal(fm.source_count, 1);
  assert.deepEqual((await auditOkfWiki(vault)).issues.filter(issue => issue.path === concept), []);
  const history = await historicalEvidence(vault, original, result.id);
  assert.match(await fs.readFile(history.files.find(item => item.path === concept).file, "utf8"), /human:Reviewer/);
});

test("failed or unreviewed rewrites never modify live knowledge", async t => {
  const vault = await fixture(t, "mixed");
  const before = await fs.readFile(path.join(vault, concept), "utf8");
  for (const run of [async () => { throw new Error("Agent failed"); }, async () => ({ summary: "no-op", remainingIssues: [] }), async () => ({ summary: "blocked", remainingIssues: ["Unreadable evidence"] })]) {
    await assert.rejects(archiveDocument({ vault, original, provider: "codex", agentRunner: { run } }), /Agent failed|did not rebuild|follow-up/);
    assert.equal(await fs.readFile(path.join(vault, concept), "utf8"), before);
    assert.equal(await fs.readFile(path.join(vault, original), "utf8"), "Original evidence");
    assert.equal((await listDocumentVersions(vault)).versions.length, 0);
  }
});

test("transitive sole-source Concepts are archived; independent evidence breaks the cascade", async t => {
  const vault = await fixture(t, "sole");
  await fs.writeFile(path.join(vault, "concepts/dependent.md"), conceptText([concept]).replaceAll("Topic", "Dependent"));
  const plan = await documentArchivePlan(vault, original);
  assert.deepEqual(new Set(plan.archivedConcepts.map(node => node.path)), new Set([concept, "concepts/dependent.md"]));
  await archiveDocument({ vault, original });
  assert.equal((await scanVault(vault)).nodes.length, 0);
});

test("commit failures roll back all files, and archive/restore coexists with version history", async t => {
  const vault = await fixture(t, "sole");
  const before = await fs.readFile(path.join(vault, concept), "utf8");
  await assert.rejects(archiveDocument({ vault, original, beforeCommit: () => { throw new Error("Disk failure"); } }), /Disk failure/);
  assert.equal(await fs.readFile(path.join(vault, concept), "utf8"), before);
  assert.equal((await listDocumentVersions(vault)).versions.length, 0);
  await recoverDocumentTransactions(vault);
  const archived = await archiveDocument({ vault, original });
  await restoreArchivedDocument(vault, original, archived.id);
  const temporary = path.join(vault, "replacement.md");
  await fs.writeFile(temporary, "New edition");
  await updateDocumentVersion({ vault, original, temporary });
  const history = await listDocumentVersions(vault);
  assert.equal(history.versions.length, 1);
  assert.equal(history.versions[0].kind, "version");
  assert.ok((await historicalEvidence(vault, original, archived.id)).files.length, "Restored archive evidence remains preserved");
});

test("body-only mentions of an affected Concept never widen the rebuild set", async t => {
  const vault = await fixture(t, "sole");
  await fs.writeFile(path.join(vault, other), "---\ntype: Reference\ntitle: Other\n---\n\nRemaining evidence.\n");
  // A hub page that merely links to the affected Concept, built on an unrelated Reference. Archiving the
  // book must not demand a rewrite of this page: nothing in it depends on the withdrawn evidence.
  await fs.writeFile(path.join(vault, "concepts/hub.md"), conceptText([other], "Unrelated tourism notes.\n\nSee [Topic](/concepts/topic.md) for details.").replaceAll("Topic", "Hub"));
  // A dependent Concept that declares the affected Concept as its source must still cascade.
  await fs.writeFile(path.join(vault, "concepts/dependent.md"), conceptText([concept]).replaceAll("Topic", "Dependent"));
  const plan = await documentArchivePlan(vault, original);
  assert.deepEqual(new Set(plan.affected.map(node => node.path)), new Set([concept, "concepts/dependent.md"]));
  assert.deepEqual(new Set(plan.archivedConcepts.map(node => node.path)), new Set([concept, "concepts/dependent.md"]));
});

test("related-only neighbors do not trigger reverse distillation, and shared images stay active", async t => {
  const vault = await fixture(t, "sole");
  await fs.writeFile(path.join(vault, other), "---\ntype: Reference\ntitle: Other\n---\n\nRemaining evidence.\n");
  const neighbor = conceptText([other], "Independent knowledge. ![Shared](../references/assets/book/figure.png)").replace("title: Topic", "title: Neighbor").replace("status: stable", 'status: stable\nrelated:\n  - "[Topic](/concepts/topic.md)"');
  await fs.writeFile(path.join(vault, "concepts/neighbor.md"), neighbor);
  assert.deepEqual((await documentArchivePlan(vault, original)).affected.map(node => node.path), [concept]);
  await archiveDocument({ vault, original });
  assert.equal(await fs.readFile(path.join(vault, "references/assets/book/figure.png"), "utf8"), "image");
  assert.match(await fs.readFile(path.join(vault, "concepts/neighbor.md"), "utf8"), /Independent knowledge/);
  assert.equal((await scanVault(vault)).unresolved.length, 0);
});

test("interrupted archival restores originals, entities and backlinks before accepting new work", async t => {
  const vault = await fixture(t, "sole");
  const context = await documentVersionContext(vault, original);
  const oldConcept = await fs.readFile(path.join(vault, concept), "utf8");
  const archived = await archiveDocument({ vault, original });
  await fs.rm(path.join(context.directory, "current.json"));
  await fs.writeFile(path.join(context.directory, "archive-transaction.json"), JSON.stringify({ id: archived.id, previousHead: null }));
  await recoverDocumentTransactions(vault);
  assert.equal(await fs.readFile(path.join(vault, concept), "utf8"), oldConcept);
  assert.equal(await fs.readFile(path.join(vault, original), "utf8"), "Original evidence");
  assert.equal((await listDocumentVersions(vault)).versions.length, 0);
});

test("concurrent evidence edits and invented source rewrites cannot commit archival", async t => {
  const vault = await fixture(t, "mixed");
  const agentRunner = { run: async ({ vault: staged }) => {
    await fs.writeFile(path.join(staged, concept), conceptText([other], "Rebuilt claim."));
    await fs.appendFile(path.join(vault, other), "\nConcurrent change.\n");
    return { summary: "Rebuilt", remainingIssues: [] };
  } };
  await assert.rejects(archiveDocument({ vault, original, provider: "codex", agentRunner }), /Knowledge changed/);
  assert.match(await fs.readFile(path.join(vault, concept), "utf8"), /Old claim/);
  assert.match(await fs.readFile(path.join(vault, other), "utf8"), /Concurrent change/);
  const invented = { run: async ({ vault: staged }) => {
    await fs.writeFile(path.join(staged, concept), conceptText(["https://invented.example/claim"], "Invented claim."));
    return { summary: "Rebuilt", remainingIssues: [] };
  } };
  await assert.rejects(archiveDocument({ vault, original, provider: "codex", agentRunner: invented }), /invented/);
  assert.ok(await fs.stat(path.join(vault, original)));
});

test("restoring refuses occupied originals and corrupted Concept history without changing active files", async t => {
  const vault = await fixture(t, "sole");
  const archived = await archiveDocument({ vault, original });
  await fs.writeFile(path.join(vault, original), "New unrelated document");
  await assert.rejects(restoreArchivedDocument(vault, original, archived.id), /already active/);
  assert.equal(await fs.readFile(path.join(vault, original), "utf8"), "New unrelated document");
  await fs.rm(path.join(vault, original));
  const history = await historicalEvidence(vault, original, archived.id);
  await fs.writeFile(history.files.find(item => item.path === concept).file, "Corrupt snapshot");
  await assert.rejects(restoreArchivedDocument(vault, original, archived.id), /checksum/);
  await assert.rejects(fs.stat(path.join(vault, original)), /ENOENT/);
});

test("an archived document can restore an earlier version without resurrecting retired Concepts", async t => {
  const vault = await fixture(t, "sole");
  const temporary = path.join(vault, "replacement.md");
  await fs.writeFile(temporary, "New original");
  await updateDocumentVersion({ vault, original, temporary });
  const old = (await listDocumentVersions(vault)).versions[0];
  await archiveDocument({ vault, original });
  assert.equal((await listDocumentVersions(vault)).versions.find(item => item.id === old.id).documentArchived, true);
  await restoreArchivedDocument(vault, original, old.id);
  assert.equal(await fs.readFile(path.join(vault, original), "utf8"), "Original evidence");
  await assert.rejects(fs.stat(path.join(vault, concept)), /ENOENT/);
  assert.equal((await scanVault(vault)).unresolved.length, 0);
  assert.equal((await listDocumentVersions(vault, original)).current.number, 3);
});
