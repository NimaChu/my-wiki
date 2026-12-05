#!/usr/bin/env node
import { synchronizeReferenceTitle, recoverTitleTransactions } from "./reference-titles.mjs";
import { vaultPath, appendLog } from "./wiki-lib.mjs";
const args = process.argv.slice(2);
const value = (name) => args.includes(name) ? args[args.indexOf(name) + 1] || "" : "";
const vault = vaultPath();
await recoverTitleTransactions(vault);
const result = await synchronizeReferenceTitle({ vault, sourcePath: value("--source"), title: value("--title"), apply: args.includes("--apply") });
if (args.includes("--apply") && result.changed) await appendLog(`RETITLE_REFERENCE source=${JSON.stringify(result.sourcePath)} original=${JSON.stringify(result.originalPath)} title=${JSON.stringify(result.title)}`, vault);
console.log(JSON.stringify(result, null, 2));
