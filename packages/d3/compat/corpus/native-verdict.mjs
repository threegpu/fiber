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

export function verdictFor(slug, logText) {
  const text = logText.replace(ANSI, "");
  const status = [...text.matchAll(/D3NOTEBOOK (\{.*\})/g)].map((m) => JSON.parse(m[1])).filter((r) => r.slug === slug).at(-1);
  // Metro prefixes lines with a space: " ERROR  [Error: message]"
  const errors = [...text.matchAll(/^\s*ERROR\s+\[?(?:Error: )?(.*?)\]?\s*$/gm)].map((m) => m[1]).filter(Boolean);
  const warnings = [...new Set([...text.matchAll(/^\s*WARN\s+(.*?)\s*$/gm)].map((m) => m[1]))];
  let verdict;
  if (!status) verdict = { status: "no-status", errors };
  else if (!status.ok) verdict = { status: "run-error", error: status.error };
  else if (errors.length) verdict = { status: "render-error", error: errors[0], counts: status.counts };
  else verdict = { status: "rendered", counts: status.counts };
  if (status?.helperStubs !== undefined) verdict.helperStubs = status.helperStubs;
  if (warnings.length) verdict.warnings = warnings;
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
