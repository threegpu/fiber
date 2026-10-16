const { createHash } = require("node:crypto");
const { readFileSync } = require("node:fs");
const { join, resolve } = require("node:path");
const { assertNotebookSource, policyFor } = require("./helper-scan.mjs");

function scannerFingerprint() {
  const hash = createHash("sha256");
  // Include lookup/classification code too: changing either must invalidate cached transforms.
  for (const file of ["integrity.mjs", "helper-stubs.mjs", "helper-scan.mjs", "helper-resolve.mjs"]) {
    hash.update(readFileSync(join(__dirname, file)));
  }
  const declaration = readFileSync(join(__dirname, "loader.mjs"), "utf8").match(/^export const REQUIRE_ALLOWLIST = .*;$/m)?.[0];
  if (!declaration) throw new Error("cannot fingerprint notebook require policy");
  return hash.update(declaration).digest("hex");
}

function helperCacheKey(policy, fingerprint = scannerFingerprint) {
  const sortedMap = Object.fromEntries(Object.entries(policy.map).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0));
  const mapHash = createHash("sha256").update(JSON.stringify(sortedMap)).digest("hex");
  return createHash("sha256").update(JSON.stringify([fingerprint(), mapHash])).digest("hex");
}

function upstream(config) {
  return require(config.helperStubs.upstreamTransformerPath ?? require.resolve("metro-transform-worker"));
}

function getCacheKey(config, opts, fingerprint = scannerFingerprint) {
  const { helperStubs, ...upstreamConfig } = config;
  const worker = upstream(config);
  const upstreamKey = worker.getCacheKey ? worker.getCacheKey(upstreamConfig, opts) : "";
  return createHash("sha256").update(JSON.stringify([upstreamKey, helperCacheKey(helperStubs, fingerprint)])).digest("hex");
}

function transform(config, projectRoot, filename, data, options) {
  const policy = policyFor(resolve(projectRoot, filename), config.helperStubs);
  if (policy) assertNotebookSource(data.toString("utf8"), policy);
  return upstream(config).transform(config, projectRoot, filename, data, options);
}

module.exports = { transform, getCacheKey, helperCacheKey, scannerFingerprint };
