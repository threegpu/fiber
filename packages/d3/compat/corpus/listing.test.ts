// Ingesting from a saved listing (--listing), partial runs (--limit), the manifest merge rule and resuming a killed run.
// Every test is offline: fetchers are fakes that record what they were asked for, and a spawned ingest.mjs runs with
// fetch replaced by a function that throws, and only on arguments that must exit 2 before any request.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
// @ts-expect-error plain ESM scripts, not part of the typechecked package
import { createFetcher, diskStore, ingestCorpus, ingestNames, parseIngestArgs, UsageError } from "./ingest.mjs";
// @ts-expect-error plain ESM scripts, not part of the typechecked package
import { MAX_COMMITTED_FILE_BYTES, verifyCorpus } from "./integrity.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const sha = (b: string | Buffer) => createHash("sha256").update(b).digest("hex");
const FILE_HOST = "https://static.observableusercontent.com/files/";
const MODULE = "export default function define(runtime, observer) {}\n";
const docUrl = (name: string) => `https://api.observablehq.com/document/${name}`;

type Files = Record<string, Buffer>;

/** A recording fetchImpl over fake notebooks (version 2, ISC). A name not listed is a 404. */
function observable(notebooks: Record<string, Files>, opts: { failAt?: (url: string) => boolean; module?: string } = {}) {
  const requests: string[] = [];
  const bodies = new Map<string, Buffer>();
  for (const [name, files] of Object.entries(notebooks)) {
    const doc = { id: name, version: 2, title: name, license: "isc", nodes: [], files: Object.keys(files).map((f) => ({ name: f, url: `${FILE_HOST}${sha(name + f)}` })) };
    bodies.set(docUrl(name), Buffer.from(JSON.stringify(doc)));
    bodies.set(`https://api.observablehq.com/${name}@2.js?v=4`, Buffer.from(opts.module ?? MODULE));
    for (const [f, body] of Object.entries(files)) bodies.set(`${FILE_HOST}${sha(name + f)}`, body);
  }
  const fetchImpl = async (url: string) => {
    requests.push(url);
    if (opts.failAt?.(url)) throw new Error("killed");
    const body = bodies.get(url);
    return { status: body ? 200 : 404, headers: { get: () => null }, arrayBuffer: async () => body ?? Buffer.from("") };
  };
  return { fetchImpl, requests };
}

let t = 0;
const fetcherFor = (fetchImpl: unknown, store?: unknown) => createFetcher({ fetchImpl, sleep: async () => {}, now: () => (t += 10_000), maxRetries: 0, store });
const quiet = () => {};
const tmp = () => mkdtempSync(join(tmpdir(), "corpus-listing-"));
const readManifest = (dir: string) => JSON.parse(readFileSync(join(dir, "manifest.json"), "utf8"));
const namesIn = (dir: string) => readManifest(dir).notebooks.map((e: { name: string }) => e.name);

const SLASH2 = ["@d3/bar-chart/2", "@d3/line-chart/2", "@d3/scatterplot/2", "@d3/histogram/2", "@d3/donut-chart/2"];

/** A corpus dir with notebooks.json and, optionally, a listing file. */
function corpusDir(notebooks: string[], listing?: unknown, listingText?: string) {
  const dir = tmp();
  writeFileSync(join(dir, "notebooks.json"), JSON.stringify({ notebooks }));
  if (listing !== undefined || listingText !== undefined) writeFileSync(join(dir, "listing.json"), listingText ?? JSON.stringify(listing));
  return dir;
}
/** The UsageError fn throws; fails when it throws anything else, or nothing. */
function usageError(fn: () => unknown) {
  try {
    fn();
  } catch (error) {
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).name).toBe("UsageError");
    expect(error).toBeInstanceOf(UsageError);
    return error as Error;
  }
  throw new Error("expected a UsageError, nothing was thrown");
}
const listingOf = (...names: unknown[]) => ({ collection: "@d3/gallery", notebooks: names.map((name) => ({ name, title: "t", version: 1 })) });

describe("ingestNames", () => {
  it("without a listing is notebooks.json, sorted", () => {
    expect(ingestNames(corpusDir(SLASH2), {})).toEqual([...SLASH2].sort());
  });

  it("unions the listing with notebooks.json: the /2 names stay, duplicates collapse, order sorted", () => {
    const dir = corpusDir(SLASH2, listingOf("@d3/zoom", "@d3/line-chart/2", "@d3/arc-diagram", "@d3/zoom", "@d3/line-chart"));
    expect(ingestNames(dir, { listing: "listing.json" })).toEqual([
      "@d3/arc-diagram",
      "@d3/bar-chart/2",
      "@d3/donut-chart/2",
      "@d3/histogram/2",
      "@d3/line-chart",
      "@d3/line-chart/2",
      "@d3/scatterplot/2",
      "@d3/zoom",
    ]);
  });

  it("takes an absolute listing path too", () => {
    const dir = corpusDir(["@d3/b/2"], listingOf("@d3/a"));
    expect(ingestNames(dir, { listing: join(dir, "listing.json") })).toEqual(["@d3/a", "@d3/b/2"]);
  });

  it("on the committed gallery listing keeps every notebooks.json name: 148 names, sorted, unique", () => {
    const names = ingestNames(here, { listing: "gallery-listing.json" });
    const committed = JSON.parse(readFileSync(join(here, "notebooks.json"), "utf8")).notebooks;
    expect(names).toHaveLength(148);
    expect(new Set(names).size).toBe(names.length);
    expect(names).toEqual([...names].sort());
    for (const name of committed) expect(names).toContain(name);
  });

  it("--limit slices after sorting", () => {
    // Slicing before the sort, in either concatenation order, gives a different pair.
    const dir = corpusDir(["@d3/m/2", "@d3/b/2"], listingOf("@d3/z", "@d3/a"));
    expect(ingestNames(dir, { listing: "listing.json", limit: 2 })).toEqual(["@d3/a", "@d3/b/2"]);
    expect(ingestNames(dir, { listing: "listing.json", limit: 99 })).toEqual(["@d3/a", "@d3/b/2", "@d3/m/2", "@d3/z"]);
  });

  it("passes a string that is not a notebook name through, for ingest to reject", () => {
    const dir = corpusDir(["@d3/b/2"], listingOf("../../etc/passwd", "@d3/a"));
    expect(ingestNames(dir, { listing: "listing.json" })).toEqual(["../../etc/passwd", "@d3/a", "@d3/b/2"]);
  });

  it.each([
    ["not JSON", undefined, "{ nope"],
    ["no notebooks array", { notebooks: "x" }, undefined],
    ["a top-level array", [], undefined],
    ["null", null, undefined],
    ["a non-string name", listingOf("@d3/a", 7), undefined],
    ["a missing name", { notebooks: [{ title: "x" }] }, undefined],
    ["a null entry", { notebooks: [null] }, undefined],
  ])("a listing with %s is a UsageError", (_, listing, text) => {
    const dir = corpusDir(["@d3/b/2"], listing, text);
    expect(usageError(() => ingestNames(dir, { listing: "listing.json" })).message).toMatch(/^--listing /);
  });

  it("a listing that does not exist is a UsageError", () => {
    expect(usageError(() => ingestNames(corpusDir(["@d3/b/2"]), { listing: "nope.json" })).message).toMatch(/^--listing .*nope\.json/);
  });
});

describe("parseIngestArgs", () => {
  it("parses the known flags", () => {
    expect(parseIngestArgs([])).toEqual({ fetchLarge: false });
    expect(parseIngestArgs(["--fetch-large"])).toEqual({ fetchLarge: true });
    expect(parseIngestArgs(["--listing=gallery-listing.json", "--limit=5"])).toEqual({ fetchLarge: false, listing: "gallery-listing.json", limit: 5 });
    expect(parseIngestArgs(["--limit=12"])).toEqual({ fetchLarge: false, limit: 12 });
  });

  it.each([["--limit=0"], ["--limit=-1"], ["--limit=1.5"], ["--limit=abc"], ["--limit="], ["--limit=01"], ["--limit=1e3"], ["--limit"], ["--limit=99999999999999999999"]])("%s is a UsageError", (arg) => {
    expect(usageError(() => parseIngestArgs([arg])).message).toMatch(/--limit/);
  });

  it.each([[["--listing="]], [["--listing"]], [["--bogus"]], [["--fetch-large", "--limit=2"]], [["--limit=2", "--limit=3"]], [["--listing=a", "--listing=b"]], [["x"]]])("%j is a UsageError", (args) => {
    expect(usageError(() => parseIngestArgs(args)).message).toMatch(/^usage: /);
  });
});

// A spawned node can take seconds to start on a loaded machine.
describe("ingest.mjs exits 2 on bad arguments and bad listings, before any request", { timeout: 30_000 }, () => {
  // fetch throws in the child: these runs must stop before the fetcher exists.
  const OFFLINE = 'data:text/javascript,globalThis.fetch=()=>{throw new Error("offline test: no requests")}';
  const run = (...args: string[]) => spawnSync(process.execPath, ["--import", OFFLINE, join(here, "ingest.mjs"), ...args], { encoding: "utf8", timeout: 20_000 });
  const expectUsage = (r: ReturnType<typeof run>, pattern: RegExp) => {
    expect(r.status, r.stderr).toBe(2);
    expect(r.stdout).toBe("");
    expect(r.stderr.trim().split("\n")).toHaveLength(1);
    expect(r.stderr).toMatch(pattern);
    expect(r.stderr).not.toMatch(/\n\s+at /);
  };

  it.each(["--limit=0", "--limit=-1", "--limit=1.5", "--limit=abc"])("%s", (arg) => expectUsage(run(arg), /--limit/));

  it("an unknown argument", () => expectUsage(run("--nope"), /usage/));

  it.each([
    ["not JSON", undefined, "{ nope"],
    ["no notebooks array", { collection: "x" }, undefined],
    ["a non-string name", listingOf("@d3/a", { evil: 1 }), undefined],
  ])("a listing with %s", (_, listing, text) => {
    const dir = corpusDir([], listing, text);
    expectUsage(run(`--listing=${join(dir, "listing.json")}`, "--limit=1"), /--listing/);
  });
});

describe("rejected notebook imports in the manifest", () => {
  it("writes names, preserves them through a partial run, and verifies", async () => {
    const dir = tmp();
    const api = observable({ "@d3/a": {} }, { module: 'import("/@d3/color-legend.js?v=4&resolutions=x@3");' });
    const lines: string[] = [];
    await ingestCorpus(dir, ["@d3/a"], fetcherFor(api.fetchImpl), (line: string) => lines.push(line));
    const rejected = [{ name: "@d3/a", reason: "module.js: import( at line 1", imports: ["@d3/color-legend"] }];
    expect(readManifest(dir).rejected).toEqual(rejected);
    expect(lines).toEqual(["rejected @d3/a: module.js: import( at line 1"]);
    expect(verifyCorpus(dir).ok).toBe(true);

    const later = observable({ "@d3/b": {} });
    await ingestCorpus(dir, ["@d3/b"], fetcherFor(later.fetchImpl), quiet);
    expect(readManifest(dir).rejected).toEqual(rejected);
    expect(namesIn(dir)).toEqual(["@d3/b"]);
    expect(later.requests).toEqual([docUrl("@d3/b"), "https://api.observablehq.com/@d3/b@2.js?v=4"]);
    expect(verifyCorpus(dir).ok).toBe(true);
  });

  it("omits imports entirely when no notebook name can be parsed", async () => {
    const dir = tmp();
    const api = observable({ "@d3/a": {} }, { module: "import(someVariable);" });
    await ingestCorpus(dir, ["@d3/a"], fetcherFor(api.fetchImpl), quiet);
    expect(readManifest(dir).rejected).toEqual([{ name: "@d3/a", reason: "module.js: import( at line 1" }]);
  });

  it.each([
    ["a string", "@d3/helper"],
    ["a non-string member", ["@d3/helper", 42]],
    ["an invalid name", ["../x"]],
    ["null", null],
  ])("refuses previous imports containing %s before any request or write", async (_, imports) => {
    const dir = tmp();
    const bad = JSON.stringify({ notebooks: [], rejected: [{ name: "@d3/k", reason: "module.js: import( at line 1", imports }] });
    writeFileSync(join(dir, "manifest.json"), bad);
    const api = observable({ "@d3/a": {} });
    await expect(ingestCorpus(dir, ["@d3/a"], fetcherFor(api.fetchImpl), quiet)).rejects.toThrow(/manifest\.json.*rejected\[0\]\.imports/);
    expect(api.requests).toEqual([]);
    expect(readFileSync(join(dir, "manifest.json"), "utf8")).toBe(bad);
    expect(existsSync(join(dir, "notebooks"))).toBe(false);
    expect(existsSync(join(dir, "NOTICE.md"))).toBe(false);
  });
});

describe("ingestCorpus with listing names", () => {
  it("a bad name lands in rejected with its reason, makes no request, and the rest are ingested", async () => {
    const dir = tmp();
    const api = observable({ "@d3/a": {}, "@d3/b/2": {} });
    const lines: string[] = [];
    const { entries, rejected } = await ingestCorpus(dir, ["@d3/a", "../../etc/passwd", "@d3/b/2"], fetcherFor(api.fetchImpl), (l: string) => lines.push(l));
    expect(entries.map((e: { name: string }) => e.name)).toEqual(["@d3/a", "@d3/b/2"]);
    expect(rejected).toEqual([{ name: "../../etc/passwd", reason: '"../../etc/passwd" is not a notebook name' }]);
    expect(readManifest(dir).rejected).toEqual(rejected);
    expect(api.requests.some((u) => u.includes(".."))).toBe(false);
    expect(lines).toContain('rejected "../../etc/passwd": "../../etc/passwd" is not a notebook name');
    expect(verifyCorpus(dir).ok).toBe(true);
  });
});

describe("the manifest merge rule: a run replaces only the names it processed", () => {
  const all = { "@d3/a": {}, "@d3/b": {}, "@d3/c/2": {} };

  it("a limited run keeps earlier entries, their folders and earlier rejections", async () => {
    const dir = tmp();
    await ingestCorpus(dir, ["@d3/a", "@d3/b", "@d3/c/2", "@d3/gone"], fetcherFor(observable(all).fetchImpl), quiet);
    expect(namesIn(dir)).toEqual(["@d3/a", "@d3/b", "@d3/c/2"]);
    expect(readManifest(dir).rejected.map((r: { name: string }) => r.name)).toEqual(["@d3/gone"]);

    // The partial run processes only @d3/a.
    const api = observable(all);
    const { entries } = await ingestCorpus(dir, ["@d3/a"], fetcherFor(api.fetchImpl), quiet);
    expect(api.requests).toEqual([docUrl("@d3/a"), "https://api.observablehq.com/@d3/a@2.js?v=4"]);
    expect(entries.map((e: { name: string }) => e.name)).toEqual(["@d3/a", "@d3/b", "@d3/c/2"]);
    expect(namesIn(dir)).toEqual(["@d3/a", "@d3/b", "@d3/c/2"]);
    expect(readManifest(dir).rejected.map((r: { name: string }) => r.name)).toEqual(["@d3/gone"]);
    for (const folder of ["d3__a", "d3__b", "d3__c__2"]) expect(existsSync(join(dir, "notebooks", folder, "module.js"))).toBe(true);
    expect(readFileSync(join(dir, "NOTICE.md"), "utf8")).toMatch(/@d3\/b\)[\s\S]*@d3\/c\/2\)/);
    expect(verifyCorpus(dir).ok).toBe(true);
  });

  it("a processed name's new result replaces its old one: a rejection is retried and can be vendored", async () => {
    const dir = tmp();
    await ingestCorpus(dir, ["@d3/a", "@d3/gone"], fetcherFor(observable({ "@d3/a": {} }).fetchImpl), quiet);
    expect(readManifest(dir).rejected.map((r: { name: string }) => r.name)).toEqual(["@d3/gone"]);
    await ingestCorpus(dir, ["@d3/gone"], fetcherFor(observable({ "@d3/gone": {} }).fetchImpl), quiet);
    expect(namesIn(dir)).toEqual(["@d3/a", "@d3/gone"]);
    expect(readManifest(dir).rejected).toEqual([]);
  });

  it("counts the kept entries' committed bytes toward the 5 MiB total", async () => {
    const dir = tmp();
    const capped = (n: number, seed: string) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`f${i}.csv`, Buffer.from(`${seed}${i}\n`.padEnd(MAX_COMMITTED_FILE_BYTES, "x"))]));
    const books = { "@d3/a": capped(20, "a"), "@d3/b": capped(20, "b") };
    await ingestCorpus(dir, ["@d3/a"], fetcherFor(observable(books).fetchImpl), quiet);
    const before = readFileSync(join(dir, "manifest.json"), "utf8");
    await expect(ingestCorpus(dir, ["@d3/b"], fetcherFor(observable(books).fetchImpl), quiet)).rejects.toThrow(/@d3\/b.*5242880 bytes/);
    expect(readFileSync(join(dir, "manifest.json"), "utf8")).toBe(before);
  }, 30_000);

  it("a manifest it cannot read stops the run before any request", async () => {
    for (const bad of ["{ nope", JSON.stringify({ notebooks: [{ name: "../x", files: [] }] }), JSON.stringify({ notebooks: {} }), JSON.stringify({ notebooks: [], rejected: [{ name: 3 }] })]) {
      const dir = tmp();
      writeFileSync(join(dir, "manifest.json"), bad);
      const api = observable({ "@d3/a": {} });
      await expect(ingestCorpus(dir, ["@d3/a"], fetcherFor(api.fetchImpl), quiet)).rejects.toThrow(/manifest\.json/);
      expect(api.requests).toEqual([]);
      expect(readFileSync(join(dir, "manifest.json"), "utf8")).toBe(bad);
    }
  });

  // A kept entry feeds the committed total and NOTICE.md: a bad one must stop the run before any request, not
  // turn the total into NaN or a string, or make renderNotice throw after the notebooks were written.
  const file = { name: "f.csv", bytes: 3, sha256: "0".repeat(64), committed: true };
  const entry = (over: object = {}, fileOver: object = {}) => ({ name: "@d3/k", license: "isc", title: "k", files: [{ ...file, ...fileOver }], ...over });
  const { bytes: _bytes, ...noBytes } = file;
  const { license: _license, ...noLicense } = entry();
  it.each([
    ["a file with no bytes", JSON.stringify({ notebooks: [{ ...entry(), files: [noBytes] }], rejected: [] }), /notebooks\[0\] "@d3\/k": files\[0\]\.bytes/],
    ["string bytes", JSON.stringify({ notebooks: [entry({}, { bytes: "3" })] }), /files\[0\]\.bytes/],
    ["NaN bytes (null in JSON)", JSON.stringify({ notebooks: [entry({}, { bytes: Number.NaN })] }), /files\[0\]\.bytes/],
    ["infinite bytes", JSON.stringify({ notebooks: [entry()] }).replace('"bytes":3', '"bytes":1e999'), /files\[0\]\.bytes/],
    ["negative bytes", JSON.stringify({ notebooks: [entry({}, { bytes: -1 })] }), /files\[0\]\.bytes/],
    ["fractional bytes", JSON.stringify({ notebooks: [entry({}, { bytes: 1.5 })] }), /files\[0\]\.bytes/],
    ["a non-boolean committed flag", JSON.stringify({ notebooks: [entry({}, { committed: "yes" })] }), /files\[0\]\.committed/],
    ["a file that is not a plain name", JSON.stringify({ notebooks: [entry({}, { name: "../x" })] }), /files\[0\]\.name/],
    ["a duplicate name", JSON.stringify({ notebooks: [entry(), entry()] }), /notebooks\[1\] "@d3\/k": duplicate/],
    ["a name in both lists", JSON.stringify({ notebooks: [entry()], rejected: [{ name: "@d3/k", reason: "x" }] }), /"@d3\/k".*both/],
    ["a missing license", JSON.stringify({ notebooks: [noLicense] }), /notebooks\[0\] "@d3\/k": license/],
  ])("a kept entry with %s stops the run before any request and writes nothing", async (_, bad, why) => {
    const dir = tmp();
    writeFileSync(join(dir, "manifest.json"), bad);
    const api = observable({ "@d3/a": {} });
    const error = await ingestCorpus(dir, ["@d3/a"], fetcherFor(api.fetchImpl), quiet).then(
      () => undefined,
      (e: Error) => e,
    );
    expect(error?.message).toMatch(/manifest\.json/);
    expect(error?.message).toMatch(why);
    expect(error?.message.split("\n")).toHaveLength(1);
    expect(api.requests).toEqual([]);
    expect(readFileSync(join(dir, "manifest.json"), "utf8")).toBe(bad);
    expect(existsSync(join(dir, "notebooks"))).toBe(false);
    expect(existsSync(join(dir, "NOTICE.md"))).toBe(false);
  });

  it("a well-formed kept entry passes the check (committed flag absent counts as committed)", async () => {
    const dir = tmp();
    // A real kept notebook (folder, document, module and file on disk: a run now refuses a kept entry whose folder
    // is missing, and ends by verifying the corpus), with the committed flag then removed from its manifest entry.
    await ingestCorpus(dir, ["@d3/k"], fetcherFor(observable({ "@d3/k": { "f.csv": Buffer.from("x,y\n") } }).fetchImpl), quiet);
    const manifest = readManifest(dir);
    expect(manifest.notebooks[0].files).toHaveLength(1);
    for (const f of manifest.notebooks[0].files) delete f.committed;
    writeFileSync(join(dir, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);
    const api = observable({ "@d3/a": {} });
    const { entries } = await ingestCorpus(dir, ["@d3/a"], fetcherFor(api.fetchImpl), quiet);
    expect(entries.map((e: { name: string }) => e.name)).toEqual(["@d3/a", "@d3/k"]);
    expect(verifyCorpus(dir).ok).toBe(true);
  });
});

describe("a killed run resumes from the cache", () => {
  it("run 2 requests only what run 1 did not get", async () => {
    const dir = tmp();
    const store = diskStore(join(dir, ".cache"));
    const books = { "@d3/a": {}, "@d3/b": { "b.csv": Buffer.from("x,y\n1,2\n") }, "@d3/c": {}, "@d3/d/2": {} };
    const names = ["@d3/d/2", "@d3/c", "@d3/b", "@d3/a"];

    // Run 1 dies on the third notebook's first request, after a and b are fetched and cached.
    const run1 = observable(books, { failAt: (url) => url === docUrl("@d3/c") });
    await expect(ingestCorpus(dir, names, fetcherFor(run1.fetchImpl, store), quiet)).rejects.toThrow(/killed/);
    expect(existsSync(join(dir, "manifest.json"))).toBe(false); // all or nothing: run 1 wrote no corpus file
    const fetched = run1.requests.filter((u) => u !== docUrl("@d3/c"));
    expect(fetched).toHaveLength(5); // a: document + module; b: document + module + b.csv

    const run2 = observable(books);
    await ingestCorpus(dir, names, fetcherFor(run2.fetchImpl, diskStore(join(dir, ".cache"))), quiet);
    expect(run2.requests.filter((u) => fetched.includes(u))).toEqual([]);
    expect(run2.requests).toEqual([docUrl("@d3/c"), "https://api.observablehq.com/@d3/c@2.js?v=4", docUrl("@d3/d/2"), "https://api.observablehq.com/@d3/d/2@2.js?v=4"]);
    expect(namesIn(dir)).toEqual(["@d3/a", "@d3/b", "@d3/c", "@d3/d/2"]);
    expect(verifyCorpus(dir).ok).toBe(true);
  });
});
