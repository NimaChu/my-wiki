import assert from "node:assert/strict";
import http from "node:http";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { createDashboardApi } from "../scripts/core/dashboard-api.mjs";

test("Dashboard quick-note sorting persists per vault and rejects stale manual orders", async (context) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "my-wiki-note-api-"));
  const vault = path.join(root, "vault");
  const dashboard = path.join(root, "dashboard");
  await fs.mkdir(dashboard, { recursive: true });
  await fs.mkdir(path.join(vault, "references", "sources"), { recursive: true });
  await fs.mkdir(path.join(vault, "concepts"), { recursive: true });
  await fs.writeFile(path.join(dashboard, ".my-wiki-runtime.json"), `${JSON.stringify({ vault })}\n`);
  const paths = ["first", "second"].map((name) => `notes/${name}/note.md`);
  for (const [index, note] of paths.entries()) {
    const file = path.join(vault, note);
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, `# ${index === 0 ? "First" : "Second"}\n`);
    const time = new Date(`2026-01-0${index + 1}T12:00:00.000Z`);
    await fs.utimes(file, time, time);
  }
  const server = http.createServer(createDashboardApi({ dashboardRoot: dashboard, port: 0, agentRunner: { info: async () => ({}) } }));
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  context.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    await fs.rm(root, { recursive: true, force: true });
  });
  const address = server.address();
  const base = `http://127.0.0.1:${address.port}`;
  const session = await (await fetch(`${base}/api/v1/session`)).json();
  const headers = { "x-my-wiki-token": session.token, "content-type": "application/json" };

  const recent = await (await fetch(`${base}/api/v1/notes`, { headers })).json();
  assert.equal(recent.mode, undefined);
  assert.deepEqual(recent.notes.map(({ path }) => path), [paths[1], paths[0]]);

  const savedResponse = await fetch(`${base}/api/v1/notes/order`, {
    method: "PUT", headers, body: JSON.stringify({ paths })
  });
  assert.equal(savedResponse.status, 200);
  assert.deepEqual((await savedResponse.json()).notes.map(({ path }) => path), paths);
  assert.deepEqual((await (await fetch(`${base}/api/v1/notes`, { headers })).json()).notes.map(({ path }) => path), paths);

  const stale = await fetch(`${base}/api/v1/notes/order`, {
    method: "PUT", headers, body: JSON.stringify({ paths: [paths[0], paths[0]] })
  });
  assert.equal(stale.status, 409);
  assert.deepEqual((await (await fetch(`${base}/api/v1/notes`, { headers })).json()).notes.map(({ path }) => path), paths);
});
