// Run every probe and print or write the results.
//   node compat/probes/run.mjs --write   regenerate golden.json from this Node
//   node compat/probes/run.mjs --print   print results as JSON (used by tests and device runs)

import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { PROBES } from "./cases.mjs";

// JSON cannot carry NaN, Infinity, -0, undefined, Dates, Maps or Sets: tag them so a
// mismatch is visible instead of silently collapsing to null.
export function norm(v) {
  if (typeof v === "number") {
    if (Number.isNaN(v)) return "NaN";
    if (v === Infinity) return "Infinity";
    if (v === -Infinity) return "-Infinity";
    return Object.is(v, -0) ? "-0" : v;
  }
  if (v === undefined) return "undefined";
  if (v === null || typeof v === "string" || typeof v === "boolean") return v;
  if (typeof v === "function") return "[Function]";
  if (v instanceof Date) return Number.isNaN(+v) ? "InvalidDate" : { date: v.toISOString() };
  if (v instanceof Map) return { map: [...v].map(([k, x]) => [norm(k), norm(x)]) };
  if (v instanceof Set) return { set: [...v].map(norm) };
  if (ArrayBuffer.isView(v) || Array.isArray(v)) return Array.from(v, norm);
  return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, norm(x)]));
}

export async function runProbes(probes = PROBES) {
  const out = {};
  for (const name of Object.keys(probes).sort()) {
    out[name] = {};
    for (const key of Object.keys(probes[name]).sort()) {
      try {
        out[name][key] = norm(await probes[name][key]());
      } catch (error) {
        out[name][key] = { error: String(error?.message ?? error) };
      }
    }
  }
  return out;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const results = await runProbes();
  const text = `${JSON.stringify(results, null, 2)}\n`;
  if (process.argv.includes("--write")) {
    const file = join(dirname(fileURLToPath(import.meta.url)), "golden.json");
    writeFileSync(file, text);
    console.log(`wrote golden.json: ${Object.keys(results).length} modules`);
  } else {
    process.stdout.write(text);
  }
}
