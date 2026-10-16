import { basename, dirname } from "node:path";
import { folderFor, isNotebookName, scanModule } from "./integrity.mjs";
import { REQUIRE_ALLOWLIST } from "./loader.mjs";
import { isNotebookPath } from "./helper-resolve.mjs";

const MAX_SCAN_HITS = 10;
const SCANNER_WORD = /^(?:[A-Za-z]+|import\(|require\(<not a string literal>\)|<[a-z ]+>)$/;

// B3 can bind this lookup to a notebook's pin without changing either transformer.
export function policyFor(filename, { corpusDir, map }) {
  if (!isNotebookPath(filename, corpusDir)) return undefined;
  const folder = basename(dirname(filename));
  const candidate = "@" + folder.replaceAll("__", "/");
  const name = isNotebookName(candidate) && folderFor(candidate) === folder ? candidate : "<notebook>";
  return { name, map };
}

export function assertNotebookSource(source, policy) {
  const hits = scanModule(source, REQUIRE_ALLOWLIST, policy.map);
  if (!hits.length) return;
  const reports = hits.slice(0, MAX_SCAN_HITS).map((hit) =>
    `${policy.name} line ${hit.line}: ${SCANNER_WORD.test(hit.token) ? hit.token : "<module text>"}`);
  if (hits.length > MAX_SCAN_HITS) reports.push(`and ${hits.length - MAX_SCAN_HITS} more`);
  throw new Error("notebook scan: " + reports.join("\n"));
}
