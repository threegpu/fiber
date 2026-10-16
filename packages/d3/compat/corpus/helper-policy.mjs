import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

// All callers supply the map validated by loadHelperMap. Hash the scanner's full inputs,
// not paths or mtimes, so the same policy has the same identity on every machine.
export function helperPolicyHash(map) {
  const scanner = createHash("sha256");
  for (const file of ["integrity.mjs", "helper-stubs.mjs", "loader.mjs"]) {
    scanner.update(readFileSync(new URL(file, import.meta.url)));
  }
  const sorted = Object.fromEntries(Object.entries(map).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0));
  return createHash("sha256").update(JSON.stringify([sorted, scanner.digest("hex")])).digest("hex").slice(0, 16);
}
