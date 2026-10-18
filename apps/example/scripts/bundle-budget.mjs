// Initial means <script src> tags in static HTML, before any route interaction.
// Run: node scripts/bundle-budget.mjs <dist dir> [route.html ...]
import { readFileSync } from "node:fs";
import { relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";

// A vendored attachment filename emitted in the corpus payload, absent from app
// source and the small NOTEBOOK_INDEX (which legitimately contains notebook slugs).
export const CORPUS_MARKER = "miserables.json";

export function initialScripts(dist, route = "index.html") {
  const root = resolve(dist);
  const html = readFileSync(resolve(root, route), "utf8").replace(/<!--[\s\S]*?-->/g, "");
  const scripts = [];
  for (const tag of html.matchAll(/<script\b[^>]*>/gi)) {
    const src = /\ssrc\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(tag[0]);
    if (!src) continue;
    const url = new URL(src[1] ?? src[2] ?? src[3], `https://bundle.invalid/${route}`);
    if (url.origin !== "https://bundle.invalid") throw new Error(`external script cannot be measured: ${url}`);
    const path = resolve(root, `.${decodeURIComponent(url.pathname)}`);
    if (!path.startsWith(root + sep)) throw new Error("script path escapes the export");
    const script = relative(root, path);
    if (!scripts.includes(script)) scripts.push(script);
  }
  if (!scripts.length) throw new Error(`${route}: no initial scripts found`);
  let raw = 0;
  let gzip = 0;
  const corpusScripts = [];
  for (const script of scripts) {
    const bytes = readFileSync(resolve(root, script));
    raw += bytes.length;
    gzip += gzipSync(bytes, { level: 9 }).length;
    if (bytes.includes(CORPUS_MARKER)) corpusScripts.push(script);
  }
  return { route, scripts, raw, gzip, corpusScripts };
}

export function printBudget(rows) {
  console.table(rows.map(({ route, scripts, raw, gzip }) => ({
    route,
    "initial scripts": scripts.join(", "),
    "raw KB": (raw / 1000).toFixed(1),
    "gzip KB": (gzip / 1000).toFixed(1),
  })));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const [dist, ...routes] = process.argv.slice(2);
    if (!dist) throw new Error("usage: node scripts/bundle-budget.mjs <dist dir> [route.html ...]");
    const rows = (routes.length ? routes : ["index.html"]).map((route) => initialScripts(dist, route));
    printBudget(rows);
    for (const row of rows) {
      if (row.corpusScripts.length) throw new Error(`${row.route}: D3 test corpus in initial scripts: ${row.corpusScripts.join(", ")}`);
    }
    console.log("bundle budget: PASS — no D3 test corpus in initial scripts");
  } catch (error) {
    console.error(`bundle budget: FAIL — ${error.message}`);
    process.exitCode = 1;
  }
}
