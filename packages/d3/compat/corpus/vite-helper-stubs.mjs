import { assertNotebookSource, policyFor } from "./helper-scan.mjs";
import { assertNotebooksScanClean } from "./helper-map.mjs";
import { resolveHelperImport } from "./helper-resolve.mjs";

export function helperStubsPlugin({ corpusDir, map }) {
  assertNotebooksScanClean({ corpusDir, map });
  return {
    name: "corpus-helper-stubs",
    enforce: "pre",
    transform(code, id) {
      const policy = policyFor(id, { corpusDir, map });
      if (policy) assertNotebookSource(code, policy);
      return null;
    },
    resolveId(source, importer) {
      const result = resolveHelperImport({ specifier: source, importer, map, corpusDir });
      if (result?.stub) return result.stub;
      if (result?.error) throw new Error(result.error);
      return undefined;
    },
  };
}
