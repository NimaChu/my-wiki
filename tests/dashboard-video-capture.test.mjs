import assert from "node:assert/strict";
import http from "node:http";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createDashboardApi } from "../scripts/core/dashboard-api.mjs";

async function request(port, method, route, token = "", body) {
  const response = await fetch(`http://127.0.0.1:${port}${route}`, { method, headers: { "x-my-wiki-token": token, "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
  return { status: response.status, body: await response.json() };
}
async function fixture(t, videoIngestor, publicUrlValidator = async () => {}) {
  const root = await mkdtemp(path.join(os.tmpdir(), "my-wiki-video-api-"));
  const vault = path.join(root, "vault"), dashboardRoot = path.join(root, "dashboard");
  await mkdir(dashboardRoot, { recursive: true });
  await mkdir(path.join(vault, "references", "sources"), { recursive: true });
  await mkdir(path.join(vault, "concepts"), { recursive: true });
  await writeFile(path.join(dashboardRoot, ".my-wiki-runtime.json"), JSON.stringify({ vault }));
  const server = http.createServer(createDashboardApi({ dashboardRoot, port: 0, videoIngestor, publicUrlValidator, agentRunner: { info: async () => ({}) } }));
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port;
  t.after(async () => { await new Promise((resolve) => server.close(resolve)); await rm(root, { recursive: true, force: true }); });
  const session = await request(port, "GET", "/api/v1/session");
  assert.equal(session.status, 200, JSON.stringify(session.body));
  return { vault, port, token: session.body.token };
}
async function waitJob(context, id) {
  for (let attempt = 0; attempt < 100; attempt++) {
    const { body } = await request(context.port, "GET", `/api/v1/jobs/${id}`, context.token);
    if (!["queued", "running"].includes(body.status)) return body;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error("Video capture test did not finish");
}

test("URL API extracts XHS share text before validation, routing and duplicate detection", async (t) => {
  let finish, seen;
  const validated = [];
  const gate = new Promise((resolve) => { finish = resolve; });
  const context = await fixture(t, async (input) => { seen = input; await gate; return { status: "inbox" }; }, async (url) => { validated.push(url); });
  const url = "https://xhslink.cn/o/AVkLbta5qHt";
  const first = await request(context.port, "POST", "/api/v1/inbox/url", context.token, { url: `AI根本无记忆 一条视频搞懂上下文窗口 ${url} 戳【小红书】围观这篇内容！`, title: "手动标题", suggestedUniverse: "AI" });
  try {
    assert.equal(first.status, 202, JSON.stringify(first.body));
    assert.equal(first.body.type, "capture-video");
    const duplicate = await request(context.port, "POST", "/api/v1/inbox/url", context.token, { url });
    assert.equal(duplicate.body.id, first.body.id);
    assert.deepEqual(validated, [url, url]);
  } finally { finish(); }
  assert.equal((await waitJob(context, first.body.id)).status, "complete");
  assert.equal(seen.url, url);
  assert.equal(seen.title, "手动标题");
  assert.equal(seen.suggestedUniverse, "AI");
});

test("ambiguous share text is rejected before validation and parsed URLs still pass the safety gate", async (t) => {
  let attempts = 0;
  const validated = [];
  const context = await fixture(t, async () => { attempts++; return {}; }, async (value) => {
    validated.push(value);
    throw Object.assign(new Error("Private or local network URLs are not allowed"), { statusCode: 400 });
  });
  for (const url of ["没有链接", "网址 https://", "https://xhslink.cn/o/one 另一个 https://example.com/two"]) {
    const result = await request(context.port, "POST", "/api/v1/inbox/url", context.token, { url });
    assert.equal(result.status, 400, JSON.stringify(result.body));
  }
  assert.deepEqual(validated, []);
  const blocked = await request(context.port, "POST", "/api/v1/inbox/url", context.token, { url: "分享 http://127.0.0.1/private" });
  assert.equal(blocked.status, 400);
  assert.deepEqual(validated, ["http://127.0.0.1/private"]);
  assert.equal(attempts, 0);
});

test("URL entry queues XHS transcription immediately, exposes progress and deduplicates active requests", async (t) => {
  let finish;
  const gate = new Promise((resolve) => { finish = resolve; });
  const context = await fixture(t, async (input) => {
    input.onProgress({ phase: "transcribing", current: 1, total: 3, percent: 60 });
    await gate;
    await input.onSnapshot({ relative: "references/originals/video.mp4" });
    return { title: input.title, status: "inbox" };
  });
  const body = { url: "https://xhslink.cn/o/test", title: "可选标题", suggestedUniverse: "AI" };
  const queued = await request(context.port, "POST", "/api/v1/inbox/url", context.token, body);
  try {
    assert.equal(queued.status, 202);
    assert.equal(queued.body.type, "capture-video");
    const duplicate = await request(context.port, "POST", "/api/v1/inbox/url", context.token, body);
    assert.equal(duplicate.body.id, queued.body.id);
    const queue = await request(context.port, "GET", "/api/v1/capture-jobs", context.token);
    const item = queue.body.items.find((item) => item.jobId === queued.body.id);
    assert.equal(item.title, "可选标题");
    assert.equal(item.sourceType, "video");
    assert.equal(item.sourceUrl, body.url);
    assert.equal(item.progress.phase, "transcribing");
    const receipt = JSON.parse(await readFile(path.join(context.vault, ".my-wiki", "capture-jobs", `${queued.body.id}.json`)));
    assert.equal(receipt.type, "capture-video");
    assert.equal(receipt.sourceUrl, body.url);
  } finally { finish(); }
  assert.equal((await waitJob(context, queued.body.id)).status, "complete");
  await assert.rejects(readFile(path.join(context.vault, ".my-wiki", "capture-jobs", `${queued.body.id}.json`)), /ENOENT/);
});

test("XHS access failures remain visible in the maintenance queue without fake Reference content", async (t) => {
  const context = await fixture(t, async () => { throw new Error("小红书需要登录或验证"); });
  const queued = await request(context.port, "POST", "/api/v1/inbox/url", context.token, { url: "https://xhslink.cn/o/fail" });
  const failed = await waitJob(context, queued.body.id);
  assert.equal(failed.status, "failed");
  const queue = await request(context.port, "GET", "/api/v1/capture-jobs", context.token);
  const item = queue.body.items.find((item) => item.jobId === queued.body.id);
  assert.equal(item.jobStatus, "failed");
  assert.match(item.preview, /登录或验证/);
  const receipt = JSON.parse(await readFile(path.join(context.vault, ".my-wiki", "capture-jobs", `${queued.body.id}.json`), "utf8"));
  assert.equal(receipt.status, "failed");
  assert.match(receipt.error, /登录或验证/);
});

test("resubmitting a failed video reuses the same job, snapshot and checkpoints", async (t) => {
  let attempts = 0, resumed;
  const context = await fixture(t, async (input) => {
    if (++attempts === 1) {
      await writeFile(path.join(input.workDir, "checkpoint.json"), "kept");
      await input.onSnapshot({ relative: "references/originals/video.mp4" });
      throw new Error("Recognizer startup failed");
    }
    resumed = input;
    assert.equal(await readFile(path.join(input.workDir, "checkpoint.json"), "utf8"), "kept");
    return { status: "inbox" };
  });
  const body = { url: "https://xhslink.cn/o/retry", suggestedUniverse: "AI" };
  const first = await request(context.port, "POST", "/api/v1/inbox/url", context.token, body);
  assert.equal((await waitJob(context, first.body.id)).status, "failed");
  const retry = await request(context.port, "POST", "/api/v1/inbox/url", context.token, { url: body.url });
  assert.equal(retry.body.id, first.body.id);
  assert.equal((await waitJob(context, retry.body.id)).status, "complete");
  assert.equal(resumed.snapshotReference, "references/originals/video.mp4");
  assert.equal(resumed.suggestedUniverse, "AI");
});

test("failed video receipts stay failed after restart until the user resubmits", async (t) => {
  let attempts = 0;
  const context = await fixture(t, async () => { attempts++; return { status: "inbox" }; });
  const id = "73a58b70-cde3-48df-aee6-0f07ab27f523";
  const temporary = `.my-wiki/uploads/video-${id}`;
  await mkdir(path.join(context.vault, temporary), { recursive: true });
  await mkdir(path.join(context.vault, ".my-wiki", "capture-jobs"), { recursive: true });
  await writeFile(path.join(context.vault, ".my-wiki", "capture-jobs", `${id}.json`), JSON.stringify({ version: 1, type: "capture-video", id, sourceUrl: "https://xhslink.cn/o/failed", title: "Preserved video", temporary, status: "failed", error: "ASR failed", progress: { phase: "asr-startup", percent: 36 }, snapshotReference: "references/originals/video.mp4" }));
  const queue = await request(context.port, "GET", "/api/v1/capture-jobs", context.token);
  assert.equal(queue.body.items.find((item) => item.jobId === id).jobStatus, "failed");
  assert.equal(attempts, 0);
  await request(context.port, "POST", "/api/v1/inbox/url", context.token, { url: "https://xhslink.cn/o/failed" });
  assert.equal((await waitJob(context, id)).status, "complete");
  assert.equal(attempts, 1);
});

test("persisted XHS jobs resume on restart with their preserved snapshot and operation identity", async (t) => {
  let seen;
  const context = await fixture(t, async (input) => { seen = input; return { status: "inbox" }; });
  const id = "b603a7cb-3053-42a0-a54f-969644e99801";
  const temporary = `.my-wiki/uploads/video-${id}`;
  await mkdir(path.join(context.vault, temporary), { recursive: true });
  await mkdir(path.join(context.vault, ".my-wiki", "capture-jobs"), { recursive: true });
  await writeFile(path.join(context.vault, ".my-wiki", "capture-jobs", `${id}.json`), JSON.stringify({ version: 1, type: "capture-video", id, sourceUrl: "https://xhslink.cn/o/recovered", title: "", temporary, snapshotReference: "references/originals/video.mp4", createdAt: new Date().toISOString() }));
  await request(context.port, "GET", "/api/v1/capture-jobs", context.token);
  assert.equal((await waitJob(context, id)).status, "complete");
  assert.equal(seen.jobId, id);
  assert.equal(seen.snapshotReference, "references/originals/video.mp4");
  assert.equal(seen.url, "https://xhslink.cn/o/recovered");
  assert.equal(seen.title, "");
});
