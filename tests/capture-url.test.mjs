import assert from "node:assert/strict";
import test from "node:test";
import { parseCaptureUrlInput } from "../assets/dashboard/src/capture-url.js";

const url = "https://xhslink.cn/o/AVkLbta5qHt";

test("share text extracts one HTTP(S) URL without promoting promotional text to a title", () => {
  for (const input of [
    `AI根本无记忆 一条视频搞懂上下文窗口 AI根本无记忆！... ${url} 戳【小红书】围观这篇内容！`,
    `分享内容\n${url}\n戳【小红书】围观这篇内容！`,
    `点击：${url}。欢迎阅读`,
    `【${url}】`, `<${url}>`, `[视频](${url})`, `“${url}”`, `'${url}'`,
    `点击 ${url},`, `点击 ${url}...`
  ]) assert.equal(parseCaptureUrlInput(input).url, url, input);
});

test("bare URLs retain authentication query tokens, Unicode and valid punctuation", () => {
  for (const input of [url, "https://www.xiaohongshu.com/explore/123?xsec_token=ab%2Bcd%3D&xsec_source=pc_share#detail", "https://example.com/中文路径?q=一,二&next=https://other.example/path", "https://example.com/a_(b)", "https://example.com/?q=what?!", "https://example.com/it's-a-note"])
    assert.equal(parseCaptureUrlInput(input).url, input);
  assert.equal(parseCaptureUrlInput("参考 [页面](https://example.com/a_(b))。").url, "https://example.com/a_(b)");
});

test("repeated links deduplicate, distinct links require a choice, and invalid input does not guess", () => {
  assert.equal(parseCaptureUrlInput(`${url} 再分享 ${url}`).url, url);
  const multiple = parseCaptureUrlInput(`${url}\nhttps://example.com/article`);
  assert.equal(multiple.error, "multiple-urls");
  assert.equal(multiple.url, "");
  assert.deepEqual(multiple.candidates, [url, "https://example.com/article"]);
  for (const input of ["没有链接的内容", "ftp://example.com/test", "javascript:alert(1)", "", null]) assert.equal(parseCaptureUrlInput(input).error, "missing-url");
  assert.equal(parseCaptureUrlInput("https://").error, "invalid-url");
  assert.equal(parseCaptureUrlInput("x".repeat(32769)).error, "input-too-long");
});

test("extraction leaves private-network and credential checks to the unchanged server validator", () => {
  assert.equal(parseCaptureUrlInput("网址 http://127.0.0.1/private").url, "http://127.0.0.1/private");
  assert.equal(parseCaptureUrlInput("网址 https://name:secret@example.com/").url, "https://name:secret@example.com/");
});
