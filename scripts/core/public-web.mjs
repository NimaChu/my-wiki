import { lookup } from "node:dns";
import { Agent, EnvHttpProxyAgent, fetch as fetchHttp } from "undici";
import { promises as fs } from "node:fs";
import ipaddr from "ipaddr.js";

export function isPublicAddress(address) {
  try { return ipaddr.process(address).range() === "unicast"; } catch { return false; }
}

export function validatePublicWebUrl(value) {
  const url = new URL(value);
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password
    || !["", "80", "443"].includes(url.port)) throw new Error("Only public HTTP(S) webpages are allowed");
  const hostname = url.hostname.replace(/^\[|\]$/g, "").replace(/\.$/, "").toLowerCase();
  if (hostname === "localhost" || /\.(?:localhost|local|internal)$/.test(hostname)
    || (ipaddr.isValid(hostname) && !isPublicAddress(hostname))) throw new Error("Local/private addresses are not allowed");
  return url;
}

const connectionOptions = { lookup(host, options, callback) {
  lookup(host, { all: true, verbatim: true }, (error, addresses) => {
    if (error) return callback(error);
    if (!addresses.length || addresses.some((item) => !isPublicAddress(item.address))) return callback(new Error("Private addresses are not allowed"));
    if (options.all) callback(null, addresses);
    else callback(null, addresses[0].address, addresses[0].family);
  });
} };
const dispatcher = new Agent({ connect: connectionOptions });
let proxyDispatcher;

function resourceDispatcher(url, trustedProxyHosts) {
  const hostname = url.hostname.toLowerCase();
  // Only server-owned host allowlists may delegate DNS to a configured proxy.
  // Arbitrary webpages still use public-address DNS checks, including redirects.
  if (!trustedProxyHosts.some((host) => host.startsWith(".") ? hostname.endsWith(host) : hostname === host)) return dispatcher;
  if (!(process.env.https_proxy || process.env.HTTPS_PROXY || process.env.http_proxy || process.env.HTTP_PROXY)) return dispatcher;
  proxyDispatcher ||= new EnvHttpProxyAgent({ connect: connectionOptions });
  return proxyDispatcher;
}

function networkError(error, url) {
  const details = [];
  for (let cause = error, depth = 0; cause && depth < 5; cause = cause.cause, depth++) {
    if (cause.message === "Private addresses are not allowed") details.push("DNS resolved to a non-public address (possibly proxy Fake-IP)");
    else if (/^[A-Z][A-Z0-9_]{1,60}$/.test(cause.code || "")) details.push(cause.code);
  }
  return new Error(`Could not fetch ${url.hostname}: ${[...new Set(details)].join(", ") || "network request failed"}`, { cause: error });
}

export async function fetchPublicWebResource(value, { signal, maxBytes, htmlOnly = false, imageOnly = false, fetcher = fetchHttp, userAgent = "My-Wiki/1.0", outputFile = "", onProgress = null, allowedUrl = null, trustedProxyHosts = [] }) {
  let url = validatePublicWebUrl(value);
  for (let redirect = 0; redirect < 5; redirect++) {
    if (allowedUrl && !allowedUrl(url)) throw new Error("Resource host is not allowed");
    let response;
    try {
      response = await fetcher(url, { dispatcher: resourceDispatcher(url, trustedProxyHosts), redirect: "manual", signal,
        headers: { "user-agent": userAgent, accept: outputFile ? "video/mp4,application/octet-stream" : imageOnly ? "image/png,image/jpeg,image/gif,image/webp" : "text/html,text/plain,application/xhtml+xml" } });
    } catch (error) {
      if (signal?.aborted) throw signal.reason || error;
      throw networkError(error, url);
    }
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      const target = response.headers.get("location");
      await response.body?.cancel();
      if (!target) throw new Error("Webpage redirect has no location");
      url = validatePublicWebUrl(new URL(target, url).href);
      continue;
    }
    if (!response.ok) { await response.body?.cancel(); throw new Error(`Webpage HTTP ${response.status}`); }
    const contentType = response.headers.get("content-type") || "";
    const allowed = outputFile ? /^(?:video\/mp4|application\/octet-stream)(?:;|$)/i : imageOnly ? /^image\/(?:png|jpe?g|gif|webp)(?:;|$)/i
      : htmlOnly ? /^(?:text\/html|application\/xhtml\+xml)(?:;|$)/i : /text\/|application\/xhtml/;
    if (!allowed.test(contentType)) {
      await response.body?.cancel(); throw new Error(imageOnly ? "Unsupported offline image type" : htmlOnly ? "The URL must return an HTML webpage" : "Only readable webpages and text are supported");
    }
    if (Number(response.headers.get("content-length") || 0) > maxBytes) {
      await response.body?.cancel(); throw new Error("Webpage exceeds the size limit");
    }
    const bytes = [];
    let size = 0;
    const total = Number(response.headers.get("content-length") || 0);
    let handle;
    try {
      if (outputFile) handle = await fs.open(outputFile, "wx");
      for await (const chunk of response.body || []) {
        size += chunk.length;
        if (size > maxBytes) throw new Error("Webpage exceeds the size limit");
        if (handle) await handle.writeFile(chunk);
        else bytes.push(chunk);
        onProgress?.({ current: size, total });
      }
      if (outputFile && total && size !== total) throw new Error("Incomplete media download");
    } catch (error) {
      await response.body?.cancel().catch(() => {});
      if (handle) { await handle.close(); handle = null; await fs.rm(outputFile, { force: true }); }
      throw error;
    } finally {
      await handle?.close();
    }
    return { url: url.href, buffer: outputFile ? null : Buffer.concat(bytes), bytes: size, contentType };
  }
  throw new Error("Too many webpage redirects");
}
