import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, readdir, realpath, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import http from "node:http";
import { ingestLocalFile } from "../scripts/core/local-ingest.mjs";
import { reextractSources } from "../scripts/core/reextract-source.mjs";
import { updateDashboardAgentPreferences } from "../scripts/core/dashboard-agent-preferences.mjs";
import { parseFrontmatter } from "../scripts/core/wiki-lib.mjs";
import { createDashboardApi } from "../scripts/core/dashboard-api.mjs";

const body = "## Model stages\n\n| Stage | Description |\n| --- | --- |\n| First | Preserve all original small-print text without paraphrasing. |\n| Second | Keep table columns, row headers and footnotes in their original relationship. |\n\n## Footnote\n\nThe last note must remain attached to its table.";
async function fixture(t) {
  const root = await mkdtemp(path.join(os.tmpdir(), "my-wiki-image-test-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const vault = path.join(root, "vault");
  await mkdir(path.join(vault, "concepts"), { recursive: true });
  await mkdir(path.join(vault, "references", "sources"), { recursive: true });
  const file = path.join(root, "diagram.png");
  await writeFile(file, "preserved image fixture");
  await updateDashboardAgentPreferences(vault, {
    automation: { enabled: false },
    queue: { repair: { provider: "codex", model: "selected-vision-model" } }
  });
  return { vault, file, filename: "diagram.png", dependencyRoot: process.cwd(), environment: {} };
}
function runner(writeBody = body, remainingIssues = [], observe = () => {}) {
  return {
    info: async () => ({ available: true, providers: [{ provider: "codex" }] }),
    run: async (options) => {
      await observe(options);
      assert.equal(options.provider, "codex");
      assert.equal(options.model, "selected-vision-model");
      assert.equal(options.mode, "repair");
      assert.equal(options.files.length, 1);
      assert.match(options.prompt, /small-print/);
      const note = path.join(options.vault, "reference.md");
      const skeleton = await readFile(note, "utf8");
      assert.ok(!skeleton.includes(writeBody));
      if (writeBody !== null) await writeFile(note, skeleton.replace("<!-- MY_WIKI_IMAGE_CONTENT_START -->", `<!-- MY_WIKI_IMAGE_CONTENT_START -->\n${writeBody}\n`));
      return { summary: "Transcription reviewed against the image", remainingIssues };
    }
  };
}

test("image upload creates Reference before invoking the configured repair Agent, without OCR", async (t) => {
  const input = await fixture(t);
  let reference;
  const result = await ingestLocalFile({ ...input, onReference: (value) => { reference = value; }, agentRunner: runner(body, [], async (options) => {
    assert.ok(reference);
    const skeleton = await readFile(reference.path, "utf8");
    assert.match(skeleton, /extraction_status: "pending"/);
    assert.equal(await readFile(options.files[0], "utf8"), "preserved image fixture");
    assert.notEqual(options.vault, input.vault);
    assert.equal(options.vault, await realpath(options.vault));
  }) });
  const note = await readFile(result.items[0].path, "utf8"), fm = parseFrontmatter(note);
  assert.ok(note.includes(body));
  assert.equal(fm.workflow_status, "inbox");
  assert.equal(fm.extraction_method, "agent-image");
  assert.equal(result.items[0].textExtraction, "complete");
  assert.equal(result.items[0].extractionReport, fm.extraction_report);
  assert.deepEqual(fm.followup_reasons, []);
  assert.equal((await readdir(path.join(input.vault, "concepts"))).length, 0);
  const report = JSON.parse(await readFile(path.join(input.vault, fm.extraction_report), "utf8"));
  assert.equal(report.quality.model, "selected-vision-model");
  assert.equal(report.quality.review, "automatic-unreviewed");
  assert.equal(report.acceptance.accepted, true);

  const retried = await ingestLocalFile({ ...input, snapshotReference: fm.snapshot_path, agentRunner: runner() });
  assert.equal(retried.items[0].path, result.items[0].path);
  assert.equal((await readdir(path.join(input.vault, "references", "sources"))).length, 1);
  assert.equal((await readdir(path.join(input.vault, "references", "originals"))).length, 1);
  assert.equal((await readFile(result.items[0].path, "utf8")).split("## Model stages").length, 2);
});

test("uncertain image transcription remains repairable until a later visual pass closes its findings", async (t) => {
  const input = await fixture(t);
  const result = await ingestLocalFile({ ...input, agentRunner: runner(body, ["Bottom-left small print cannot be read reliably"]) });
  let fm = parseFrontmatter(await readFile(result.items[0].path, "utf8"));
  assert.equal(fm.workflow_status, "needs-followup");
  assert.ok(fm.followup_reasons.some((reason) => reason.includes("Bottom-left")));
  await reextractSources({ vault: input.vault, source: result.items[0].vaultRelative, dependencyRoot: process.cwd(), environment: {}, agentRunner: runner() });
  const updated = await readFile(result.items[0].path, "utf8");
  fm = parseFrontmatter(updated);
  assert.equal(fm.workflow_status, "inbox");
  assert.deepEqual(fm.followup_reasons, []);
  assert.ok(updated.includes(body));
  assert.equal(updated.split("## Footnote").length, 2);
});

test("a CLI success without writing the image draft is not successful extraction", async (t) => {
  const input = await fixture(t);
  const result = await ingestLocalFile({ ...input, agentRunner: runner(null) });
  const fm = parseFrontmatter(await readFile(result.items[0].path, "utf8"));
  assert.equal(fm.workflow_status, "needs-followup");
  assert.notEqual(fm.extraction_status, "complete");
});

test("unavailable repair CLI does not switch provider or OCR and does not erase existing image evidence", async (t) => {
  const input = await fixture(t);
  const result = await ingestLocalFile({ ...input, agentRunner: runner() });
  await updateDashboardAgentPreferences(input.vault, { queue: { repair: { provider: "opencode", model: "missing-model" } } });
  await reextractSources({ vault: input.vault, source: result.items[0].vaultRelative, dependencyRoot: process.cwd(), environment: {}, agentRunner: {
    info: async () => ({ available: true, providers: [{ provider: "codex" }] }),
    run: async () => { throw new Error("Must not run another provider"); }
  } });
  const note = await readFile(result.items[0].path, "utf8"), fm = parseFrontmatter(note);
  assert.equal(fm.workflow_status, "needs-followup");
  assert.equal(fm.extraction_status, "failed");
  assert.ok(note.includes(body));
  assert.ok(fm.followup_reasons.some((reason) => reason.includes("unavailable")));
});

test("malformed image tables and replacement characters do not silently pass", async (t) => {
  const input = await fixture(t);
  const result = await ingestLocalFile({ ...input, agentRunner: runner(`${body}\n\n| Header | Value |\n| One | Two |\n\nUncertain text \ufffd must be checked against the original picture.`) });
  const fm = parseFrontmatter(await readFile(result.items[0].path, "utf8"));
  assert.equal(fm.workflow_status, "needs-followup");
  assert.ok(fm.followup_reasons.some((reason) => reason.startsWith("encoding:")));
  assert.ok(fm.followup_reasons.some((reason) => reason.includes("table")));
});

test("Dashboard image uploads share repair Agent slots, while text extraction remains independent", async (t) => {
  const input = await fixture(t);
  const dashboardRoot = path.join(input.vault, ".dashboard-test");
  await mkdir(dashboardRoot);
  await writeFile(path.join(dashboardRoot, ".my-wiki-runtime.json"), JSON.stringify({ vault: input.vault }));
  let release, started = 0;
  const gate = new Promise((resolve) => { release = resolve; });
  const agentRunner = runner(body, [], async () => { started++; await gate; });
  const server = http.createServer(createDashboardApi({ dashboardRoot, port: 0, agentRunner, formulaDependencyRoot: process.cwd(), localFileIngestor: (options) => ingestLocalFile({ ...options, dependencyRoot: process.cwd(), environment: {} }) }));
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(async () => { release(); server.closeAllConnections(); await new Promise((resolve) => server.close(resolve)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const session = await (await fetch(base + "/api/v1/session")).json();
  assert.equal(typeof session.token, "string", JSON.stringify(session));
  const headers = { "x-my-wiki-token": session.token };
  const get = async (route) => (await fetch(base + route, { headers })).json();
  const upload = async (filename) => {
    const response = await fetch(`${base}/api/v1/inbox/file?filename=${filename}`, { method: "POST", headers, body: "Substantive independent uploaded evidence preserved for this test." });
    assert.equal(response.status, 202, response.status === 202 ? "" : await response.text());
    return response.json();
  };
  const wait = async (predicate) => {
    for (let i = 0; i < 150; i++) { const result = await predicate(); if (result) return result; await new Promise((resolve) => setTimeout(resolve, 10)); }
    throw new Error("Timed out waiting for image test job");
  };
  const images = [];
  try {
    for (let i = 0; i < 3; i++) images.push(await upload(`diagram-${i}.png`));
    await wait(() => started === 2);
    const states = await Promise.all(images.map(async ({ id }) => (await get(`/api/v1/jobs/${id}`)).status));
    assert.deepEqual(states.sort(), ["queued", "running", "running"]);
    const text = await upload("independent.txt");
    await wait(async () => (await get(`/api/v1/jobs/${text.id}`)).status === "complete");
    assert.equal(started, 2);
    const queue = await get("/api/v1/maintenance-queue");
    assert.equal(queue.items.filter((item) => item.sourceType === "image").length, 3);
  } finally { release(); }
  for (const job of images) {
    const completed = await wait(async () => { const value = await get(`/api/v1/jobs/${job.id}`); return !["queued", "running"].includes(value.status) && value; });
    assert.equal(completed.status, "complete", completed.error);
    assert.equal(completed.result.items[0].status, "inbox");
  }
});
