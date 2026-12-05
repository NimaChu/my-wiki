import { promises as fs } from "node:fs";
import path from "node:path";
import {
  appendLog,
  exists,
  hashContent,
  inferRawCollection,
  slugify,
  yamlList,
  yamlString
} from "./wiki-lib.mjs";
import { validateUniverseName } from "./universe-registry.mjs";
import { compactPageRanges } from "./pdf-quality.mjs";
import { checkMarkdownFormulas, formulaGateFollowupReasons, shouldGateExtractedFormulas } from "./formula-gate.mjs";
import { unicodeReplacementFollowupReasons, unicodeReplacementNote, unicodeReplacementReport } from "./content-integrity.mjs";
import { finalizeExtractionReport, persistExtractionArtifacts } from "./extraction-standard.mjs";
import { normalizeReferenceNode } from "./okf-lib.mjs";
import { createOfflineHtml, inlineHtmlImageAssets } from "./html-original.mjs";
import { availableReferencePath, preserveNamedOriginal, referenceFilename } from "./reference-filenames.mjs";
import { protectWebMarkdownStructure } from "./web-markdown-structure.mjs";
import { splitMarkdownCode, markdownOutsideCode } from "./markdown-code.mjs";

const DEFAULT_FETCH_BYTES = 100 * 1024 * 1024;

export async function captureSource({
  vault,
  title = "",
  url = "",
  sourceType = url ? "webpage" : "note",
  author = "",
  published = "",
  sourceQuality = url ? "primary-url" : "captured",
  captureMethod = "",
  collection = "",
  suggestedUniverse = "",
  snapshotFile = "",
  snapshotReference = "",
  content = "",
  textExtraction = "",
  extractionStatus = textExtraction,
  extractionMethod = "",
  extractedPages = 0,
  extractedCharacters = 0,
  extractedUnits = 0,
  extractedUnitLabel = "items",
  extractionConfidence = 0,
  extractionEngine = "",
  extractionQuality = null,
  extractionWarnings = [],
  extractionReport = null,
  extractionDocument = null,
  originalFilename = "",
  sourcePath = "",
  zipEntry = "",
  localNotePath = "",
  initialStatus = "",
  embeddedAssets = [],
  requireLocalAttachments = false,
  imageInputs = [],
  shouldSnapshot = true,
  requireSnapshot = false,
  shouldMirrorImages = true,
  fetchMaxBytes = DEFAULT_FETCH_BYTES,
  validateUrl = null,
  inferTitleFromSource = false
}) {
  if (!vault) throw new Error("captureSource requires a vault path");
  const capturedAt = new Date().toISOString();
  const rawDir = path.join(vault, "references", "sources");
  const resolvedCollection = inferRawCollection({ collection, sourceUrl: url, sourceType, captureMethod });
  const resolvedSuggestedUniverse = String(suggestedUniverse || "").trim()
    ? validateUniverseName(suggestedUniverse)
    : "";
  const requestedTitle = cleanSourceTitle(title);
  const provisionalTitle = requestedTitle || titleFromSourceUrl(url) || "Untitled Source";
  const referenceStem = referenceFilename(provisionalTitle);
  await fs.mkdir(rawDir, { recursive: true });

  const provisionalTarget = await availableReferencePath(rawDir, `${referenceStem}.md`);
  const snapshot = await saveSnapshot({ vault, rawBase: referenceFilename(provisionalTitle), url, sourceType, originalFilename, snapshotFile, snapshotReference, shouldSnapshot, fetchMaxBytes, validateUrl, inferTitleFromSource });
  if (requireSnapshot && !snapshot?.path) {
    throw new Error(snapshot?.method?.replace(/^snapshot-failed:/, "") || "The source could not be captured");
  }
  const capturedContent = content.trim() || contentFromSnapshot(snapshot, sourceType, url);
  const inferredTitle = inferTitleFromSource
    ? snapshot?.sourceTitle ?? inferCapturedTitle({
      html: /html/i.test(snapshot?.contentType || "") ? snapshot.buffer?.toString("utf8") : "",
      markdown: capturedContent,
      sourceUrl: url
    })
    : "";
  const resolvedTitle = inferredTitle || provisionalTitle;
  const target = inferredTitle && inferredTitle !== provisionalTitle
    ? await availableReferencePath(rawDir, `${referenceFilename(resolvedTitle)}.md`)
    : provisionalTarget;
  const rawBase = path.basename(target, ".md");
  const snapshotAssets = /html/i.test(snapshot?.contentType || "") ? inlineHtmlImageAssets(snapshot.buffer.toString("utf8")) : [];
  const embedded = await materializeEmbeddedAssets({ vault, notePath: target, rawBase, markdown: capturedContent, assets: [...embeddedAssets, ...snapshotAssets] });
  const mirroredContent = shouldMirrorImages
    ? await mirrorMarkdownImages({ vault, notePath: target, noteSlug: rawBase, markdown: embedded.markdown, fetchMaxBytes, validateUrl })
    : { markdown: embedded.markdown, copied: 0, failures: [], replaced: [] };

  const explicitImages = await copyExplicitImages({
    vault,
    target,
    rawBase,
    imageInputs,
    shouldMirrorImages,
    fetchMaxBytes,
    validateUrl
  });
  const formulaGate = extractionStatus && shouldGateExtractedFormulas({ extractionMethod, extractionQuality })
    ? await checkMarkdownFormulas(mirroredContent.markdown, { repairSafeDelimiters: true })
    : null;
  const bodyContent = formulaGate?.markdown || mirroredContent.markdown || originalFileNotice(snapshot?.path);
  const unicodeReplacementGate = extractionStatus ? unicodeReplacementReport(bodyContent) : null;
  const attachmentFailures = requireLocalAttachments
    ? await localImageAttachmentFailures(target, bodyContent)
    : [];
  const extractionArtifacts = await persistExtractionArtifacts({
    vault,
    rawBase,
    report: finalizeExtractionReport(extractionReport, { formulaGate, unicodeGate: unicodeReplacementGate, attachmentFailures }),
    document: extractionDocument
  });
  const digestBasis = snapshot?.buffer || Buffer.from(bodyContent);
  const effectiveCaptureMethod = captureMethod || snapshot?.method || (content ? "agent-provided" : "manual");
  const followupReasons = [];
  if (extractionQuality?.missingVisualEvidencePages?.length) {
    followupReasons.push(`missing-visual-evidence:pages=${compactPageList(extractionQuality.missingVisualEvidencePages)}`);
  }
  if (extractionStatus && extractionStatus !== "complete") followupReasons.push(`extraction:${extractionStatus}`);
  if (initialStatus === "needs-followup" && followupReasons.length === 0) followupReasons.push("capture:needs-followup");
  if (inferTitleFromSource && !inferredTitle) followupReasons.push("metadata:title-unresolved");
  followupReasons.push(...formulaGateFollowupReasons(formulaGate));
  followupReasons.push(...unicodeReplacementFollowupReasons(unicodeReplacementGate));
  for (const failure of attachmentFailures) followupReasons.push(`missing-attachment:${failure}`);
  const requiresFollowup = followupReasons.length > 0;
  const resolvedStatus = requiresFollowup ? "needs-followup" : "inbox";
  const tags = ["raw"];
  if (snapshot?.path) tags.push("snapshotted");
  if (mirroredContent.copied > 0 || explicitImages.length > 0 || embedded.copied > 0) tags.push("images");
  if (requiresFollowup) tags.push("needs-followup");
  const extractionFrontmatter = extractionStatus
    ? `extraction_status: ${yamlString(extractionStatus)}\nextraction_method: ${yamlString(extractionMethod)}\nextraction_engine: ${yamlString(extractionEngine || extractionMethod)}\nextraction_report: ${yamlString(extractionArtifacts.reportPath)}\nextraction_document_ir: ${yamlString(extractionArtifacts.documentPath)}\ntext_extraction: ${yamlString(textExtraction || extractionStatus)}\nextracted_pages: ${Number(extractedPages) || 0}\nextracted_characters: ${Number(extractedCharacters) || 0}\nextracted_units: ${Number(extractedUnits) || 0}\nextracted_unit_label: ${yamlString(extractedUnitLabel)}\nextraction_confidence: ${Number(extractionConfidence) || 0}\nextraction_quality: ${yamlString(extractionQuality?.level || "unknown")}\nextraction_quality_score: ${Number(extractionQuality?.score || 0)}\nextraction_low_quality_pages: ${yamlString(compactPageList(extractionQuality?.lowQualityPages))}\nextraction_degraded_pages: ${yamlString(compactPageList(extractionQuality?.degradedPages))}\nextraction_missing_visual_pages: ${yamlString(compactPageList(extractionQuality?.missingVisualEvidencePages))}\nextraction_rendered_visual_pages: ${yamlString(compactPageList(extractionQuality?.preservedVisualEvidencePages))}\nextraction_unicode_replacement_pages: ${yamlString(compactPageList(unicodeReplacementGate?.pages))}\nextraction_unicode_replacement_count: ${Number(unicodeReplacementGate?.count || 0)}\nextraction_formula_risk_pages: ${yamlString(compactPageList(extractionQuality?.formulaRiskPages))}\nextraction_formula_syntax_error_pages: ${yamlString(compactPageList(formulaGate?.syntaxErrorPages))}\nextraction_formula_strict_warning_pages: ${yamlString(compactPageList(formulaGate?.strictWarningPages))}\nextraction_formula_repair_pages: ${yamlString(compactPageList(formulaGate?.repairPages))}\nextraction_formula_syntax_error_count: ${Number(formulaGate?.errors?.length || 0)}\nextraction_formula_strict_warning_count: ${Number(formulaGate?.strictWarnings?.length || 0)}\nextraction_repetitive_hallucination_pages: ${yamlString(compactPageList(extractionQuality?.repetitiveHallucinationPages))}\nextraction_suppressed_hallucination_pages: ${yamlString(compactPageList(extractionQuality?.suppressedHallucinationPages))}\nextraction_blank_pages: ${yamlString(compactPageList(extractionQuality?.blankPages))}\nextraction_showthrough_pages: ${yamlString(compactPageList(extractionQuality?.showthroughPages))}\nextraction_visual_review_pages: ${yamlString(compactPageList(extractionQuality?.visualReviewPages))}\n`
    : "";
  const extractionNote = extractionStatus
    ? `- Content extraction: ${extractionStatus} via ${extractionMethod || "local-parser"} (${Number(extractedCharacters) || 0} characters)\n`
    : "";
  const warningsNote = extractionWarnings.length ? `- Extraction warnings: ${extractionWarnings.join("; ")}\n` : "";
  const attachmentNote = attachmentFailures.length ? `- Missing local attachments: ${attachmentFailures.join("; ")}\n` : "";
  const formulaNote = formulaGate
    ? `- Formula gate: ${formulaGate.errors.length || formulaGate.strictWarnings.length ? `blocked (${formulaGate.errors.length} syntax errors, ${formulaGate.strictWarnings.length} strict warnings)` : "passed"}; checked ${formulaGate.checked}, safely repaired ${formulaGate.repairs.length}\n`
    : "";
  const encodingNote = unicodeReplacementGate
    ? `- Encoding gate: ${unicodeReplacementNote(unicodeReplacementGate)}\n`
    : "";

  const draft = `---
title: ${yamlString(resolvedTitle)}
type: Reference
description: ${yamlString(`Captured evidence for ${resolvedTitle}.`)}
source_type: ${yamlString(sourceType)}
collection: ${yamlString(resolvedCollection)}
suggested_universe: ${yamlString(resolvedSuggestedUniverse)}
status: stable
workflow_status: ${resolvedStatus}
needs_followup: ${requiresFollowup}
followup_reasons:${followupReasons.length ? `\n${yamlList(followupReasons)}` : " []"}
author: ${yamlString(author)}
published: ${yamlString(published)}
captured: ${yamlString(capturedAt)}
source_url: ${yamlString(url)}
original_filename: ${yamlString(originalFilename)}
source_path: ${yamlString(sourcePath)}
${zipEntry ? `zip_entry: ${yamlString(zipEntry)}\n` : ""}${localNotePath ? `local_note_path: ${yamlString(localNotePath)}\n` : ""}snapshot_path: ${yamlString(snapshot?.path || "")}
${extractionFrontmatter}content_hash: ${yamlString(hashContent(digestBasis))}
capture_method: ${yamlString(effectiveCaptureMethod)}
source_quality: ${yamlString(sourceQuality)}
tags:
${yamlList(tags)}
related:
---

# ${resolvedTitle}

## Source

- Author: ${author}
- Published: ${published}
- URL: ${url}
- Captured: ${capturedAt}
- Source type: ${sourceType}
- Capture method: ${effectiveCaptureMethod}
- Snapshot: ${snapshot?.path || "not available"}

## Capture

${bodyContent}

## Images

${[...embedded.images, ...explicitImages].length ? [...embedded.images, ...explicitImages].join("\n") : "- Inline markdown images are preserved in Capture. Additional explicit images were not provided."}

## Extracted Claims

-

## Candidate Wiki Links

-

## Processing Notes

- Status: ${resolvedStatus}
- Suggested galaxy: ${resolvedSuggestedUniverse || "not specified; infer during maintenance"}
- Follow-up reasons: ${followupReasons.length ? followupReasons.join("; ") : "none"}
${extractionNote}- Mirrored inline images: ${mirroredContent.copied}
- Embedded local assets: ${embedded.copied}
${formulaNote}${encodingNote}${warningsNote}${attachmentNote}- Image mirror failures: ${mirroredContent.failures.length}
- Next action: compile durable ideas into wiki pages, close core related links, then mark processed.
`;

  const vaultRelative = path.relative(vault, target).replace(/\\/g, "/");
  const body = normalizeReferenceNode({
    id: vaultRelative.replace(/\.md$/i, ""),
    path: vaultRelative,
    title: resolvedTitle,
    content: draft
  }, { nodes: [], resolve: () => null }, {
    generatedBy: "process:my-wiki-capture",
    generatedAt: capturedAt
  });

  await fs.writeFile(target, body, "utf8");
  await appendLog(`CAPTURE_RAW source="${path.relative(vault, target)}" type="${sourceType}" snapshot="${snapshot?.path || ""}"`, vault);

  return {
    path: target,
    vaultRelative,
    title: resolvedTitle,
    collection: resolvedCollection,
    suggestedUniverse: resolvedSuggestedUniverse,
    originalFilename,
    sourcePath,
    snapshot: snapshot?.path || "",
    captureMethod: effectiveCaptureMethod,
    mirroredInlineImages: mirroredContent.copied,
    mirroredImageFailures: mirroredContent.failures,
    explicitImages: explicitImages.length,
    textExtraction: textExtraction || extractionStatus,
    extractionStatus,
    extractionMethod,
    extractedPages: Number(extractedPages) || 0,
    extractedCharacters: Number(extractedCharacters) || 0,
    extractedUnits: Number(extractedUnits) || 0,
    extractionConfidence: Number(extractionConfidence) || 0,
    extractionReport: extractionArtifacts.reportPath,
    extractionDocumentIr: extractionArtifacts.documentPath,
    embeddedAssets: embedded.copied,
    attachmentFailures,
    formulaGate,
    followupReasons,
    status: resolvedStatus
  };
}

export function inferCapturedTitle({ html = "", markdown = "", sourceUrl = "" } = {}) {
  const candidates = [];
  for (const tag of String(html).match(/<meta\b[^>]*>/gi) || []) {
    const attributes = htmlAttributes(tag);
    const key = String(attributes.property || attributes.name || "").toLowerCase();
    if (["og:title", "twitter:title"].includes(key)) candidates.push(attributes.content);
  }
  candidates.push(String(html).match(/<title\b[^>]*>([\s\S]*?)<\/title>/i)?.[1]);
  for (const match of String(markdown).matchAll(/^#\s+(.+?)\s*$/gm)) candidates.push(match[1]);
  return candidates
    .map(cleanSourceTitle)
    .find((candidate) => candidate && !isWeakSourceTitle(candidate, sourceUrl)) || "";
}

export function isWeakSourceTitle(value, sourceUrl = "") {
  const title = cleanSourceTitle(value);
  if (!title || /^(?:untitled source|微信公众平台|wechat|just a moment|access denied)$/i.test(title)) return true;
  if (/^https?:\/\//i.test(title)) return true;
  const fallback = titleFromSourceUrl(sourceUrl);
  return Boolean(fallback && normalizeTitleComparison(title) === normalizeTitleComparison(fallback));
}

function htmlAttributes(tag) {
  const attributes = {};
  for (const match of String(tag).matchAll(/([:\w-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/g)) {
    attributes[match[1].toLowerCase()] = decodeHtmlEntities(match[2] ?? match[3] ?? match[4] ?? "");
  }
  return attributes;
}

function cleanSourceTitle(value) {
  return decodeHtmlEntities(stripTags(String(value || "")))
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 300);
}

function titleFromSourceUrl(value) {
  try {
    const url = new URL(value);
    const tail = decodeURIComponent(url.pathname.split("/").filter(Boolean).pop() || "").replace(/[-_]+/g, " ").trim();
    return tail || url.hostname.replace(/^www\./, "");
  } catch {
    return "";
  }
}

function normalizeTitleComparison(value) {
  return String(value || "").normalize("NFKC").toLocaleLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
}

function compactPageList(pages) {
  return Array.isArray(pages) ? compactPageRanges(pages, 0) : "";
}

async function saveSnapshot({ vault, rawBase, url, sourceType, originalFilename, snapshotFile, snapshotReference, shouldSnapshot, fetchMaxBytes, validateUrl, inferTitleFromSource }) {
  const snapshotsDir = path.join(vault, "references", "originals");
  await fs.mkdir(snapshotsDir, { recursive: true });
  if (snapshotReference) {
    const target = path.resolve(vault, snapshotReference);
    const relative = path.relative(snapshotsDir, target);
    if (!relative || relative.startsWith("..") || path.isAbsolute(relative)) throw new Error(`Unsafe snapshot reference: ${snapshotReference}`);
    const buffer = await fs.readFile(target);
    return {
      path: path.relative(vault, target).replace(/\\/g, "/"),
      buffer,
      contentType: contentTypeForExtension(path.extname(target)),
      method: "shared-snapshot"
    };
  }
  if (snapshotFile) {
    const resolved = path.resolve(snapshotFile);
    const ext = path.extname(resolved) || ".bin";
    const buffer = await fs.readFile(resolved);
    const sourceTitle = inferTitleFromSource ? inferCapturedTitle({ html: /html?/i.test(ext) ? buffer.toString("utf8") : "", markdown: contentTypeForExtension(ext).startsWith("text/") ? buffer.toString("utf8") : "", sourceUrl: url }) : "";
    const filename = sourceType === "webpage" ? `${referenceFilename(sourceTitle || rawBase)}${ext}` : originalFilename || path.basename(resolved);
    const target = await preserveNamedOriginal(snapshotsDir, filename, { buffer });
    return {
      path: path.relative(vault, target).replace(/\\/g, "/"),
      buffer,
      contentType: contentTypeForExtension(ext),
      sourceTitle: sourceTitle || undefined,
      method: "snapshot-file"
    };
  }
  if (!shouldSnapshot || !/^https?:\/\//i.test(url)) return null;
  try {
    let { buffer, contentType } = await fetchBuffer(url, fetchMaxBytes, validateUrl);
    let sourceTitle;
    if (/html/i.test(contentType)) {
      const html = buffer.toString("utf8");
      sourceTitle = inferCapturedTitle({ html, markdown: capturedHtmlToMarkdown(html, { sourceUrl: url }), sourceUrl: url });
      buffer = (await createOfflineHtml(html, { sourceUrl: url, title: sourceTitle })).buffer;
    }
    const filename = `${referenceFilename((inferTitleFromSource && sourceTitle) || rawBase)}${extensionForResponse(url, contentType)}`;
    const target = await preserveNamedOriginal(snapshotsDir, filename, { buffer });
    return {
      path: path.relative(vault, target).replace(/\\/g, "/"),
      buffer,
      contentType,
      sourceTitle,
      method: "direct-fetch"
    };
  } catch (error) {
    return {
      path: "",
      buffer: null,
      contentType: "",
      method: `snapshot-failed:${error.message}`
    };
  }
}

async function copyExplicitImages({ vault, target, rawBase, imageInputs, shouldMirrorImages, fetchMaxBytes, validateUrl }) {
  const explicitImages = [];
  if (imageInputs.length === 0) return explicitImages;
  const assetDir = path.join(vault, "references", "assets", rawBase);
  await fs.mkdir(assetDir, { recursive: true });
  for (const image of imageInputs) {
    if (/^https?:\/\//i.test(image) && shouldMirrorImages) {
      try {
        const { buffer, contentType } = await fetchBuffer(image, fetchMaxBytes, validateUrl);
        const basename = `${slugify(path.basename(new URL(image).pathname) || "image")}${guessImageExtension(image, contentType)}`;
        const copied = path.join(assetDir, basename);
        await fs.writeFile(copied, buffer);
        const relative = portableAssetReference(path.relative(path.dirname(target), copied));
        explicitImages.push(`![${basename}](${relative})`);
        continue;
      } catch {
        explicitImages.push(`![${path.basename(image)}](${image})`);
        continue;
      }
    }
    if (/^https?:\/\//i.test(image)) {
      explicitImages.push(`![${path.basename(image)}](${image})`);
      continue;
    }
    const resolved = path.resolve(image);
    if (!(await exists(resolved))) {
      explicitImages.push(`- Missing local image: \`${image}\``);
      continue;
    }
    const copied = path.join(assetDir, path.basename(resolved));
    await fs.copyFile(resolved, copied);
    const relative = portableAssetReference(path.relative(path.dirname(target), copied));
    explicitImages.push(`![${path.basename(resolved)}](${relative})`);
  }
  return explicitImages;
}

export async function materializeEmbeddedAssets({ vault, notePath, rawBase, markdown, assets }) {
  if (!assets.length) return { markdown, copied: 0, images: [], written: [] };
  const assetDir = path.join(vault, "references", "assets", rawBase);
  await fs.mkdir(assetDir, { recursive: true });
  const used = new Set();
  const images = [];
  const parts = splitMarkdownCode(markdown);
  let copied = 0;
  const written = [];
  for (const [index, asset] of assets.entries()) {
    if (!asset?.buffer) continue;
    const basename = uniqueAssetName(safeAssetName(asset.name || `asset-${index + 1}.bin`), used);
    const target = path.join(assetDir, basename);
    await fs.writeFile(target, asset.buffer);
    const relative = portableAssetReference(path.relative(path.dirname(notePath), target));
    const references = [...new Set([asset.reference, ...(Array.isArray(asset.references) ? asset.references : [])].filter(Boolean).map(String))];
    let referencedInCapture = false;
    for (const part of parts) if (!part.code) {
      for (const reference of references) if (part.text.includes(reference)) {
        referencedInCapture = true;
        part.text = part.text.split(reference).join(relative);
      }
    }
    if (!referencedInCapture) images.push(isImageFilename(basename) ? `![${basename}](${relative})` : `- [${basename}](${relative})`);
    written.push({
      name: basename,
      target,
      relative,
      bytes: asset.buffer.length,
      page: Number(asset.page || 0),
      id: String(asset.id || path.basename(basename, path.extname(basename))),
      alt: String(asset.alt || basename),
      status: String(asset.status || "extracted-from-source")
    });
    copied += 1;
  }
  await updateEmbeddedImageIndex({ vault, notePath, rawBase, written });
  return { markdown: parts.map((part) => part.text).join(""), copied, images, written };
}

async function updateEmbeddedImageIndex({ vault, notePath, rawBase, written }) {
  const images = written.filter((item) => isImageFilename(item.name));
  if (!images.length) return;
  const assetDir = path.join(vault, "references", "assets", rawBase);
  const indexFile = path.join(assetDir, "image-index.json");
  let current = { source_note: path.relative(vault, notePath).replace(/\\/g, "/"), images: [] };
  try {
    const parsed = JSON.parse(await fs.readFile(indexFile, "utf8"));
    if (parsed && typeof parsed === "object") current = { ...current, ...parsed, images: Array.isArray(parsed.images) ? parsed.images : [] };
  } catch {}
  const byPath = new Map(current.images.map((item) => [String(item?.local_path || ""), item]).filter(([key]) => key));
  for (const item of images) {
    const localPath = path.relative(vault, item.target).replace(/\\/g, "/");
    byPath.set(localPath, {
      id: item.id,
      page: item.page || undefined,
      alt: item.alt,
      local_path: localPath,
      local_note_path: item.relative,
      bytes: item.bytes,
      status: item.status
    });
  }
  const indexed = [...byPath.values()].map((item, index) => ({ ...item, index: index + 1 }));
  await fs.writeFile(indexFile, `${JSON.stringify({
    ...current,
    source_note: path.relative(vault, notePath).replace(/\\/g, "/"),
    generated_at: new Date().toISOString(),
    images: indexed
  }, null, 2)}\n`, "utf8");
}

async function localImageAttachmentFailures(notePath, markdown) {
  const references = [];
  const content = markdownOutsideCode(String(markdown));
  for (const match of content.matchAll(/!\[[^\]]*\]\(\s*(?:<([^>]+)>|([^\s)]+))(?:\s+["'][^"']*["'])?\s*\)/g)) {
    references.push(match[1] || match[2] || "");
  }
  for (const match of content.matchAll(/<img\b[^>]*\bsrc\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s>]+))/gi)) {
    references.push(match[1] || match[2] || match[3] || "");
  }
  const failures = [];
  for (const value of [...new Set(references)]) {
    const target = localAttachmentTarget(value);
    if (!target) continue;
    const resolved = path.resolve(path.dirname(notePath), target);
    if (!(await exists(resolved))) failures.push(target);
  }
  return failures;
}

function localAttachmentTarget(value) {
  const trimmed = String(value || "").trim();
  if (!trimmed || /^(?:https?:|data:|#|\/)/i.test(trimmed)) return "";
  const withoutAnchor = trimmed.split("#")[0].split("?")[0];
  try {
    return decodeURIComponent(withoutAnchor).replace(/\\/g, "/");
  } catch {
    return withoutAnchor.replace(/\\/g, "/");
  }
}

function portableAssetReference(value) {
  return String(value || "")
    .replace(/\\/g, "/")
    .split("/")
    .map((segment) => segment === "." || segment === ".." ? segment : encodeURIComponent(segment))
    .join("/");
}

async function mirrorMarkdownImages({ vault, notePath, noteSlug, markdown, fetchMaxBytes, validateUrl }) {
  const assetDir = path.join(vault, "references", "assets", noteSlug);
  await fs.mkdir(assetDir, { recursive: true });
  let copied = 0;
  const failures = [];
  const replaced = [];
  let index = 0;
  if (!/!\[[^\]]*\]\(https?:\/\//i.test(markdown)) return { markdown, copied, failures, replaced };
  const parts = splitMarkdownCode(markdown);
  const rewritten = await Promise.all(parts.map((part) => part.code ? part.text : replaceAsync(part.text, /!\[([^\]]*)\]\((https?:\/\/[^)\s]+)(?:\s+"[^"]*")?\)/gi, async (full, alt, url) => {
    index += 1;
    try {
      const { buffer, contentType } = await fetchBuffer(url, fetchMaxBytes, validateUrl);
      const basename = `${String(index).padStart(2, "0")}-${slugify(alt || "image")}${guessImageExtension(url, contentType)}`;
      const target = path.join(assetDir, basename);
      await fs.writeFile(target, buffer);
      const relative = portableAssetReference(path.relative(path.dirname(notePath), target));
      copied += 1;
      replaced.push(url);
      return `![${alt || basename}](${relative})`;
    } catch (error) {
      failures.push({ url, error: error.message });
      return full;
    }
  })));
  return { markdown: rewritten.join(""), copied, failures, replaced };
}

async function fetchBuffer(url, maxBytes = DEFAULT_FETCH_BYTES, validateUrl = null) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 30000);
  try {
    let currentUrl = url;
    let response = null;
    for (let redirects = 0; redirects <= 5; redirects += 1) {
      if (validateUrl) await validateUrl(currentUrl);
      response = await fetch(currentUrl, {
        headers: { "user-agent": "Mozilla/5.0 (My Wiki Local Capture)" },
        redirect: "manual",
        signal: controller.signal
      });
      if (![301, 302, 303, 307, 308].includes(response.status)) break;
      const location = response.headers.get("location");
      if (!location) throw new Error(`Redirect ${response.status} has no location`);
      currentUrl = new URL(location, currentUrl).href;
      if (redirects === 5) throw new Error("Too many redirects");
    }
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const declared = Number(response.headers.get("content-length") || 0);
    if (declared > maxBytes) throw new Error(`Response exceeds ${maxBytes} bytes`);
    const buffer = Buffer.from(await response.arrayBuffer());
    if (buffer.length > maxBytes) throw new Error(`Response exceeds ${maxBytes} bytes`);
    return { buffer, contentType: response.headers.get("content-type") || "" };
  } finally {
    clearTimeout(timeout);
  }
}

function contentFromSnapshot(snapshot, sourceType, sourceUrl = "") {
  if (!snapshot?.buffer) return originalFileNotice(snapshot?.path);
  const contentType = snapshot.contentType || "";
  if (/html/i.test(contentType) || /webpage|html/i.test(sourceType)) {
    return capturedHtmlToMarkdown(snapshot.buffer.toString("utf8"), { sourceUrl });
  }
  if (/^(?:text\/|application\/(?:json|xml))/i.test(contentType) || /markdown|text|json|xml/i.test(sourceType)) {
    return snapshot.buffer.toString("utf8").trim();
  }
  return originalFileNotice(snapshot.path);
}

export function capturedHtmlToMarkdown(html, { sourceUrl = "" } = {}) {
  const isWechat = isWechatArticle(html, sourceUrl);
  const scoped = isWechat ? extractHtmlElementById(html, "js_content") || String(html) : String(html);
  const structured = protectWebMarkdownStructure(scoped, flattenCapturedHtml);
  const markdown = flattenCapturedHtml(structured.html);
  return structured.restore(isWechat ? trimWechatMarkdownFooter(markdown, structured.restore) : markdown);
}

function flattenCapturedHtml(html) {
  const labelText = (value) => value.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
  const cleaned = html
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<(script|style|svg|noscript|template)\b[^>]*>[\s\S]*?<\/\1>/gi, "")
    .replace(/<img\b[^>]*>/gi, (tag) => {
      const attributes = htmlAttributes(tag);
      const source = attributes.src || attributes["data-src"];
      return source ? `\n![](${source})\n` : "";
    })
    .replace(/<a\b[^>]*\bhref\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s>]+))[^>]*>([\s\S]*?)<\/a>/gi, (_, a, b, c, label) => `[${labelText(label)}](${a || b || c})`)
    .replace(/<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1>/gi, (_, level, value) => `\n${"#".repeat(Number(level))} ${labelText(value)}\n`)
    .replace(/<li\b[^>]*>([\s\S]*?)<\/li>/gi, (_, value) => `\n- ${labelText(value)}`)
    .replace(/<(?:p|div|section|article|main|header|footer|tr|blockquote)\b[^>]*>/gi, "\n")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/[^>]+>/g, "\n")
    .replace(/<[^>]+>/g, " ");
  return decodeHtmlEntities(cleaned)
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n[ \t]+/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function isWechatArticle(html, sourceUrl) {
  let hostname = "";
  try {
    hostname = new URL(sourceUrl).hostname.toLowerCase();
  } catch {}
  return hostname === "mp.weixin.qq.com" || (/\bid\s*=\s*["']js_content["']/i.test(String(html)) && /rich_media_content/i.test(String(html)));
}

function extractHtmlElementById(html, id) {
  const source = String(html || "");
  const escapedId = String(id).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const opening = new RegExp(`<([a-z][\\w:-]*)\\b[^>]*\\bid\\s*=\\s*(?:"${escapedId}"|'${escapedId}'|${escapedId}(?=\\s|>))[^>]*>`, "i").exec(source);
  if (!opening) return "";
  const tagName = opening[1];
  const start = opening.index + opening[0].length;
  const tokens = new RegExp(`<\\/?${tagName}\\b[^>]*>`, "gi");
  tokens.lastIndex = start;
  let depth = 1;
  for (let token = tokens.exec(source); token; token = tokens.exec(source)) {
    if (/^<\//.test(token[0])) depth -= 1;
    else if (!/\/>$/.test(token[0])) depth += 1;
    if (depth === 0) return source.slice(start, token.index);
  }
  return "";
}

function trimWechatMarkdownFooter(markdown, restore) {
  const source = String(markdown || "").trim();
  const markers = [
    /^推荐阅读\s*$/gm,
    /^👇\s*点个\s*$/gm,
    /^微信扫一扫可打开此内容[，,]?\s*$/gm
  ];
  const cuts = markers.flatMap((pattern) => Array.from(source.matchAll(pattern), (match) => match.index)).sort((a, b) => a - b);
  if (!cuts.length) return source;
  // Protected blocks count toward the threshold but their own text is not page chrome.
  const threshold = Math.floor(restore(source).length * 0.6);
  const cut = cuts.find((index) => restore(source.slice(0, index)).length >= threshold);
  return source.slice(0, cut).trim();
}

function stripTags(value) {
  return decodeHtmlEntities(String(value).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim());
}

function decodeHtmlEntities(value) {
  const named = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
  return String(value).replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (full, entity) => {
    if (entity[0] === "#") {
      const hex = entity[1]?.toLowerCase() === "x";
      const code = Number.parseInt(entity.slice(hex ? 2 : 1), hex ? 16 : 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : full;
    }
    return named[entity.toLowerCase()] ?? full;
  });
}

function extensionForResponse(url, contentType = "") {
  if (/pdf/i.test(contentType) || /\.pdf(?:$|\?)/i.test(url)) return ".pdf";
  if (/json/i.test(contentType) || /\.json(?:$|\?)/i.test(url)) return ".json";
  return ".html";
}

function guessImageExtension(url, contentType = "") {
  const fromType = contentType.match(/image\/([a-z0-9.+-]+)/i)?.[1];
  if (fromType) return `.${fromType.replace("jpeg", "jpg")}`;
  const fromPath = new URL(url).pathname.match(/\.([a-z0-9]+)$/i)?.[1];
  return fromPath ? `.${fromPath}` : ".img";
}

function contentTypeForExtension(extension) {
  const ext = String(extension).toLowerCase();
  if ([".md", ".markdown", ".txt", ".csv"].includes(ext)) return "text/plain";
  if ([".html", ".htm"].includes(ext)) return "text/html";
  if (ext === ".json") return "application/json";
  if (ext === ".xml") return "application/xml";
  if (ext === ".pdf") return "application/pdf";
  return "application/octet-stream";
}

function safeAssetName(value) {
  return path.basename(String(value || "asset.bin")).replace(/[<>:"/\\|?*\u0000-\u001f]/g, "-").slice(0, 160) || "asset.bin";
}

function uniqueAssetName(value, used) {
  const extension = path.extname(value);
  const stem = path.basename(value, extension);
  let candidate = value;
  let index = 2;
  while (used.has(candidate.toLowerCase())) candidate = `${stem}-${index++}${extension}`;
  used.add(candidate.toLowerCase());
  return candidate;
}

function isImageFilename(value) {
  return /\.(?:png|jpe?g|gif|webp|bmp|tiff?|svg)$/i.test(value);
}

function originalFileNotice(snapshotPath = "") {
  return snapshotPath
    ? `The original source file is preserved at \`${snapshotPath}\`. Read the original during knowledge maintenance.`
    : "Add source content here.";
}

async function replaceAsync(text, pattern, replacer) {
  const matches = [];
  text.replace(pattern, (...args) => {
    matches.push(args);
    return args[0];
  });
  const results = await Promise.all(matches.map((args) => replacer(...args)));
  let index = 0;
  return text.replace(pattern, () => results[index++]);
}
