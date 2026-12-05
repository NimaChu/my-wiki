import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile, stat, chmod } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fetchPublicWebResource } from "../scripts/core/public-web.mjs";
import { isXiaohongshuUrl, parseXiaohongshuVideo, discoverXiaohongshuVideo, validateVideoTranscript, transcribeVideoFile, ingestXiaohongshuVideo, selectVideoAsr, parseVideoAsrOutput } from "../scripts/core/xiaohongshu-video.mjs";
import { parseFrontmatter } from "../scripts/core/wiki-lib.mjs";

function note(overrides = {}) {
  return { noteId: "abc123", title: "视频原题", type: "video", desc: "简介不是音频正文", user: { nickName: "作者" }, time: 1791883472000,
    video: { mediaV2: JSON.stringify({ video: { duration: 5 }, stream: { h264: [{ format: "mp4", master_url: "https://sns-video.xhscdn.com/original.mp4?token=secret", duration: 5000, size: 4, video_codec: "h264" }] } }) }, ...overrides };
}
function page(value, desktop = false) {
  const state = desktop ? { note: { noteDetailMap: { abc123: { note: value } } } } : { noteData: { data: { noteData: value } } };
  return `<html><script>window.__INITIAL_STATE__=${JSON.stringify(state).replace(/}$/, ',"unused":undefined}')}</script></html>`;
}
async function fixture(t) {
  const root = await mkdtemp(path.join(os.tmpdir(), "my-wiki-video-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

test("XHS routing uses exact public hosts, never suffix lookalikes or credentials", () => {
  for (const url of ["https://xhslink.cn/o/test", "https://xhslink.com/a/test", "https://www.xiaohongshu.com/explore/abc"]) assert.equal(isXiaohongshuUrl(url), true);
  for (const url of ["https://xhslink.cn.evil.test/", "https://evilxiaohongshu.com/", "file:///abc", "https://user:pass@xhslink.cn/", "https://xhslink.cn:5209/"]) assert.equal(isXiaohongshuUrl(url), false);
});

test("XHS metadata supports mobile and desktop state without executing JavaScript", () => {
  for (const desktop of [true, false]) {
    const result = parseXiaohongshuVideo(page(note({ title: "undefined 是一个单词" }), desktop));
    assert.equal(result.title, "undefined 是一个单词");
    assert.equal(result.author, "作者");
    assert.equal(result.duration, 5);
    assert.equal(result.bytes, 4);
  }
  assert.throws(() => parseXiaohongshuVideo('<script>window.__INITIAL_STATE__=(()=>{throw Error("executed")})()</script>'), /登录或验证/);
  assert.throws(() => parseXiaohongshuVideo("<html>环境异常 去验证</html>"), /登录或验证/);
  assert.throws(() => parseXiaohongshuVideo(page(note({ type: "normal" }))), /不是视频/);
  const malicious = note({ video: { mediaV2: JSON.stringify({ stream: { h264: [{ format: "mp4", master_url: "http://127.0.0.1/private.mp4" }] } }) } });
  assert.throws(() => parseXiaohongshuVideo(page(malicious)), /Local\/private/);
  malicious.video.mediaV2 = malicious.video.mediaV2.replace("http://127.0.0.1/private.mp4", "https://attacker.example/video.mp4");
  assert.throws(() => parseXiaohongshuVideo(page(malicious)), /CDN/);
});

test("XHS discovery keeps page metadata and restricts redirect hosts", async () => {
  const value = await discoverXiaohongshuVideo("https://xhslink.cn/o/test", { fetchResource: async (_url, options) => {
    assert.match(options.userAgent, /iPhone/);
    assert.equal(options.allowedUrl(new URL("http://127.0.0.1/")), false);
    assert.equal(options.allowedUrl(new URL("https://www.xiaohongshu.com/explore/abc")), true);
    assert.ok(options.trustedProxyHosts.includes("xhslink.cn"));
    assert.ok(options.trustedProxyHosts.includes("www.xiaohongshu.com"));
    return { url: "https://www.xiaohongshu.com/explore/abc", buffer: Buffer.from(page(note())) };
  } });
  assert.equal(value.title, "视频原题");
  assert.equal(value.author, "作者");
});

test("media streaming enforces redirect hosts, MIME, byte limits and complete download", async (t) => {
  const root = await fixture(t), file = path.join(root, "media.mp4");
  const options = { maxBytes: 8, outputFile: file, allowedUrl: (url) => url.hostname.endsWith(".xhscdn.com") };
  await fetchPublicWebResource("https://sns-video.xhscdn.com/video", { ...options, fetcher: async () => new Response("abcd", { headers: { "content-type": "video/mp4", "content-length": "4" } }) });
  assert.equal(await readFile(file, "utf8"), "abcd");
  await rm(file);
  await assert.rejects(fetchPublicWebResource("https://sns-video.xhscdn.com/video", { ...options, fetcher: async () => new Response("abcd", { headers: { "content-type": "video/mp4", "content-length": "6" } }) }), /Incomplete/);
  await assert.rejects(stat(file), /ENOENT/);
  await assert.rejects(fetchPublicWebResource("https://sns-video.xhscdn.com/video", { ...options, fetcher: async () => new Response("0123456789", { headers: { "content-type": "video/mp4" } }) }), /size limit/);
  await assert.rejects(stat(file), /ENOENT/);
  await assert.rejects(fetchPublicWebResource("https://sns-video.xhscdn.com/video", { ...options, fetcher: async () => new Response("login", { headers: { "content-type": "text/html" } }) }), /supported/);
  await assert.rejects(fetchPublicWebResource("https://sns-video.xhscdn.com/video", { ...options, fetcher: async () => new Response(null, { status: 302, headers: { location: "https://attacker.example/video" } }) }), /host is not allowed/);
});

test("transcript gate catches absent audio text, gaps, encoding loss and repetition", () => {
  assert.deepEqual(validateVideoTranscript([{ start: 0, end: 5, text: "正常语音正文" }], 5), []);
  assert.ok(validateVideoTranscript([{ start: 1, end: 4, text: "" }], 5).some((r) => r.includes("timeline")));
  assert.ok(validateVideoTranscript([{ start: 0, end: 5, text: "替换\ufffd" }], 5).includes("transcription:encoding-loss"));
  assert.ok(validateVideoTranscript([{ start: 0, end: 5, text: "这是一句没有意义的重复。".repeat(4) }], 5).some((r) => r.includes("repetition")));
  assert.ok(validateVideoTranscript([], 5).includes("transcription:incomplete-coverage"));
});

test("local transcription uses bounded audio chunks and reuses completed chunk results", async (t) => {
  const root = await fixture(t), calls = [];
  const runCommand = async (command, args) => {
    calls.push({ command, args });
    if (command === "funasr") {
      const dir = args[args.indexOf("-o") + 1];
      await writeFile(path.join(dir, `${path.basename(args[0], ".wav")}.json`), JSON.stringify({ text: "音频中真实识别的内容。", sentence_info: [{ text: "音频中真实识别的内容。", start: 100, end: 4000 }] }));
    }
    return { stdout: "" };
  };
  const first = await transcribeVideoFile(path.join(root, "video with spaces.mp4"), root, { duration: 245, runCommand, environment: { MY_WIKI_VIDEO_ASR: "funasr" } });
  assert.deepEqual(first.chunks.map((c) => [c.start, c.end]), [[0, 120], [120, 240], [240, 245]]);
  assert.equal(calls.filter((c) => c.command === "funasr").length, 3);
  assert.equal(JSON.parse(first.chunks[1].originalJson).sentence_info[0].start, 100);
  assert.deepEqual(first.chunks[1].segments.map(s => [s.start, s.end]), [[120.1, 124]]);
  assert.ok(calls.filter((c) => c.command === "ffmpeg").every((c) => c.args.includes("-nostdin") && c.args.includes("16000")));
  await transcribeVideoFile(path.join(root, "video with spaces.mp4"), root, { duration: 245, runCommand, environment: { MY_WIKI_VIDEO_ASR: "funasr" } });
  assert.equal(calls.length, 6);
});

test("ASR output accepts Python non-finite metrics without changing quoted transcript content or executing code", () => {
  const text = 'NaN Infinity -Infinity \\ "avg_logprob": NaN';
  const encoded = JSON.stringify(text);
  const raw = `{"text":${encoded},"segments":[{"avg_logprob":NaN,"compression_ratio":Infinity,"no_speech_prob":-Infinity}]}`;
  assert.deepEqual(parseVideoAsrOutput(raw), { text, nonFiniteMetrics: 3 });
  assert.deepEqual(parseVideoAsrOutput(JSON.stringify({ text })), { text, nonFiniteMetrics: 0 });
  for (const invalid of ['{"text":"words","avg_logprob":NaN,}', '{"text":"words","avg_logprob":NaNInfinity}', '{"text":NaN}', '{"text":{}}', 'null', '[]', '{"text":"words","avg_logprob":globalThis.process.exit()}']) {
    assert.throws(() => parseVideoAsrOutput(invalid));
  }
});

test("MLX non-finite metrics do not discard recognized text and the checkpoint remains strict JSON", async (t) => {
  const root = await fixture(t);
  let recognitions = 0;
  const environment = { MY_WIKI_VIDEO_ASR: "mlx-whisper" };
  const runCommand = async (command, args) => {
    if (command === "mlx_whisper") {
      recognitions++;
      await writeFile(path.join(args[args.indexOf("--output-dir") + 1], "chunk-0000.json"), '{"text":"NaN 是视频中提到的词，正文应保持原样。","segments":[{"avg_logprob":NaN}]}');
    }
    return { stdout: "" };
  };
  const result = await transcribeVideoFile(path.join(root, "video.mp4"), root, { duration: 5, environment, runCommand });
  assert.equal(result.chunks[0].text, "NaN 是视频中提到的词，正文应保持原样。");
  assert.equal(result.chunks[0].nonFiniteMetrics, 1);
  assert.deepEqual(validateVideoTranscript(result.chunks, 5), []);
  assert.deepEqual(JSON.parse(await readFile(path.join(root, "chunk-0000.json"), "utf8")), result.chunks[0]);
  await transcribeVideoFile(path.join(root, "video.mp4"), root, { duration: 5, environment, runCommand });
  assert.equal(recognitions, 1);
});

test("automatic recognizer selection checks the executable without starting Python or MLX", async (t) => {
  const root = await fixture(t), command = path.join(root, "recognizer with spaces");
  await writeFile(command, "This is deliberately not runnable code.\n");
  await chmod(command, 0o755);
  const environment = { MY_WIKI_MLX_WHISPER_COMMAND: command };
  assert.equal(await selectVideoAsr({ environment, platform: "darwin", arch: "arm64" }), "mlx-whisper");
  assert.equal(await selectVideoAsr({ environment, platform: "win32", arch: "x64" }), "funasr");
  assert.equal(await selectVideoAsr({ environment: { MY_WIKI_VIDEO_ASR: "funasr" }, platform: "darwin", arch: "arm64" }), "funasr");
  assert.equal(await selectVideoAsr({ environment: { MY_WIKI_MLX_WHISPER_COMMAND: path.join(root, "missing") }, platform: "darwin", arch: "arm64" }), "funasr");
});

test("an older failed video can reuse its original even when temporary metadata was cleaned up", async (t) => {
  const root = await fixture(t), vault = path.join(root, "vault"), workDir = path.join(root, "work");
  const snapshotReference = "references/originals/original.mp4";
  await mkdir(path.join(vault, "references", "originals"), { recursive: true });
  await writeFile(path.join(vault, snapshotReference), "abcd");
  const result = await ingestXiaohongshuVideo({ vault, workDir, url: "https://xhslink.cn/o/test", snapshotReference,
    discover: async () => parseXiaohongshuVideo(page(note())),
    fetchResource: async () => { throw new Error("Must not download the original again"); },
    runCommand: async () => ({ stdout: JSON.stringify({ streams: [{ codec_type: "audio" }], format: { duration: 5 } }) }),
    transcriber: async () => ({ chunks: [{ start: 0, end: 5, text: "恢复后继续转写的内容。" }], engine: "funasr" }) });
  assert.equal(result.snapshot, snapshotReference);
  assert.equal((await readdir(path.join(vault, "references", "originals"))).length, 1);
  assert.equal(JSON.parse(await readFile(path.join(workDir, "metadata.json"), "utf8")).sourceUrl, "https://xhslink.cn/o/test");
});

test("video ingestion preserves MP4, writes standard evidence and never distills", async (t) => {
  const root = await fixture(t), vault = path.join(root, "vault"), workDir = path.join(root, "work");
  let snapshots = 0;
  const dependencies = { vault, workDir, url: "https://xhslink.cn/o/test", jobId: "unique-job", suggestedUniverse: "AI", title: "用户自定标题",
    discover: async () => ({ ...parseXiaohongshuVideo(page(note())), sourceUrl: "https://xhslink.cn/o/test" }),
    fetchResource: async (_url, options) => { assert.equal(options.allowedUrl(new URL("https://other.example/")), false); await writeFile(options.outputFile, "abcd"); },
    runCommand: async () => ({ stdout: JSON.stringify({ streams: [{ codec_type: "audio" }], format: { duration: 5 } }) }),
    transcriber: async () => ({ chunks: [{ start: 0, end: 5, text: "这是从音轨中识别出的正文，不是页面简介。", nonFiniteMetrics: 1 }], engine: "funasr" }),
    onSnapshot: async () => { snapshots++; } };
  const result = await ingestXiaohongshuVideo(dependencies);
  const body = await readFile(result.path, "utf8"), fm = parseFrontmatter(body);
  assert.equal(fm.source_type, "video");
  assert.equal(fm.workflow_status, "needs-followup");
  assert.ok(fm.followup_reasons.includes("transcription-format:pending"));
  assert.equal(fm.transcription_format_status, "pending");
  assert.ok(fm.transcription_raw.startsWith("references/assets/"));
  assert.equal(fm.suggested_universe, "AI");
  assert.equal(fm.author, "作者");
  assert.equal(fm.title_origin, "user");
  assert.equal(fm.snapshot_path, "references/originals/用户自定标题.mp4");
  assert.equal(fm.transcription_review, "automatic-unreviewed");
  assert.match(body, /\[00:00–00:05\]/);
  assert.match(body, /从音轨中识别出的正文/);
  assert.doesNotMatch(body, /token=secret/);
  assert.equal(await readFile(path.join(vault, fm.snapshot_path), "utf8"), "abcd");
  assert.ok(fm.extraction_report);
  const report = JSON.parse(await readFile(path.join(vault, fm.extraction_report)));
  assert.equal(report.acceptance.accepted, true);
  assert.equal(report.quality.asrNonFiniteMetrics, 1);
  assert.equal(snapshots, 1);
  assert.equal((await ingestXiaohongshuVideo({ ...dependencies, snapshotReference: result.snapshot })).recovered, true);
  assert.equal((await readdir(path.join(vault, "references", "sources"))).length, 1);
  await assert.rejects(stat(path.join(vault, "concepts")), /ENOENT/);
});

test("unusable speech results become follow-up evidence instead of fabricated text", async (t) => {
  const root = await fixture(t), vault = path.join(root, "vault"), workDir = path.join(root, "work");
  const result = await ingestXiaohongshuVideo({ vault, workDir, url: "https://xhslink.cn/o/test",
    discover: async () => parseXiaohongshuVideo(page(note())),
    fetchResource: async (_url, options) => writeFile(options.outputFile, "abcd"),
    runCommand: async () => ({ stdout: JSON.stringify({ streams: [{ codec_type: "audio" }], format: { duration: 5 } }) }),
    transcriber: async () => ({ chunks: [{ start: 0, end: 5, text: "" }], engine: "funasr" }) });
  const fm = parseFrontmatter(await readFile(result.path, "utf8"));
  assert.equal(fm.workflow_status, "needs-followup");
  assert.ok(fm.followup_reasons.includes("transcription:empty-output"));
});

test("missing video titles require title repair even when the audio transcript passes", async t => {
  const root = await fixture(t), vault = path.join(root, "vault"), workDir = path.join(root, "work");
  const result = await ingestXiaohongshuVideo({ vault, workDir, url: "https://xhslink.cn/o/test",
    discover: async () => parseXiaohongshuVideo(page(note({ title: "" }))),
    fetchResource: async (_url, options) => writeFile(options.outputFile, "abcd"),
    runCommand: async () => ({ stdout: JSON.stringify({ streams: [{ codec_type: "audio" }], format: { duration: 5 } }) }),
    transcriber: async () => ({ chunks: [{ start: 0, end: 5, text: "真实音轨里关于企业 AI 工程的完整转写内容。" }], engine: "funasr" }) });
  const fm = parseFrontmatter(await readFile(result.path, "utf8"));
  assert.equal(fm.workflow_status, "needs-followup");
  assert.equal(fm.extraction_status, "complete");
  assert.equal(fm.title_origin, "pending");
  assert.deepEqual(fm.followup_reasons, ["transcription-format:pending", "metadata:title-unresolved"]);
});
