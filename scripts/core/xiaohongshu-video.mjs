import { promises as fs } from "node:fs";
import { constants } from "node:fs";
import path from "node:path";
import os from "node:os";
import { spawn } from "node:child_process";
import { parse } from "parse5";
import { fetchPublicWebResource, validatePublicWebUrl } from "./public-web.mjs";
import { captureSource } from "./capture-service.mjs";
import { preserveNamedOriginal } from "./reference-filenames.mjs";
import { standardizeExtractionResult } from "./extraction-standard.mjs";
import { createDocumentIr } from "./document-ir.mjs";
import { parseFrontmatter, upsertFrontmatterValues } from "./wiki-lib.mjs";
import { isPlaceholderVideoTitle } from "./reference-titles.mjs";
import { preserveTranscriptEvidence } from "./transcript-format.mjs";

const MOBILE_UA = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Version/17.0 Mobile/15E148 Safari/604.1";
const LIMIT_BYTES = 512 * 1024 * 1024;
const LIMIT_SECONDS = 3600;
const CHUNK_SECONDS = 120;
const PAGE_PROXY_HOSTS = ["xhslink.cn", "www.xhslink.cn", "xhslink.com", "www.xhslink.com", "xiaohongshu.com", "www.xiaohongshu.com"];
const MEDIA_PROXY_HOSTS = ["xhscdn.com", ".xhscdn.com"];

export function isXiaohongshuUrl(value) {
  try {
    const url = validatePublicWebUrl(value);
    return /^(?:www\.)?(?:xhslink\.(?:cn|com)|xiaohongshu\.com)$/i.test(url.hostname);
  } catch { return false; }
}

function isMediaUrl(url) {
  return /^https?:$/.test(url.protocol) && /(?:^|\.)xhscdn\.com$/i.test(url.hostname);
}

// XHS embeds JSON with bare undefined values. Normalize those tokens, never execute page scripts.
function parseState(text) {
  const tokens = text.match(/"(?:\\.|[^"\\])*"|undefined|[^"u]+|u/g) || [];
  return JSON.parse(tokens.map((token) => token === "undefined" ? "null" : token).join("").replace(/;\s*$/, ""));
}

export function parseXiaohongshuVideo(html) {
  const document = parse(String(html));
  let state;
  function visit(node) {
    if (node.tagName === "script") {
      const text = (node.childNodes || []).map((child) => child.value || "").join("");
      const match = text.match(/^\s*window\.__INITIAL_STATE__\s*=\s*([\s\S]+)$/);
      if (match) { try { state = parseState(match[1]); } catch {} }
    }
    for (const child of node.childNodes || []) visit(child);
  }
  visit(document);
  const note = state?.noteData?.data?.noteData
    || Object.values(state?.note?.noteDetailMap || {}).map((entry) => entry?.note).find((item) => item?.noteId);
  if (!note?.noteId) throw new Error("小红书页面未提供可访问的视频内容，可能需要登录或验证；请提供公开分享链接或下载后的文件。");
  if (note.type !== "video") throw new Error("该小红书链接不是视频笔记，无法进行音频转写。");
  let media;
  try { media = typeof note.video?.mediaV2 === "string" ? JSON.parse(note.video.mediaV2) : note.video?.media; } catch {}
  const streams = Object.values(media?.stream || {}).flat().filter((item) =>
    item?.format === "mp4" && (item.master_url || item.masterUrl));
  // Prefer H.264 and smaller files; the original selected stream is preserved unchanged.
  streams.sort((a, b) => Number(!/h264|x264/i.test(a.video_codec || a.videoCodec || a.stream_desc || a.streamDesc || ""))
    - Number(!/h264|x264/i.test(b.video_codec || b.videoCodec || b.stream_desc || b.streamDesc || "")) || Number(a.size || Infinity) - Number(b.size || Infinity));
  const stream = streams[0];
  if (!stream || media.video?.drm_type || media.video?.drmType) throw new Error("小红书页面未提供可下载的公开视频音轨，不会使用页面简介代替转写。");
  const mediaUrl = validatePublicWebUrl(stream.master_url || stream.masterUrl);
  if (!isMediaUrl(mediaUrl)) throw new Error("小红书媒体地址不属于允许的公开 CDN");
  const duration = Number(stream.duration || stream.video_duration || stream.videoDuration) / 1000 || Number(media.video?.duration) || 0;
  return {
    noteId: note.noteId, title: String(note.title || "").trim() || "小红书视频",
    author: String(note.user?.nickname || note.user?.nickName || ""),
    published: Number(note.time) > 0 ? new Date(Number(note.time)).toISOString() : "",
    description: String(note.desc || ""), mediaUrl: mediaUrl.href,
    duration, bytes: Number(stream.size || 0)
  };
}

export async function discoverXiaohongshuVideo(url, { fetchResource = fetchPublicWebResource, signal } = {}) {
  if (!isXiaohongshuUrl(url)) throw new Error("Not a supported Xiaohongshu URL");
  const page = await fetchResource(url, { signal: signal || AbortSignal.timeout(30_000), maxBytes: 8 * 1024 * 1024, htmlOnly: true, userAgent: MOBILE_UA,
    allowedUrl: (target) => isXiaohongshuUrl(target.href), trustedProxyHosts: PAGE_PROXY_HOSTS });
  return { ...parseXiaohongshuVideo(page.buffer.toString("utf8")), resolvedUrl: page.url };
}

export function validateVideoTranscript(chunks, duration) {
  const reasons = [];
  if (!Number.isFinite(duration) || duration <= 0) reasons.push("transcription:invalid-duration");
  const text = chunks.map((chunk) => chunk.text).join("\n");
  if (!text.trim()) reasons.push("transcription:empty-output");
  if (text.includes("\ufffd")) reasons.push("transcription:encoding-loss");
  let next = 0;
  for (const chunk of chunks) {
    if (!Number.isFinite(chunk.start) || !Number.isFinite(chunk.end) || Math.abs(chunk.start - next) > 0.5 || chunk.end <= chunk.start || chunk.end > duration + 0.5) reasons.push("transcription:invalid-timeline");
    if (!chunk.text.trim()) reasons.push(`transcription:empty-segment:${Math.floor(chunk.start)}`);
    if (chunk.text.trim().length >= 8) {
      const counts = new Map();
      for (const sentence of chunk.text.split(/[。！？.!?\n]/).map((s) => s.trim()).filter((s) => s.length >= 8)) counts.set(sentence, (counts.get(sentence) || 0) + 1);
      if ([...counts.values()].some((count) => count >= 4)) reasons.push(`transcription:repetition:${Math.floor(chunk.start)}`);
    }
    next = chunk.end;
  }
  if (!chunks.length || Math.abs(next - duration) > 1) reasons.push("transcription:incomplete-coverage");
  return [...new Set(reasons)];
}

function timestamp(seconds) {
  return `${String(Math.floor(seconds / 60)).padStart(2, "0")}:${String(Math.floor(seconds % 60)).padStart(2, "0")}`;
}

export function videoTranscriptMarkdown(metadata, chunks, engine) {
  const safe = (text) => String(text).replace(/[<>]/g, "").replace(/[\r\n]+/g, " ");
  return `# ${safe(metadata.title)}\n\n> 来源：${metadata.sourceUrl}\n> 作者：${safe(metadata.author)}\n> 发布时间：${metadata.published || "未提供"}\n> 时长：${timestamp(metadata.duration)}\n> 转写：${engine}，本地自动识别，未经人工逐字校对。专名、数字和论断应对照原视频核实。\n\n${metadata.description ? `## 视频简介（不是音频转写）\n\n${metadata.description}\n\n` : ""}## 音频完整转写\n\n${chunks.map((chunk) => `### [${timestamp(chunk.start)}–${timestamp(chunk.end)}]\n\n${chunk.text.trim() || "[此时间段未识别到语音，需对照原视频复核]"}`).join("\n\n")}`;
}

export async function runVideoCommand(command, args, { timeout = 30 * 60_000, environment = process.env } = {}) {
  const candidates = [command];
  if (!path.isAbsolute(command) && !command.includes(path.sep)) {
    for (const root of [path.join(os.homedir(), ".local", "bin"), "/opt/homebrew/bin", "/usr/local/bin"]) candidates.push(path.join(root, command));
  }
  let lastError;
  for (const candidate of candidates) {
    try {
      return await new Promise((resolve, reject) => {
        const child = spawn(candidate, args, { env: environment, windowsHide: true, shell: false, stdio: ["ignore", "pipe", "pipe"] });
        const stopOnExit = () => child.kill("SIGKILL");
        process.once("exit", stopOnExit);
        let stdout = "", stderr = "", timedOut = false;
        let forceKill;
        const timer = setTimeout(() => { timedOut = true; child.kill(); forceKill = setTimeout(() => child.kill("SIGKILL"), 3000); }, timeout);
        child.stdout.on("data", (value) => { stdout = (stdout + value).slice(-2 * 1024 * 1024); });
        child.stderr.on("data", (value) => { stderr = (stderr + value).slice(-8_000); });
        child.on("error", (error) => { clearTimeout(timer); clearTimeout(forceKill); process.removeListener("exit", stopOnExit); reject(error); });
        child.on("close", (code) => {
          clearTimeout(timer);
          clearTimeout(forceKill);
          process.removeListener("exit", stopOnExit);
          if (timedOut || code !== 0) reject(new Error(`${path.basename(command)} ${timedOut ? "timed out" : `failed (${code})`}: ${stderr.slice(-1500)}`));
          else resolve({ stdout, stderr });
        });
      });
    } catch (error) {
      lastError = error;
      if (error.code !== "ENOENT") throw error;
    }
  }
  throw new Error(`缺少视频转写依赖 ${command}；请运行 npm run video:doctor 并按文档安装 FFmpeg 与 FunASR。${lastError?.code || ""}`);
}

export async function selectVideoAsr({ environment = process.env, platform = process.platform, arch = process.arch } = {}) {
  const selected = environment.MY_WIKI_VIDEO_ASR || "auto";
  if (selected !== "auto") {
    if (!["funasr", "mlx-whisper"].includes(selected)) throw new Error("MY_WIKI_VIDEO_ASR must be auto, funasr or mlx-whisper");
    return selected;
  }
  if (platform !== "darwin" || arch !== "arm64") return "funasr";
  const command = environment.MY_WIKI_MLX_WHISPER_COMMAND || "mlx_whisper";
  const candidates = path.isAbsolute(command) || command.includes(path.sep) ? [command]
    : [...String(environment.PATH || "").split(path.delimiter).filter(Boolean), path.join(os.homedir(), ".local", "bin"), "/opt/homebrew/bin", "/usr/local/bin"].map((root) => path.join(root, command));
  // Importing MLX just to run --help can exceed a cold-start probe's timeout.
  for (const candidate of candidates) {
    try { if ((await fs.stat(candidate)).isFile()) { await fs.access(candidate, constants.X_OK); return "mlx-whisper"; } } catch {}
  }
  return "funasr";
}

export function parseVideoAsrOutput(content) {
  let raw;
  let nonFiniteMetrics = 0;
  try { raw = JSON.parse(content); }
  catch (error) {
    // Python ASR writers may emit non-JSON floats. Leave quoted transcript text untouched.
    const tokens = String(content).match(/"(?:\\.|[^"\\])*"|[^\s"{}\[\],:]+|[\s\S]/g) || [];
    const normalized = tokens.map((token) => {
      if (!["NaN", "Infinity", "-Infinity"].includes(token)) return token;
      nonFiniteMetrics++;
      return "null";
    }).join("");
    if (!nonFiniteMetrics) throw error;
    raw = JSON.parse(normalized);
  }
  if (!raw || Array.isArray(raw) || typeof raw.text !== "string") throw new Error("Speech recognizer output must contain a text string");
  const supplied = Array.isArray(raw.segments) ? raw.segments : Array.isArray(raw.sentence_info) ? raw.sentence_info : [];
  const scale = Array.isArray(raw.segments) ? 1 : 0.001;
  const segments = supplied.filter((s) => typeof s.text === "string" && Number.isFinite(s.start) && Number.isFinite(s.end) && s.end > s.start).map((s) => ({ text: s.text, start: s.start * scale, end: s.end * scale }));
  return { text: raw.text, nonFiniteMetrics, ...(segments.length ? { segments } : {}) };
}

export async function transcribeVideoFile(file, workDir, { duration, environment = process.env, runCommand = runVideoCommand, onProgress = null, hotwords = [] } = {}) {
  const ffmpeg = environment.MY_WIKI_FFMPEG_COMMAND || "ffmpeg";
  onProgress?.({ phase: "asr-startup", percent: 36, message: "Preparing the local speech recognizer." });
  const engine = await selectVideoAsr({ environment });
  const config = JSON.stringify({ engine, model: environment.MY_WIKI_VIDEO_WHISPER_MODEL || "mlx-community/whisper-large-v3-turbo", hotwords });
  const chunks = [];
  const count = Math.ceil(duration / CHUNK_SECONDS);
  for (let index = 0; index < count; index++) {
    const start = index * CHUNK_SECONDS, end = Math.min(duration, start + CHUNK_SECONDS);
    const stem = `chunk-${String(index).padStart(4, "0")}`;
    const audio = path.join(workDir, `${stem}.wav`), output = path.join(workDir, `${stem}.json`);
    onProgress?.({ phase: "transcribing", current: index, total: count, percent: 40 + index / count * 50, message: `Transcribing audio ${timestamp(start)}-${timestamp(end)}.` });
    try {
      const cached = JSON.parse(await fs.readFile(output, "utf8"));
      if (cached.engine === engine && cached.config === config && cached.start === start && cached.end === end && typeof cached.text === "string") { chunks.push(cached); continue; }
    } catch {}
    await runCommand(ffmpeg, ["-nostdin", "-y", "-v", "error", "-ss", String(start), "-i", file, "-t", String(end - start), "-vn", "-ac", "1", "-ar", "16000", "-c:a", "pcm_s16le", audio], { environment, timeout: 120_000 });
    const modelDir = path.join(workDir, `${stem}-asr`);
    await fs.mkdir(modelDir, { recursive: true });
    if (engine === "funasr") {
      await runCommand(environment.MY_WIKI_FUNASR_COMMAND || "funasr", [audio, "--model", "paraformer", "--language", "zh", "--device", "cpu", "--timestamps", "-f", "json", "-o", modelDir, ...(hotwords.length ? ["--hotwords", hotwords.join(",")] : [])], { environment });
    } else {
      await runCommand(environment.MY_WIKI_MLX_WHISPER_COMMAND || "mlx_whisper", [audio, "--model", environment.MY_WIKI_VIDEO_WHISPER_MODEL || "mlx-community/whisper-large-v3-turbo", "--language", "zh", "--condition-on-previous-text", "False", "--output-dir", modelDir, "--output-name", stem, "--output-format", "json", "--verbose", "False", ...(hotwords.length ? ["--initial-prompt", hotwords.join(", ")] : [])], { environment });
    }
    let raw, originalJson;
    try { originalJson = await fs.readFile(path.join(modelDir, `${stem}.json`), "utf8"); raw = parseVideoAsrOutput(originalJson); }
    catch (error) { throw new Error(`Speech recognizer output invalid for audio ${timestamp(start)}-${timestamp(end)}: ${error.message}`, { cause: error }); }
    const chunk = { engine, config, start, end, text: raw.text.trim(), nonFiniteMetrics: raw.nonFiniteMetrics, originalJson,
      ...(raw.segments ? { segments: raw.segments.map((s) => ({ ...s, start: start + s.start, end: start + s.end })) } : {}) };
    await fs.writeFile(output, `${JSON.stringify(chunk)}\n`, "utf8");
    chunks.push(chunk);
    await fs.rm(audio, { force: true });
  }
  return { chunks, engine };
}

export async function ingestXiaohongshuVideo({ vault, url, title = "", collection = "", suggestedUniverse = "", workDir, jobId = "", snapshotReference = "", onSnapshot = null, onProgress = null,
  discover = discoverXiaohongshuVideo, fetchResource = fetchPublicWebResource, transcriber = transcribeVideoFile, runCommand = runVideoCommand, environment = process.env }) {
  if (!isXiaohongshuUrl(url)) throw new Error("Not a supported Xiaohongshu URL");
  await fs.mkdir(workDir, { recursive: true });
  // A crash after writing the Reference must not capture a duplicate on restart.
  if (jobId && snapshotReference) {
    const root = path.join(vault, "references", "sources");
    for (const filename of await fs.readdir(root).catch(() => [])) {
      if (!filename.endsWith(".md")) continue;
      const content = await fs.readFile(path.join(root, filename), "utf8");
      if (parseFrontmatter(content).source_path === `xhs-video:${jobId}`) return { path: path.join(root, filename), vaultRelative: `references/sources/${filename}`, title: parseFrontmatter(content).title, recovered: true };
    }
  }
  let metadata;
  let original;
  if (snapshotReference) {
    const root = path.resolve(vault, "references", "originals");
    original = path.resolve(vault, snapshotReference);
    if (path.dirname(original) !== root || path.extname(original).toLowerCase() !== ".mp4") throw new Error("Invalid preserved video snapshot");
    await fs.access(original);
    try { metadata = JSON.parse(await fs.readFile(path.join(workDir, "metadata.json"), "utf8")); }
    catch {
      onProgress?.({ phase: "resolving-video", percent: 2, message: "Recovering metadata for the preserved video; no media will be downloaded." });
      metadata = { ...await discover(url), sourceUrl: url };
      delete metadata.mediaUrl;
      await fs.writeFile(path.join(workDir, "metadata.json"), `${JSON.stringify(metadata)}\n`, "utf8");
    }
  } else {
    onProgress?.({ phase: "resolving-video", percent: 2, message: "Resolving public Xiaohongshu video." });
    metadata = { ...await discover(url), sourceUrl: url };
    if (!Number.isFinite(metadata.duration) || metadata.duration <= 0 || metadata.duration > LIMIT_SECONDS || metadata.bytes > LIMIT_BYTES) throw new Error("视频超出限制：第一版支持最多 60 分钟、512 MB 的小红书公开视频。");
    const download = path.join(workDir, "download.mp4");
    await fs.rm(download, { force: true });
    await fetchResource(metadata.mediaUrl, { signal: AbortSignal.timeout(10 * 60_000), outputFile: download, maxBytes: LIMIT_BYTES, allowedUrl: isMediaUrl, trustedProxyHosts: MEDIA_PROXY_HOSTS,
      onProgress: ({ current, total }) => onProgress?.({ phase: "downloading-video", current, total, percent: total > 0 ? 5 + current / total * 25 : null, message: "Downloading original video." }) });
    if (metadata.bytes && (await fs.stat(download)).size !== metadata.bytes) throw new Error("视频下载不完整，文件大小与小红书媒体信息不一致。");
    await fs.mkdir(path.join(vault, "references", "originals"), { recursive: true });
    original = await preserveNamedOriginal(path.join(vault, "references", "originals"), `${title.trim() || metadata.title}.mp4`, { file: download });
    snapshotReference = path.relative(vault, original).replace(/\\/g, "/");
    // Do not persist expiring CDN tokens in the source metadata or logs.
    delete metadata.mediaUrl;
    await fs.writeFile(path.join(workDir, "metadata.json"), `${JSON.stringify(metadata)}\n`, "utf8");
    await onSnapshot?.({ relative: snapshotReference });
    await fs.rm(download, { force: true });
  }
  onProgress?.({ phase: "audio-extraction", percent: 34, message: "Checking the preserved video and audio track." });
  const probe = await runCommand(environment.MY_WIKI_FFPROBE_COMMAND || "ffprobe", ["-v", "error", "-show_entries", "format=duration:stream=codec_type", "-of", "json", original], { timeout: 30_000, environment });
  const info = JSON.parse(probe.stdout), duration = Number(info.format?.duration);
  if (!info.streams?.some((stream) => stream.codec_type === "audio") || !(duration > 0) || duration > LIMIT_SECONDS) throw new Error("视频没有有效音轨，或音轨时长超出限制。");
  if (Math.abs(duration - metadata.duration) > 2) throw new Error("视频时长与来源信息不一致，可能下载不完整。");
  metadata.duration = duration;
  const hotwords = [...new Set(`${metadata.title} ${metadata.description}`.match(/[A-Za-z][A-Za-z0-9-]{1,30}/g) || [])].slice(0, 16);
  const { chunks, engine } = await transcriber(original, workDir, { duration, environment, runCommand, onProgress, hotwords });
  const reasons = validateVideoTranscript(chunks, duration);
  const titleMissing = !title.trim() && isPlaceholderVideoTitle(metadata.title);
  const nonFiniteMetrics = chunks.reduce((sum, chunk) => sum + (chunk.nonFiniteMetrics || 0), 0);
  onProgress?.({ phase: "quality-check", percent: 93, message: "Checking transcript coverage and text integrity." });
  const content = videoTranscriptMarkdown({ ...metadata, title: title.trim() || metadata.title }, chunks, engine);
  const document = createDocumentIr({ filename: path.basename(original), engine, method: `xiaohongshu-audio-${engine}`,
    metadata: { duration_seconds: duration, automatic_transcript: true, note_id: metadata.noteId, non_finite_asr_metrics: nonFiniteMetrics },
    blocks: chunks.map((chunk, index) => ({ id: `audio-${index + 1}`, type: "text", text: chunk.text, markdown: chunk.text, order: index, provenance: { start_seconds: chunk.start, end_seconds: chunk.end, engine } })) });
  const extraction = await standardizeExtractionResult({ status: reasons.length ? "low-quality" : "complete", content, document,
    method: `xiaohongshu-audio-${engine}`, engine, pages: 0, characters: chunks.reduce((sum, chunk) => sum + chunk.text.length, 0), units: chunks.length, unitLabel: "audio segments", assets: [], warnings: ["Automatic speech recognition; names and numbers require source review.", ...(nonFiniteMetrics ? [`Speech recognizer returned ${nonFiniteMetrics} non-finite metrics; treated as unavailable, not confidence scores.`] : []), ...reasons], quality: { level: reasons.length ? "poor" : "degraded", score: 0, transcriptionIssues: reasons, asrNonFiniteMetrics: nonFiniteMetrics } }, { file: original, filename: path.basename(original) });
  onProgress?.({ phase: "writing-raw", percent: 97, message: "Saving timestamped Markdown evidence." });
  const result = await captureSource({ vault, url, title: title || metadata.title, author: metadata.author, published: metadata.published,
    sourceType: "video", collection, suggestedUniverse, sourcePath: jobId ? `xhs-video:${jobId}` : "", originalFilename: path.basename(original),
    snapshotReference, content: extraction.content, captureMethod: `xiaohongshu-audio-${engine}`, sourceQuality: "automatic-audio-transcript-unreviewed",
    extractionStatus: extraction.status, extractionMethod: extraction.method, extractionEngine: engine, extractedCharacters: extraction.characters,
    extractedUnits: chunks.length, extractedUnitLabel: "audio segments", extractionQuality: extraction.quality, extractionWarnings: extraction.warnings,
    extractionReport: extraction.extractionReport, extractionDocument: extraction.document, requireSnapshot: true, shouldMirrorImages: false,
    initialStatus: "needs-followup" });
  const originalReference = parseFrontmatter(await fs.readFile(result.path, "utf8"));
  const evidence = await preserveTranscriptEvidence({ vault, sourcePath: result.vaultRelative, chunks, engine, duration, sourceHash: originalReference.content_hash });
  await fs.writeFile(result.path, upsertFrontmatterValues(await fs.readFile(result.path, "utf8"), {
    video_duration_seconds: duration, transcription_review: "automatic-unreviewed", transcription_issues: reasons,
    title_origin: title.trim() ? "user" : titleMissing ? "pending" : "source",
    transcription_raw: evidence.path, transcription_raw_sha256: evidence.sha256, transcription_format_status: "pending",
    followup_reasons: [...new Set([...result.followupReasons.filter((reason) => reason !== "capture:needs-followup"), ...reasons, "transcription-format:pending", ...(titleMissing ? ["metadata:title-unresolved"] : [])])]
  }), "utf8");
  return { ...result, videoDuration: duration, transcriptionIssues: reasons };
}
