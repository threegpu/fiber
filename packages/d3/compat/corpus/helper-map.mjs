import { helperFor } from "./helper-stubs.mjs";
import { folderFor } from "./integrity.mjs";

export function loadHelperPolicy(manifest) {
  if (Object.hasOwn(manifest, "helperStubs")) throw new Error("manifest.helperStubs is obsolete; use each notebook's helpers");
  if (!Array.isArray(manifest.notebooks)) throw new Error("manifest.notebooks must be a list");
  const policy = Object.create(null);
  for (const entry of manifest.notebooks) {
    const folder = folderFor(entry?.name);
    if (Object.hasOwn(policy, folder)) throw new Error(`duplicate notebook folder: ${JSON.stringify(folder)}`);
    const map = Object.create(null);
    const entries = Object.hasOwn(entry, "helpers") ? entry.helpers : {};
    if (entries === null || typeof entries !== "object" || Object.getPrototypeOf(entries) !== Object.prototype) {
      throw new Error("helpers must be a plain object");
    }
    for (const [specifier, helper] of Object.entries(entries)) {
      if (typeof helper !== "string") throw new Error(`helpers value for ${JSON.stringify(specifier)} must be a string`);
      if (helperFor(entries, specifier) === undefined) throw new Error(`helpers entry is not a reviewed matching helper: ${JSON.stringify(specifier)}`);
      map[specifier] = helper;
    }
    policy[folder] = Object.freeze(map);
  }
  return Object.freeze(policy);
}
