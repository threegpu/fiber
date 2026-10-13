// What the committed corpus must satisfy. Shared by ingest.mjs (writes it), bundle.mjs (refuses to bundle a
// bad one) and verify.mjs (CI). Imports nothing from them, so none of the three can form a cycle.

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
// After these keywords an expression starts, so "/" opens a regex. Not after ".", where they are property names.
const REGEX_AFTER_WORD = new Set(["return", "typeof", "instanceof", "in", "new", "delete", "void", "throw", "case", "do", "else", "yield", "await", "extends"]);
const isIdent = (c) => c !== undefined && (/[\w$#]/.test(c) || c.codePointAt(0) > 127);

/**
 * Names in a compiled notebook module's code that could reach the network, the host or a code generator:
 * [] when clean, else [{ token, line }] (1-based). Comments, string and template text, and regex literals are
 * skipped; template ${} code is scanned; require() must have a string-literal argument on `allowlist`. Anything
 * it cannot tokenize cleanly is reported, so it fails closed.
 *
 * A tripwire, not a sandbox: computed access ([].constructor.constructor, obj["fe" + "tch"]) and objects that
 * lead to the global (node.ownerDocument.defaultView) defeat any denylist. The runtime environment
 * (loader.mjs) is the boundary; this only stops the obvious before a file is vendored.
 */
export function scanModule(text, allowlist) {
  const hits = [];
  const stack = []; // "template" frames and brace depths of the code inside each ${ }
  let i = 0;
  let line = 1;
  let depth = 0;
  let prev = { kind: "start" }; // last significant token: start | punct | value | word | close (")" or "}")
  let params = -1; // paren depth while inside a function's parameter list, else -1
  let parens = 0;
  let functionHead = false;
  const fail = (token, at = line) => (hits.push({ token, line: at }), hits);
  const advance = (to) => {
    for (; i < to; i++) if (text[i] === "\n") line++;
  };
  const skipSpace = (from) => {
    while (/\s/.test(text[from] ?? "")) from++;
    return from;
  };
  // Index just past a quoted string starting at i, or -1 if it is unterminated.
  const stringEnd = (from) => {
    const q = text[from];
    for (let j = from + 1; j < text.length; j++) {
      if (text[j] === "\\") j++;
      else if (text[j] === q) return j + 1;
      else if (text[j] === "\n" || text[j] === "\r") return -1;
    }
    return -1;
  };
  // Body of a regex literal starting at i on this line, or undefined if there is none.
  const regexBody = (from) => {
    let inClass = false;
    for (let j = from + 1; j < text.length; j++) {
      const c = text[j];
      if (c === "\n" || c === "\r") return undefined;
      if (c === "\\") j++;
      else if (c === "[") inClass = true;
      else if (c === "]") inClass = false;
      else if (c === "/" && !inClass) return text.slice(from + 1, j);
    }
    return undefined;
  };
  // Template text from i (just past "`" or "}"): stop at "${" (push code) or the closing "`" (pop).
  const templateText = () => {
    const start = line;
    for (; i < text.length; ) {
      const c = text[i];
      if (c === "\\") advance(i + 2);
      else if (c === "`") {
        i++;
        stack.pop();
        prev = { kind: "value" };
        return true;
      } else if (c === "$" && text[i + 1] === "{") {
        i += 2;
        stack.push(depth);
        depth = 0;
        prev = { kind: "punct", text: "${" };
        return true;
      } else advance(i + 1);
    }
    fail("<unterminated template>", start);
    return false;
  };

  while (i < text.length) {
    const c = text[i];
    const next = text[i + 1];
    if (c === "\n" || c === " " || c === "\t" || c === "\r" || c === "\f" || c === "\v" || c === "﻿") {
      advance(i + 1);
    } else if (c === "/" && next === "/") {
      while (i < text.length && text[i] !== "\n") i++;
    } else if (c === "/" && next === "*") {
      const end = text.indexOf("*/", i + 2);
      if (end < 0) return fail("<unterminated comment>");
      advance(end + 2);
    } else if (c === "'" || c === '"') {
      const end = stringEnd(i);
      if (end < 0) return fail("<unterminated string>");
      advance(end);
      prev = { kind: "value" };
    } else if (c === "`") {
      i++;
      stack.push("template");
      if (!templateText()) return hits;
    } else if (c === "}" && depth === 0 && stack.length && stack.at(-1) !== "template") {
      depth = stack.pop();
      i++;
      if (!templateText()) return hits;
    } else if (c === "/") {
      const regexStarts = prev.kind === "start" || prev.kind === "punct" || (prev.kind === "word" && REGEX_AFTER_WORD.has(prev.text) && !prev.member);
      if (regexStarts) {
        const body = regexBody(i);
        if (body === undefined) return fail("<unterminated regex>");
        i += body.length + 2;
        while (isIdent(text[i])) i++;
        prev = { kind: "value" };
      } else {
        // After ")" or "}" a "/" can also open a regex. Read it as division, which scans more as code, unless
        // a regex reading would hold a quote or slash that would start a string or comment in the division reading.
        const body = prev.kind === "close" ? regexBody(i) : undefined;
        if (body !== undefined && /['"`/]/.test(body)) return fail("<ambiguous />");
        i++;
        prev = { kind: "punct", text: "/" };
      }
    } else if (c === "\\") {
      return fail("<escape in identifier>");
    } else if (/[0-9]/.test(c) || (c === "." && /[0-9]/.test(next ?? ""))) {
      while (isIdent(text[i]) || text[i] === "." || ((text[i] === "+" || text[i] === "-") && /[eE]/.test(text[i - 1]))) i++;
      prev = { kind: "value" };
    } else if (isIdent(c)) {
      const start = i;
      while (isIdent(text[i])) i++;
      if (text[i] === "\\") return fail("<escape in identifier>");
      const word = text.slice(start, i);
      const member = prev.kind === "punct" && prev.text.endsWith(".");
      if (DENIED.has(word)) hits.push({ token: word, line });
      else if (word === "import") {
        if (text[skipSpace(i)] === "(") hits.push({ token: "import(", line });
      } else if (word === "require") {
        const j = skipSpace(i);
        // A plain parameter named require (Observable compiles `d3 = require(...)` to function _d3(require)).
        const binding = params >= 0 && prev.kind === "punct" && (prev.text === "(" || prev.text === ",") && (text[j] === "," || text[j] === ")");
        if (!binding) {
          const k = skipSpace(j + 1);
          const close = text[j] === "(" && (text[k] === "'" || text[k] === '"') ? stringEnd(k) : -1;
          const literal = close < 0 ? "" : text.slice(k, close);
          if (close < 0 || text[skipSpace(close)] !== ")") hits.push({ token: "require(<not a string literal>)", line });
          else if (literal.includes("\\") || !allowlist.includes(literal.slice(1, -1))) hits.push({ token: `require(${literal})`, line });
        }
      }
      if (word === "function") functionHead = true;
      prev = { kind: "word", text: word, member };
    } else {
      // Punctuators, one character at a time; "++" and "--" end an operand, so "/" after them is division.
      let p = c;
      if ((c === "+" || c === "-") && next === c) p = c + c;
      else if (c === "?" && next === "." && !/[0-9]/.test(text[i + 2] ?? "")) p = "?.";
      else if (c === "." && next === "." && text[i + 2] === ".") p = "...";
      i += p.length;
      if (c === "(") {
        parens++;
        if (functionHead && params < 0) params = parens;
        functionHead = false;
      } else if (c === ")") {
        if (params === parens) params = -1;
        parens--;
      } else if (c === "{") depth++;
      else if (c === "}") depth--;
      if (functionHead && c !== "*") functionHead = false;
      prev = p === "++" || p === "--" ? { kind: "value" } : c === ")" || c === "}" ? { kind: "close" } : c === "]" ? { kind: "value" } : { kind: "punct", text: p };
    }
  }
  if (stack.length) return fail("<unterminated template>");
  return hits;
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
