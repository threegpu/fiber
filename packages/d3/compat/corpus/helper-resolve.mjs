import { resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { helperFor } from "./helper-stubs.mjs";

const STUBS = Object.freeze({
  "@d3/color-legend": fileURLToPath(new URL("./helper-stub.mjs", import.meta.url)),
});

export function resolveHelperImport({ specifier, importer, map, corpusDir }) {
  if (!importer || !resolve(importer).startsWith(resolve(corpusDir, "notebooks") + sep)) return undefined;
  const helper = helperFor(map, specifier);
  if (helper !== undefined) return { stub: STUBS[helper] };
  return { error: `helper import not mapped: ${JSON.stringify(specifier)}` };
}
