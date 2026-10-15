import { constants, promises as fs } from "node:fs";
import path from "node:path";

export function referenceFilename(value, fallback = "Untitled Source") {
  const filename = path.posix.basename(String(value || "").replace(/\\/g, "/"))
    .normalize("NFC").replace(/[<>:"/\\|?*\u0000-\u001f]/g, "-").trim().replace(/[. ]+$/, "") || fallback;
  const extension = /^\.[a-z0-9]{1,12}$/i.test(path.extname(filename)) ? path.extname(filename) : "";
  let stem = path.basename(filename, extension);
  if (/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(stem)) stem = `_${stem}`;
  while (Buffer.byteLength(stem + extension, "utf8") > 200) stem = [...stem].slice(0, -1).join("");
  return `${stem}${extension}`;
}

export async function availableReferencePath(directory, filename) {
  await fs.mkdir(directory, { recursive: true });
  const used = new Set((await fs.readdir(directory)).map((name) => name.normalize("NFC").toLowerCase()));
  const extension = path.extname(filename);
  const stem = path.basename(filename, extension);
  let candidate = filename;
  for (let number = 2; used.has(candidate.normalize("NFC").toLowerCase()); number += 1) {
    candidate = `${stem} (${number})${extension}`;
  }
  return path.join(directory, candidate);
}

export async function preserveNamedOriginal(directory, filename, { file, buffer }) {
  for (;;) {
    const target = await availableReferencePath(directory, referenceFilename(filename));
    try {
      if (file) await fs.copyFile(file, target, constants.COPYFILE_EXCL);
      else await fs.writeFile(target, buffer, { flag: "wx" });
      return target;
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
    }
  }
}
