import { readFileSync } from "node:fs";
import { helperFor } from "./helper-stubs.mjs";

export function loadHelperMap(manifestPath) {
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  const map = Object.create(null);
  if (!Object.hasOwn(manifest, "helperStubs")) return Object.freeze(map);
  const entries = manifest.helperStubs;
  if (entries === null || typeof entries !== "object" || Object.getPrototypeOf(entries) !== Object.prototype) {
    throw new Error("helperStubs must be a plain object");
  }
  for (const [specifier, helper] of Object.entries(entries)) {
    if (typeof helper !== "string") throw new Error(`helperStubs value for ${JSON.stringify(specifier)} must be a string`);
    if (helperFor(entries, specifier) === undefined) throw new Error(`helperStubs entry is not a reviewed matching helper: ${JSON.stringify(specifier)}`);
    map[specifier] = helper;
  }
  return Object.freeze(map);
}
