import assert from "node:assert/strict";
import test from "node:test";
import { Agent, EnvHttpProxyAgent } from "undici";
import { fetchPublicWebResource } from "../scripts/core/public-web.mjs";

test("only server-allowlisted resource hosts use the environment proxy, rechecked after redirects", async (t) => {
  const saved = process.env.HTTPS_PROXY;
  process.env.HTTPS_PROXY = "http://127.0.0.1:7897";
  let proxy;
  t.after(async () => {
    if (saved === undefined) delete process.env.HTTPS_PROXY;
    else process.env.HTTPS_PROXY = saved;
    await proxy?.close();
  });
  const trustedProxyHosts = ["xhslink.cn", ".xhscdn.com"];
  const seen = [];
  const fetcher = async (url, options) => {
    seen.push({ hostname: url.hostname, dispatcher: options.dispatcher });
    if (options.dispatcher instanceof EnvHttpProxyAgent) proxy = options.dispatcher;
    if (url.hostname === "xhslink.cn") return new Response(null, { status: 302, headers: { location: "https://example.com/page" } });
    return new Response("ok", { headers: { "content-type": "text/html" } });
  };
  await fetchPublicWebResource("https://xhslink.cn/o/test", { maxBytes: 8, trustedProxyHosts, fetcher });
  assert.ok(seen[0].dispatcher instanceof EnvHttpProxyAgent);
  assert.ok(seen[1].dispatcher instanceof Agent);
  for (const hostname of ["xhslink.cn.evil.test", "evilxhscdn.com", "example.com"]) {
    await fetchPublicWebResource(`https://${hostname}/`, { maxBytes: 8, trustedProxyHosts, fetcher });
    assert.ok(seen.at(-1).dispatcher instanceof Agent);
  }
  await fetchPublicWebResource("https://sns-video.xhscdn.com/", { maxBytes: 8, trustedProxyHosts, fetcher });
  assert.ok(seen.at(-1).dispatcher instanceof EnvHttpProxyAgent);
  await fetchPublicWebResource("https://xhslink.cn/o/test", { maxBytes: 8, fetcher });
  assert.ok(seen.at(-2).dispatcher instanceof Agent, "arbitrary webpage requests cannot opt into trusted proxy DNS");
  for (const url of ["http://127.0.0.1/", "http://198.18.0.1/", "http://[::1]/"]) {
    await assert.rejects(fetchPublicWebResource(url, { maxBytes: 8, trustedProxyHosts, fetcher }), /Local\/private/);
  }
  await assert.rejects(fetchPublicWebResource("https://xhslink.cn/o/test", {
    maxBytes: 8, trustedProxyHosts, allowedUrl: (url) => url.hostname === "xhslink.cn", fetcher
  }), /host is not allowed/);
});

test("network failures explain proxy DNS blocking and safe error codes without leaking credentials or signed URLs", async () => {
  for (const cause of [new Error("Private addresses are not allowed"), Object.assign(new Error("secret"), { code: "UND_ERR_CONNECT_TIMEOUT" })]) {
    const error = new TypeError("fetch failed https://user:secret@example.com/?token=secret", { cause });
    await assert.rejects(fetchPublicWebResource("https://xhslink.cn/o/test?token=secret", {
      maxBytes: 8, fetcher: async () => { throw error; }
    }), (result) => {
      assert.match(result.message, /xhslink\.cn/);
      assert.match(result.message, cause.code ? /UND_ERR_CONNECT_TIMEOUT/ : /non-public address.*Fake-IP/);
      assert.doesNotMatch(result.message, /secret|token=|user:/);
      assert.equal(result.cause, error);
      return true;
    });
  }
  const controller = new AbortController();
  controller.abort(new Error("Cancelled"));
  await assert.rejects(fetchPublicWebResource("https://example.com/", {
    signal: controller.signal, maxBytes: 8, fetcher: async () => { throw new Error("fetch failed"); }
  }), (error) => error === controller.signal.reason);
});
