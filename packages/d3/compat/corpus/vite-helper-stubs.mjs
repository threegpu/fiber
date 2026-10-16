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
