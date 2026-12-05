import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { createDashboardApi } from "../scripts/core/dashboard-api.mjs";
import { parseFrontmatter } from "../scripts/core/wiki-lib.mjs";
import { updateDashboardAgentPreferences } from "../scripts/core/dashboard-agent-preferences.mjs";

const plain = "原文没有标点但是不能修改其中的任何字词";
const formatted = "原文没有标点，但是不能修改其中的任何字词。";
const answer = { title: "Test video", paragraphs: [{ text: formatted }], joinPrevious: false, remainingIssues: [] };
const source = id => `references/sources/video-${id}.md`;

async function fixture(t, run) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "my-wiki-format-api-"));
  const vault = path.join(root, "vault"), dashboardRoot = path.join(root, "dashboard");
  for (const dir of ["references/sources", "references/originals", "concepts"]) await fs.mkdir(path.join(vault, dir), { recursive: true });
  await fs.mkdir(path.join(dashboardRoot, "scripts"), { recursive: true });
  await fs.writeFile(path.join(dashboardRoot, ".my-wiki-runtime.json"), JSON.stringify({ vault }));
  await fs.writeFile(path.join(dashboardRoot, "scripts/generate-graph.mjs"), `import ${JSON.stringify(new URL("../assets/dashboard/scripts/generate-graph.mjs", import.meta.url).href)};`);
  await updateDashboardAgentPreferences(vault, { automation: { enabled: false }, queue: { repair: { provider: "qoder", model: "repair-model" }, distill: { provider: "codex", model: "distill-model" } } });
  async function video(id, processed = false) {
    const snapshot = `references/originals/video-${id}.mp4`;
    await fs.writeFile(path.join(vault, snapshot), `video bytes ${id}`);
    await fs.writeFile(path.join(vault, source(id)), `---\ntitle: Test video\ntype: Reference\nstatus: stable\nworkflow_status: ${processed ? "processed" : "needs-followup"}\nsource_type: video\nextraction_status: complete\nextraction_method: xiaohongshu-audio-test\nvideo_duration_seconds: 5\nsnapshot_path: ${snapshot}\nextracted_characters: 100\n---\n\n# Test video\n\n## Capture\n\n## 音频完整转写\n\n### [00:00–00:05]\n\n${plain}\n\n## Processing Notes\n\n- Status: ${processed ? "processed" : "needs-followup"}\n`);
    return { vaultRelative: source(id), transcriptionIssues: [] };
  }
  const handler = createDashboardApi({ dashboardRoot, port: 0, formulaDependencyRoot: fileURLToPath(new URL("../assets/dashboard", import.meta.url)), publicUrlValidator: async () => {},
    videoIngestor: async input => video(new URL(input.url).pathname.split("/").at(-1)),
    agentRunner: { info: async () => ({ available: true, provider: "qoder", providers: [{ provider: "qoder", available: true, label: "Qoder", models: [{ id: "repair-model", label: "Repair" }] }] }), run } });
  const server = http.createServer(handler);
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const session = await (await fetch(origin + "/api/v1/session")).json();
  async function request(route, body) {
    const response = await fetch(origin + route, { method: body ? "POST" : "GET", headers: { "content-type": "application/json", "x-my-wiki-token": session.token }, body: body ? JSON.stringify(body) : undefined });
    return { status: response.status, data: await response.json() };
  }
  t.after(async () => { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); await fs.rm(root, { recursive: true, force: true }); });
  return { vault, request, video };
}
async function until(work, predicate) {
  const deadline = Date.now() + 10000;
  while (Date.now() < deadline) {
    const result = await work();
    if (predicate(result)) return result;
    await new Promise(resolve => setTimeout(resolve, 15));
  }
  assert.fail("Transcript workflow did not finish");
}
const done = item => ["complete", "failed"].includes(item.data.status);

test("ASR hands formatting to the saved repair Agent, caps it at two and releases extraction slots", async t => {
  let release, calls = 0, active = 0, maximum = 0;
  const gate = new Promise(resolve => { release = resolve; });
  const f = await fixture(t, async options => {
    assert.equal(options.provider, "qoder");
    assert.equal(options.model, "repair-model");
    maximum = Math.max(maximum, ++active); calls++;
    await gate; active--;
    return answer;
  });
  const captures = [];
  try {
    for (let i = 0; i < 3; i++) captures.push((await f.request("/api/v1/inbox/url", { url: `https://xhslink.cn/o/${i}` })).data.id);
    const finished = [];
    for (const id of captures) finished.push(await until(() => f.request(`/api/v1/jobs/${id}`), done));
    assert.ok(finished.every(j => j.data.status === "complete"), JSON.stringify(finished));
    assert.ok(finished.every(j => j.data.result.formatJobId));
    await until(async () => calls, n => n === 2);
    const states = await Promise.all(finished.map(async ({ data }) => (
      await f.request(`/api/v1/jobs/${data.result.formatJobId}`)
    ).data.status));
    assert.deepEqual(states.sort(), ["queued", "running", "running"]);
    release();
    for (const capture of finished) {
      const job = await until(() => f.request(`/api/v1/jobs/${capture.data.result.formatJobId}`), done);
      assert.equal(job.data.status, "complete", JSON.stringify(job));
    }
    assert.equal(calls, 3);
    assert.equal(maximum, 2);
    const fm = parseFrontmatter(await fs.readFile(path.join(f.vault, source(0)), "utf8"));
    assert.equal(fm.transcription_format_status, "complete");
    assert.equal(fm.workflow_status, "inbox");
    assert.equal((await fs.readdir(path.join(f.vault, "concepts"))).length, 0, "No automatic distillation");
  } finally { release(); }
});

test("format receipts resume after restart and processed backfills remain processed", async t => {
  let calls = 0;
  const f = await fixture(t, async () => { calls++; return answer; });
  await f.video("legacy", true);
  const id = randomUUID(), receipt = path.join(f.vault, ".my-wiki/transcript-format-jobs", `${id}.json`);
  await fs.mkdir(path.dirname(receipt), { recursive: true });
  await fs.writeFile(receipt, JSON.stringify({ id, createdAt: new Date().toISOString(), path: source("legacy"), provider: "qoder", model: "repair-model" }));
  await f.request("/api/v1/capture-jobs");
  const job = await until(() => f.request(`/api/v1/jobs/${id}`), done);
  assert.equal(job.data.status, "complete", JSON.stringify(job));
  assert.equal(calls, 1);
  assert.equal(parseFrontmatter(await fs.readFile(path.join(f.vault, source("legacy")), "utf8")).workflow_status, "processed");
  await assert.rejects(fs.stat(receipt), /ENOENT/);
});

test("failed formatting remains visible and is retried explicitly without another ASR", async t => {
  let broken = true;
  const f = await fixture(t, async () => { if (broken) throw new Error("Repair Agent unavailable"); return answer; });
  await f.video("retry");
  const queued = await f.request("/api/v1/agent/repair", { path: source("retry"), provider: "qoder", model: "repair-model" });
  assert.equal(queued.status, 202, JSON.stringify(queued));
  const failed = await until(() => f.request(`/api/v1/jobs/${queued.data.id}`), done);
  assert.equal(failed.data.status, "failed");
  const fm = parseFrontmatter(await fs.readFile(path.join(f.vault, source("retry")), "utf8"));
  assert.equal(fm.transcription_format_status, "failed");
  assert.ok(fm.transcription_raw);
  broken = false;
  const retry = await f.request("/api/v1/agent/repair", { path: source("retry"), provider: "qoder", model: "repair-model" });
  const result = await until(() => f.request(`/api/v1/jobs/${retry.data.id}`), done);
  assert.equal(result.data.status, "complete", JSON.stringify(result));
});
