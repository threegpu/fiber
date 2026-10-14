// What the committed corpus must satisfy. Shared by ingest.mjs (writes it), bundle.mjs (refuses to bundle a
// bad one) and verify.mjs (CI). Imports nothing from them, so none of the three can form a cycle.

import { parse, tokTypes } from "acorn";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

export const sha256 = (data) => createHash("sha256").update(data).digest("hex");

/** "@owner/notebook" or "@owner/notebook/2". Nothing else reaches a URL or the filesystem. */
export const isNotebookName = (name) => typeof name === "string" && /^@[\w-]+\/[\w-]+(\/\d+)?$/.test(name);

export const folderFor = (name) => {
  if (!isNotebookName(name)) throw new Error(`${JSON.stringify(name)} is not a notebook name`);
  return name.replace(/^@/, "").replace(/\//g, "__");
};

const DENIED = new Set(["fetch", "XMLHttpRequest", "WebSocket", "eval", "Function", "globalThis", "window", "document", "process"]);
const FUNCTIONS = new Set(["FunctionDeclaration", "FunctionExpression", "ArrowFunctionExpression"]);
const LOADS_A_MODULE = new Set(["ImportDeclaration", "ExportAllDeclaration", "ExportNamedDeclaration"]);
// A static import may load only a file beside the module, never a URL (data:, https:, blob:) or a bare package.
const isRelativeSpecifier = (literal) => /^\.\.?\//.test(literal.value) && !literal.value.includes(":") && !literal.raw.includes("\\");

/**
 * Names in a compiled notebook module's code that could reach the network, the host or a code generator:
 * [] when clean, else [{ token, line }] (1-based). acorn parses the whole module, so a comment, string, template
 * text, regex or number is exactly what the engine reads it as, and every identifier is a whole name. A denied
 * name is a hit wherever it appears, property names included; so is an identifier spelled with an escape,
 * import(), a static import of anything but a relative path, and require used other than as a parameter or a
 * call with a string literal on `allowlist`. A module that does not parse is refused, so it fails closed.
 *
 * A tripwire, not a sandbox: computed access ([].constructor.constructor, obj["fe" + "tch"]) and objects that
 * lead to the global (node.ownerDocument.defaultView) defeat any denylist. The runtime environment
 * (loader.mjs) is the boundary; this only stops the obvious before a file is vendored.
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
    else if (LOADS_A_MODULE.has(node.type) && node.source && !isRelativeSpecifier(node.source)) hit(`import ${node.source.raw}`, node.start, node.loc.start);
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

function listFiles(dir, prefix = "") {
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) out.push(...listFiles(join(dir, entry.name), `${prefix}${entry.name}/`));
    else out.push(`${prefix}${entry.name}`);
  }
  return out.sort();
}

/** Every vendored byte must match the manifest, and nothing unlisted may sit in a notebook folder. */
export function verifyCorpus(corpusDir) {
  const problems = [];
  const manifestPath = join(corpusDir, "manifest.json");
  if (!existsSync(manifestPath)) return { ok: false, problems: ["manifest.json is missing"] };
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  for (const entry of manifest.notebooks) {
    const folder = join(corpusDir, "notebooks", folderFor(entry.name));
    if (!existsSync(folder) || !statSync(folder).isDirectory()) {
      problems.push(`${entry.name}: folder is missing`);
      continue;
    }
    const docPath = join(folder, "document.json");
    if (!existsSync(docPath)) problems.push(`${entry.name}: document.json is missing`);
    else if (sha256(readFileSync(docPath)) !== entry.documentSha256) problems.push(`${entry.name}: document.json does not match its sha256`);
    const expected = new Set(["document.json", "module.js"]);
    const modulePath = join(folder, "module.js");
    if (!existsSync(modulePath)) problems.push(`${entry.name}: module.js is missing`);
    else if (sha256(readFileSync(modulePath)) !== entry.moduleSha256) problems.push(`${entry.name}: module.js does not match its sha256`);
    for (const file of entry.files) {
      expected.add(`files/${file.name}`);
      const path = join(folder, "files", file.name);
      if (!existsSync(path)) problems.push(`${entry.name}: files/${file.name} is missing`);
      else if (sha256(readFileSync(path)) !== file.sha256) problems.push(`${entry.name}: files/${file.name} does not match its sha256`);
    }
    for (const found of listFiles(folder)) if (!expected.has(found)) problems.push(`${entry.name}: ${found} is not in the manifest`);
  }
  return { ok: problems.length === 0, problems };
}
