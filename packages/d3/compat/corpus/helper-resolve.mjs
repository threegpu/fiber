import { realpathSync, statSync } from "node:fs";
import { isAbsolute, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { helperFor } from "./helper-stubs.mjs";

// The bundler's own async-import runtime, which its transform adds as a dependency of any module with import().
// Exact names only; notebook-authored imports of them are refused by the scan.
const BUNDLER_INJECTED = Object.freeze([
  "metro-runtime/src/modules/asyncRequire", // plain Metro: metro-config defaults transformer.asyncRequireModulePath
  "expo/internal/async-require-module", // Expo: @expo/metro-config sets asyncRequireModulePath to it when expo is installed
]);

const STUBS = Object.freeze({
  "@d3/color-legend": fileURLToPath(new URL("./helper-stub.mjs", import.meta.url)),
});

const canonicalRoots = new Map();
const FS_OPS = Object.freeze({ realpath: realpathSync.native, stat: statSync });

function checkRootIdentity(corpusDir, kind, root, fsOps) {
  const path = resolve(corpusDir, kind);
  let identity;
  try {
    identity = fsOps.stat(path);
  } catch (cause) {
    throw new Error(root ? `corpus moved, restart: ${JSON.stringify(corpusDir)}`
      : `cannot canonicalize ${kind} directory ${JSON.stringify(path)}`, { cause });
  }
  if (root && (root.dev !== identity.dev || root.ino !== identity.ino)) {
    throw new Error(`corpus moved, restart: ${JSON.stringify(corpusDir)}`);
  }
  return identity;
}

function canonicalRoot(corpusDir, kind, fsOps) {
  const key = resolve(corpusDir, kind);
  let root = canonicalRoots.get(key);
  const identity = checkRootIdentity(corpusDir, kind, root, fsOps);
  if (!root) {
    const path = resolve(corpusDir, kind);
    try {
      root = { canonical: fsOps.realpath(path), dev: identity.dev, ino: identity.ino };
    } catch (cause) {
      throw new Error(`cannot canonicalize ${kind} directory ${JSON.stringify(path)}`, { cause });
    }
    canonicalRoots.set(key, root);
  }
  return root;
}

function notebookLocation(path, corpusDir, fsOps) {
  const roots = ["notebooks", "verified"].map((kind) => ({ kind, ...canonicalRoot(corpusDir, kind, fsOps) }));
  const location = { inside: false, policies: new Set(), folders: new Set() };
  // isAbsolute rejects Vite virtual ids ('\0' prefix), so no separate check.
  if (typeof path !== "string" || !isAbsolute(path)) return location;
  const stripped = path.split(/[?#]/, 1)[0];
  const candidates = path === stripped ? [path] : [path, stripped];
  function consider(candidate, root, prefix) {
    if (!candidate.startsWith(prefix + sep)) return;
    location.inside = true;
    const segments = candidate.slice(prefix.length + 1).split(sep);
    const offset = root.kind === "verified" ? 1 : 0;
    location.folders.add(segments.length > offset + 1 ? segments[offset] : undefined);
    if (root.kind === "verified") {
      const generation = segments[0];
      location.policies.add(/^([a-f0-9]{16})-[a-f0-9]{16}$/.exec(generation)?.[1]);
    }
  }
  for (const candidate of candidates) {
    for (const root of roots) consider(resolve(candidate), root, resolve(corpusDir, root.kind));
    try {
      const canonical = fsOps.realpath(candidate);
      for (const root of roots) consider(canonical, root, root.canonical);
    } catch (cause) {
      // A missing candidate must not erase a lexical notebook match.
      if (cause.code !== "ENOENT") throw cause;
    }
  }
  // Catch a retarget during classification before any caller can delegate.
  for (const root of roots) checkRootIdentity(corpusDir, root.kind, root, fsOps);
  return location;
}

export function isNotebookPath(path, corpusDir, fsOps = FS_OPS) {
  return notebookLocation(path, corpusDir, fsOps).inside;
}

export function resolveHelperImport({ specifier, importer, policy, corpusDir, policyHash, allowBundlerInjected = false }, fsOps = FS_OPS) {
  const location = notebookLocation(importer, corpusDir, fsOps);
  if (!location.inside) return undefined;
  for (const policy of location.policies) {
    if (policy === undefined || policy !== policyHash) throw new Error("policy changed, restart");
  }
  for (const folder of location.folders) {
    if (folder === undefined || !Object.hasOwn(policy, folder)) return { error: "unknown notebook folder" };
  }
  // Every lexical/canonical interpretation must grant the same permission.
  const helpers = [...location.folders].map((folder) => helperFor(policy[folder], specifier));
  const helper = helpers.every((value) => value === helpers[0]) ? helpers[0] : undefined;
  if (helper !== undefined) return { stub: STUBS[helper] };
  if (allowBundlerInjected && BUNDLER_INJECTED.includes(specifier)) return undefined;
  return { error: `helper import not mapped: ${JSON.stringify(specifier)}` };
}
