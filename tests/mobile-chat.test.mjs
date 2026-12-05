import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const read = (file) => readFile(new URL(`../assets/dashboard/src/${file}`, import.meta.url), "utf8");

test("mobile entry mounts chat with on-demand library and notes, without graph or maintenance pollers", async () => {
  const main = await read("main.tsx");
  const mobile = await read("MobileViki.tsx");
  assert.match(main, /return mobile \? <MobileViki[^\n]*: <DashboardApp \/>/);
  assert.match(mobile, /\(hover: none\) and \(pointer: coarse\)/);
  assert.match(mobile, /<Viki language=\{language\} standalone/);
  assert.doesNotMatch(mobile, /localApi\.graph|SettingsMenu|setInterval/);
  assert.match(mobile, /headerActions=\{<WorkspaceActions language=\{language\} onOpenQueue=/);
  assert.match(mobile, /DocumentPreview source=\{\{ kind: "note", path: documentPath \}\}/);
});

test("add knowledge has capture tabs only and reports queued uploads without embedding or polling the queue", async () => {
  const actions = await read("WorkspaceActions.tsx");
  const add = actions.slice(actions.indexOf("function AddKnowledgeDialog("), actions.indexOf("function GalaxyDialog("));
  assert.match(actions, /type AddTab = "link" \| "file" \| "zip";/);
  assert.equal((add.match(/<TabButton /g) || []).length, 3);
  assert.doesNotMatch(add, /setTab\("inbox"\)|loadInbox|localApi\.inbox|inbox-view|setInterval/);
  assert.match(add, /setResult\(\{ queued: true, count: items.length, items \}\)/);
  assert.match(add, /queued \? l.submitted : l.success/);
});

test("mobile maintenance opens the shared queue without loading graph or losing the mounted chat", async () => {
  const mobile = await read("MobileViki.tsx");
  const queue = await read("QueueSummary.tsx");
  const main = await read("main.tsx");
  assert.match(mobile, /onOpenQueue=\{\(\) => setQueueOpen\(true\)\}/);
  assert.match(mobile, /<div inert=\{queueOpen\}>/);
  assert.match(mobile, /className="mobile-maintenance-queue" role="dialog"/);
  assert.match(mobile, /<QueueSummary language=\{language\} onSelect=/);
  assert.doesNotMatch(mobile, /<Graph|<DashboardApp|localApi\.graph|wiki-graph/);
  assert.match(queue, /graph\?: QueueGraph/);
  assert.match(queue, /localApi\.inbox\(\)/);
  assert.match(queue, /window.clearInterval\(timer\)/);
  assert.match(main, /<QueueSummary language=\{language\} graph=\{graph\}/);
});

test("mobile workspace reuses library and notes dialogs above chat and enables conversation export to notes", async () => {
  const actions = await read("WorkspaceActions.tsx");
  const viki = await read("Viki.tsx");
  const css = await read("mobile-chat.css");
  assert.match(actions, /view === "notes" \? <Suspense[^\n]*<QuickNotes/);
  assert.match(actions, /view === "drive" \? <Suspense[^\n]*<OriginalsDrive/);
  assert.match(actions, /my-wiki:open-quick-note/);
  assert.match(viki, /\{headerActions\}/);
  assert.match(viki, /!standalone \|\| headerActions \? <button[^\n]*exportConversationToNote/);
  assert.match(css, /\.viki\.is-standalone \{ z-index: 90; \}/);
  assert.match(css, /\.workspace-action span \{ display: none; \}/);
});

test("mobile chat cannot exit to a hidden dashboard and keeps touch and keyboard navigation", async () => {
  const viki = await read("Viki.tsx");
  const mobile = await read("MobileViki.tsx");
  const css = await read("mobile-chat.css");
  assert.match(viki, /const open = standalone \|\| windowOpen/);
  assert.match(viki, /const fullscreen = standalone \|\| windowFullscreen/);
  assert.match(viki, /if \(!standalone && event.key === "Escape"/);
  assert.match(viki, /if \(!standalone && shouldSubmitVikiComposer/);
  assert.match(viki, /if \(standalone\) return;\s*localApi.pets/);
  assert.match(viki, /role=\{standalone \? "dialog"/);
  assert.match(viki, /setAttribute\("inert", ""\)/);
  assert.match(viki, /removeAttribute\("inert"\)/);
  assert.match(mobile, /window.visualViewport/);
  assert.match(mobile, /removeEventListener\("resize", update\)/);
  assert.match(css, /min-height: 44px; min-width: 44px/);
  assert.match(css, /\.viki-composer textarea\s*\{\s*font-size: 16px/);
  assert.match(css, /env\(safe-area-inset-bottom\)/);
});

test("mobile composer keeps galaxy, web and model controls on one row at every width", async () => {
  const css = await read("mobile-chat.css");
  assert.match(css, /\.viki-composer-toolbar\s*\{\s*flex-wrap: nowrap;/);
  assert.doesNotMatch(css, /flex-wrap: wrap|flex: 1 1 100%/);
  assert.match(css, /\.viki-agent-toggle span\s*\{[^}]*white-space: nowrap;[^}]*text-overflow: ellipsis/);
  assert.match(css, /\.viki-galaxy-picker\s*\{[^}]*min-width: 0/);
});

test("mobile notes give the editor full width and expose a collapsible touch-friendly note list", async () => {
  const notes = await read("QuickNotes.tsx");
  const css = await read("mobile-chat.css");
  const desktop = await read("styles.css");
  assert.match(desktop, /\.quick-notes-header > button\.quick-note-list-toggle \{ display: none; \}/);
  assert.match(notes, /aria-expanded=\{listOpen\} aria-controls=\{listId\}/);
  assert.match(notes, /quick-note-list-backdrop/);
  assert.match(notes, /quick-note-editor" inert=\{listOpen\}/);
  assert.match(notes, /resetEditor\(\{ document: next[^\n]+\n\s*setListOpen\(false\)/);
  assert.match(css, /\.has-mobile-chat \.quick-notes-main \{[^}]*grid-template-columns: minmax\(0, 1fr\)/);
  assert.match(css, /\.has-mobile-chat \.is-list-open \.quick-notes-list/);
});
