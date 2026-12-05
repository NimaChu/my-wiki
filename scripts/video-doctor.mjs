#!/usr/bin/env node
import { runVideoCommand } from "./core/xiaohongshu-video.mjs";

for (const [name, command, args] of [
  ["FFmpeg", process.env.MY_WIKI_FFMPEG_COMMAND || "ffmpeg", ["-version"]],
  ["FFprobe", process.env.MY_WIKI_FFPROBE_COMMAND || "ffprobe", ["-version"]],
  ["FunASR", process.env.MY_WIKI_FUNASR_COMMAND || "funasr", ["--version"]],
  ["MLX Whisper (optional, Apple Silicon)", process.env.MY_WIKI_MLX_WHISPER_COMMAND || "mlx_whisper", ["--help"]]
]) {
  try {
    const result = await runVideoCommand(command, args, { timeout: 15_000 });
    console.log(`OK  ${name}: ${(result.stdout || result.stderr).split("\n")[0]}`);
  } catch { console.log(`--  ${name}: unavailable`); }
}
console.log("\nAuto: installed MLX Whisper on Apple Silicon, otherwise local FunASR Paraformer (Mandarin). See docs/video-transcription.md for installation and limits.");
