import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { formatVideoReference, preserveTranscriptEvidence, transcriptCharacters, transcriptChunksFromReference, transcriptParagraphTimes, validateTranscriptFormatting } from "../scripts/core/transcript-format.mjs";
import { parseFrontmatter, upsertFrontmatterValues } from "../scripts/core/wiki-lib.mjs";

const sourcePath = "references/sources/video.md";
const original = "references/originals/video.mp4";
const plain = "每家公司都想要自己的AI所以先连接模型再添加系统提示词最后每次改动之前必须跑测评";
const punctuated = "每家公司都想要自己的 AI，所以先连接模型，再添加系统提示词。最后，每次改动之前，必须跑测评。";
async function fixture(t, chunks = [{ id: "audio-1", start: 0, end: 120, text: plain }]) {
  const vault = await fs.mkdtemp(path.join(os.tmpdir(), "my-wiki-transcript-test-"));
  t.after(() => fs.rm(vault, { recursive: true, force: true }));
  for (const dir of ["references/sources", "references/originals", "concepts"]) await fs.mkdir(path.join(vault, dir), { recursive: true });
  await fs.writeFile(path.join(vault, original), "Original video bytes");
  const time = n => `${String(Math.floor(n / 60)).padStart(2, "0")}:${String(Math.floor(n % 60)).padStart(2, "0")}`;
  const content = `---\ntype: Reference\ntitle: Video\nstatus: stable\nworkflow_status: inbox\nsource_type: video\nextraction_status: complete\nextraction_method: xiaohongshu-audio-test\nextraction_engine: test\nextracted_characters: 100\nvideo_duration_seconds: ${chunks.at(-1).end}\nsnapshot_path: ${original}\n---\n\n# Video\n\n## Capture\n\n## 视频简介（不是音频转写）\n\nKeep the author's description untouched.\n\n## 音频完整转写\n\n${chunks.map(c => `### [${time(c.start)}–${time(c.end)}]\n\n${c.text}`).join("\n\n")}\n\n## Images\n\nNo image.\n\n## Extracted Claims\n\nKeep distilled claims untouched.\n`;
  await fs.writeFile(path.join(vault, sourcePath), content);
  return { vault, sourcePath, content, chunks };
}
const response = (text = punctuated, issues = []) => ({ title: "Video", paragraphs: [{ text }], joinPrevious: false, remainingIssues: issues });

test("formatting accepts only punctuation and whitespace, not numbers, negations, words or identifiers", () => {
  const chunks = [{ text: plain }];
  assert.deepEqual(validateTranscriptFormatting(chunks, [{ text: punctuated }]), []);
  for (const [before, after] of [["不是", "是"], ["C++", "C"], ["3.14", "314"], ["0.2%", "02%"], ["openai.com", "openaicom"], ["一号位", "1号位"], ["反复反复", "反复"]]) assert.ok(validateTranscriptFormatting([{ text: before }], [{ text: after }]).length, `${before} → ${after}`);
  assert.equal(transcriptCharacters("Hello, world!"), "Helloworld");
  assert.ok(validateTranscriptFormatting([{ text: "正确内容" }], [{ text: "# 正确内容" }]).length);
});

test("paragraph ranges come only from actual ASR segments or coarse original chunks", () => {
  const chunks = [{ id: "audio-1", start: 0, end: 120, text: "第一句第二句", segments: [{ start: 2, end: 10, text: "第一句" }, { start: 11, end: 20, text: "第二句" }] }, { id: "audio-2", start: 120, end: 130, text: "第三句" }];
  const paragraphs = transcriptParagraphTimes(chunks, [{ text: "第一句。" }, { text: "第二句，第三句。" }]);
  assert.deepEqual([paragraphs[0].start, paragraphs[0].end, paragraphs[0].precision], [2, 10, "asr-segment"]);
  assert.deepEqual([paragraphs[1].start, paragraphs[1].end, paragraphs[1].precision], [11, 130, "asr-chunk"]);
  assert.deepEqual(paragraphs[1].sourceIds, ["audio-1", "audio-2"]);
});

test("Agent formatting retains original ASR, metadata boundaries and durable unreviewed provenance", async t => {
  const f = await fixture(t);
  const agentRunner = { run: async options => { assert.equal(options.provider, "opencode"); assert.equal(options.model, "test-model"); assert.notEqual(options.vault, f.vault); return response(); } };
  const result = await formatVideoReference({ ...f, agentRunner, provider: "opencode", model: "test-model" });
  assert.equal(result.formatted, true);
  const content = await fs.readFile(path.join(f.vault, sourcePath), "utf8"), fm = parseFrontmatter(content);
  assert.ok(content.includes(punctuated));
  assert.doesNotMatch(content, /### \[00:00/);
  assert.match(content, /音频范围：00:00–02:00/);
  assert.match(content, /Keep the author's description untouched/);
  assert.match(content, /Keep distilled claims untouched/);
  assert.equal(fm.workflow_status, "inbox");
  assert.equal(fm.transcription_review, "automatic-unreviewed");
  assert.equal(fm.transcription_format_status, "complete");
  const raw = JSON.parse(await fs.readFile(path.join(f.vault, fm.transcription_raw), "utf8"));
  assert.equal(raw.chunks[0].text, plain);
  assert.equal(raw.origin, "preserved-reference");
  const report = JSON.parse(await fs.readFile(path.join(f.vault, fm.transcription_format_report), "utf8"));
  assert.equal(report.lexical_identity, true);
  assert.equal(report.semantic_verification, false);
  assert.equal(await fs.readFile(path.join(f.vault, original), "utf8"), "Original video bytes");
});

test("word-changing or unavailable Agents leave the old spoken text intact and repairable", async t => {
  for (const mode of ["changed", "failed"]) {
    const f = await fixture(t);
    const agentRunner = { run: async () => { if (mode === "failed") throw new Error("Agent unavailable"); return response("模型生成的新摘要"); } };
    await assert.rejects(formatVideoReference({ ...f, agentRunner, provider: "codex", model: "test-model" }), /word-sequence-changed|Agent unavailable/);
    const content = await fs.readFile(path.join(f.vault, sourcePath), "utf8"), fm = parseFrontmatter(content);
    assert.ok(content.includes(plain));
    assert.equal(fm.transcription_format_status, "failed");
    assert.equal(fm.workflow_status, "needs-followup");
    assert.ok(fm.transcription_raw);
    assert.equal(await fs.readFile(path.join(f.vault, original), "utf8"), "Original video bytes");
  }
});

test("uncertain punctuation is displayed but remains follow-up, never human-verified", async t => {
  const f = await fixture(t);
  await formatVideoReference({ ...f, agentRunner: { run: async () => response(punctuated, ["audio-1: sentence boundary is ambiguous"]) }, provider: "codex" });
  const fm = parseFrontmatter(await fs.readFile(path.join(f.vault, sourcePath), "utf8"));
  assert.equal(fm.workflow_status, "needs-followup");
  assert.ok(fm.followup_reasons[0].includes("audio-1"));
  assert.deepEqual(fm.verified, []);
});

test("stale Agent output never overwrites a concurrent Reference edit", async t => {
  const f = await fixture(t);
  await assert.rejects(formatVideoReference({ ...f, provider: "codex", agentRunner: { run: async () => { await fs.appendFile(path.join(f.vault, sourcePath), "\nConcurrent user edit.\n"); return response(); } } }), /Reference changed/);
  const content = await fs.readFile(path.join(f.vault, sourcePath), "utf8");
  assert.match(content, /Concurrent user edit/);
  assert.ok(content.includes(plain));
});

test("legacy subsecond final chunks use known original duration, not fabricated sentence timing", async t => {
  const f = await fixture(t, [{ start: 0, end: 120, text: "第一段" }, { start: 120, end: 120.85, text: "结束" }]);
  const chunks = transcriptChunksFromReference(f.content);
  assert.equal(chunks[1].start, 120);
  assert.equal(chunks[1].end, 120.85);
});

test("previously distilled References stay processed when formatting passes without word changes", async t => {
  const f = await fixture(t);
  await fs.writeFile(path.join(f.vault, sourcePath), upsertFrontmatterValues(f.content, { workflow_status: "processed" }));
  await formatVideoReference({ ...f, provider: "codex", agentRunner: { run: async () => response() } });
  assert.equal(parseFrontmatter(await fs.readFile(path.join(f.vault, sourcePath), "utf8")).workflow_status, "processed");
});

test("invalid word changes have only one corrective retry, not relaxed acceptance", async t => {
  const f = await fixture(t);
  let calls = 0;
  await formatVideoReference({ ...f, provider: "codex", agentRunner: { run: async options => {
    if (++calls === 1) return response("原文已经被总结");
    assert.match(options.prompt, /previous attempt failed deterministic validation/);
    return response();
  } } });
  assert.equal(calls, 2);
});

test("missing-title inference shares formatting's Agent call and synchronizes placeholder filenames", async t => {
  const f = await fixture(t);
  const old = "references/sources/小红书视频.md", originalPath = "references/originals/小红书视频.mp4";
  await fs.rename(path.join(f.vault, sourcePath), path.join(f.vault, old));
  await fs.rename(path.join(f.vault, original), path.join(f.vault, originalPath));
  await fs.writeFile(path.join(f.vault, old), upsertFrontmatterValues(f.content.replaceAll("# Video", "# 小红书视频"), { title: "小红书视频", title_origin: "pending", snapshot_path: originalPath, followup_reasons: ["metadata:title-unresolved", "transcription-format:pending"] }));
  let calls = 0;
  const result = await formatVideoReference({ ...f, sourcePath: old, provider: "codex", agentRunner: { run: async options => {
    calls++;
    assert.match(options.prompt, /"preserveTitle":false/);
    return { ...response(), title: "企业 AI 工程评测" };
  } } });
  assert.equal(calls, 1);
  assert.equal(result.sourcePath, "references/sources/企业 AI 工程评测.md");
  const fm = parseFrontmatter(await fs.readFile(path.join(f.vault, result.sourcePath), "utf8"));
  assert.equal(fm.snapshot_path, "references/originals/企业 AI 工程评测.mp4");
  assert.deepEqual(fm.followup_reasons, []);
  assert.equal(fm.title_origin, "agent");
});

test("batch checkpoints survive interruption and semantic paragraphs can cross ASR boundaries", async t => {
  const text = "第一句".repeat(700);
  const chunks = [0, 1, 2].map(i => ({ start: i * 120, end: (i + 1) * 120, text, originalJson: "large recognizer diagnostics" }));
  const f = await fixture(t, chunks);
  await preserveTranscriptEvidence({ ...f, engine: "test", duration: 360 });
  let calls = 0;
  const paragraphs = () => Array.from({ length: 7 }, () => ({ text: "第一句。".repeat(100) }));
  await assert.rejects(formatVideoReference({ ...f, provider: "codex", agentRunner: { run: async options => {
    assert.doesNotMatch(options.prompt, /large recognizer diagnostics/);
    if (++calls === 2) throw new Error("Interrupted");
    return { ...response(), paragraphs: paragraphs() };
  } } }), /Interrupted/);
  calls = 0;
  const result = await formatVideoReference({ ...f, provider: "codex", agentRunner: { run: async () => {
    calls++;
    return { ...response(), paragraphs: paragraphs(), joinPrevious: true };
  } } });
  assert.equal(calls, 2, "The first completed batch must not call the Agent again");
  assert.equal(result.paragraphs, 19);
  const fm = parseFrontmatter(await fs.readFile(path.join(f.vault, sourcePath), "utf8"));
  const report = JSON.parse(await fs.readFile(path.join(f.vault, fm.transcription_format_report), "utf8"));
  assert.deepEqual(report.paragraphs[6].sourceIds, ["audio-1", "audio-2"]);
});

test("tampered raw evidence or changed original version is rejected before invoking the Agent", async t => {
  for (const changeOriginal of [false, true]) {
    const f = await fixture(t);
    await formatVideoReference({ ...f, provider: "codex", agentRunner: { run: async () => response() } });
    const file = path.join(f.vault, sourcePath), fm = parseFrontmatter(await fs.readFile(file, "utf8"));
    await fs.appendFile(path.join(f.vault, changeOriginal ? original : fm.transcription_raw), "tampered");
    await assert.rejects(formatVideoReference({ ...f, provider: "codex", agentRunner: { run: async () => assert.fail("Must not read tampered evidence") } }), /checksum mismatch|video version/);
  }
});
