import { resolveHelperImport } from "./helper-resolve.mjs";

export function helperStubsPlugin({ corpusDir, map }) {
  return {
    name: "corpus-helper-stubs",
    enforce: "pre",
    resolveId(source, importer) {
      const result = resolveHelperImport({ specifier: source, importer, map, corpusDir, allowBundlerInjected: false });
      if (result?.stub) return result.stub;
      if (result?.error) throw new Error(result.error);
      return undefined;
    },
  };
}
