// d3 module inventory: classify every module of the pinned d3 umbrella by what it
// needs from its host, by scanning the module's own src/ for browser-only tokens.
// Writes compat/modules.json. Run: node compat/inventory.mjs
//
// Classes, least to most demanding:
//   pure    math and data only
//   host    globals React Native also provides (timers, rAF, performance, Intl)
//   dom     needs a DOM-like document or selection
//   events  listens to user input events
//   canvas  needs a 2D canvas context
//   network needs fetch / XMLHttpRequest
// A module's class is the worst thing found in any of its files; flaggedFiles/totalFiles
// shows how much of the module that is (d3-interpolate is dom through one file of 24).

import { existsSync, readFileSync, readdirSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const CLASSES = ["pure", "host", "dom", "events", "canvas", "network"];

const RULES = [
  { class: "network", re: /\bfetch\s*\(|\bXMLHttpRequest\b/ },
  { class: "canvas", re: /\bgetContext\s*\(|\bHTMLCanvas\w*|createElement\(\s*["']canvas/ },
  {
    class: "events",
    re: /["'](?:mousedown|mousemove|mouseup|touchstart|touchmove|touchend|pointerdown|pointermove|pointerup|wheel|dragstart|selectstart)\b/,
  },
  {
    class: "dom",
    re: /\bdocument\b|\bownerDocument\b|\bcreateElement(?:NS)?\b|\baddEventListener\b|\.selectAll\(|\.append\(|\.enter\(\)|from\s+["']d3-selection["']/,
  },
  {
    class: "host",
    re: /\bwindow\b|\brequestAnimationFrame\b|\bsetTimeout\b|\bperformance\.now\b|\bDate\.now\b|\bIntl\.|\btoLocale\w*\b|\bnavigator\b|from\s+["']d3-timer["']/,
  },
];

const stripComments = (text) => text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|\s)\/\/.*$/gm, "$1");

function jsFiles(dir) {
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...jsFiles(path));
    else if (/\.m?js$/.test(entry.name)) out.push(path);
  }
  return out.sort();
}

export function scanModule(name, version, dir) {
  const src = join(dir, "src");
  if (!existsSync(src)) throw new Error(`${name}@${version} has no src/ to scan at ${src}`);
  const files = jsFiles(src);
  const reasons = [];
  for (const file of files) {
    const text = stripComments(readFileSync(file, "utf8"));
    for (const rule of RULES) {
      const hit = rule.re.exec(text);
      if (hit) reasons.push({ file: relative(src, file), class: rule.class, token: hit[0] });
    }
  }
  const severity = (cls) => CLASSES.indexOf(cls);
  reasons.sort((a, b) => severity(b.class) - severity(a.class) || a.file.localeCompare(b.file));
  return {
    name,
    version,
    class: reasons.length ? reasons[0].class : "pure",
    flaggedFiles: new Set(reasons.map((r) => r.file)).size,
    totalFiles: files.length,
    reasons,
  };
}

// Walks up from the real path: pnpm puts a package's own dependencies beside it in the store, not above the link.
export function findPackageDir(name, from) {
  for (let dir = realpathSync(resolve(from)); ; dir = dirname(dir)) {
    const candidate = join(dir, "node_modules", name);
    if (existsSync(join(candidate, "package.json"))) return candidate;
    if (dirname(dir) === dir) throw new Error(`${name} is not installed above ${from}`);
  }
}

const readPackage = (dir) => JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));

export function buildInventory(from) {
  const umbrellaDir = findPackageDir("d3", from);
  const umbrella = readPackage(umbrellaDir);
  const modules = Object.keys(umbrella.dependencies)
    .sort()
    .map((name) => {
      const dir = findPackageDir(name, umbrellaDir);
      const row = scanModule(name, readPackage(dir).version, dir);
      return { ...row, platforms: { web: "not run", ios: "not run", android: "not run" } };
    });
  return { umbrella: { name: "d3", version: umbrella.version }, modules };
}

// A rescan must not erase recorded platform runs: class and file counts come from the scan,
// platform columns from the existing file.
export function withExistingPlatforms(fresh, existing) {
  const recorded = new Map((existing?.modules ?? []).map((m) => [m.name, m.platforms]));
  return { ...fresh, modules: fresh.modules.map((m) => (recorded.has(m.name) ? { ...m, platforms: recorded.get(m.name) } : m)) };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const here = dirname(fileURLToPath(import.meta.url));
  const file = join(here, "modules.json");
  const inventory = withExistingPlatforms(buildInventory(here), existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : undefined);
  writeFileSync(file, `${JSON.stringify(inventory, null, 2)}\n`);
  const counts = {};
  for (const m of inventory.modules) counts[m.class] = (counts[m.class] ?? 0) + 1;
  console.log(`d3@${inventory.umbrella.version}: ${inventory.modules.length} modules`, counts);
}
