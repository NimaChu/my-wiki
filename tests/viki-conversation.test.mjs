import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import { conversationExportBundle, conversationFilename, conversationNoteBundle, conversationToMarkdown } from "../assets/dashboard/src/viki-conversation.js";

test("Viki exports a complete Markdown conversation with evidence and images", () => {
  const markdown = conversationToMarkdown({
    title: "Agent knowledge",
    messages: [
      { role: "user", content: "What is My Wiki?" },
      {
        role: "assistant",
        content: "An evidence-backed knowledge workspace.",
        images: [{ path: "references/assets/graph.png", caption: "Knowledge graph" }],
        sources: [
          { path: "references/sources/my-wiki.md", title: "My Wiki README" },
          { path: "https://example.com/research", title: "External research", type: "web" }
        ]
      }
    ]
  });
  assert.match(markdown, /^# Agent knowledge/m);
  assert.match(markdown, /^## User$/m);
  assert.match(markdown, /^## Viki$/m);
  assert.match(markdown, /!\[Knowledge graph\]\(references\/assets\/graph\.png\)/);
  assert.match(markdown, /My Wiki README \(`references\/sources\/my-wiki\.md`\)/);
  assert.match(markdown, /\[External research\]\(https:\/\/example\.com\/research\)/);
  assert.equal(conversationFilename('A/B: "chat"'), "A-B- -chat-.md");
});

test("Viki switches image conversations to a portable Markdown ZIP manifest", () => {
  const bundle = conversationExportBundle({
    title: "Visual answer",
    messages: [{
      role: "assistant",
      content: "See the evidence.",
      images: [
        { path: "references/assets/session/diagram one.png", caption: "Diagram" },
        { path: "references/assets/session/diagram one.png", caption: "Duplicate" }
      ]
    }]
  });
  assert.equal(bundle.archiveFilename, "Visual answer.zip");
  assert.deepEqual(bundle.images, [{
    path: "references/assets/session/diagram one.png",
    archivePath: "images/001-diagram-one.png",
    type: "vault"
  }]);
  assert.match(bundle.markdown, /!\[Diagram\]\(images\/001-diagram-one\.png\)/);
});

test("Viki exports answers and relative images into a quick note", () => {
  const bundle = conversationNoteBundle({
    title: "Fallback title",
    messages: [
      { role: "user", content: "How does My Wiki work?" },
      { role: "assistant", content: "It preserves evidence.", images: [{ path: "references/assets/flow.png", caption: "Flow" }] },
      { role: "user", content: "What about sharing?" },
      { role: "assistant", content: "Export a galaxy." }
    ]
  });
  assert.equal(bundle.title, "How does My Wiki work?");
  assert.match(bundle.markdown, /^# How does My Wiki work\?$/m);
  assert.match(bundle.markdown, /It preserves evidence\./);
  assert.match(bundle.markdown, /^## What about sharing\?$/m);
  assert.doesNotMatch(bundle.markdown, /^## User$/m);
  assert.deepEqual(bundle.images, [{ path: "references/assets/flow.png", archivePath: "assets/001-flow.png", type: "vault" }]);
  assert.match(bundle.markdown, /!\[Flow\]\(assets\/001-flow\.png\)/);
});

test("Viki makes web images portable in conversation and note exports", () => {
  const conversation = {
    title: "Current chart",
    messages: [{
      role: "assistant",
      content: "Current data.",
      images: [{ path: "https://cdn.example.com/chart.jpg", caption: "Chart", type: "web" }]
    }]
  };
  const exported = conversationExportBundle(conversation);
  const note = conversationNoteBundle(conversation);
  assert.deepEqual(exported.images, [{ path: "https://cdn.example.com/chart.jpg", archivePath: "images/001-chart.jpg", type: "web" }]);
  assert.deepEqual(note.images, [{ path: "https://cdn.example.com/chart.jpg", archivePath: "assets/001-chart.jpg", type: "web" }]);
  assert.match(exported.markdown, /!\[Chart\]\(images\/001-chart\.jpg\)/);
  assert.match(note.markdown, /!\[Chart\]\(assets\/001-chart\.jpg\)/);
});

test("Markdown editor image toolbar opens a real file picker", async () => {
  const component = await readFile(new URL("../assets/dashboard/src/MarkdownLiveEditor.tsx", import.meta.url), "utf8");
  assert.match(component, /imageItem\.onRun = \(\) => imageInputRef\.current\?\.click\(\)/);
  assert.match(component, /type="file"[\s\S]*accept="image\/png/);
  assert.match(component, /addBlockTypeCommand\.key/);
});

test("Viki conversation history owns its wheel-scrolling region", async () => {
  const component = await readFile(new URL("../assets/dashboard/src/Viki.tsx", import.meta.url), "utf8");
  const styles = await readFile(new URL("../assets/dashboard/src/styles.css", import.meta.url), "utf8");
  assert.match(component, /viki-session-list" onWheel=\{\(event\) => event\.stopPropagation\(\)\}/);
  assert.match(styles, /\.viki-session-menu\s*\{[\s\S]*grid-template-rows: auto minmax\(0, 1fr\)/);
  assert.match(styles, /\.viki-session-list\s*\{[\s\S]*overscroll-behavior: contain/);
});

test("Viki header icon buttons expose immediate localized tooltips", async () => {
  const component = await readFile(new URL("../assets/dashboard/src/Viki.tsx", import.meta.url), "utf8");
  const styles = await readFile(new URL("../assets/dashboard/src/styles.css", import.meta.url), "utf8");
  for (const label of ["l.history", "l.newConversation", "l.exportConversation", "l.close"]) {
    assert.match(component, new RegExp(`data-tooltip=\\{${label.replace(".", "\\.")}\\}`));
  }
  assert.match(component, /data-tooltip=\{`\$\{l\.webSearch\}:/);
  assert.match(component, /data-tooltip=\{`\$\{l\.pet\}:/);
  assert.match(styles, /\.viki-icon-tooltip::after\s*\{[\s\S]*content: attr\(data-tooltip\)/);
  assert.match(styles, /\.viki-icon-tooltip:hover::after/);
  assert.match(styles, /\.viki-icon-tooltip::after\s*\{[\s\S]*bottom: calc\(100% \+ 7px\)/);
  assert.doesNotMatch(styles, /top: calc\(100% \+ 7px\)/);
  assert.match(styles, /\.viki-panel\s*\{[\s\S]*?overflow: visible/);
  assert.doesNotMatch(component, /<div className="viki-identity">\s*<span className="viki-avatar">/);
  assert.match(styles, /\.viki-pet\s*\{[\s\S]*?overflow: hidden/);
  assert.match(component, /<div className="viki-identity">[\s\S]*?<strong>Viki<\/strong>/);
  assert.doesNotMatch(component, /conversation\?\.title \|\| l\.companion/);
  assert.match(component, /className="viki-agent-toggle"/);
  assert.match(component, /className="viki-agent-menu"/);
  assert.match(component, /fullscreen \? <Minimize2/);
  assert.match(component, /className=\{`viki-fullscreen-sidebar/);
  assert.match(component, /className="viki-composer-toolbar"/);
  assert.match(component, /GalaxyScopePicker/);
  assert.match(component, /galaxies: string\[\]/);
  assert.match(styles, /\.viki-panel\.is-fullscreen\s*\{[\s\S]*grid-template-columns: 268px minmax\(0, 1fr\)/);
  assert.match(styles, /\.viki-panel\.is-fullscreen \.viki-conversation > \*/);
});

test("Viki full screen uses composer controls and per-conversation sidebar actions", async () => {
  const component = await readFile(new URL("../assets/dashboard/src/Viki.tsx", import.meta.url), "utf8");
  const styles = await readFile(new URL("../assets/dashboard/src/styles.css", import.meta.url), "utf8");
  assert.match(component, /<div className="viki-composer-toolbar-left">[\s\S]*GalaxyScopePicker[\s\S]*viki-composer-web-toggle/);
  assert.match(component, /<div className="viki-composer-toolbar-right">[\s\S]*viki-agent-picker is-full/);
  assert.match(component, /!fullscreen && pets\.length \? \([\s\S]*className="viki-pet-picker"/);
  assert.match(component, /!fullscreen \? <button[\s\S]*aria-label=\{l\.newConversation\}/);
  assert.match(component, /!fullscreen \? <div className="viki-export-picker">/);
  assert.match(component, /className="viki-session-actions"[\s\S]*exportConversationLocally\(item\)[\s\S]*exportConversationToNote\(item\)[\s\S]*className="viki-session-delete"/);
  assert.match(styles, /\.viki-composer-toolbar-left,[\s\S]*\.viki-composer-toolbar-right/);
  assert.match(styles, /\.viki-composer > button\s*\{[\s\S]*grid-row: 2/);
  assert.match(styles, /\.viki-composer-toolbar \.viki-agent-picker\s*\{[\s\S]*width: max-content;[\s\S]*max-width: min\(420px, 44vw\)/);
});

test("Viki compact controls keep the requested order and open the pet menu to the right", async () => {
  const component = await readFile(new URL("../assets/dashboard/src/Viki.tsx", import.meta.url), "utf8");
  const styles = await readFile(new URL("../assets/dashboard/src/styles.css", import.meta.url), "utf8");
  const status = component.slice(component.indexOf('<div className="viki-status">'), component.indexOf('<div className="viki-header-selections">'));
  assert.ok(status.indexOf("aria-label={l.newConversation}") < status.indexOf('className="viki-session-picker"'));
  assert.doesNotMatch(status, /viki-web-toggle|GalaxyScopePicker|viki-agent-picker/);
  assert.doesNotMatch(component, /fullscreen \? <div className="viki-composer-toolbar"/);
  const composer = component.slice(component.indexOf('<div className="viki-composer">'));
  assert.ok(composer.indexOf("<GalaxyScopePicker") < composer.indexOf("viki-composer-web-toggle"));
  assert.ok(composer.indexOf("viki-composer-web-toggle") < composer.indexOf("viki-agent-picker"));
  assert.match(styles, /\.viki-pet-menu\s*\{[\s\S]*top: 0;[\s\S]*left: calc\(100% \+ 8px\)/);
});

test("Viki model menu selects actual models directly with keyboard and scroll support", async () => {
  const component = await readFile(new URL("../assets/dashboard/src/Viki.tsx", import.meta.url), "utf8");
  const styles = await readFile(new URL("../assets/dashboard/src/styles.css", import.meta.url), "utf8");
  assert.doesNotMatch(component, /<AgentModelOptions|<select/);
  assert.match(component, /className="viki-agent-menu" role="menu"/);
  assert.match(component, /role="menuitemradio"/);
  assert.match(component, /aria-checked=\{item\.id === modelSelection\.selected\}/);
  assert.match(component, /const requestModel = modelSelection\.selected/);
  assert.match(component, /event\.key === "Escape"[\s\S]*event\.stopPropagation\(\)/);
  assert.match(component, /event\.key === "ArrowDown"/);
  assert.match(styles, /\.viki-agent-menu\s*\{[^}]*overflow-y: auto;[^}]*overscroll-behavior: contain;/);
});

test("Viki restores Agent selections without discarding temporarily undiscovered models", async () => {
  const component = await readFile(new URL("../assets/dashboard/src/Viki.tsx", import.meta.url), "utf8");
  const api = await readFile(new URL("../assets/dashboard/src/api.ts", import.meta.url), "utf8");
  assert.match(component, /localApi\.agentPreferences\(\)/);
  assert.match(component, /localApi\.saveAgentPreferences\(\{ viki:/);
  assert.match(component, /return models\[provider\] \|\| ""/);
  assert.match(component, /savedModel/);
  assert.match(api, /\/api\/v1\/agent\/preferences/);
});

test("Viki renders assistant Markdown with GFM tables", async () => {
  const component = await readFile(new URL("../assets/dashboard/src/Viki.tsx", import.meta.url), "utf8");
  const renderer = await readFile(new URL("../assets/dashboard/src/VikiMarkdown.tsx", import.meta.url), "utf8");
  const styles = await readFile(new URL("../assets/dashboard/src/styles.css", import.meta.url), "utf8");
  assert.match(component, /lazy\(\(\) => import\("\.\/VikiMarkdown"\)\)/);
  assert.match(renderer, /import ReactMarkdown from "react-markdown"/);
  assert.match(renderer, /remarkPlugins=\{\[remarkGfm, remarkMath\]\}/);
  assert.match(renderer, /table: \(\{ children \}\) => <div className="viki-table-scroll">/);
  assert.doesNotMatch(component, /block\.replace\(\/\\n\/g, " "\)/);
  assert.match(styles, /\.viki-table-scroll table\s*\{[\s\S]*border-collapse: collapse/);
});

test("Viki renders complete SVG fences in a sandbox without splitting fenced content", async () => {
  const component = await readFile(new URL("../assets/dashboard/src/Viki.tsx", import.meta.url), "utf8");
  const renderer = await readFile(new URL("../assets/dashboard/src/VikiMarkdown.tsx", import.meta.url), "utf8");
  const styles = await readFile(new URL("../assets/dashboard/src/styles.css", import.meta.url), "utf8");
  assert.match(renderer, /language-svg/);
  assert.match(renderer, /language-\(\?:svg\|xml\)/);
  assert.match(renderer, /<iframe title=\{labels\.preview\} sandbox=""/);
  assert.match(renderer, /Content-Security-Policy/);
  assert.match(renderer, /script,foreignObject,iframe,object,embed/);
  assert.match(renderer, /downloadBlob\(new Blob\(\[htmlDocument\]/);
  assert.match(renderer, /canvas\.toBlob/);
  assert.match(renderer, /navigator\.clipboard\.writeText\(svg\)/);
  assert.match(renderer, /setCodeVisible/);
  assert.match(component, /let fence = ""/);
  assert.match(component, /marker\[0\] === fence\[0\]/);
  assert.match(styles, /\.viki-svg-frame iframe\s*\{/);
  assert.match(styles, /\.viki-svg-actions > div\s*\{/);
  assert.match(component, /MAX_STORED_MESSAGE_CHARS = 512 \* 1024/);
  assert.match(component, /content: message\.content\.slice\(0, CONTEXT_MESSAGE_CHARS\)/);
});

test("Viki binds thinking, pause and errors to the selected conversation, including submission", async () => {
  const component = await readFile(new URL("../assets/dashboard/src/Viki.tsx", import.meta.url), "utf8");
  assert.match(component, /const visibleRequest = activeRequest\?\.conversationId === conversation\?\.id/);
  assert.match(component, /const conversationBusy = serviceBusy && requestConversationId === conversation\?\.id/);
  assert.ok(component.indexOf("setActiveRequest(pendingRequest)") < component.indexOf("await localApi.ask("));
  assert.match(component, /\{conversationBusy \? \(\s*<div className="viki-thinking"/);
  assert.match(component, /aria-label=\{conversationBusy \? l\.pause : l\.send\}/);
  assert.match(component, /request\.conversationId !== conversation\.id\) return/);
  assert.match(component, /const failure = complete\.status === "failed" \? answerFailureMessage\(complete\.error, l\) : ""/);
  assert.match(component, /if \(complete\.status === "failed"\) setError\("", request\.conversationId\)/);
  assert.match(component, /DeepSeek API HTTP 402/);
  assert.match(component, /conversationErrors\[conversation\?\.id\]/);
  assert.doesNotMatch(component, /\{busy \? \(\s*<div className="viki-thinking"/);
});

test("background answers do not scroll another conversation or replace its composer draft", async () => {
  const component = await readFile(new URL("../assets/dashboard/src/Viki.tsx", import.meta.url), "utf8");
  assert.match(component, /const question = questions\[conversation\?\.id\]/);
  assert.match(component, /\}, \[visibleDraft, open\]\)/);
  assert.match(component, /\}, \[messages, conversationBusy, open\]\)/);
  assert.match(component, /disabled=\{conversationBusy \|\| !agent\?\.providers/);
  assert.match(component, /title=\{conversationBusy \? l\.pause : serviceBusy \? l\.backgroundBusy : l\.send\}/);
});

test("Viki messages shrink with the panel and scroll wide content inside its own block", async () => {
  const styles = await readFile(new URL("../assets/dashboard/src/styles.css", import.meta.url), "utf8");
  for (const selector of ["viki-panel", "viki-message"]) {
    assert.match(styles, new RegExp(`\\.${selector}\\s*\\{[^}]*grid-template-columns: minmax\\(0, 1fr\\)`));
  }
  for (const selector of ["viki-conversation", "viki-message-body", "viki-table-scroll", "viki-markdown-block"]) {
    assert.match(styles, new RegExp(`\\.${selector}\\s*\\{[^}]*min-width: 0`));
  }
  assert.match(styles, /\.viki-message-body\s*\{[^}]*overflow-wrap: anywhere/);
  assert.doesNotMatch(styles, /\.viki-table-scroll table\s*\{[^}]*min-width: max-content/);
  assert.match(styles, /\.viki-table-scroll\s*\{[^}]*overflow-x: auto/);
  assert.match(styles, /\.viki-message-body pre\s*\{[^}]*overflow-x: auto/);
});
