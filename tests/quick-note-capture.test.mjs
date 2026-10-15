import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import JSZip from "jszip";
import { createDashboardApi } from "../scripts/core/dashboard-api.mjs";
import { ingestLocalFile } from "../scripts/core/local-ingest.mjs";
import { reextractSources } from "../scripts/core/reextract-source.mjs";
import { saveLocalNoteBundle } from "../scripts/core/note-service.mjs";
import { historicalOriginal, listDocumentVersions } from "../scripts/core/document-versions.mjs";
import { parseFrontmatter } from "../scripts/core/wiki-lib.mjs";

test("a saved quick note updates the same captured document, archives images, and survives reopening", async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "my-wiki-note-capture-"));
  const vault = path.join(root, "vault");
  const dashboard = path.join(root, "dashboard");
  const dependencyRoot = fileURLToPath(new URL("..", import.meta.url));
  for (const directory of ["references/sources", "references/originals", "concepts"]) await fs.mkdir(path.join(vault, directory), { recursive: true });
  await fs.mkdir(path.join(dashboard, "scripts"), { recursive: true });
  await fs.writeFile(path.join(dashboard, ".my-wiki-runtime.json"), JSON.stringify({ vault }));
  await fs.writeFile(path.join(dashboard, "scripts/generate-graph.mjs"), `import ${JSON.stringify(new URL("../assets/dashboard/scripts/generate-graph.mjs", import.meta.url).href)};`);
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  let server;
  t.after(async () => {
    release();
    if (server) await new Promise(resolve => { server.close(resolve); server.closeAllConnections(); });
    await fs.rm(root, { recursive: true, force: true });
  });
  async function start() {
    server = http.createServer(createDashboardApi({ dashboardRoot: dashboard, port: 0,
      agentRunner: { info: async () => ({ available: false }) },
      localFileIngestor: async input => { await gate; return ingestLocalFile({ ...input, dependencyRoot }); },
      sourceReextractor: input => reextractSources({ ...input, dependencyRoot })
    }));
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    const origin = `http://127.0.0.1:${server.address().port}`;
    const session = await (await fetch(origin + "/api/v1/session")).json();
    return async (route, body) => {
      const response = await fetch(origin + route, { method: body === undefined ? "GET" : "POST", headers: { "x-my-wiki-token": session.token, "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
      return { status: response.status, data: await response.json() };
    };
  }
  const bundle = async (text, image) => {
    const zip = new JSZip();
    zip.file("note.md", `# Field note\n\n${text} ![Diagram](assets/diagram.png)\n`);
    zip.file("assets/diagram.png", image);
    return zip.generateAsync({ type: "nodebuffer" });
  };
  const until = async work => {
    for (let attempt = 0; attempt < 250; attempt++) {
      const value = await work();
      if (value) return value;
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    assert.fail("Timed out waiting for the note workflow");
  };
  const note = await saveLocalNoteBundle(vault, { title: "Field note", bytes: await bundle("First saved evidence has sufficient detail for maintenance.", "original image") });
  let request = await start();
  assert.equal((await request("/api/v1/notes")).data.notes[0].ingestion, undefined);
  const first = await request("/api/v1/notes/capture", { path: note.path });
  assert.equal(first.status, 202);
  assert.equal((await request("/api/v1/notes/capture", { path: note.path })).data.id, first.data.id);
  assert.match((await request("/api/v1/notes")).data.notes[0].captureJob.status, /queued|running/);
  release();
  const firstJob = await until(async () => {
    const job = (await request(`/api/v1/jobs/${first.data.id}`)).data;
    return ["complete", "failed"].includes(job.status) ? job : null;
  });
  assert.equal(firstJob.status, "complete", firstJob.error);
  const initial = (await request("/api/v1/notes")).data.notes[0].ingestion;
  assert.equal(initial.changed, false);
  assert.equal(initial.referencePaths.length, 1);
  const source = initial.referencePaths[0];
  await fs.writeFile(path.join(vault, "concepts/Topic.md"), `---\ntitle: Topic\ntype: Concept\nstatus: stable\n---\n\n[Evidence](/${encodeURI(source)})\n`);
  const previousReference = await fs.readFile(path.join(vault, source), "utf8");
  assert.equal(parseFrontmatter(previousReference).local_note_path, note.path);

  await saveLocalNoteBundle(vault, { title: "Field note", existingPath: note.path, bytes: await bundle("Second saved evidence replaces the previous text and image.", "updated image") });
  assert.equal((await request("/api/v1/notes")).data.notes[0].ingestion.changed, true);
  const updated = await request("/api/v1/notes/capture", { path: note.path });
  assert.equal(updated.status, 202);
  assert.equal(updated.data.type, "document-version");
  const updateJob = await until(async () => {
    const job = (await request(`/api/v1/jobs/${updated.data.id}`)).data;
    return ["complete", "failed"].includes(job.status) ? job : null;
  });
  assert.equal(updateJob.status, "complete", updateJob.error);
  const currentReference = await fs.readFile(path.join(vault, source), "utf8");
  assert.match(currentReference, /Second saved evidence/);
  assert.doesNotMatch(currentReference, /First saved evidence/);
  const frontmatter = parseFrontmatter(currentReference);
  assert.equal(frontmatter.workflow_status, "inbox");
  assert.equal(frontmatter.local_note_path, note.path);
  assert.equal(await fs.readFile(path.join(vault, "references/assets", frontmatter.document_asset_base, "diagram.png"), "utf8"), "updated image");
  assert.equal((await fs.readdir(path.join(vault, "references/sources"))).filter(name => name.endsWith(".md")).length, 1);
  const history = await listDocumentVersions(vault, initial.originalPath);
  assert.equal(history.versions.length, 1);
  assert.equal(history.current.number, 2);
  const archived = await historicalOriginal(vault, initial.originalPath, history.versions[0].id);
  const oldZip = await JSZip.loadAsync(await fs.readFile(archived.file));
  assert.match(await oldZip.file("note.md").async("string"), /First saved evidence/);
  assert.equal(await oldZip.file("assets/diagram.png").async("string"), "original image");
  assert.equal((await request("/api/v1/notes")).data.notes[0].ingestion.changed, false);
  assert.equal((await request("/api/v1/notes/capture", { path: note.path })).status, 409);
  assert.equal((await request("/api/v1/maintenance-queue")).data.items[0].stage, "distill");

  await new Promise(resolve => { server.close(resolve); server.closeAllConnections(); });
  request = await start();
  const reopened = (await request("/api/v1/notes")).data.notes[0];
  assert.equal(reopened.ingestion.originalPath, initial.originalPath);
  assert.equal(reopened.ingestion.changed, false);
});
