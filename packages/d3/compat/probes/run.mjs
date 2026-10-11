// Run every probe and print or write the results (Node).
//   node compat/probes/run.mjs --write   regenerate golden.json from this Node
//   node compat/probes/run.mjs           print results as JSON (used by tests)

import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { runProbes } from "./harness.mjs";

export { norm, runProbes } from "./harness.mjs";

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const results = await runProbes();
  const text = `${JSON.stringify(results, null, 2)}\n`;
  if (process.argv.includes("--write")) {
    const file = join(dirname(fileURLToPath(import.meta.url)), "golden.json");
    writeFileSync(file, text);
    console.log(`wrote golden.json: ${Object.keys(results).length} modules`);
  } else {
    process.stdout.write(text);
  }
}
