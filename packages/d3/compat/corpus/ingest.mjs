// Build-time ingest of Observable notebooks into compat/corpus. Run: node compat/corpus/ingest.mjs
//
// This is the only code that talks to Observable. It is polite (one request at a time, at least
// minIntervalMs apart, Retry-After honoured, every response cached on disk so a rerun asks for nothing),
// and it vendors only notebooks whose own API record names a permissive license. Nothing here runs at
// app runtime: the app only ever sees the reviewed, hash-pinned files this writes.

import { appendFileSync, closeSync, existsSync, lstatSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { generateBundle } from "./bundle.mjs";
import {
  folderFor,
  helperCandidates,
  importedNotebooks,
  isCommitted,
  isCorpusFileName,
  isNotebookName,
  isSha256,
  largeFilePath,
  MAX_COMMITTED_FILE_BYTES,
  MAX_COMMITTED_TOTAL_BYTES,
  MAX_FILE_NAME,
  safeFileName,
  scanModule,
  sha256,
  storedLargeFile,
  verifyCorpus,
} from "./integrity.mjs";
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

/** Fetch one notebook and its attachments. Returns { entry, documentText, attachments } or { rejected, imports? }. */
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
  let found = scanModule(moduleText, REQUIRE_ALLOWLIST);
  let helpers = {};
  if (found.length) {
    helpers = helperCandidates(moduleText);
    found = scanModule(moduleText, REQUIRE_ALLOWLIST, helpers);
  }
  if (found.length) {
    const listed = found.slice(0, MAX_SCAN_HITS).map((f) => `${scanToken(f.token)} at line ${f.line}`);
    if (found.length > MAX_SCAN_HITS) listed.push(`and ${found.length - MAX_SCAN_HITS} more`);
    return { rejected: `module.js: ${listed.join("; ")}`, imports: importedNotebooks(moduleText) };
  }

  const attachments = new Map();
  const files = [];
  for (const file of doc.files ?? []) {
    if (!safeFileName(file.name)) return { rejected: `attachment name ${quoteRemote(file.name)} is not a plain file name` };
    if (file.name.length > MAX_FILE_NAME) return { rejected: `attachment name ${quoteRemote(file.name)} is longer than ${MAX_FILE_NAME} characters` };
    const { href, problem } = checkedAttachmentUrl(file.url);
    if (problem) return { rejected: `attachment ${quoteRemote(file.name)}: ${problem}` };
    const got = await fetcher.get(href);
    if (got.status !== 200) return { rejected: `attachment ${quoteRemote(file.name)}: HTTP ${got.status}` };
    attachments.set(file.name, got.body);
    // Committed iff within the per-file limit (compat/README.md); a larger file goes to the store, not to git.
    files.push({ name: file.name, bytes: got.body.length, sha256: sha256(got.body), url: href, committed: got.body.length <= MAX_COMMITTED_FILE_BYTES });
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
      ...(Object.keys(helpers).length ? { helpers } : {}),
      files,
    },
  };
}

/**
 * Put a large file's bytes in the content-addressed store, .cache/files/<sha256>, after checking them against the
 * manifest's size and sha256. A mismatch throws and stores nothing. Written to a temporary name and renamed, so
 * the store never holds a partial file under a hash name. The temporary file is created exclusively ("wx"): a file
 * or symlink already at that name is refused (EEXIST), never written through and never removed, since it is not
 * ours. A write or rename that fails after this call created the file removes it.
 */
export function storeLargeFile(corpusDir, file, body, label = file.name) {
  const fail = (why) => new Error(label ? `${label}: ${why}` : why);
  if (!isSha256(file.sha256)) throw fail("the manifest sha256 is not a sha256");
  if (body.length !== file.bytes) throw fail(`got ${body.length} bytes, the manifest says ${file.bytes}`);
  if (sha256(body) !== file.sha256) throw fail("the bytes do not match the manifest sha256");
  const path = largeFilePath(corpusDir, file.sha256);
  mkdirSync(dirname(path), { recursive: true });
  const partial = `${path}.partial-${process.pid}`;
  let created = false;
  try {
    const fd = openSync(partial, "wx"); // EEXIST before creating anything
    created = true;
    try {
      writeFileSync(fd, body);
    } finally {
      closeSync(fd);
    }
    renameSync(partial, path);
  } catch (error) {
    if (created) rmSync(partial, { force: true });
    throw error;
  }
  return path;
}

function writeFileAtomic(path, text) {
  const partial = `${path}.partial-${process.pid}`;
  let created = false;
  try {
    const fd = openSync(partial, "wx");
    created = true;
    try {
      writeFileSync(fd, text);
    } finally {
      closeSync(fd);
    }
    renameSync(partial, path);
  } catch (error) {
    if (created) rmSync(partial, { force: true });
    throw error;
  }
}

/**
 * Write one ingested notebook. A committed attachment goes to notebooks/<folder>/files/; an uncommitted one goes to
 * the store and is removed from the folder if an older ingest left it there. A body over the per-file limit is
 * never committed, whatever the entry says.
 */
export function writeNotebook(corpusDir, { entry, documentText, moduleText, attachments }) {
  const folder = join(corpusDir, "notebooks", folderFor(entry.name));
  mkdirSync(join(folder, "files"), { recursive: true });
  writeFileSync(join(folder, "document.json"), documentText);
  writeFileSync(join(folder, "module.js"), moduleText);
  for (const file of entry.files) {
    const body = attachments.get(file.name);
    const label = `${entry.name}/${file.name}`;
    if (!body) throw new Error(`${label}: listed in the manifest entry but not fetched`);
    if (!isCommitted(file)) {
      storeLargeFile(corpusDir, file, body, label);
      rmSync(join(folder, "files", file.name), { force: true });
    } else if (body.length > MAX_COMMITTED_FILE_BYTES) {
      throw new Error(`${label}: ${body.length} bytes is over the ${MAX_COMMITTED_FILE_BYTES} byte limit for a committed file`);
    } else writeFileSync(join(folder, "files", file.name), body);
  }
  return folder;
}

/** Bytes of committed attachments in one manifest entry. */
const committedBytes = (entry) => entry.files.filter(isCommitted).reduce((sum, f) => sum + f.bytes, 0);

/**
 * The manifest a run merges into: { notebooks, rejected }, empty when there is none. A manifest that cannot be read
 * as one throws: a run must never replace what it cannot read.
 */
function previousManifest(corpusDir) {
  const path = join(corpusDir, "manifest.json");
  if (!existsSync(path)) return { notebooks: [], rejected: [] };
  const fail = (why) => new Error(`${path}: ${why}. Fix or remove it; nothing was fetched or written.`);
  let manifest;
  try {
    manifest = JSON.parse(readFileSync(path, "utf8"));
  } catch {
    throw fail("not JSON");
  }
  const notebooks = manifest?.notebooks;
  const rejected = manifest?.rejected ?? [];
  if (!Array.isArray(notebooks)) throw fail("notebooks is not a list");
  if (!Array.isArray(rejected) || !rejected.every((r) => typeof r?.name === "string")) throw fail("rejected is not a list of entries with string names");
  for (const [i, r] of rejected.entries()) {
    if (r.imports !== undefined && (!Array.isArray(r.imports) || !r.imports.every(isNotebookName))) throw fail(`rejected[${i}].imports is not a list of notebook names`);
  }
  const problem = entryProblem(notebooks, new Set(rejected.map((r) => r.name)));
  if (problem) throw fail(problem);
  return { notebooks, rejected };
}

/**
 * The first problem with a manifest's notebook entries, or undefined. A kept entry feeds the committed total and
 * NOTICE.md, so it is held to verifyCorpus's entry rules: a notebook name, unique, not also rejected, a string
 * license, and files that are plain names with a non-negative integer byte count and a boolean or absent committed.
 */
function entryProblem(notebooks, rejectedNames) {
  const seen = new Set();
  for (const [i, e] of notebooks.entries()) {
    if (!isNotebookName(e?.name)) return `notebooks[${i}] has no notebook name`;
    const at = `notebooks[${i}] ${quoteRemote(e.name)}`;
    if (seen.has(e.name)) return `${at}: duplicate entry`;
    seen.add(e.name);
    if (rejectedNames.has(e.name)) return `${at}: listed under both notebooks and rejected`;
    if (typeof e.license !== "string") return `${at}: license is not a string`;
    if (!Array.isArray(e.files)) return `${at}: files is not a list`;
    for (const [j, f] of e.files.entries()) {
      if (!safeFileName(f?.name)) return `${at}: files[${j}].name is not a plain file name`;
      if (!Number.isSafeInteger(f.bytes) || f.bytes < 0) return `${at}: files[${j}].bytes is not a non-negative integer`;
      if (f.committed !== undefined && typeof f.committed !== "boolean") return `${at}: files[${j}].committed is not a boolean`;
    }
  }
  return undefined;
}

/**
 * Plan removal of manifest-owned stale paths without writing or deleting anything.
 * Keep case and Unicode aliases: deleting one could delete the replacement on a case-insensitive filesystem.
 * On a case-sensitive filesystem, a retained alias can be an unlisted orphan; final verification reports it.
 */
export function planStaleRemovals(corpusDir, previous, processed, accepted, rejected) {
  const plan = [];
  const fail = (name, why) => new Error(`${quoteRemote(name)}: ${why}; Nothing was written.`);
  const inspect = (path, name) => {
    try {
      return lstatSync(path);
    } catch (error) {
      if (error.code === "ENOENT") return undefined;
      throw fail(name, `lstat failed: ${error.code ?? "UNKNOWN"}`);
    }
  };
  const notebooksRoot = resolve(corpusDir, "notebooks");
  const owner = previous.notebooks.find((entry) => isNotebookName(entry?.name))?.name ?? accepted[0]?.entry.name ?? "corpus";
  const rootStat = inspect(notebooksRoot, owner);
  const kept = previous.notebooks.filter((entry) => isNotebookName(entry?.name) && !processed.has(entry.name));
  const missingFolder = (name) => new Error(`${quoteRemote(name)}: its folder is missing; include it in this run`);
  if (!rootStat) {
    if (kept.length) throw missingFolder(kept[0].name);
    return plan;
  }
  if (!rootStat.isDirectory()) throw fail(owner, "notebooks is not a real directory");
  for (const entry of kept) {
    const label = `notebooks/${folderFor(entry.name)}`;
    const stat = inspect(resolve(notebooksRoot, folderFor(entry.name)), entry.name);
    if (!stat) throw missingFolder(entry.name);
    if (!stat.isDirectory()) throw fail(entry.name, `${label} is not a real directory`);
  }
  const nextByName = new Map(accepted.map((out) => [out.entry.name, out.entry]));
  const rejectedNames = new Set(rejected.map((entry) => entry.name));
  for (const entry of previous.notebooks) {
    if (!isNotebookName(entry?.name) || !processed.has(entry.name)) continue;
    const next = nextByName.get(entry.name);
    if (!next && !rejectedNames.has(entry.name)) continue;
    const label = `notebooks/${folderFor(entry.name)}`;
    const folder = resolve(notebooksRoot, folderFor(entry.name));
    if (!folder.startsWith(notebooksRoot + sep)) continue;
    const folderStat = inspect(folder, entry.name);
    if (!folderStat) continue;
    if (!folderStat.isDirectory()) throw fail(entry.name, `${label} is not a real directory`);
    if (!next) {
      plan.push({ path: folder, recursive: true, message: `removed notebook ${quoteRemote(entry.name)}` });
      continue;
    }
    const filesDir = resolve(folder, "files");
    const filesStat = inspect(filesDir, entry.name);
    if (!filesStat) continue;
    if (!filesStat.isDirectory()) throw fail(entry.name, `${label}/files is not a real directory`);
    const fold = (name) => name.normalize("NFC").toLowerCase();
    const nextFiles = new Map(next.files.map((file) => [fold(file.name), file]));
    for (const file of entry.files ?? []) {
      if (!isCorpusFileName(file?.name)) continue;
      const replacement = nextFiles.get(fold(file.name));
      if (replacement) {
        // A case-only write keeps the old directory spelling on APFS. Rename only the same regular file;
        // separate files on a case-sensitive filesystem remain untouched for final verification to report.
        if (file.name !== replacement.name && file.name.toLowerCase() === replacement.name.toLowerCase() && isCommitted(replacement)) {
          const path = resolve(filesDir, file.name);
          const renameTo = resolve(filesDir, replacement.name);
          const before = inspect(path, entry.name);
          const after = inspect(renameTo, entry.name);
          if (before?.isFile() && after?.isFile() && before.dev === after.dev && before.ino === after.ino) {
            plan.push({ path, renameTo, message: `renamed attachment ${quoteRemote(entry.name)} ${quoteRemote(file.name)} to ${quoteRemote(replacement.name)}` });
          }
        }
        continue;
      }
      const path = resolve(filesDir, file.name);
      if (!path.startsWith(filesDir + sep)) continue;
      const stat = inspect(path, entry.name);
      if (!stat) continue;
      if (stat.isDirectory()) throw fail(entry.name, `${label}/files/${quoteRemote(file.name)} is not a file`);
      plan.push({ path, recursive: false, message: `removed attachment ${quoteRemote(entry.name)} ${quoteRemote(file.name)}` });
    }
  }
  return plan;
}

export function applyRemovals(plan, log = console.log) {
  for (const removal of plan) {
    if (removal.renameTo) renameSync(removal.path, removal.renameTo);
    else rmSync(removal.path, removal.recursive ? { recursive: true, force: true } : { force: true });
    log(removal.message);
  }
}

/** Kept for the isolated attack tests; ingestCorpus plans before its first write. */
export function removeStaleCorpusEntries(corpusDir, previous, processed, accepted, rejected, log = console.log) {
  applyRemovals(planStaleRemovals(corpusDir, previous, processed, accepted, rejected), log);
}

const byName = (a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);

/**
 * Fetch the given names, check the committed total, plan cleanup, then write notebooks, manifest.json and NOTICE.md.
 * A run replaces only processed names; other entries and their folders are kept and count toward the committed total.
 * Only paths listed by the previous manifest are removed. Nothing is dropped to make room under the byte limit.
 *
 * Anything the plan phase can refuse (hostile paths, symlinked notebook/files folders, missing kept folders,
 * unreadable paths) throws before any write or deletion: the corpus is untouched.
 * After the plan, writes and removals are not transactional: an I/O failure (for example EACCES) while removing
 * can leave some removals done; the rerun is safe because already-removed paths are skipped.
 * A run that finishes has passed verifyCorpus; if verifyCorpus fails after the writes, the run throws
 * (loud, not rolled back).
 */
export async function ingestCorpus(corpusDir, names, fetcher, log = console.log) {
  const previous = previousManifest(corpusDir);
  const processed = new Set(names);
  const kept = previous.notebooks.filter((e) => !processed.has(e.name));
  const accepted = [];
  const rejected = previous.rejected.filter((r) => !processed.has(r.name));
  let total = kept.reduce((sum, e) => sum + committedBytes(e), 0);
  for (const name of [...processed].sort()) {
    const out = await ingestNotebook(name, fetcher);
    if (out.rejected) {
      rejected.push({ name, reason: out.rejected, ...(out.imports?.length ? { imports: out.imports } : {}) });
      log(rejectedLine(name, out.rejected));
      continue;
    }
    const adds = committedBytes(out.entry);
    if (total + adds >= MAX_COMMITTED_TOTAL_BYTES) {
      throw new Error(
        `${name}: its ${adds} bytes of committed attachments bring the corpus total to ${total + adds} bytes, at or over the ${MAX_COMMITTED_TOTAL_BYTES} byte limit. Nothing was written.`,
      );
    }
    total += adds;
    accepted.push(out);
  }
  const removals = planStaleRemovals(corpusDir, previous, processed, accepted, rejected);
  for (const out of accepted) {
    writeNotebook(corpusDir, out);
    const kept = out.entry.files.filter((f) => !isCommitted(f)).length;
    log(`vendored ${out.entry.name} v${out.entry.version} (${out.entry.license}, ${out.entry.files.length} files${kept ? `, ${kept} in .cache/files` : ""})`);
  }
  applyRemovals(removals, log);
  const entries = [...kept, ...accepted.map((out) => out.entry)].sort(byName);
  rejected.sort(byName);
  writeFileAtomic(join(corpusDir, "manifest.json"), `${JSON.stringify({ notebooks: entries, rejected }, null, 2)}\n`);
  writeFileSync(join(corpusDir, "NOTICE.md"), `${renderNotice(entries)}\n`);
  const verification = verifyCorpus(corpusDir);
  if (!verification.ok) {
    const problems = verification.problems.slice(0, 3).map((problem) => problem.replace(/[\r\n]/g, " ").slice(0, 400)).join("; ");
    const more = verification.problems.length > 3 ? ` and ${verification.problems.length - 3} more` : "";
    throw new Error(`ingest finished writing but the corpus does not verify: ${problems}${more}. Restore with git or fix these and rerun.`);
  }
  return { entries, rejected };
}

/**
 * `ingest.mjs --fetch-large`: for every uncommitted file in manifest.json that the store does not hold with the
 * right size and sha256, fetch its recorded URL (checked first) and verify size and sha256 before storing it. A
 * mismatch or a refused URL is a failure and stores nothing. A file already in .cache/files costs no request.
 *
 * The fetcher is createFetcher with `fetcherOptions` (the same spacing, retries and redirect rules as ingest) and
 * deliberately NO URL store: diskStore keeps every response, a 404 or a body with the wrong bytes included, and
 * would replay a bad one on every later run. The only thing kept between runs is a verified file in .cache/files.
 * Returns { fetched, cached, failed, log }: lists of "<notebook>/<file>" (failed: with why) and the request log.
 * Anything that escapes the per-file handling is rethrown with `log` attached, so the requests already made are
 * still recorded in requests.log.
 */
export async function fetchLarge(corpusDir, fetcherOptions = {}) {
  const fetcher = createFetcher({ ...fetcherOptions, store: undefined });
  try {
    return await fetchLargeWith(corpusDir, fetcher);
  } catch (error) {
    const failure = error instanceof Error ? error : new Error("--fetch-large failed", { cause: error });
    failure.log = fetcher.log;
    throw failure;
  }
}

async function fetchLargeWith(corpusDir, fetcher) {
  const manifest = JSON.parse(readFileSync(join(corpusDir, "manifest.json"), "utf8"));
  const result = { fetched: [], cached: [], failed: [], log: fetcher.log };
  for (const entry of Array.isArray(manifest?.notebooks) ? manifest.notebooks : []) {
    for (const file of Array.isArray(entry?.files) ? entry.files : []) {
      if (!file || isCommitted(file)) continue;
      const label = `${isNotebookName(entry.name) ? entry.name : quoteRemote(entry.name)}/${safeFileName(file.name) ? file.name : quoteRemote(file.name)}`;
      if (!isSha256(file.sha256)) {
        result.failed.push(`${label}: the manifest sha256 is not a sha256`);
        continue;
      }
      // A store file that is wrong in any way is fetched again and replaced only once the new bytes verify.
      if (storedLargeFile(corpusDir, file).ok) {
        result.cached.push(label);
        continue;
      }
      const { href, problem } = checkedAttachmentUrl(file.url);
      if (problem) {
        result.failed.push(`${label}: ${problem}`);
        continue;
      }
      try {
        const got = await fetcher.get(href);
        if (got.status !== 200) throw new Error(`HTTP ${got.status}`);
        storeLargeFile(corpusDir, file, got.body, "");
        result.fetched.push(label);
      } catch (error) {
        result.failed.push(`${label}: ${error?.message ?? error}`);
      }
    }
  }
  return result;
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

/** A bad command line or listing: the CLI prints the message as one line and exits 2. */
export class UsageError extends Error {
  name = "UsageError";
}

const USAGE = "usage: node compat/corpus/ingest.mjs [--fetch-large | [--listing=<file>] [--limit=<n>]]";

/**
 * The command line: { fetchLarge, listing?, limit? }. Each flag at most once; --fetch-large alone; --limit a positive
 * integer written plainly (no sign, no leading zero, no exponent). Anything else throws a UsageError.
 */
export function parseIngestArgs(args) {
  const usage = () => new UsageError(`${USAGE} (got ${args.map((a) => quoteRemote(a)).join(" ")})`);
  const out = { fetchLarge: false };
  for (const arg of args) {
    if (arg === "--fetch-large" && !out.fetchLarge) out.fetchLarge = true;
    else if (arg.startsWith("--listing=") && arg.length > "--listing=".length && out.listing === undefined) out.listing = arg.slice("--listing=".length);
    else if (arg.startsWith("--limit=") && out.limit === undefined) {
      const value = arg.slice("--limit=".length);
      const limit = Number(value);
      if (!/^[1-9]\d*$/.test(value) || !Number.isSafeInteger(limit)) throw new UsageError(`--limit must be a positive integer (got ${quoteRemote(value)})`);
      out.limit = limit;
    } else throw usage();
  }
  if (out.fetchLarge && args.length > 1) throw usage();
  return out;
}

/** The `notebooks` names of a { notebooks: [...] } file: strings, or a UsageError naming the flag and the problem. */
function namesFrom(path, flag, read) {
  const fail = (why) => new UsageError(`${flag} ${quoteRemote(path, 200)}: ${why}`);
  let text;
  try {
    text = readFileSync(path, "utf8");
  } catch (error) {
    throw fail(`cannot be read (${error?.code ?? "error"})`);
  }
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw fail("is not valid JSON");
  }
  if (!Array.isArray(parsed?.notebooks)) throw fail("has no notebooks array");
  return parsed.notebooks.map((item, i) => {
    const name = read(item);
    if (typeof name !== "string") throw fail(`notebooks[${i}] has no string name`);
    return name;
  });
}

/**
 * The names a run ingests: notebooks.json, unioned with the listing's notebooks[].name when `listing` is given (a
 * path relative to corpusDir, or absolute), de-duplicated and sorted; then the first `limit` of them. The union means
 * a listing never drops a notebooks.json name. A string that is not a notebook name is kept: ingestNotebook rejects it
 * before any request, and it is listed under `rejected`.
 */
export function ingestNames(corpusDir, { listing, limit } = {}) {
  const names = new Set(namesFrom(join(corpusDir, "notebooks.json"), "notebooks.json", (item) => item));
  if (listing !== undefined) for (const name of namesFrom(resolve(corpusDir, listing), "--listing", (item) => item?.name)) names.add(name);
  const sorted = [...names].sort();
  return limit === undefined ? sorted : sorted.slice(0, limit);
}

/**
 * Where a run's request log goes. requests.log is tracked: the evidence of every request that ingested the corpus,
 * appended to, never overwritten. --fetch-large only restores bytes the manifest already pins into the store, on
 * every CI runner, so its log stays in the git-ignored .cache and does not change what is committed.
 */
export const requestLogPath = (corpusDir, fetchLargeRun) =>
  fetchLargeRun ? join(corpusDir, ".cache", "fetch-large.log") : join(corpusDir, "requests.log");

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const here = dirname(fileURLToPath(import.meta.url));
  let options;
  let names;
  try {
    options = parseIngestArgs(process.argv.slice(2));
    if (!options.fetchLarge) names = ingestNames(here, options);
  } catch (error) {
    if (!(error instanceof UsageError)) throw error;
    console.error(error.message);
    process.exit(2);
  }
  let log = [];
  try {
    if (options.fetchLarge) {
      const { fetched, cached, failed, log: requests } = await fetchLarge(here).catch((error) => {
        if (Array.isArray(error?.log)) log = error.log;
        throw error;
      });
      log = requests;
      for (const label of fetched) console.log(`fetched ${label}`);
      for (const line of failed) console.error(`failed ${line}`);
      console.log(`--fetch-large: ${fetched.length} fetched, ${cached.length} already in .cache/files, ${failed.length} failed`);
      if (failed.length) process.exitCode = 1;
    } else {
      const fetcher = createFetcher({ store: diskStore(join(here, ".cache")) });
      log = fetcher.log;
      await ingestCorpus(here, names, fetcher);
    }
  } finally {
    // Written even when the run fails, and before the bundle step, which throws when the corpus fails verification.
    if (log.length) {
      const target = requestLogPath(here, options.fetchLarge);
      mkdirSync(dirname(target), { recursive: true });
      appendFileSync(target, `${log.map(logLine).join("\n")}\n`);
    }
  }
  if (!options.fetchLarge) generateBundle(here);
  console.log(`${log.length} network requests this run`);
}
