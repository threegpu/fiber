import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { verifyCorpus } from "./integrity.mjs";

const verification = verifyCorpus(dirname(fileURLToPath(import.meta.url)));
if (!verification.ok) {
  console.error(verification.problems.join("\n"));
  process.exitCode = 1;
}
