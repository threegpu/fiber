// Build-time ingest of Observable notebooks into compat/corpus. Run: node compat/corpus/ingest.mjs
//
// This is the only code that talks to Observable. It is polite (one request at a time, at least
// minIntervalMs apart, Retry-After honoured, every response cached on disk so a rerun asks for nothing),
// and it vendors only notebooks whose own API record names a permissive license. Nothing here runs at
// app runtime: the app only ever sees the reviewed, hash-pinned files this writes.

import { createHash } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { renderBundle } from "./bundle.mjs";

const sha256 = (data) => createHash("sha256").update(data).digest("hex");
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

  async function get(url) {
    if (memo.has(url)) return memo.get(url);
    const stored = store?.get(url);
    if (stored) {
      memo.set(url, stored);
      return stored;
    }
    for (let attempt = 0; ; attempt++) {
      const wait = lastStart + minIntervalMs - now();
      if (wait > 0) await sleep(wait);
      lastStart = now();
      let res;
      try {
        res = await fetchImpl(url, { headers: { "user-agent": userAgent, accept: "*/*" }, redirect: "follow" });
      } catch (error) {
        log.push({ url, status: 0, attempt, error: String(error?.message ?? error) });
        if (attempt >= maxRetries) throw new Error(`${url}: ${error?.message ?? error} after ${maxRetries} retries`);
        await sleep(retryDelay(undefined, attempt));
        continue;
      }
      log.push({ url, status: res.status, attempt });
      if (res.status === 429 || res.status >= 500) {
        if (attempt >= maxRetries) throw new Error(`${url}: HTTP ${res.status} after ${maxRetries} retries`);
        await sleep(retryDelay(res, attempt));
        continue;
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

const safeFileName = (name) => typeof name === "string" && name.length > 0 && !/[\\/\0]/.test(name) && name !== "." && name !== "..";
export const folderFor = (name) => name.replace(/^@/, "").replace(/\//g, "__");

/** Fetch one notebook and its attachments. Returns { entry, documentText, attachments } or { rejected }. */
export async function ingestNotebook(name, fetcher) {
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
  if (!isPermissive(doc.license)) return { rejected: `license "${doc.license ?? "none"}" is not on the permissive list` };

  // The compiled module is plain cell functions plus define(runtime, observer): ordinary source an app
  // bundler can include, so nothing is evaluated from the network at runtime.
  const moduleUrl = `https://api.observablehq.com/${name}@${doc.version}.js?v=4`;
  const compiled = await fetcher.get(moduleUrl);
  if (compiled.status !== 200) return { rejected: `compiled module ${moduleUrl}: HTTP ${compiled.status}` };
  const moduleText = compiled.body.toString("utf8");

  const attachments = new Map();
  const files = [];
  for (const file of doc.files ?? []) {
    if (!safeFileName(file.name)) return { rejected: `attachment name "${file.name}" is not a plain file name` };
    const got = await fetcher.get(file.url);
    if (got.status !== 200) return { rejected: `attachment ${file.name}: HTTP ${got.status}` };
    attachments.set(file.name, got.body);
    files.push({ name: file.name, bytes: got.body.length, sha256: sha256(got.body), url: file.url });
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

/** NOTICE.md from the manifest alone, so it cannot drift from what is vendored. */
export function renderNotice(entries) {
  const lines = [
    "# Third-party notices: vendored Observable notebooks",
    "",
    "Generated by compat/corpus/ingest.mjs from manifest.json. Do not edit by hand.",
    "Each notebook below is copied unchanged from Observable under the license its own record names.",
    "",
  ];
  for (const e of entries) {
    lines.push(`## ${e.title} (${e.name})`, "", `- Source: ${e.url} (version ${e.version})`, `- License: ${e.license.toUpperCase()}`, `- ${e.copyright ?? "Copyright: not stated by the notebook record"}`);
    if (e.files.length) lines.push(`- Attached data: ${e.files.map((f) => f.name).join(", ")} (shipped with the notebook; upstream source and terms not verified, review before this data ships anywhere public)`);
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
      console.log(`rejected ${name}: ${out.rejected}`);
      continue;
    }
    writeNotebook(here, out);
    entries.push(out.entry);
    console.log(`vendored ${name} v${out.entry.version} (${out.entry.license}, ${out.entry.files.length} files)`);
  }
  writeFileSync(join(here, "manifest.json"), `${JSON.stringify({ notebooks: entries, rejected }, null, 2)}\n`);
  writeFileSync(join(here, "NOTICE.md"), `${renderNotice(entries)}\n`);
  writeFileSync(join(here, "bundle.generated.mjs"), renderBundle(entries, (name, file) => readFileSync(join(here, "notebooks", folderFor(name), "files", file)), (name) => readFileSync(join(here, "notebooks", folderFor(name), "module.js"))));
  // The log is evidence of every request ever made for this corpus: append, never overwrite.
  if (fetcher.log.length) appendFileSync(join(here, "requests.log"), `${fetcher.log.map((l) => `${l.status} ${l.url}${l.attempt ? ` (attempt ${l.attempt + 1})` : ""}`).join("\n")}\n`);
  console.log(`${fetcher.log.length} network requests this run`);
}
