import { readFileSync } from "node:fs";
import { join } from "node:path";
import { folderFor, isNotebookName, scanModule } from "./integrity.mjs";
import { REQUIRE_ALLOWLIST } from "./loader.mjs";
import { helperFor } from "./helper-stubs.mjs";

export function loadHelperMap(manifestPath) {
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  const map = Object.create(null);
  if (!Object.hasOwn(manifest, "helperStubs")) return Object.freeze(map);
  const entries = manifest.helperStubs;
  if (entries === null || typeof entries !== "object" || Object.getPrototypeOf(entries) !== Object.prototype) {
    throw new Error("helperStubs must be a plain object");
  }
  for (const [specifier, helper] of Object.entries(entries)) {
    if (typeof helper !== "string") throw new Error(`helperStubs value for ${JSON.stringify(specifier)} must be a string`);
    if (helperFor(entries, specifier) === undefined) throw new Error(`helperStubs entry is not a reviewed matching helper: ${JSON.stringify(specifier)}`);
    map[specifier] = helper;
  }
  return Object.freeze(map);
}

const MAX_SCAN_HITS = 10;
// Mirrors SCANNER_WORD in ingest.mjs to hide module text; ingest's top-level await prevents a synchronous import here.
const SCANNER_WORD = /^(?:[A-Za-z]+|import\(|require\(<not a string literal>\)|<[a-z ]+>)$/;

// Config-time validation also covers imports Metro treats as optional or skips during cached builds.
export function assertNotebooksScanClean({ corpusDir, map }) {
  const manifest = JSON.parse(readFileSync(join(corpusDir, "manifest.json"), "utf8"));
  if (!Array.isArray(manifest?.notebooks)) throw new Error("manifest.json has no notebooks list");
  const reports = [];
  let total = 0;
  for (const entry of manifest.notebooks) {
    if (!isNotebookName(entry?.name)) {
      total++;
      if (reports.length < MAX_SCAN_HITS) reports.push("<invalid notebook name> line 1: <invalid notebook name>");
      continue;
    }
    const folder = folderFor(entry.name);
    const text = readFileSync(join(corpusDir, "notebooks", folder, "module.js"), "utf8");
    const hits = scanModule(text, REQUIRE_ALLOWLIST, map);
    total += hits.length;
    for (const hit of hits.slice(0, MAX_SCAN_HITS - reports.length)) {
      const word = SCANNER_WORD.test(hit.token) ? hit.token : "<module text>";
      reports.push(`${entry.name} line ${hit.line}: ${word}`);
    }
  }
  if (total) {
    if (total > MAX_SCAN_HITS) reports.push(`and ${total - MAX_SCAN_HITS} more`);
    throw new Error(reports.join("\n"));
  }
}
