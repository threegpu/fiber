// The part of the probe runner that runs anywhere (Node, Hermes, a browser): no node: imports.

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

