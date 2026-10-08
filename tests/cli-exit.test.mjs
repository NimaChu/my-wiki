import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";

const repository = fileURLToPath(new URL("../", import.meta.url));
const entries = ["my-wiki-skill/scripts/my-wiki.mjs", "scripts/my-wiki.mjs"];

async function runCli(t, entry, args, failure = false) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "my-wiki-cli-exit-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  await fs.mkdir(path.join(root, "my-wiki-skill", "scripts"), { recursive: true });
  await fs.mkdir(path.join(root, "scripts", "core"), { recursive: true });
  for (const file of [...entries, "my-wiki-skill/scripts/remote.mjs"]) {
    await fs.copyFile(path.join(repository, file), path.join(root, file));
  }
  await fs.writeFile(path.join(root, ".my-wiki-project.json"), JSON.stringify({ name: "my-wiki", kind: "agent-project" }));
  await fs.writeFile(path.join(root, "scripts", "core", "karpathy-wiki.mjs"),
    'console.log(JSON.stringify({ args: process.argv.slice(2) })); process.exitCode = 7;');
  const config = path.join(root, "remote.json");
  await fs.writeFile(config, JSON.stringify({ enabled: true, origin: "https://example.invalid", token: "synthetic-test-token" }));
  const cleanup = path.join(root, "cleanup-completed");
  const preload = path.join(root, "mock-fetch.mjs");
  await fs.writeFile(preload, `import { writeFileSync } from "node:fs";
    globalThis.fetch = async (url) => {
      if (!String(url).startsWith("https://example.invalid/api/remote/v1/")) throw new Error("Unexpected network target");
      // Pending work must finish even after the response body has been consumed.
      setTimeout(() => writeFileSync(${JSON.stringify(cleanup)}, "completed"), 50);
      return Response.json(${failure ? '{ error: "Test authorization denied" }' : '{ vault: "Test vault", body: "x".repeat(131072) }'}, { status: ${failure ? 401 : 200} });
    };`);
  const options = {
    cwd: root, encoding: "utf8", timeout: 10000, maxBuffer: 1024 * 1024,
    env: { ...process.env, MY_WIKI_REMOTE_CONFIG_PATH: config, MY_WIKI_HOME: root,
      MY_WIKI_PROJECT_CONFIG_PATH: path.join(root, "unused-project.json") }
  };
  let result;
  try {
    result = { code: 0, ...await promisify(execFile)(process.execPath,
      ["--import", pathToFileURL(preload).href, path.join(root, entry), ...args], options) };
  } catch (error) {
    if (typeof error.code !== "number" || error.killed) throw error;
    result = error;
  }
  result.cleanup = await fs.stat(cleanup).then(() => true, error => {
    if (error.code === "ENOENT") return false;
    throw error;
  });
  return result;
}

for (const entry of entries) {
  test(`${entry}: remote success drains cleanup and complete output`, async t => {
    const result = await runCli(t, entry, ["remote", "status"]);
    assert.equal(result.code, 0);
    assert.equal(result.stderr, "");
    assert.equal(JSON.parse(result.stdout).body.length, 131072);
    assert.equal(result.cleanup, true);
  });
  test(`${entry}: saved remote default never falls through to local`, async t => {
    const result = await runCli(t, entry, ["status"]);
    assert.equal(result.code, 0);
    assert.equal(JSON.parse(result.stdout).vault, "Test vault");
    assert.equal(result.cleanup, true);
  });
  test(`${entry}: remote failure preserves error code and drains cleanup`, async t => {
    const result = await runCli(t, entry, ["remote", "status"], true);
    assert.equal(result.code, 1);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, /Test authorization denied/);
    assert.doesNotMatch(result.stderr, /Assertion failed/);
    assert.equal(result.cleanup, true);
  });
  test(`${entry}: --local overrides remote and preserves child exit code`, async t => {
    const result = await runCli(t, entry, ["--local", "where"]);
    assert.equal(result.code, 7);
    assert.deepEqual(JSON.parse(result.stdout).args, ["where"]);
    assert.equal(result.cleanup, false);
  });
  test(`${entry}: --vault preserves local routing and arguments`, async t => {
    const result = await runCli(t, entry, ["--vault", "test-vault", "status"]);
    assert.equal(result.code, 7);
    assert.deepEqual(JSON.parse(result.stdout).args, ["--vault", "test-vault", "status"]);
    assert.equal(result.cleanup, false);
  });
}
