const MAX_INPUT_LENGTH = 32768;
const boundaries = /[<>"`“”‘’（）【】《》「」『』，。！？；：、]/u;

function validUrl(value) {
  try {
    const url = new URL(value);
    return /^https?:$/.test(url.protocol) && Boolean(url.hostname) ? url : null;
  } catch { return null; }
}

function unwrapCandidate(value) {
  let result = value.replace(/[.,;:!?]+$/u, "");
  // Markdown and prose wrappers are not part of a URL; balanced URL parentheses are.
  const pairs = { ")": "(", "]": "[", "}": "{" };
  while (pairs[result.at(-1)]) {
    const close = result.at(-1);
    const open = pairs[close];
    if (result.split(close).length <= result.split(open).length) break;
    result = result.slice(0, -1).replace(/[.,;:!?]+$/u, "");
  }
  return result;
}

export function parseCaptureUrlInput(value) {
  const text = typeof value === "string" ? value.trim() : "";
  const fail = (error, candidates = []) => ({ url: "", candidates, error });
  if (!text) return fail("missing-url");
  if (text.length > MAX_INPUT_LENGTH) return fail("input-too-long");

  // Preserve a bare URL exactly, including query tokens, Unicode paths and punctuation.
  if (/^https?:\/\/\S+$/iu.test(text) && !boundaries.test(text)) {
    return validUrl(text) ? { url: text, candidates: [text], error: "" } : fail("invalid-url");
  }

  const matches = text.match(/https?:\/\/[^\s<>"'`“”‘’（）【】《》「」『』，。！？；：、]+/giu) || [];
  const urls = new Map();
  for (const match of matches) {
    const candidate = unwrapCandidate(match);
    const parsed = validUrl(candidate);
    if (!parsed) return fail("invalid-url");
    if (!urls.has(parsed.href)) urls.set(parsed.href, candidate);
  }
  const candidates = [...urls.values()];
  if (!candidates.length) return fail(/https?:\/\//iu.test(text) ? "invalid-url" : "missing-url");
  if (candidates.length > 1) return fail("multiple-urls", candidates);
  return { url: candidates[0], candidates, error: "" };
}
