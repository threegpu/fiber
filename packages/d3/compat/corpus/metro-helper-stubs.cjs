const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const { resolveHelperImport } = require("./helper-resolve.mjs");
const { loadHelperPolicy } = require("./helper-map.mjs");
const { helperPolicyHash } = require("./helper-policy.mjs");

function withHelperStubs(config, { corpusDir }) {
  const policy = loadHelperPolicy(JSON.parse(readFileSync(join(corpusDir, "manifest.json"), "utf8")));
  const policyHash = helperPolicyHash(policy);
  config.resolver = config.resolver || {};
  const previous = config.resolver.resolveRequest;
  config.resolver.resolveRequest = (context, moduleName, platform) => {
    const result = resolveHelperImport({ specifier: moduleName, importer: context.originModulePath, policy, corpusDir, policyHash, allowBundlerInjected: true });
    if (result?.stub) return { type: "sourceFile", filePath: result.stub };
    if (result?.error) throw new Error(result.error);
    return previous ? previous(context, moduleName, platform) : context.resolveRequest(context, moduleName, platform);
  };
  return config;
}

module.exports = { withHelperStubs };
