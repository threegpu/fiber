// Fold one platform's probe run into compat/modules.json.
//   node compat/probes/record.mjs ios      reads runs/ios.json, compares with golden.json
// A platform entry is { status, engine, cases } where cases lists only the non-equal ones.

import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { compareResults } from "./compare.mjs";

export const PLATFORMS = ["web", "ios", "android"];

export function applyRun(doc, platform, run, golden) {
  if (!PLATFORMS.includes(platform)) throw new Error(`platform must be one of ${PLATFORMS.join(", ")}, got ${platform}`);
  const compared = compareResults(run.results, golden);
  return {
    ...doc,
    modules: doc.modules.map((m) =>
      m.name in golden
        ? { ...m, platforms: { ...m.platforms, [platform]: { status: compared[m.name].status, engine: run.engine, cases: compared[m.name].cases } } }
        : m,
    ),
  };
}

export function tally(doc, platform) {
  const counts = {};
  for (const m of doc.modules) {
    const entry = m.platforms[platform];
    const key = typeof entry === "string" ? entry : entry.status;
    counts[key] = (counts[key] ?? 0) + 1;
  }
  return counts;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const platform = process.argv[2];
  const here = dirname(fileURLToPath(import.meta.url));
  const read = (path) => JSON.parse(readFileSync(path, "utf8"));
  const modulesFile = join(here, "..", "modules.json");
  const run = read(join(here, "runs", `${platform}.json`));
  const next = applyRun(read(modulesFile), platform, run, read(join(here, "golden.json")));
  writeFileSync(modulesFile, `${JSON.stringify(next, null, 2)}\n`);
  console.log(`${platform} (${run.engine}):`, tally(next, platform));
  for (const m of next.modules) {
    const e = m.platforms[platform];
    if (typeof e !== "string" && e.status !== "equal")
      for (const [key, c] of Object.entries(e.cases)) console.log(`  ${e.status.padEnd(9)} ${m.name}/${key}`, c.verdict === "close" ? `rel ${c.maxRel.toExponential(1)}` : (c.message ?? c.at ?? ""));
  }
}
