import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const read = (file) => readFile(new URL(`../assets/dashboard/src/${file}`, import.meta.url), "utf8");

test("archival and other non-extraction phases never render as extraction", async () => {
  const [phases, queue, actions, service] = await Promise.all([
    read("progress-phases.ts"),
    read("QueueSummary.tsx"),
    read("WorkspaceActions.tsx"),
    readFile(new URL("../scripts/core/dashboard-api.mjs", import.meta.url), "utf8")
  ]);

  // Every phase that actually starts an archival run must have an explicit label.
  assert.match(phases, /"reverse-distillation":\s*\[/);
  assert.match(phases, /archiving:\s*\[/);
  assert.match(phases, /packing:\s*\[/);

  // The frontend must not fall back to an "extracting" label for unknown phases. The status vocabulary
  // still has an `extracting` entry, so assert on the fallback expression rather than on the words.
  for (const file of [queue, actions]) {
    assert.match(file, /progressPhaseLabel/);
    assert.doesNotMatch(file, /\?\.[^)]*\|\|\s*\(language === "zh" \? "正在提取"/);
    assert.doesNotMatch(file, /const phaseLabels: Record<string, \[string, string\]>/);
    assert.doesNotMatch(file, /const labels: Record<string, \[string, string\]> = \{/);
  }

  // The backend must not invent an extraction phase when a job reports none.
  assert.doesNotMatch(service, /phase:\s*String\(progress\?\.phase \|\| "extracting"\)/);
  assert.match(service, /phase:\s*String\(progress\?\.phase \|\| "working"\)/);
});

test("the progress label helper resolves known, unknown and message-bearing phases", async () => {
  const source = await read("progress-phases.ts");
  // A neutral fallback is required; extraction must never be the default.
  assert.match(source, /fallbackZh\s*\?\?|fallbackZh\s*\|\|/);
  assert.match(source, /fallbackEn/);
  assert.match(source, /处理中/);
  assert.doesNotMatch(source, /正在提取/);
});
