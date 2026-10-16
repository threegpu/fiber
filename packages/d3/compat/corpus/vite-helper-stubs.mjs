import { readFileSync } from "node:fs";
import { join } from "node:path";
import { generateBundle } from "./bundle.mjs";
import { loadHelperPolicy } from "./helper-map.mjs";
import { resolveHelperImport } from "./helper-resolve.mjs";
import { helperPolicyHash } from "./helper-policy.mjs";

export function helperStubsPlugin({ corpusDir, policy }) {
  const policyHash = helperPolicyHash(policy);
  return {
    name: "corpus-helper-stubs",
    enforce: "pre",
    resolveId(source, importer) {
      const result = resolveHelperImport({ specifier: source, importer, policy, corpusDir, policyHash });
      if (result?.stub) return result.stub;
      if (result?.error) throw new Error(result.error);
      return undefined;
    },
  };
}

// Run the start gate first, as metro.config.js does: it publishes verified/ before the plugin resolves anything.
// A fresh checkout has no verified/, and the resolver fails closed on a missing root. Idempotent: a globalSetup
// that runs the gate again is fine.
export function gatedHelperStubsPlugin(corpusDir) {
  generateBundle(corpusDir);
  const policy = loadHelperPolicy(JSON.parse(readFileSync(join(corpusDir, "manifest.json"), "utf8")));
  return helperStubsPlugin({ corpusDir, policy });
}
