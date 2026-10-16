import { resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { helperFor } from "./helper-stubs.mjs";

// Metro injects this dependency for import(); notebook-authored imports of it are refused by the scan.
const BUNDLER_INJECTED = Object.freeze(["metro-runtime/src/modules/asyncRequire"]);

const STUBS = Object.freeze({
  "@d3/color-legend": fileURLToPath(new URL("./helper-stub.mjs", import.meta.url)),
});

export function resolveHelperImport({ specifier, importer, map, corpusDir, allowBundlerInjected = true }) {
  if (!importer || !resolve(importer).startsWith(resolve(corpusDir, "notebooks") + sep)) return undefined;
  const helper = helperFor(map, specifier);
  if (helper !== undefined) return { stub: STUBS[helper] };
  if (allowBundlerInjected && BUNDLER_INJECTED.includes(specifier)) return undefined;
  return { error: `helper import not mapped: ${JSON.stringify(specifier)}` };
}
