import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

// All callers supply the policy validated by loadHelperPolicy. Hash the scanner's full inputs,
// not paths or mtimes, so the same policy has the same identity on every machine.
export function helperPolicyHash(policy) {
  const scanner = createHash("sha256");
  for (const file of ["integrity.mjs", "helper-stubs.mjs", "loader.mjs", "helper-policy.mjs"]) {
    scanner.update(readFileSync(new URL(file, import.meta.url)));
  }
  const sort = (entries) => entries.sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
  const sorted = sort(Object.entries(policy)).map(([folder, map]) => [folder, sort(Object.entries(map))]);
  return createHash("sha256").update(JSON.stringify([sorted, scanner.digest("hex")])).digest("hex").slice(0, 16);
}
