// What the committed corpus must satisfy. Shared by ingest.mjs (writes it), bundle.mjs (refuses to bundle a
// bad one) and verify.mjs (CI). Imports nothing from them, so none of the three can form a cycle.

import { parse, tokTypes } from "acorn";
import { createHash } from "node:crypto";
import { closeSync, constants, existsSync, fstatSync, lstatSync, openSync, readFileSync, readdirSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import { HELPER_POLICY, helperFor, parseHelperSpecifier } from "./helper-stubs.mjs";

export const sha256 = (data) => createHash("sha256").update(data).digest("hex");

/**
 * The storage rule (compat/README.md). An attachment is committed only if it is at most MAX_COMMITTED_FILE_BYTES,
 * and all committed attachments together stay under MAX_COMMITTED_TOTAL_BYTES. A larger attachment is not
 * committed: its bytes live in the git-ignored, content-addressed store .cache/files/<sha256>, and the manifest
 * still records its size and sha256. There is no per-file exception.
 */
export const MAX_COMMITTED_FILE_BYTES = 128 * 1024;
export const MAX_COMMITTED_TOTAL_BYTES = 5 * 1024 * 1024;

/** A manifest file entry is committed unless it says committed: false; a missing flag gets the strict check. */
export const isCommitted = (file) => file?.committed !== false;

const SHA256_HEX = /^[0-9a-f]{64}$/;
export const isSha256 = (value) => typeof value === "string" && SHA256_HEX.test(value);

/** Where the store keeps a large file. Only a sha256 hex string ever becomes a path here. */
export function largeFilePath(corpusDir, hash) {
  if (!isSha256(hash)) throw new Error(`${JSON.stringify(String(hash).slice(0, 80))} is not a sha256`);
  return join(corpusDir, ".cache", "files", hash);
}

/**
 * "@owner/notebook" or "@owner/notebook/2": each segment is lowercase ASCII letters and digits in words joined
 * by single hyphens, never starting or ending with one. Nothing else reaches a URL or the filesystem. With no "_"
 * and no uppercase, folderFor's "__" join is unambiguous and no two names share a folder, even on a
 * case-insensitive filesystem; with no edge or double hyphen, no two share a bundle identifier, and no folder
 * starts with "-" where a shell could read it as a flag. The version is a positive integer with no leading zero,
 * because "@a/b/02" and "@a/b/2" would be two names and two folders for what may be one remote notebook.
 */
export const isNotebookName = (name) => typeof name === "string" && /^@[a-z0-9]+(?:-[a-z0-9]+)*\/[a-z0-9]+(?:-[a-z0-9]+)*(\/[1-9]\d*)?$/.test(name);

export const folderFor = (name) => {
  if (!isNotebookName(name)) throw new Error(`${JSON.stringify(name)} is not a notebook name`);
  return name.replace(/^@/, "").replace(/\//g, "__");
};

// A plain attachment file name: no path separator, NUL, "." or "..", and nothing invisible: control
// characters (C0, DEL, C1), line and paragraph separators, and format characters (bidi, zero-width).
const INVISIBLE = new RegExp(`[\\p{Cc}\\p{Cf}${String.fromCharCode(0x2028, 0x2029)}]`, "u");
/** Escape invisible code points as UTF-16 \\uXXXX units; an optional output cap never splits a code point or escape. */
export function escapeInvisible(text, maxOutput = Infinity) {
  let escaped = "";
  for (const character of text) {
    const shown = INVISIBLE.test(character)
      ? Array.from({ length: character.length }, (_, i) => `\\u${character.charCodeAt(i).toString(16).padStart(4, "0")}`).join("")
      : character;
    if (escaped.length + shown.length > maxOutput) return `${escaped}…`;
    escaped += shown;
  }
  return escaped;
}

export const safeFileName = (name) =>
  typeof name === "string" && name.length > 0 && !/[\\/\0]/.test(name) && !INVISIBLE.test(name) && name !== "." && name !== "..";

export const MAX_FILE_NAME = 255; // the usual filesystem limit for one name
export const isCorpusFileName = (name) => safeFileName(name) && name.length <= MAX_FILE_NAME;

const DENIED = new Set(["fetch", "XMLHttpRequest", "WebSocket", "eval", "Function", "globalThis", "window", "document", "process"]);
const FUNCTIONS = new Set(["FunctionDeclaration", "FunctionExpression", "ArrowFunctionExpression"]);
const LOADS_A_MODULE = new Set(["ImportDeclaration", "ExportAllDeclaration", "ExportNamedDeclaration"]);

/**
 * Names in a compiled notebook module's code that could reach the network, the host or a code generator:
 * [] when clean, else [{ token, line }] (1-based). acorn parses the whole module, so a comment, string, template
 * text, regex or number is exactly what the engine reads it as, and every identifier is a whole name. A denied
 * name is a hit wherever it appears, property names included; so is an identifier spelled with an escape,
 * import(), every static import or re-export from another module (even ./x.js: a bundler follows it to code
 * this scan never reads, such as an attachment saved as files/x.js), and require used other than as a parameter
 * or a call with a string literal on `allowlist`. A module that does not parse is refused, so it fails closed.
 *
 * A tripwire, not a sandbox: computed access ([].constructor.constructor, obj["fe" + "tch"]) and objects that
 * lead to the global (node.ownerDocument.defaultView) defeat any denylist. loader.mjs gives a notebook its
 * environment but removes nothing, so the module runs with the ambient globals of Node and the app. The scan
 * catches careless use of network, eval and dynamic import; it cannot stop a hostile author. Trust rests on
 * Observable's public listing, the pinned sha and this scan.
 */
export function scanModule(text, allowlist, helpers = Object.freeze({})) {
  const hits = [];
  const hit = (token, at, loc) => hits.push({ token, line: loc.line, at });
  // Every name the parser reads, as it reads it. Kept even when the parse fails, so the report says what it saw.
  const onToken = (token) => {
    const named = token.type === tokTypes.name ? token.value : token.type === tokTypes.privateId ? `#${token.value}` : undefined;
    if (named === undefined) return;
    if (text.slice(token.start, token.end) !== named) hit("<escape in identifier>", token.start, token.loc.start);
    else if (token.type === tokTypes.name && DENIED.has(named)) hit(named, token.start, token.loc.start);
  };
  let program;
  try {
    program = parse(text, { ecmaVersion: "latest", sourceType: "module", allowHashBang: true, locations: true, preserveParens: true, onToken });
  } catch (error) {
    // acorn's SyntaxError carries pos and loc, also for input nested too deep to parse; anything else is refused at line 1.
    const unterminated = /^Unterminated (string|comment|template|regular expression) /.exec(error.message)?.[1];
    const token = unterminated ? `<unterminated ${unterminated === "regular expression" ? "regex" : unterminated}>` : "<does not parse>";
    hit(token, error.pos ?? 0, error.loc ?? { line: 1 });
  }
  // Walk the tree with each node's parent, to see how import and require are used.
  for (const stack = program ? [[program, undefined]] : []; stack.length; ) {
    const [node, parent] = stack.pop();
    if (node.type === "ImportExpression") {
      const literal = node.source.type === "Literal" && typeof node.source.value === "string" ? node.source : undefined;
      if (node.options !== null || !literal || literal.raw.includes("\\") || helperFor(helpers, literal.value) === undefined) hit("import(", node.start, node.loc.start);
    } else if (LOADS_A_MODULE.has(node.type) && node.source) hit(`import ${node.source.raw}`, node.start, node.loc.start);
    else if (node.type === "Identifier" && node.name === "require") {
      // A plain parameter named require (Observable compiles `d3 = require(...)` to function _d3(require)).
      const binding = FUNCTIONS.has(parent?.type) && parent.params.includes(node);
      const call = parent?.type === "CallExpression" && parent.callee === node;
      const [arg] = call && parent.arguments.length === 1 ? parent.arguments : [];
      const literal = arg?.type === "Literal" && typeof arg.value === "string" ? arg : undefined;
      if (binding) continue; // nothing is loaded, and an Identifier has no children
      if (!literal) hit("require(<not a string literal>)", node.start, node.loc.start);
      else if (literal.raw.includes("\\") || !allowlist.includes(literal.value)) hit(`require(${literal.raw})`, node.start, node.loc.start);
    }
    for (const [key, value] of Object.entries(node)) {
      if (key === "loc") continue;
      for (const child of Array.isArray(value) ? value : [value]) if (typeof child?.type === "string") stack.push([child, node]);
    }
  }
  return hits.sort((a, b) => a.at - b.at).map(({ token, line }) => ({ token, line }));
}

/** Notebook names from literal dynamic imports, for refusal reports only. Query values are not trusted metadata. */
export function importedNotebooks(moduleText) {
  let program;
  try {
    program = parse(moduleText, { ecmaVersion: "latest", sourceType: "module", allowHashBang: true, locations: true, preserveParens: true });
  } catch {
    return [];
  }
  const names = new Set();
  for (const stack = [program]; stack.length; ) {
    const node = stack.pop();
    if (node.type === "ImportExpression" && node.source.type === "Literal" && typeof node.source.value === "string") {
      const path = node.source.value.split("?", 1)[0];
      if (path.startsWith("/@") && path.endsWith(".js")) {
        const name = path.slice(1, -3);
        if (isNotebookName(name)) names.add(name);
      }
    }
    for (const [key, value] of Object.entries(node)) {
      if (key === "loc") continue;
      for (const child of Array.isArray(value) ? value : [value]) if (typeof child?.type === "string") stack.push(child);
    }
  }
  return [...names].sort().slice(0, 50);
}

/** Candidate literals only: the reviewed helper list and grammar supply permission. */
export function helperCandidates(moduleText) {
  const helpers = Object.create(null);
  let program;
  try {
    program = parse(moduleText, { ecmaVersion: "latest", sourceType: "module", allowHashBang: true, preserveParens: true });
  } catch {
    return helpers;
  }
  for (const stack = [program]; stack.length; ) {
    const node = stack.pop();
    if (node.type === "ImportExpression" && node.source.type === "Literal" && typeof node.source.value === "string" && !node.source.raw.includes("\\")) {
      const name = parseHelperSpecifier(node.source.value);
      if (HELPER_POLICY.includes(name)) helpers[node.source.value] = name;
    }
    for (const value of Object.values(node)) {
      for (const child of Array.isArray(value) ? value : [value]) if (typeof child?.type === "string") stack.push(child);
    }
  }
  return helpers;
}

/** Every entry under dir: symbolic links (to a file or a directory) are collected apart and never descended. */
function listFiles(dir, prefix = "", links = []) {
  const files = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = `${prefix}${entry.name}`;
    if (entry.isSymbolicLink()) links.push(path);
    else if (entry.isDirectory()) files.push(...listFiles(join(dir, entry.name), `${path}/`, links).files);
    else files.push(path);
  }
  return { files: files.sort(), links: links.sort() };
}

/** lstat that returns undefined instead of throwing: it never follows the last path component. */
const lstatOrUndefined = (path) => {
  try {
    return lstatSync(path);
  } catch {
    return undefined;
  }
};

/**
 * The bytes of a plain file at path, or why not: { problem: "is missing" | "is a symlink" | "is not a readable
 * file" }. A symlink (dangling included) is never followed. The file is opened without following a link and
 * without blocking, then checked again on the open descriptor, so a swap between the lstat and the read is
 * caught too. No O_NOFOLLOW: read as before. With `size`, a regular file of another size is not read at all.
 */
export function readPlainFile(path, size) {
  const stat = lstatOrUndefined(path);
  if (!stat) return { problem: "is missing" };
  if (stat.isSymbolicLink()) return { problem: "is a symlink" };
  if (stat.isFile()) {
    let fd;
    try {
      if (constants.O_NOFOLLOW === undefined) return sized(readFileSync(path), size);
      fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | (constants.O_NONBLOCK ?? 0));
      const opened = fstatSync(fd);
      if (opened.isFile()) return size !== undefined && opened.size !== size ? { size: opened.size } : { bytes: readFileSync(fd) };
    } catch {
    } finally {
      if (fd !== undefined) closeSync(fd);
    }
  }
  return { problem: "is not a readable file" };
}
const sized = (bytes, size) => (size !== undefined && bytes.length !== size ? { size: bytes.length } : { bytes });

/**
 * The state of an uncommitted file in the store: { ok: true, bytes } (the bytes that were checked), { missing: true }, or { problem } (a symlink, not a
 * readable file, the wrong size, the wrong sha256). The caller has checked that file.sha256 is a sha256.
 */
export function storedLargeFile(corpusDir, file) {
  const stored = readPlainFile(largeFilePath(corpusDir, file.sha256), file.bytes);
  if (stored.problem === "is missing") return { missing: true };
  if (stored.problem) return { problem: stored.problem };
  if (stored.size !== undefined) return { problem: `is ${stored.size} bytes, the manifest says ${file.bytes}` };
  if (sha256(stored.bytes) !== file.sha256) return { problem: "does not match its sha256" };
  return { ok: true, bytes: stored.bytes };
}

/**
 * Every vendored byte must match the manifest, nothing unlisted may sit in a notebook folder, and the storage
 * rule holds: committed files are within MAX_COMMITTED_FILE_BYTES and together under MAX_COMMITTED_TOTAL_BYTES, an
 * uncommitted file is absent from its notebook folder, and its bytes in .cache/files/<sha256>, when present, match.
 * An uncommitted file absent from the store is listed in `missing` ("data-missing"); it is a problem only with
 * requireLarge (CI, which fetches first). Missing data is never a pass: the caller reports it.
 * includeModules returns the manifest and the exact hashed module buffers for the start gate to scan and publish.
 */
export function verifyCorpus(corpusDir, { requireLarge = false, includeModules = false, readModule = readPlainFile } = {}) {
  const modules = new Map();
  const problems = [];
  const missing = [];
  const manifestPath = join(corpusDir, "manifest.json");
  if (!existsSync(manifestPath)) return { ok: false, problems: ["manifest.json is missing"], missing };
  let manifest;
  try {
    manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  } catch {
    return { ok: false, problems: ["manifest.json is not valid JSON"], missing };
  }
  if (!Array.isArray(manifest?.notebooks)) return { ok: false, problems: ["manifest.json has no notebooks list"], missing };
  let committedTotal = 0;
  // The folders the manifest lists: every valid name, malformed entries included (their folder is listed even
  // if the entry cannot be checked). notebooks/ is lstat-ed: through a symlinked one, nothing is read.
  const listed = new Set(
    manifest.notebooks.filter((e) => e !== null && typeof e === "object" && isNotebookName(e.name)).map((e) => folderFor(e.name)),
  );
  const notebooksDir = join(corpusDir, "notebooks");
  const notebooksStat = lstatOrUndefined(notebooksDir);
  const notebooksLinked = notebooksStat?.isSymbolicLink() === true;
  if (notebooksLinked) problems.push("notebooks is a symlink");
  else if (notebooksStat && !notebooksStat.isDirectory()) problems.push("notebooks is not a directory");
  const seen = new Set();
  for (const [index, entry] of manifest.notebooks.entries()) {
    // Report, never throw: a bad entry is one problem line and the rest are still checked.
    if (entry === null || typeof entry !== "object" || !Array.isArray(entry.files)) {
      problems.push(`manifest entry ${index} is malformed`);
      continue;
    }
    // Quoted and cut to 80 characters so a hostile manifest cannot forge or flood report lines. Not
    // quoteRemote: integrity.mjs must not import ingest.mjs (imports.test.ts forbids the cycle).
    if (!isNotebookName(entry.name)) {
      problems.push(includeModules ? "<invalid notebook name> line 1: <invalid notebook name>"
        : `${typeof entry.name === "string" ? JSON.stringify(entry.name.slice(0, 80)) : "a non-string name"}: not a notebook name`);
      continue;
    }
    // No symlink under a notebook folder is ever followed: a committed link to a file outside the corpus
    // that happens to carry the declared sha256 must not pass.
    if (seen.has(entry.name)) problems.push(`${JSON.stringify(entry.name.slice(0, 80))}: duplicate manifest entry`);
    seen.add(entry.name);
    if (notebooksLinked) continue;
    const folder = join(notebooksDir, folderFor(entry.name));
    const folderStat = lstatOrUndefined(folder);
    if (folderStat?.isSymbolicLink()) {
      problems.push(`${entry.name}: folder is a symlink`);
      continue;
    }
    if (!folderStat?.isDirectory()) {
      problems.push(`${entry.name}: folder is missing`);
      continue;
    }
    // The bytes at path, or undefined after reporting why not: missing, a symlink (dangling included), or not
    // a regular readable file.
    const read = (path, label, reader = readPlainFile) => {
      const got = reader(path);
      if (got.problem) problems.push(`${entry.name}: ${label} ${got.problem}`);
      return got.bytes;
    };
    const doc = read(join(folder, "document.json"), "document.json");
    if (doc && sha256(doc) !== entry.documentSha256) problems.push(`${entry.name}: document.json does not match its sha256`);
    const expected = new Set(["document.json", "module.js"]);
    const mod = read(join(folder, "module.js"), "module.js", readModule);
    if (mod && includeModules) modules.set(entry.name, mod);
    if (mod && sha256(mod) !== entry.moduleSha256) problems.push(`${entry.name}: module.js does not match its sha256`);
    const filesDir = resolve(folder, "files");
    // lstat does not follow the last component only: through a symlinked files/ it would read outside. The
    // listing below reports the link itself.
    const filesLinked = lstatOrUndefined(filesDir)?.isSymbolicLink() === true;
    let malformed = false;
    for (const file of entry.files) {
      if (file === null || typeof file !== "object" || typeof file.name !== "string" || file.name === "") {
        if (!malformed) problems.push(`manifest entry ${index} is malformed`);
        malformed = true;
        continue;
      }
      // A manifest name is joined into a path: refuse anything but a plain name no longer than a filesystem
      // allows (which also bounds the report lines below), and (unreachable after safeFileName, kept as a
      // second layer) anything that resolves outside files/. None of these is read.
      const path = join(folder, "files", file.name);
      if (!isCorpusFileName(file.name) || !resolve(path).startsWith(filesDir + sep)) {
        problems.push(`${entry.name}: files/${JSON.stringify(file.name.slice(0, 80))} is not a plain file name`);
        continue;
      }
      expected.add(`files/${file.name}`);
      const label = `${entry.name}: files/${file.name}`;
      if (!isCommitted(file)) {
        checkUncommitted(entry.name, file, filesLinked ? undefined : path);
        continue;
      }
      if (filesLinked) continue;
      const bytes = read(path, `files/${file.name}`);
      if (!bytes) continue;
      if (sha256(bytes) !== file.sha256) problems.push(`${label} does not match its sha256`);
      if (bytes.length > MAX_COMMITTED_FILE_BYTES) problems.push(`${label} is ${bytes.length} bytes, over the ${MAX_COMMITTED_FILE_BYTES} byte limit for a committed file`);
      committedTotal += bytes.length;
    }
    let found;
    try {
      found = listFiles(folder);
    } catch {
      problems.push(`${entry.name}: folder cannot be listed`);
      continue;
    }
    for (const name of found.files) if (!expected.has(name)) problems.push(`${entry.name}: ${name} is not in the manifest`);
    // A listed path that is a link was already reported by read().
    for (const name of found.links) if (!expected.has(name)) problems.push(`${entry.name}: ${name} is a symlink`);
  }
  if (committedTotal >= MAX_COMMITTED_TOTAL_BYTES) {
    problems.push(`committed attachments total ${committedTotal} bytes, at or over the ${MAX_COMMITTED_TOTAL_BYTES} byte limit`);
  }
  // Anything in notebooks/ the manifest does not list is reported, never entered, whatever it is. The one
  // exception is a regular .DS_Store file at this level: Finder metadata that is never committed.
  if (notebooksStat?.isDirectory()) {
    let found = [];
    try {
      found = readdirSync(notebooksDir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    } catch {
      problems.push("notebooks cannot be listed");
    }
    for (const item of found) {
      if (listed.has(item.name) || (item.name === ".DS_Store" && item.isFile())) continue;
      problems.push(`notebooks/${JSON.stringify(item.name.slice(0, 80))} is not in the manifest`);
    }
  }
  return { ok: problems.length === 0, problems, missing, ...(includeModules ? { manifest, modules } : {}) };

  /**
   * A file the manifest marks uncommitted: over the per-file limit, absent from its notebook folder (folderPath is
   * undefined when files/ is a symlink, which is reported on its own), and in the store with its size and sha256.
   */
  function checkUncommitted(notebook, file, folderPath) {
    const label = `${notebook}: files/${file.name}`;
    if (!isSha256(file.sha256)) return void problems.push(`${label} is marked uncommitted without a valid sha256`);
    if (!Number.isSafeInteger(file.bytes) || file.bytes < 0) return void problems.push(`${label} is marked uncommitted without a valid size`);
    if (file.bytes <= MAX_COMMITTED_FILE_BYTES) problems.push(`${label} is marked uncommitted but ${file.bytes} bytes is within the ${MAX_COMMITTED_FILE_BYTES} byte limit`);
    if (folderPath !== undefined && lstatOrUndefined(folderPath)) problems.push(`${label} is marked uncommitted but is in the notebook folder`);
    const stored = storedLargeFile(corpusDir, file);
    if (stored.missing) {
      missing.push({ notebook, file: file.name });
      if (requireLarge) problems.push(`${label} is data-missing (not in .cache/files; run node compat/corpus/ingest.mjs --fetch-large)`);
    } else if (stored.problem) problems.push(`${label} in .cache/files ${stored.problem}`);
  }
}
