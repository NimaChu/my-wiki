# Xiaohongshu video transcription

Paste a public `xhslink.cn`, `xhslink.com` or `xiaohongshu.com` video share link into the existing Add Knowledge URL field. The service queues it immediately in the same extraction lane as document uploads, independently of repair/distillation Agent slots. Ordinary URLs keep their existing webpage capture path.

The field also accepts copied share text containing a URL, including the title and Xiaohongshu promotional suffix. It previews the extracted URL before submission. Repeated copies of the same link are deduplicated; multiple distinct links require the user to select one. Frontend and API use the same parser, and the extracted URL still passes the normal public-network safety checks. The real article/video metadata remains the title source unless the user supplies a title explicitly.

The queue shows URL resolution, original download, audio checks, local speech recognition, evidence checks, Markdown writing, then transcript punctuation and paragraph formatting. The preserved MP4 lives in `references/originals/`; the Reference lives in `references/sources/`. ASR hands formatting to the repair Agent in the independent two-slot repair/distillation lane. Only a validated formatted transcript can proceed to distillation. With Automatic maintenance enabled, distillation is queued automatically; otherwise the validated Reference waits in `inbox`. Missing or repetitive speech or unresolved formatting remain follow-up issues. Formatting retries use preserved speech instead of downloading or recognizing the audio again.

## Punctuation And Paragraphs

Formatting restores punctuation and natural semantic paragraphs instead of exposing two-minute recognition chunks as paragraph boundaries. It must retain every spoken word/character in order, including fillers, repeats, recognition mistakes, technical identifiers, negations and numbers. It does not summarize or silently correct names. Missing-title inference shares the same Agent request. The Agent receives bounded speech batches and adjacent context, not filesystem access to the active vault; only validated output is applied.

The service preserves immutable original ASR text, available recognizer JSON and real segment timestamps under the Reference-owned `references/assets/<base>/asr-<hash>.json`, linked by `transcription_raw` and a SHA-256 checksum. Reports, provenance and the pre-format Reference are retained in that same owned asset directory, included in document history and galaxy exports. The original MP4 is untouched. Existing pipeline-created timestamped video References can be formatted from their preserved text, without rerunning ASR; their evidence records explicitly say `preserved-reference`, not reconstructed recognizer output. Already structured transcripts from other workflows are not automatically rewritten.

Validation requires lexical identity, unchanged number tokens, valid encoding and bounded paragraph sizes. A failed text-integrity attempt has at most one corrective retry; repeated failure preserves the original text and stays repairable. Ambiguous punctuation is recorded with audio chunk IDs and remains follow-up. These gates do not prove semantic correctness: output remains `automatic-unreviewed`, never newly human-verified. Formatting an already processed Reference preserves that workflow state only when no follow-up issues remain.

Paragraph time ranges use real recognizer segments when available and fully matched; otherwise they retain the original coarse chunk interval. No word-level alignment is invented. Restart receipts preserve the selected repair CLI/model and validated batch checkpoints; interrupted work resumes, failed work waits for an explicit retry. Switching models invalidates checkpoints. Source/checksum and concurrent-edit checks prevent applying output to a replaced video or overwriting an intervening Reference edit.

Meaningful source titles are preserved; an explicitly entered title takes precedence for both the Reference and MP4 filename. A missing/generic title such as `小红书视频` is not accepted as a completed title: the transcript remains available but the Reference enters `needs-followup` with `metadata:title-unresolved` and `title_origin: pending`. Audio extraction can still be `complete`; the queue explains that the title needs repair, not that the audio failed.

The configured repair Agent infers a concise descriptive title from the transcript rather than inventing a claimed original title. After repair (or a maintenance Agent's title correction), the service synchronizes placeholder Reference/MP4 filenames, headings, links, library placement and version-history paths. Existing titles and real uploaded filenames are not needlessly renamed. Assets keep their existing owned directory, old evidence URLs resolve through aliases, and a recovery journal preserves pre-change text. Filename collisions use suffixes and never overwrite another upload. Historical evidence bytes and checksums remain unchanged.

Agents operating directly can preview the same operation with `my-wiki retitle --source references/sources/video.md --title "Descriptive title"`, then add `--apply`. This is a deterministic application command, not another Agent invocation.

## Local Dependencies

Install FFmpeg (including ffprobe) using the operating system package manager, and install the cross-platform local Mandarin recognizer:

```sh
uv tool install funasr --with torch --with torchaudio
npm run video:doctor
```

For Apple Silicon, MLX Whisper is an optional alternative:

```sh
uv tool install mlx-whisper
```

The default `MY_WIKI_VIDEO_ASR=auto` prefers an installed MLX Whisper on Apple Silicon, otherwise FunASR Paraformer on CPU. Set `funasr` or `mlx-whisper` explicitly to pin an engine; an installed engine that fails is not silently replaced by another. First use may download speech-recognition models; audio is processed locally and is not sent to a model API or Agent CLI. Configure absolute command paths with `MY_WIKI_FFMPEG_COMMAND`, `MY_WIKI_FFPROBE_COMMAND`, `MY_WIKI_FUNASR_COMMAND`, and `MY_WIKI_MLX_WHISPER_COMMAND` when needed. Paths with spaces are passed as executable paths, never shell commands. Restart the Dashboard after environment changes.

## Boundaries

- First version: public Mandarin videos, up to 60 minutes and 512 MB. The selected original media stream is preserved; it may have lower resolution than the author's upload.
- Only exact Xiaohongshu/share hosts are resolved; media and media redirects must stay on the public XHS CDN. These server-allowlisted hosts honor `HTTP_PROXY` / `HTTPS_PROXY` and `NO_PROXY`, allowing proxies with Fake-IP DNS to resolve the real destination. Direct connections and arbitrary webpage hosts retain public-address DNS checks; private literal URLs, off-allowlist redirects and size limits are still blocked. Network failures report the hostname and a bounded error code, never signed media URLs or proxy credentials.
- The service reads public page metadata, never executes page JavaScript. Login walls, validation challenges, DRM, image-only notes and missing media fail explicitly; descriptions and comment summaries are never substituted for spoken content. Uploading a downloaded MP4 is not yet an alternative supported by the ordinary file extractor.
- Original byte count, valid audio track, container duration, segment coverage, empty/repeated text and encoding integrity are checked. These checks cannot prove semantic accuracy. Transcripts remain labeled automatic and unreviewed, especially for names, numbers, mixed-language technical terms, or silence.
- Two-minute chunks provide approximate time ranges, not forced word alignment. Temporary model outputs support interrupted-job recovery; completed work removes temporary audio. Capture receipts retain the original snapshot and queued-job identity across service restarts to prevent duplicate References.
- Recognizer selection checks executable availability without starting Python/MLX solely for a short `--help` probe. A failed task retains its original, metadata and completed chunks across restarts; submitting the same link retries that task instead of downloading another copy. Failed tasks never automatically loop on service restart.
- Python recognizers may serialize unavailable numeric metrics as bare `NaN` or `Infinity`. The ASR reader normalizes only those unquoted tokens to `null` before strict JSON parsing, preserves transcript strings, and records unavailable-metric counts in checkpoints and extraction diagnostics. This does not establish transcript accuracy; malformed output or a missing/non-string text field still fails explicitly with its audio time range.
- This feature creates a Reference, not a quick-note draft. It does not fabricate a summary, inferred visual content, human verification, or a new knowledge galaxy.
