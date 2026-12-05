/**
 * Shared labels for background task progress phases.
 *
 * The backend reports many phases that are unrelated to document extraction
 * (`reverse-distillation`, `archiving`, `packing`, …). Falling back to
 * "extracting" for an unknown phase mislabels archival and export work as
 * extraction, so every known phase gets an explicit label and the fallback is
 * deliberately neutral.
 */
type Language = "zh" | "en";

const PHASE_LABELS: Record<string, [zh: string, en: string]> = {
  // Snapshot and extraction
  "preserving-snapshot": ["保存原始快照", "Preserving original snapshot"],
  uploading: ["正在上传", "Uploading"],
  extracting: ["准备提取", "Preparing extraction"],
  reextracting: ["重新提取", "Re-extracting"],
  analyzing: ["分析文档结构", "Analyzing document structure"],
  "pdf-analysis": ["读取 PDF 结构", "Reading PDF structure"],
  "visual-analysis": ["检查空白页与透印", "Checking page artifacts"],
  mineru: ["MinerU 提取", "MinerU extraction"],
  docling: ["Docling 解析", "Docling extraction"],
  ocr: ["OCR 文字识别", "OCR text recognition"],
  "agent-vision-repair": ["多模态页面修复", "Multimodal page repair"],
  "quality-check": ["检查页面与公式", "Checking pages and formulas"],
  assembling: ["整理 Markdown 与图片", "Assembling Markdown and images"],
  "writing-raw": ["写入参考资料", "Writing reference evidence"],
  // Video capture
  "resolving-video": ["解析小红书视频", "Resolving Xiaohongshu video"],
  "downloading-video": ["下载原视频", "Downloading original video"],
  "audio-extraction": ["提取并检查音轨", "Extracting audio track"],
  "asr-startup": ["启动本地语音识别", "Starting local speech recognition"],
  transcribing: ["语音转写", "Transcribing audio"],
  "transcript-format": ["整理转写标点与语义段落", "Punctuating and organizing speech"],
  // Archive and knowledge maintenance
  "reverse-distillation": ["逆向蒸馏（不重新提取原件）", "Reverse distillation (no re-extraction)"],
  archiving: ["写入归档", "Writing the archive"],
  // Import and export
  previewing: ["正在解析导入预览", "Preparing import preview"],
  applying: ["正在写入知识包", "Writing knowledge package"],
  packing: ["打包知识星系", "Packing the galaxy"],
  fetching: ["读取来源", "Fetching the source"],
  reading: ["读取文档", "Reading the document"],
  list: ["列举文件", "Listing files"],
  retrying: ["正在重试", "Retrying"],
  offline: ["等待网络恢复", "Waiting for the network"],
  // Agent work
  thinking: ["模型推理", "Model reasoning"],
  starting: ["启动模型会话", "Starting the session"],
  generating: ["生成回答", "Generating the answer"],
  complete: ["完成", "Complete"]
};

export function progressPhaseLabel(phase: string, language: Language, options: { message?: string; fallbackZh?: string; fallbackEn?: string } = {}) {
  const entry = PHASE_LABELS[phase];
  if (entry) return language === "zh" ? entry[0] : entry[1];
  const message = String(options.message || "").trim();
  if (message) return message;
  if (language === "zh") return options.fallbackZh || "处理中";
  return options.fallbackEn || "Working";
}
