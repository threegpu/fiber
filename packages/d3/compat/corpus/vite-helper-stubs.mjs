import { assertNotebooksScanClean } from "./helper-map.mjs";
import { resolveHelperImport } from "./helper-resolve.mjs";
import { helperPolicyHash } from "./helper-policy.mjs";

export function helperStubsPlugin({ corpusDir, map }) {
  assertNotebooksScanClean({ corpusDir, map });
  const policyHash = helperPolicyHash(map);
  return {
    name: "corpus-helper-stubs",
    enforce: "pre",
    resolveId(source, importer) {
      const result = resolveHelperImport({ specifier: source, importer, map, corpusDir, policyHash });
      if (result?.stub) return result.stub;
      if (result?.error) throw new Error(result.error);
      return undefined;
    },
  };
}
