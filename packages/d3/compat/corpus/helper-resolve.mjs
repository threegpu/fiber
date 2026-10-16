import { realpathSync, statSync } from "node:fs";
import { isAbsolute, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { helperFor } from "./helper-stubs.mjs";

// Metro injects this dependency for import(); notebook-authored imports of it are refused by the scan.
const BUNDLER_INJECTED = Object.freeze(["metro-runtime/src/modules/asyncRequire"]);

const STUBS = Object.freeze({
  "@d3/color-legend": fileURLToPath(new URL("./helper-stub.mjs", import.meta.url)),
});

const canonicalRoots = new Map();
const FS_OPS = Object.freeze({ realpath: realpathSync.native, stat: statSync });

function checkRootIdentity(corpusDir, root, fsOps) {
  const path = resolve(corpusDir, "notebooks");
  let identity;
  try {
    identity = fsOps.stat(path);
  } catch (cause) {
    throw new Error(root ? `corpus moved, restart: ${JSON.stringify(corpusDir)}`
      : `cannot canonicalize notebooks directory ${JSON.stringify(path)}`, { cause });
  }
  if (root && (root.dev !== identity.dev || root.ino !== identity.ino)) {
    throw new Error(`corpus moved, restart: ${JSON.stringify(corpusDir)}`);
  }
  return identity;
}

function canonicalNotebooks(corpusDir, fsOps) {
  let root = canonicalRoots.get(corpusDir);
  const identity = checkRootIdentity(corpusDir, root, fsOps);
  if (!root) {
    const path = resolve(corpusDir, "notebooks");
    try {
      root = { canonical: fsOps.realpath(path), dev: identity.dev, ino: identity.ino };
    } catch (cause) {
      throw new Error(`cannot canonicalize notebooks directory ${JSON.stringify(path)}`, { cause });
    }
    canonicalRoots.set(corpusDir, root);
  }
  return root;
}

export function isNotebookPath(path, corpusDir, fsOps = FS_OPS) {
  const root = canonicalNotebooks(corpusDir, fsOps);
  // isAbsolute rejects Vite virtual ids ('\0' prefix), so no separate check
  if (typeof path !== "string" || !isAbsolute(path)) return false;
  const stripped = path.split(/[?#]/, 1)[0];
  const candidates = path === stripped ? [path] : [path, stripped];
  const lexicalRoot = resolve(corpusDir, "notebooks") + sep;
  let inside = false;
  for (const candidate of candidates) {
    inside = resolve(candidate).startsWith(lexicalRoot) || inside;
    try {
      inside = fsOps.realpath(candidate).startsWith(root.canonical + sep) || inside;
    } catch (cause) {
      // A missing candidate must not erase a lexical notebook match.
      if (cause.code !== "ENOENT") throw cause;
    }
  }
  // Catch a retarget during classification before any caller can delegate.
  checkRootIdentity(corpusDir, root, fsOps);
  return inside;
}

export function resolveHelperImport({ specifier, importer, map, corpusDir, allowBundlerInjected = false }, fsOps = FS_OPS) {
  if (!isNotebookPath(importer, corpusDir, fsOps)) return undefined;
  const helper = helperFor(map, specifier);
  if (helper !== undefined) return { stub: STUBS[helper] };
  if (allowBundlerInjected && BUNDLER_INJECTED.includes(specifier)) return undefined;
  return { error: `helper import not mapped: ${JSON.stringify(specifier)}` };
}
