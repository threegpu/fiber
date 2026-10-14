// What the committed corpus must satisfy. Shared by ingest.mjs (writes it), bundle.mjs (refuses to bundle a
// bad one) and verify.mjs (CI). Imports nothing from them, so none of the three can form a cycle.

import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

export const sha256 = (data) => createHash("sha256").update(data).digest("hex");

/**
 * "@owner/notebook" or "@owner/notebook/2": each segment is lowercase ASCII letters and digits in words joined
 * by single hyphens, never starting or ending with one. Nothing else reaches a URL or the filesystem. With no "_"
 * and no uppercase, folderFor's "__" join is unambiguous and no two names share a folder, even on a
 * case-insensitive filesystem; with no edge or double hyphen, no two share a bundle identifier, and no folder
 * starts with "-" where a shell could read it as a flag.
 */
export const isNotebookName = (name) => typeof name === "string" && /^@[a-z0-9]+(?:-[a-z0-9]+)*\/[a-z0-9]+(?:-[a-z0-9]+)*(\/\d+)?$/.test(name);

export const folderFor = (name) => {
  if (!isNotebookName(name)) throw new Error(`${JSON.stringify(name)} is not a notebook name`);
  return name.replace(/^@/, "").replace(/\//g, "__");
};

function listFiles(dir, prefix = "") {
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) out.push(...listFiles(join(dir, entry.name), `${prefix}${entry.name}/`));
    else out.push(`${prefix}${entry.name}`);
  }
  return out.sort();
}

/** Every vendored byte must match the manifest, and nothing unlisted may sit in a notebook folder. */
export function verifyCorpus(corpusDir) {
  const problems = [];
  const manifestPath = join(corpusDir, "manifest.json");
  if (!existsSync(manifestPath)) return { ok: false, problems: ["manifest.json is missing"] };
  let manifest;
  try {
    manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  } catch {
    return { ok: false, problems: ["manifest.json is not valid JSON"] };
  }
  if (!Array.isArray(manifest?.notebooks)) return { ok: false, problems: ["manifest.json has no notebooks list"] };
  for (const [index, entry] of manifest.notebooks.entries()) {
    // Report, never throw: a bad entry is one problem line and the rest are still checked.
    if (entry === null || typeof entry !== "object" || !Array.isArray(entry.files)) {
      problems.push(`manifest entry ${index} is malformed`);
      continue;
    }
    // Quoted and cut to 80 characters so a hostile manifest cannot forge or flood report lines. Not
    // quoteRemote: integrity.mjs must not import ingest.mjs (imports.test.ts forbids the cycle).
    if (!isNotebookName(entry.name)) {
      problems.push(`${typeof entry.name === "string" ? JSON.stringify(entry.name.slice(0, 80)) : "a non-string name"}: not a notebook name`);
      continue;
    }
    const folder = join(corpusDir, "notebooks", folderFor(entry.name));
    if (!existsSync(folder) || !statSync(folder).isDirectory()) {
      problems.push(`${entry.name}: folder is missing`);
      continue;
    }
    const docPath = join(folder, "document.json");
    if (!existsSync(docPath)) problems.push(`${entry.name}: document.json is missing`);
    else if (sha256(readFileSync(docPath)) !== entry.documentSha256) problems.push(`${entry.name}: document.json does not match its sha256`);
    const expected = new Set(["document.json", "module.js"]);
    const modulePath = join(folder, "module.js");
    if (!existsSync(modulePath)) problems.push(`${entry.name}: module.js is missing`);
    else if (sha256(readFileSync(modulePath)) !== entry.moduleSha256) problems.push(`${entry.name}: module.js does not match its sha256`);
    let malformed = false;
    for (const file of entry.files) {
      if (file === null || typeof file !== "object" || typeof file.name !== "string" || file.name === "") {
        if (!malformed) problems.push(`manifest entry ${index} is malformed`);
        malformed = true;
        continue;
      }
      expected.add(`files/${file.name}`);
      const path = join(folder, "files", file.name);
      if (!existsSync(path)) problems.push(`${entry.name}: files/${file.name} is missing`);
      else if (sha256(readFileSync(path)) !== file.sha256) problems.push(`${entry.name}: files/${file.name} does not match its sha256`);
    }
    for (const found of listFiles(folder)) if (!expected.has(found)) problems.push(`${entry.name}: ${found} is not in the manifest`);
  }
  return { ok: problems.length === 0, problems };
}
