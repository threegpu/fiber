const { join } = require("node:path");
const { resolveHelperImport } = require("./helper-resolve.mjs");
const { loadHelperMap, assertNotebooksScanClean } = require("./helper-map.mjs");

function withHelperStubs(config, { corpusDir }) {
  const map = loadHelperMap(join(corpusDir, "manifest.json"));
  assertNotebooksScanClean({ corpusDir, map });
  config.transformer = config.transformer || {};
  config.transformer.helperStubs = {
    upstreamTransformerPath: config.transformerPath ?? require.resolve("metro-transform-worker"),
    corpusDir,
    map,
  };
  config.transformerPath = require.resolve("./metro-helper-transform.cjs");
  config.resolver = config.resolver || {};
  const previous = config.resolver.resolveRequest;
  config.resolver.resolveRequest = (context, moduleName, platform) => {
    const result = resolveHelperImport({ specifier: moduleName, importer: context.originModulePath, map, corpusDir, allowBundlerInjected: true });
    if (result?.stub) return { type: "sourceFile", filePath: result.stub };
    if (result?.error) throw new Error(result.error);
    return previous ? previous(context, moduleName, platform) : context.resolveRequest(context, moduleName, platform);
  };
  return config;
}

module.exports = { withHelperStubs };
