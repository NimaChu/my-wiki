import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const read = (file) => readFile(new URL(`../assets/dashboard/src/${file}`, import.meta.url), "utf8");

test("desktop library replaces only the graph surface and preserves the mounted graph and Viki", async () => {
  const main = await read("main.tsx");
  const actions = await read("WorkspaceActions.tsx");
  assert.match(main, /<WorkspaceActions language=\{language\} libraryHost=\{libraryHost\} onLibraryOpenChange=\{setLibraryOpen\}/);
  assert.match(main, /<div className="graph-content" hidden=\{libraryOpen\}>/);
  assert.match(main, /<div className="library-stage" ref=\{setLibraryHost\} hidden=\{!libraryOpen\}/);
  assert.match(main, /<aside className="right-panel">/);
  assert.match(main, /<Viki language=\{language\} onOpenDocument=\{openVikiDocument\}/);
  assert.match(actions, /createPortal\(drive, libraryHost\)/);
  assert.match(actions, /embedded=\{Boolean\(libraryHost\)\}/);
  assert.match(actions, /libraryHost && current === "drive" \? null : "drive"/);
  assert.match(actions, /returnToGraph = Boolean\(libraryHost\) && view === "drive"/);
  assert.match(actions, /t\(returnToGraph \? "knowledgeGraph" : "documentCenter"\)/);
  assert.match(actions, /<span>\{destination\}<\/span>/);
  assert.match(main, /: graphScope === "local" \? t\("neighbors"\) : null/);
  assert.match(main, /\{layerTitle && <strong>\{layerTitle\}<\/strong>\}/);
});

test("embedded library is a region while mobile retains its modal and nested dialogs own Escape", async () => {
  const library = await read("OriginalsDrive.tsx");
  const mobile = await read("MobileViki.tsx");
  const css = await read("originals-drive.css");
  assert.match(library, /embedded = false/);
  assert.match(library, /role=\{embedded \? "region" : "dialog"\}/);
  assert.match(library, /aria-modal=\{embedded \? undefined : true\}/);
  assert.match(library, /return embedded \? content : createPortal\(content, document.body\)/);
  assert.match(library, /length > \(embedded \? 0 : 1\)/);
  assert.match(library, /event.target.closest\("\.viki"\)/);
  assert.doesNotMatch(mobile, /libraryHost=/);
  assert.match(css, /\.originals-drive\.is-embedded \{[^}]*position: relative;[^}]*z-index: 0/);
  assert.match(css, /@container \(max-width: 700px\)/);
});

test("galaxy packages and document actions use distinct icon families with descriptive tooltips", async () => {
  const library = await read("OriginalsDrive.tsx");
  assert.match(library, /aria-label=\{zh \? "导入星系"[^\n]*<PackagePlus size=\{17\}/);
  assert.match(library, /aria-label=\{zh \? "导出星系"[^\n]*<PackageOpen size=\{17\}/);
  assert.match(library, /aria-label=\{zh \? "下载选中文件"[^\n]*<FileDown size=\{17\}/);
  assert.match(library, /aria-label=\{zh \? "更新文件版本"[^\n]*<FileUp size=\{17\}/);
  assert.match(library, /导入星系知识包（\.mywiki）/);
  assert.match(library, /导出星系知识包（\.mywiki）/);
});

test("Library and queue archive documents while History restores evidence without resurrecting Concepts", async () => {
  const library = await read("OriginalsDrive.tsx");
  const queue = await read("QueueSummary.tsx");
  const history = await read("DocumentVersions.tsx");
  const api = await read("api.ts");
  assert.match(library, /归档选中文档/);
  assert.match(library, /window.confirm\(zh \? `归档选中的/);
  assert.match(library, /localApi.archiveDocument\(item.path\)/);
  assert.match(queue, /localApi.archiveDocument\(node.path, true\)/);
  assert.doesNotMatch(queue, /localApi.deleteQueueItem/);
  assert.match(queue, /重试逆向蒸馏与归档/);
  assert.match(history, /version.documentArchived/);
  assert.match(history, /localApi.restoreArchivedDocument/);
  assert.match(history, /不直接恢复旧 Concept/);
  assert.match(api, /\/api\/v1\/inbox\/archive/);
  assert.match(api, /\/api\/v1\/drive\/archive\/restore/);
});

test("file hover actions read the extracted Reference while toolbar downloading stays available", async () => {
  const library = await read("OriginalsDrive.tsx");
  const actions = library.slice(library.indexOf("const itemActions"), library.indexOf("const formTitle"));
  assert.match(actions, /setPreview\(item.original/);
  assert.match(actions, /阅读参考文档/);
  assert.match(actions, /<BookOpen size=\{16\}/);
  assert.doesNotMatch(actions, /download\(item.original/);
  assert.match(library, /source=\{\{ kind: "note", path: referencePreview \}\}/);
  assert.match(library, /original.references.length === 1/);
  assert.match(library, /original.references.length > 1/);
  assert.match(library, /referenceChoices.references.map/);
  assert.match(library, /下载选中文件/);
});
