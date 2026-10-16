import { realpathSync } from "node:fs";
import { isAbsolute, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { helperFor } from "./helper-stubs.mjs";

// Metro injects this dependency for import(); notebook-authored imports of it are refused by the scan.
const BUNDLER_INJECTED = Object.freeze(["metro-runtime/src/modules/asyncRequire"]);

const STUBS = Object.freeze({
  "@d3/color-legend": fileURLToPath(new URL("./helper-stub.mjs", import.meta.url)),
});

const canonicalRoots = new Map();

function canonicalNotebooks(corpusDir) {
  if (!canonicalRoots.has(corpusDir)) {
    const path = resolve(corpusDir, "notebooks");
    try {
      canonicalRoots.set(corpusDir, realpathSync.native(path));
    } catch (cause) {
      throw new Error(`cannot canonicalize notebooks directory ${JSON.stringify(path)}`, { cause });
    }
  }
  return canonicalRoots.get(corpusDir);
}

export function resolveHelperImport({ specifier, importer, map, corpusDir, allowBundlerInjected = false }) {
  const canonicalRoot = canonicalNotebooks(corpusDir);
  // isAbsolute rejects Vite virtual ids ('\0' prefix), so no separate check
  if (typeof importer !== "string" || !isAbsolute(importer)) return undefined;
  importer = importer.split(/[?#]/, 1)[0];
  let inside = resolve(importer).startsWith(resolve(corpusDir, "notebooks") + sep);
  try {
    inside = realpathSync.native(importer).startsWith(canonicalRoot + sep) || inside;
  } catch {
    // A missing file must not turn off enforcement for a lexical notebook path.
  }
  if (!inside) return undefined;
  const helper = helperFor(map, specifier);
  if (helper !== undefined) return { stub: STUBS[helper] };
  if (allowBundlerInjected && BUNDLER_INJECTED.includes(specifier)) return undefined;
  return { error: `helper import not mapped: ${JSON.stringify(specifier)}` };
}
