// What happened to one notebook on a native device, read from its window of Metro's log.
// The /d3-notebook route logs "D3NOTEBOOK {json}" when the notebook RAN (its tree was built). The renderer can
// still throw afterwards (an unsupported element), which shows up as "ERROR [Error: ...]". Both matter:
//   rendered      ran, and no renderer error followed
//   render-error  ran, then the renderer threw (message kept)
//   run-error     the notebook itself failed
//   no-status     the route never reported

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const ANSI = /\u001b\[[0-9;]*m/g;

// Scoring records come from page code running in the same realm as the notebook. A notebook is not sandboxed and
// can log forged records; this collector therefore only guarantees that a recorded failure cannot be erased and
// that an honest notebook that catches a stub error cannot pass. A hostile notebook that forges the whole channel
// is outside the import-policy threat model.
// So every record counts: any failure fails the run, helperStubs is the union, and since a legitimate run
// publishes exactly one record, more than one is "competing records" and fails closed.
function recordFailure(record) {
  if (!Array.isArray(record.helperStubs ?? [])) return "helperStubs is not a list";
  if (!record.ok || record.error !== undefined) return String(record.error ?? "").trim() || "notebook reported failure";
  if (record.helperStubs?.length) return `helper stub used: ${record.helperStubs.join(", ")}`;
}

export function verdictFor(slug, logText) {
  const text = logText.replace(ANSI, "");
  let malformed = 0;
  const records = [...text.matchAll(/D3NOTEBOOK (\{.*\})/g)].flatMap((m) => {
    try {
      return [JSON.parse(m[1])];
    } catch {
      malformed++;
      return [];
    }
  }).filter((r) => r.slug === slug);
  // Metro prefixes lines with a space: " ERROR  [Error: message]"
  const errors = [...text.matchAll(/^\s*ERROR\s+\[?(?:Error: )?(.*?)\]?\s*$/gm)].map((m) => m[1]).filter(Boolean);
  const warnings = [...new Set([...text.matchAll(/^\s*WARN\s+(.*?)\s*$/gm)].map((m) => m[1]))];
  const diagnostics = records.length > 1 ? [`competing records: ${records.length} D3NOTEBOOK records for ${slug}`] : [];
  const failure = records.map((r) => {
    try {
      return recordFailure(r);
    } catch {
      return "unreadable D3NOTEBOOK record";
    }
  }).find(Boolean) ?? diagnostics[0];
  let verdict;
  if (malformed) verdict = { status: "run-error", error: "malformed D3NOTEBOOK record" };
  else if (!records.length) verdict = { status: "no-status", errors };
  else if (failure) verdict = { status: "run-error", error: failure };
  else if (errors.length) verdict = { status: "render-error", error: errors[0], counts: records[0].counts };
  else verdict = { status: "rendered", counts: records[0].counts };
  if (records.some((r) => r.helperStubs !== undefined)) verdict.helperStubs = [...new Set(records.flatMap((r) => (Array.isArray(r.helperStubs) ? r.helperStubs : [])))];
  if (diagnostics.length) verdict.diagnostics = diagnostics;
  if (warnings.length) verdict.warnings = warnings;
  try {
    JSON.stringify(verdict, null, 2);
  } catch {
    return { status: "run-error", error: "unserializable D3NOTEBOOK record" };
  }
  return verdict;
}

// CLI: node native-verdict.mjs <platform> <logs-dir> <out.json> <slug...>
if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  const [platform, dir, out, ...slugs] = process.argv.slice(2);
  const notebooks = {};
  for (const slug of slugs) {
    const file = join(dir, `${slug}.log`);
    notebooks[slug] = verdictFor(slug, existsSync(file) ? readFileSync(file, "utf8") : "");
    const v = notebooks[slug];
    console.log(v.status.padEnd(13), slug, JSON.stringify(v.counts ?? v.error ?? ""));
  }
  writeFileSync(out, `${JSON.stringify({ platform, notebooks }, null, 2)}\n`);
}
