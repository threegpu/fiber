// Build-time ingest of Observable notebooks into compat/corpus. Run: node compat/corpus/ingest.mjs
//
// This is the only code that talks to Observable. It is polite (one request at a time, at least
// minIntervalMs apart, Retry-After honoured, every response cached on disk so a rerun asks for nothing),
// and it vendors only notebooks whose own API record names a permissive license. Nothing here runs at
// app runtime: the app only ever sees the reviewed, hash-pinned files this writes.

import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { generateBundle } from "./bundle.mjs";
import { folderFor, isNotebookName, safeFileName, scanModule, sha256 } from "./integrity.mjs";
import { REQUIRE_ALLOWLIST } from "./loader.mjs";

const API = "https://api.observablehq.com/document/";
export const DEFAULT_USER_AGENT = "react-native-three-d3-compat-ingest/0.1 (+https://github.com/react-native-three/fiber)";

const PERMISSIVE = new Set(["isc", "mit", "bsd-2-clause", "bsd-3-clause", "apache-2.0", "0bsd"]);
export const isPermissive = (license) => typeof license === "string" && PERMISSIVE.has(license.toLowerCase());

/** Disk cache keyed by URL: a rerun, or a resumed run, never asks for what it already has. */
export function diskStore(dir) {
  mkdirSync(dir, { recursive: true });
  const base = (url) => join(dir, sha256(url));
  return {
    get(url) {
      const meta = `${base(url)}.json`;
      if (!existsSync(meta)) return undefined;
      return { status: JSON.parse(readFileSync(meta, "utf8")).status, body: readFileSync(`${base(url)}.body`) };
    },
    set(url, { status, body }) {
      writeFileSync(`${base(url)}.body`, body);
      writeFileSync(`${base(url)}.json`, JSON.stringify({ url, status }));
    },
  };
}

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
export const MAX_REDIRECT_HOPS = 3;

/**
 * Where a redirect from `from` may go: { href } to follow it, or { target, problem } to refuse it. A hop is
 * followed only to https on the same hostname and default port, with no user info, and only MAX_REDIRECT_HOPS
 * times. Cross-host redirects are refused, not allowlisted: an allowed host must not be able to point the
 * ingest anywhere else.
 */
export function redirectTarget(from, location, hops) {
  if (location == null || location === "") return { problem: "no location header" };
  let to;
  try {
    to = new URL(location, from);
  } catch {
    return { target: String(location), problem: "location is not a URL" };
  }
  const refuse = (problem) => ({ target: to.href, problem });
  if (to.protocol !== "https:") return refuse("not https");
  if (to.username || to.password) return refuse("carries user info");
  if (to.port !== "" && to.port !== "443") return refuse(`names port ${to.port}`);
  if (to.hostname !== new URL(from).hostname) return refuse(`host "${to.hostname}" is not "${new URL(from).hostname}"`);
  if (hops >= MAX_REDIRECT_HOPS) return refuse(`more than ${MAX_REDIRECT_HOPS} redirects`);
  return { href: to.href };
}

const LOG_VALUE_MAX = 200;
// JSON.stringify escapes C0 controls but leaves these raw: DEL and C1 controls and the line and paragraph
// separators (some readers break lines on them), and format characters (bidi overrides and marks,
// zero-width characters, BOM), which can reorder or hide text in a terminal.
const UNESCAPED = new RegExp(`[\\x7f-\\x9f${String.fromCharCode(0x2028, 0x2029)}\\p{Cf}]`, "gu");
const escapeUnits = (c) => Array.from({ length: c.length }, (_, i) => `\\u${c.charCodeAt(i).toString(16).padStart(4, "0")}`).join("");

/** JSON of a non-string, or String for undefined; a value too deep for JSON.stringify gets a placeholder. */
function printable(value) {
  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    return `[unprintable ${Array.isArray(value) ? "array" : typeof value}]`;
  }
}

/**
 * Remote-controlled text for a message or log line: one line, bounded, never throwing. A string is
 * truncated to `max` characters, then JSON-quoted. Any other value is written as printable() gives it,
 * truncated, unquoted. Then every character in UNESCAPED is written as \uXXXX.
 */
export function quoteRemote(value, max = 80) {
  const isString = typeof value === "string";
  const text = isString ? value : printable(value);
  const shown = isString ? JSON.stringify(text.slice(0, max)) : text.slice(0, max);
  const quoted = shown.replace(UNESCAPED, escapeUnits);
  return text.length > max ? `${quoted} (truncated from ${text.length} chars)` : quoted;
}

const logValue = (value) => quoteRemote(String(value), LOG_VALUE_MAX);

/** The console line for a rejected notebook. Remote text in `reason` is already quoted, so this is one line. */
export const rejectedLine = (name, reason) => `rejected ${isNotebookName(name) ? name : quoteRemote(name)}: ${reason}`;

/**
 * One requests.log line: status, URL, retry attempt, and where a redirect went or tried to go. A refused
 * target and its reason come from a remote header, so they are quoted: one request is always one line.
 */
export function logLine(l) {
  let line = `${l.status} ${l.url}${l.attempt ? ` (attempt ${l.attempt + 1})` : ""}`;
  if (l.redirectTo) line += ` -> ${l.redirectTo}`;
  if (l.refusedBecause) line += ` (refused redirect to ${l.redirectRefused == null ? "nowhere" : logValue(l.redirectRefused)}: ${logValue(l.refusedBecause)})`;
  return line;
}

export function createFetcher({
  fetchImpl = globalThis.fetch,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  now = Date.now,
  minIntervalMs = 3000,
  maxRetries = 4,
  userAgent = DEFAULT_USER_AGENT,
  store,
} = {}) {
  const memo = new Map();
  const log = [];
  let lastStart = Number.NEGATIVE_INFINITY;

  const retryDelay = (res, attempt) => {
    const header = res?.headers?.get?.("retry-after");
    if (header != null) {
      const seconds = Number(header);
      if (Number.isFinite(seconds)) return seconds * 1000;
      const date = Date.parse(header);
      if (Number.isFinite(date)) return Math.max(0, date - now());
    }
    return Math.min(5000 * 2 ** attempt, 120_000);
  };

  // Memo and store are keyed by the URL asked for; `current` is the URL on the wire, which moves only
  // along redirects that redirectTarget allows.
  async function get(url) {
    if (memo.has(url)) return memo.get(url);
    const stored = store?.get(url);
    if (stored) {
      memo.set(url, stored);
      return stored;
    }
    let current = url;
    let hops = 0;
    for (let attempt = 0; ; attempt++) {
      const wait = lastStart + minIntervalMs - now();
      if (wait > 0) await sleep(wait);
      lastStart = now();
      let res;
      try {
        res = await fetchImpl(current, { headers: { "user-agent": userAgent, accept: "*/*" }, redirect: "manual" });
      } catch (error) {
        log.push({ url: current, status: 0, attempt, error: String(error?.message ?? error) });
        if (attempt >= maxRetries) throw new Error(`${current}: ${error?.message ?? error} after ${maxRetries} retries`);
        await sleep(retryDelay(undefined, attempt));
        continue;
      }
      const entry = { url: current, status: res.status, attempt };
      log.push(entry);
      if (res.status === 429 || res.status >= 500) {
        if (attempt >= maxRetries) throw new Error(`${current}: HTTP ${res.status} after ${maxRetries} retries`);
        await sleep(retryDelay(res, attempt));
        continue;
      }
      if (REDIRECT_STATUSES.has(res.status)) {
        const hop = redirectTarget(current, res.headers?.get?.("location"), hops);
        if (hop.href) {
          entry.redirectTo = hop.href;
          try {
            await res.body?.cancel?.(); // the hop's body is never used; release the connection
          } catch {}
          current = hop.href;
          hops++;
          attempt = -1;
          continue;
        }
        entry.redirectRefused = hop.target ?? null;
        entry.refusedBecause = hop.problem;
      }
      const result = { status: res.status, body: Buffer.from(await res.arrayBuffer()) };
      memo.set(url, result);
      store?.set(url, result);
      return result;
    }
  }
  return { get, log };
}

/** Notebook imports (`import {a} from "@owner/notebook"`) from the cells' own source. */
export function extractImports(nodes) {
  const found = new Set();
  for (const node of nodes ?? []) {
    const source = String(node?.value ?? "").trimStart();
    if (!source.startsWith("import")) continue;
    const hit = /^import\b[\s\S]*?\bfrom\s*["']([^"']+)["']/.exec(source);
    if (hit) found.add(hit[1]);
  }
  return [...found].sort();
}

const ATTACHMENT_HOST = "static.observableusercontent.com";

/**
 * Check an attachment URL: https on Observable's file host only. Returns { href } (the normalized URL that was
 * checked, which is the one to fetch and record) or { problem }.
 */
export function checkedAttachmentUrl(url) {
  if (typeof url !== "string") return { problem: `${quoteRemote(url)} is not a string` };
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return { problem: `${quoteRemote(url)} is not a URL` };
  }
  if (parsed.protocol !== "https:") return { problem: `${quoteRemote(url)} is not https` };
  if (parsed.username || parsed.password) return { problem: `${quoteRemote(url)} carries user info` };
  if (parsed.port !== "") return { problem: `${quoteRemote(url)} names port ${parsed.port}` };
  if (parsed.hostname !== ATTACHMENT_HOST) return { problem: `host ${quoteRemote(parsed.hostname)} is not ${ATTACHMENT_HOST}` };
  return { href: parsed.href };
}

/** Why an attachment URL may not be requested, or undefined when it may. */
export const attachmentUrlProblem = (url) => checkedAttachmentUrl(url).problem;

/** Observable notebook versions are positive integers. */
export const isNotebookVersion = (version) => Number.isSafeInteger(version) && version > 0;

// safeFileName lives in integrity.mjs, which verifyCorpus shares; re-exported for existing importers.
export { safeFileName };

const MAX_SCAN_HITS = 10;
// The scanner's own words: a denied name, import(, require(<not a string literal>) or a <reason>. Any other token,
// such as require("...") or import "...", holds the module's own text, so it is quoted like all remote text.
const SCANNER_WORD = /^(?:[A-Za-z]+|import\(|require\(<not a string literal>\)|<[a-z ]+>)$/;
const scanToken = (token) => (SCANNER_WORD.test(token) ? token : quoteRemote(token));

/** Fetch one notebook and its attachments. Returns { entry, documentText, attachments } or { rejected }. */
export async function ingestNotebook(name, fetcher) {
  if (!isNotebookName(name)) return { rejected: `${JSON.stringify(name)} is not a notebook name` };
  const url = `${API}${name}`;
  const res = await fetcher.get(url);
  if (res.status !== 200) return { rejected: `HTTP ${res.status} for ${url}` };
  const documentText = res.body.toString("utf8");
  let doc;
  try {
    doc = JSON.parse(documentText);
  } catch {
    return { rejected: `${url} is not JSON` };
  }
  if (!isPermissive(doc.license)) return { rejected: `license ${quoteRemote(doc.license ?? "none")} is not on the permissive list` };
  // The version lands in the module URL path, the manifest and NOTICE: a JSON number only, never a string.
  if (!isNotebookVersion(doc.version)) return { rejected: `version ${quoteRemote(doc.version)} is not a positive integer` };

  // The compiled module is plain cell functions plus define(runtime, observer): ordinary source an app
  // bundler can include, so nothing is evaluated from the network at runtime.
  const moduleUrl = `https://api.observablehq.com/${name}@${doc.version}.js?v=4`;
  const compiled = await fetcher.get(moduleUrl);
  if (compiled.status !== 200) return { rejected: `compiled module ${moduleUrl}: HTTP ${compiled.status}` };
  const moduleText = compiled.body.toString("utf8");
  // Scanned before any attachment is fetched.
  const found = scanModule(moduleText, REQUIRE_ALLOWLIST);
  if (found.length) {
    const listed = found.slice(0, MAX_SCAN_HITS).map((f) => `${scanToken(f.token)} at line ${f.line}`);
    if (found.length > MAX_SCAN_HITS) listed.push(`and ${found.length - MAX_SCAN_HITS} more`);
    return { rejected: `module.js: ${listed.join("; ")}` };
  }

  const attachments = new Map();
  const files = [];
  for (const file of doc.files ?? []) {
    if (!safeFileName(file.name)) return { rejected: `attachment name ${quoteRemote(file.name)} is not a plain file name` };
    const { href, problem } = checkedAttachmentUrl(file.url);
    if (problem) return { rejected: `attachment ${quoteRemote(file.name)}: ${problem}` };
    const got = await fetcher.get(href);
    if (got.status !== 200) return { rejected: `attachment ${quoteRemote(file.name)}: HTTP ${got.status}` };
    attachments.set(file.name, got.body);
    files.push({ name: file.name, bytes: got.body.length, sha256: sha256(got.body), url: href });
  }
  files.sort((a, b) => a.name.localeCompare(b.name));
  return {
    documentText,
    moduleText,
    attachments,
    entry: {
      name,
      id: doc.id,
      version: doc.version,
      title: doc.title,
      license: doc.license,
      copyright: doc.copyright ?? null,
      url: `https://observablehq.com/${name}`,
      updateTime: doc.update_time ?? null,
      imports: extractImports(doc.nodes),
      nodeCount: (doc.nodes ?? []).length,
      documentSha256: sha256(documentText),
      moduleUrl,
      moduleSha256: sha256(moduleText),
      files,
    },
  };
}

export function writeNotebook(corpusDir, { entry, documentText, moduleText, attachments }) {
  const folder = join(corpusDir, "notebooks", folderFor(entry.name));
  mkdirSync(join(folder, "files"), { recursive: true });
  writeFileSync(join(folder, "document.json"), documentText);
  writeFileSync(join(folder, "module.js"), moduleText);
  for (const [fileName, body] of attachments) writeFileSync(join(folder, "files", fileName), body);
  return folder;
}

const ISC_TEXT = `Permission to use, copy, modify, and/or distribute this software for any
purpose with or without fee is hereby granted, provided that the above
copyright notice and this permission notice appear in all copies.

THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES WITH
REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF MERCHANTABILITY AND
FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR ANY SPECIAL, DIRECT,
INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES WHATSOEVER RESULTING FROM
LOSS OF USE, DATA OR PROFITS, WHETHER IN AN ACTION OF CONTRACT, NEGLIGENCE OR
OTHER TORTIOUS ACTION, ARISING OUT OF OR IN CONNECTION WITH THE USE OR
PERFORMANCE OF THIS SOFTWARE.`;

const MD_BREAKS = new RegExp(`[\\s\\p{Cc}\\p{Cf}${String.fromCharCode(0x2028, 0x2029)}]+`, "gu");
// A GFM renderer may still autolink a bare www. host or an email address: escaping cannot prevent that.
const MD_SPECIALS = /[\\`*_[\]()<>#!|&~$:]/g;

/**
 * Remote text for one line of Markdown: control, separator, format and whitespace runs become one space,
 * trimmed, cut to `max` code points (with …), then every character that can open a heading, emphasis, code,
 * fence, strikethrough, math, link, autolink, emoji, image, HTML tag, table cell or entity is backslash-escaped,
 * and so is a leading list marker (-, +, or digits and a dot). The line can then never change the structure
 * around it.
 */
export function markdownText(value, max = 200) {
  const flat = String(value).replace(MD_BREAKS, " ").trim();
  const points = [...flat];
  const cut = points.length > max ? `${points.slice(0, max).join("")}…` : flat;
  return cut.replace(MD_SPECIALS, "\\$&").replace(/^[-+]/, "\\$&").replace(/^(\d+)\./, "$1\\.");
}

/** NOTICE.md from the manifest alone, so it cannot drift from what is vendored. Title, copyright and file names are remote. */
export function renderNotice(entries) {
  const lines = [
    "# Third-party notices: vendored Observable notebooks",
    "",
    "Generated by compat/corpus/ingest.mjs from manifest.json. Do not edit by hand.",
    "Each notebook below is copied unchanged from Observable under the license its own record names.",
    "",
  ];
  for (const e of entries) {
    lines.push(`## ${markdownText(e.title)} (${e.name})`, "", `- Source: ${e.url} (version ${e.version})`, `- License: ${e.license.toUpperCase()}`, `- ${e.copyright == null ? "Copyright: not stated by the notebook record" : markdownText(e.copyright)}`);
    if (e.files.length) lines.push(`- Attached data: ${e.files.map((f) => markdownText(f.name)).join(", ")} (shipped with the notebook; upstream source and terms not verified, review before this data ships anywhere public)`);
    lines.push("");
  }
  const isc = entries.filter((e) => e.license.toLowerCase() === "isc");
  if (isc.length) lines.push("## ISC license (applies to each ISC notebook above, with that notebook's copyright line)", "", ...ISC_TEXT.split("\n"), "");
  const other = entries.filter((e) => e.license.toLowerCase() !== "isc");
  if (other.length) lines.push("## Other licenses", "", `${other.map((e) => `${e.name} is ${e.license.toUpperCase()}`).join("; ")}. Its license text must be added before it ships.`, "");
  return lines.join("\n");
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const here = dirname(fileURLToPath(import.meta.url));
  const names = JSON.parse(readFileSync(join(here, "notebooks.json"), "utf8")).notebooks;
  const fetcher = createFetcher({ store: diskStore(join(here, ".cache")) });
  const entries = [];
  const rejected = [];
  for (const name of [...names].sort()) {
    const out = await ingestNotebook(name, fetcher);
    if (out.rejected) {
      rejected.push({ name, reason: out.rejected });
      console.log(rejectedLine(name, out.rejected));
      continue;
    }
    writeNotebook(here, out);
    entries.push(out.entry);
    console.log(`vendored ${name} v${out.entry.version} (${out.entry.license}, ${out.entry.files.length} files)`);
  }
  writeFileSync(join(here, "manifest.json"), `${JSON.stringify({ notebooks: entries, rejected }, null, 2)}\n`);
  writeFileSync(join(here, "NOTICE.md"), `${renderNotice(entries)}\n`);
  // The log is evidence of every request ever made for this corpus: append, never overwrite.
  // Written before the bundle step, which throws when the corpus fails verification.
  if (fetcher.log.length) appendFileSync(join(here, "requests.log"), `${fetcher.log.map(logLine).join("\n")}\n`);
  generateBundle(here);
  console.log(`${fetcher.log.length} network requests this run`);
}
