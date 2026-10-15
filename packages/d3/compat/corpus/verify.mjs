// pnpm compat:verify [--require-large]. Locally, a large attachment missing from .cache/files is printed as
// "skipped: data-missing" and does not fail. With --require-large, or in CI (CI=true), it fails: CI fetches
// large files first (ingest.mjs --fetch-large), so one still missing there is an error, never a pass.
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { verifyCorpus } from "./integrity.mjs";

const args = process.argv.slice(2);
const unknown = args.filter((a) => a !== "--require-large");
if (unknown.length) {
  console.error(`unknown argument ${JSON.stringify(unknown[0].slice(0, 80))}; the only option is --require-large`);
  process.exitCode = 2;
} else {
  const requireLarge = args.includes("--require-large") || process.env.CI === "true";
  const verification = verifyCorpus(dirname(fileURLToPath(import.meta.url)), { requireLarge });
  if (!requireLarge) for (const m of verification.missing) console.log(`skipped: data-missing: ${m.notebook}/${m.file}`);
  if (!verification.ok) {
    console.error(verification.problems.join("\n"));
    process.exitCode = 1;
  }
}
