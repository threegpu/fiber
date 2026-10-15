// What the committed corpus must satisfy. Shared by ingest.mjs (writes it), bundle.mjs (refuses to bundle a
// bad one) and verify.mjs (CI). Imports nothing from them, so none of the three can form a cycle.

import { parse, tokTypes } from "acorn";
import { createHash } from "node:crypto";
import { closeSync, constants, existsSync, fstatSync, lstatSync, openSync, readFileSync, readdirSync } from "node:fs";
import { join, resolve, sep } from "node:path";

export const sha256 = (data) => createHash("sha256").update(data).digest("hex");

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
export const safeFileName = (name) =>
  typeof name === "string" && name.length > 0 && !/[\\/\0]/.test(name) && !INVISIBLE.test(name) && name !== "." && name !== "..";

const MAX_FILE_NAME = 255; // the usual filesystem limit for one name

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
export function scanModule(text, allowlist) {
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
    if (node.type === "ImportExpression") hit("import(", node.start, node.loc.start);
    else if (LOADS_A_MODULE.has(node.type) && node.source) hit(`import ${node.source.raw}`, node.start, node.loc.start);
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

/** Every vendored byte must match the manifest, and nothing unlisted may sit in a notebook folder. */
export function verifyCorpus(corpusDir) {
  const problems = [];
  const manifestPath = join(corpusDir, "manifest.json");
  if (!existsSync(manifestPath)) return { ok: false, problems: ["manifest.json is missing"] };
  let manifest;
  try {
    manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  } catch {
    return { ok: false, problems: ["manifest.json is not valid JSON"] };
  }
  if (!Array.isArray(manifest?.notebooks)) return { ok: false, problems: ["manifest.json has no notebooks list"] };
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
      problems.push(`${typeof entry.name === "string" ? JSON.stringify(entry.name.slice(0, 80)) : "a non-string name"}: not a notebook name`);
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
    const read = (path, label) => {
      const stat = lstatOrUndefined(path);
      if (!stat) {
        problems.push(`${entry.name}: ${label} is missing`);
        return undefined;
      }
      if (stat.isSymbolicLink()) {
        problems.push(`${entry.name}: ${label} is a symlink`);
        return undefined;
      }
      // Opened without following a link and without blocking, then checked again on the open descriptor, so
      // a swap between the lstat above and this read is caught too. No O_NOFOLLOW: read as before.
      if (stat.isFile()) {
        let fd;
        try {
          if (constants.O_NOFOLLOW === undefined) return readFileSync(path);
          fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | (constants.O_NONBLOCK ?? 0));
          if (fstatSync(fd).isFile()) return readFileSync(fd);
        } catch {
        } finally {
          if (fd !== undefined) closeSync(fd);
        }
      }
      problems.push(`${entry.name}: ${label} is not a readable file`);
      return undefined;
    };
    const doc = read(join(folder, "document.json"), "document.json");
    if (doc && sha256(doc) !== entry.documentSha256) problems.push(`${entry.name}: document.json does not match its sha256`);
    const expected = new Set(["document.json", "module.js"]);
    const mod = read(join(folder, "module.js"), "module.js");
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
      if (!safeFileName(file.name) || file.name.length > MAX_FILE_NAME || !resolve(path).startsWith(filesDir + sep)) {
        problems.push(`${entry.name}: files/${JSON.stringify(file.name.slice(0, 80))} is not a plain file name`);
        continue;
      }
      expected.add(`files/${file.name}`);
      if (filesLinked) continue;
      const bytes = read(path, `files/${file.name}`);
      if (bytes && sha256(bytes) !== file.sha256) problems.push(`${entry.name}: files/${file.name} does not match its sha256`);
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
  return { ok: problems.length === 0, problems };
}
