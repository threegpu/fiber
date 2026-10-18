// The storage rule (compat/README.md, "The gallery corpus"): an attachment is committed only if it is at most
// MAX_COMMITTED_FILE_BYTES and the committed total stays under MAX_COMMITTED_TOTAL_BYTES. A larger one lives in the
// git-ignored, content-addressed store .cache/files/<sha256>. A missing large file is reported, never a pass.
// Every test here is offline: fetchers are fakes that record what they were asked for.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs, { copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, realpathSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { createRequire, syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
// @ts-expect-error plain ESM scripts, not part of the typechecked package
import { attachmentReader, generateBundle, renderBundle } from "./bundle.mjs";
// @ts-expect-error plain ESM scripts, not part of the typechecked package
import { createFetcher, diskStore, fetchLarge, ingestCorpus, ingestNotebook, requestLogPath, storeLargeFile, writeNotebook } from "./ingest.mjs";
// @ts-expect-error standalone ESM script
import * as ingest from "./ingest.mjs";
// @ts-expect-error plain ESM scripts, not part of the typechecked package
import { largeFilePath, MAX_COMMITTED_FILE_BYTES, MAX_COMMITTED_TOTAL_BYTES, isCorpusFileName, verifyCorpus } from "./integrity.mjs";

vi.mock("./integrity.mjs", async (importOriginal) => {
  const real = await importOriginal<typeof import("./integrity.mjs")>();
  return { ...real, isCorpusFileName: vi.fn(real.isCorpusFileName) };
});

const here = dirname(fileURLToPath(import.meta.url));
const sha = (b: string | Buffer) => createHash("sha256").update(b).digest("hex");
const NB = "@d3/x/2";
const FOLDER = "d3__x__2";
const MODULE = "export default function define(runtime, observer) {}\n";
const FILE_HOST = "https://static.observableusercontent.com/files/";

/** ASCII text of exactly n bytes, distinct per seed so every file has its own sha256. */
const text = (n: number, seed = "a") => Buffer.from(`${seed}\n`.padEnd(n, "x").slice(0, n));

/** A fake clock: sleep advances now, so spacing is exact and tests run instantly. */
function clock() {
  let t = 1_000_000;
  return { now: () => t, sleep: async (ms: number) => void (t += ms) };
}

type Files = Record<string, Buffer>;
const doc = (name: string, files: Files) =>
  JSON.stringify({
    id: name,
    version: 2,
    title: name,
    license: "isc",
    nodes: [],
    files: Object.keys(files).map((f) => ({ name: f, url: `${FILE_HOST}${sha(name + f)}` })),
  });

/** A recording fetcher over fake notebooks: every request start (fake time) and URL is kept. */
function observable(notebooks: Record<string, Files>, opts: { minIntervalMs?: number; tamper?: (url: string, body: Buffer) => Buffer } = {}) {
  const c = clock();
  const requests: Array<{ url: string; at: number }> = [];
  const bodies = new Map<string, Buffer>();
  for (const [name, files] of Object.entries(notebooks)) {
    bodies.set(`https://api.observablehq.com/document/${name}`, Buffer.from(doc(name, files)));
    bodies.set(`https://api.observablehq.com/${name}@2.js?v=4`, Buffer.from(MODULE));
    for (const [f, body] of Object.entries(files)) bodies.set(`${FILE_HOST}${sha(name + f)}`, body);
  }
  const fetchImpl = async (url: string) => {
    requests.push({ url, at: c.now() });
    const body = bodies.get(url);
    const out = body && opts.tamper ? opts.tamper(url, body) : body;
    return { status: out ? 200 : 404, headers: { get: () => null }, arrayBuffer: async () => out ?? Buffer.from("") };
  };
  // `options` builds a fetcher elsewhere (fetchLarge makes its own); `fetcher` is one built from them here.
  const options = { fetchImpl, sleep: c.sleep, now: c.now, ...(opts.minIntervalMs === undefined ? {} : { minIntervalMs: opts.minIntervalMs }) };
  return { fetcher: createFetcher(options), options, requests };
}

/** A temp corpus holding one ingested notebook with the given attachments, manifest written. */
async function corpus(files: Files, name = NB) {
  const dir = mkdtempSync(join(tmpdir(), "corpus-storage-"));
  const out = await ingestNotebook(name, observable({ [name]: files }, { minIntervalMs: 1 }).fetcher);
  expect(out.rejected).toBeUndefined();
  writeNotebook(dir, out);
  writeFileSync(join(dir, "manifest.json"), JSON.stringify({ notebooks: [out.entry] }));
  return { dir, entry: out.entry, folder: join(dir, "notebooks", FOLDER) };
}
const readManifest = (dir: string) => JSON.parse(readFileSync(join(dir, "manifest.json"), "utf8"));
const writeManifest = (dir: string, m: unknown) => writeFileSync(join(dir, "manifest.json"), JSON.stringify(m));
const storeList = (dir: string) => (existsSync(join(dir, ".cache", "files")) ? readdirSync(join(dir, ".cache", "files")) : []);

/** Every file under a temporary corpus, keyed by relative path. */
function snapshotFiles(dir: string, relative = "", files: Record<string, Buffer | { link: string }> = {}) {
  for (const name of readdirSync(join(dir, relative))) {
    const path = join(relative, name);
    const stat = lstatSync(join(dir, path));
    if (stat.isSymbolicLink()) files[path] = { link: readlinkSync(join(dir, path)) };
    else if (stat.isDirectory()) snapshotFiles(dir, path, files);
    else files[path] = readFileSync(join(dir, path));
  }
  return files;
}

async function failManifestWrite(dir: string, run: () => Promise<unknown>) {
  const manifest = join(dir, "manifest.json");
  const interruption = new Error("simulated manifest write interruption");
  const realWrite = fs.writeFileSync;
  const realOpen = fs.openSync;
  const descriptors = new Map<number, string>();
  let interrupted = false;
  const open = vi.spyOn(fs, "openSync").mockImplementation((path, flags, mode) => {
    const fd = realOpen(path, flags, mode);
    if (typeof path === "string" && path.startsWith(manifest)) descriptors.set(fd, path);
    return fd;
  });
  const write = vi.spyOn(fs, "writeFileSync").mockImplementation(((target, data, options) => {
    const path = typeof target === "number" ? descriptors.get(target) : target;
    if (typeof path === "string" && path.startsWith(manifest)) {
      interrupted = true;
      const bytes = Buffer.isBuffer(data) ? data : Buffer.from(data as string);
      realWrite(target, bytes.subarray(0, Math.floor(bytes.length / 2)), options);
      throw interruption;
    }
    realWrite(target, data, options);
  }) as typeof fs.writeFileSync);
  syncBuiltinESMExports();
  try {
    const outcome = await run().then(() => "resolved", () => "rejected");
    expect(interrupted).toBe(true);
    expect(outcome).toBe("rejected");
  } finally {
    write.mockRestore();
    open.mockRestore();
    syncBuiltinESMExports();
  }
}

const AT_CAP = text(131072, "cap");
const OVER_CAP = text(131073, "over");

describe("the storage limits", () => {
  it("are 128 KiB per committed file and 5 MiB for all committed files", () => {
    expect(MAX_COMMITTED_FILE_BYTES).toBe(131072);
    expect(MAX_COMMITTED_TOTAL_BYTES).toBe(5 * 1024 * 1024);
  });

  it("every committed manifest file says whether it is committed, and the flag follows the size", () => {
    const m = readManifest(here);
    for (const n of m.notebooks)
      for (const f of n.files) {
        expect(typeof f.committed, `${n.name}/${f.name}`).toBe("boolean");
        expect(f.committed, `${n.name}/${f.name}`).toBe(f.bytes <= MAX_COMMITTED_FILE_BYTES);
      }
  });
});

describe("ingest", () => {
  it("commits a file of exactly 131072 bytes and stores one of 131073 in .cache/files/<sha256>", async () => {
    const { dir, entry, folder } = await corpus({ "at.csv": AT_CAP, "over.csv": OVER_CAP });
    expect(entry.files).toEqual([
      { name: "at.csv", bytes: 131072, sha256: sha(AT_CAP), url: expect.any(String), committed: true },
      { name: "over.csv", bytes: 131073, sha256: sha(OVER_CAP), url: expect.any(String), committed: false },
    ]);
    expect(readdirSync(join(folder, "files"))).toEqual(["at.csv"]);
    expect(readFileSync(largeFilePath(dir, sha(OVER_CAP)))).toEqual(OVER_CAP);
    expect(storeList(dir)).toEqual([sha(OVER_CAP)]);
    expect(verifyCorpus(dir)).toEqual({ ok: true, problems: [], missing: [] });
  });

  it("writeNotebook refuses a large body that does not match its sha256 and stores nothing", async () => {
    const dir = mkdtempSync(join(tmpdir(), "corpus-storage-"));
    const out = await ingestNotebook(NB, observable({ [NB]: { "over.csv": OVER_CAP } }, { minIntervalMs: 1 }).fetcher);
    out.attachments.set("over.csv", text(131073, "tampered"));
    expect(() => writeNotebook(dir, out)).toThrow(/over\.csv.*sha256/);
    expect(storeList(dir)).toEqual([]);
  });

  it("writeNotebook refuses to commit a body over the limit, whatever the manifest flag says", async () => {
    const dir = mkdtempSync(join(tmpdir(), "corpus-storage-"));
    const out = await ingestNotebook(NB, observable({ [NB]: { "over.csv": OVER_CAP } }, { minIntervalMs: 1 }).fetcher);
    out.entry.files[0].committed = true;
    expect(() => writeNotebook(dir, out)).toThrow(/over\.csv.*131073 bytes/);
    expect(existsSync(join(dir, "notebooks", FOLDER, "files", "over.csv"))).toBe(false);
  });

  /** n files of exactly the per-file cap, all committed. */
  const capped = (n: number, seed: string) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`f${i}.csv`, text(131072, `${seed}${i}`)]));

  it("fails, naming the notebook and sizes, when the committed total would reach 5 MiB, and writes nothing", async () => {
    // 40 x 128 KiB = exactly 5 MiB: at the limit fails.
    const dir = mkdtempSync(join(tmpdir(), "corpus-storage-"));
    const { fetcher } = observable({ "@d3/a/2": capped(20, "a"), "@d3/b/2": capped(20, "b") }, { minIntervalMs: 1 });
    await expect(ingestCorpus(dir, ["@d3/a/2", "@d3/b/2"], fetcher)).rejects.toThrow(/@d3\/b\/2.*2621440 bytes.*5242880 bytes.*5242880/);
    expect(existsSync(join(dir, "manifest.json"))).toBe(false);
    expect(existsSync(join(dir, "notebooks"))).toBe(false);
  });

  it("fails over 5 MiB and passes just under it", async () => {
    const over = mkdtempSync(join(tmpdir(), "corpus-storage-"));
    const big = observable({ "@d3/a/2": { ...capped(40, "a"), "g.csv": text(10, "g") } }, { minIntervalMs: 1 });
    await expect(ingestCorpus(over, ["@d3/a/2"], big.fetcher)).rejects.toThrow(/@d3\/a\/2/);
    expect(existsSync(join(over, "manifest.json"))).toBe(false);

    const under = mkdtempSync(join(tmpdir(), "corpus-storage-"));
    const ok = observable({ "@d3/a/2": { ...capped(39, "a"), "g.csv": text(131071, "g") } }, { minIntervalMs: 1 });
    const { entries } = await ingestCorpus(under, ["@d3/a/2"], ok.fetcher);
    expect(entries.map((e: { name: string }) => e.name)).toEqual(["@d3/a/2"]);
    expect(verifyCorpus(under)).toEqual({ ok: true, problems: [], missing: [] });
  }, 30_000);

  it("does not count an uncommitted file toward the committed total", async () => {
    const dir = mkdtempSync(join(tmpdir(), "corpus-storage-"));
    const { fetcher } = observable({ "@d3/a/2": { ...capped(39, "a"), "huge.csv": text(6 * 1024 * 1024, "h") } }, { minIntervalMs: 1 });
    await ingestCorpus(dir, ["@d3/a/2"], fetcher);
    expect(readManifest(dir).notebooks[0].files.find((f: { name: string }) => f.name === "huge.csv").committed).toBe(false);
    expect(verifyCorpus(dir).ok).toBe(true);
  }, 30_000);
});

describe("ingestCorpus reruns stay verifiable", () => {
  const name = "@d3/a/2";
  const quiet = () => {};
  const one = Buffer.from("one\n");
  const two = Buffer.from("two\n");

  it("S1 removes a newly rejected notebook", async () => {
    const dir = mkdtempSync(join(tmpdir(), "corpus-rerun-"));
    try {
      await ingestCorpus(dir, [name], observable({ [name]: { "one.csv": one } }, { minIntervalMs: 1 }).fetcher, quiet);
      const second = observable({ [name]: { "one.csv": one } }, { minIntervalMs: 1, tamper: (url, body) =>
        url.includes("/document/") ? Buffer.from(JSON.stringify({ ...JSON.parse(body.toString()), license: "gpl-3.0" })) : body });
      const lines: string[] = [];
      await ingestCorpus(dir, [name], second.fetcher, (line: string) => lines.push(line));
      expect(verifyCorpus(dir)).toEqual({ ok: true, problems: [], missing: [] });
      expect(existsSync(join(dir, "notebooks", "d3__a__2"))).toBe(false);
      expect(readManifest(dir).rejected).toContainEqual(expect.objectContaining({ name }));
      expect(lines).toContain('removed notebook "@d3/a/2"');
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }, 30_000);

  it("S2 removes an old attachment", async () => {
    const dir = mkdtempSync(join(tmpdir(), "corpus-rerun-"));
    try {
      await ingestCorpus(dir, [name], observable({ [name]: { "one.csv": one, "two.csv": two } }, { minIntervalMs: 1 }).fetcher, quiet);
      const lines: string[] = [];
      await ingestCorpus(dir, [name], observable({ [name]: { "one.csv": one } }, { minIntervalMs: 1 }).fetcher, (line: string) => lines.push(line));
      expect(verifyCorpus(dir)).toEqual({ ok: true, problems: [], missing: [] });
      const files = join(dir, "notebooks", "d3__a__2", "files");
      expect(existsSync(join(files, "two.csv"))).toBe(false);
      expect(readFileSync(join(files, "one.csv"))).toEqual(one);
      expect(lines).toContain('removed attachment "@d3/a/2" "two.csv"');
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }, 30_000);

  it("S3 keeps an unchanged rerun verifiable and byte-identical", async () => {
    const dir = mkdtempSync(join(tmpdir(), "corpus-rerun-"));
    try {
      const fetcher = () => observable({ [name]: { "one.csv": one } }, { minIntervalMs: 1 }).fetcher;
      await ingestCorpus(dir, [name], fetcher(), quiet);
      expect(verifyCorpus(dir)).toEqual({ ok: true, problems: [], missing: [] });
      const before = snapshotFiles(dir);
      await ingestCorpus(dir, [name], fetcher(), quiet);
      expect(verifyCorpus(dir)).toEqual({ ok: true, problems: [], missing: [] });
      expect(snapshotFiles(dir)).toEqual(before);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }, 30_000);
});

describe("ingestCorpus attachment aliases", () => {
  const name = "@d3/a/2";
  const quiet = () => {};
  const caseInsensitive = (() => {
    const dir = mkdtempSync(join(tmpdir(), "corpus-case-probe-"));
    try {
      writeFileSync(join(dir, "Probe"), "probe");
      return existsSync(join(dir, "probe"));
    } finally { rmSync(dir, { recursive: true, force: true }); }
  })();

  function fixture(previousNames: string[], nextNames: string[]) {
    const dir = mkdtempSync(join(tmpdir(), "corpus-alias-plan-"));
    const files = join(dir, "notebooks", "d3__a__2", "files");
    mkdirSync(files, { recursive: true });
    for (const file of previousNames) writeFileSync(join(files, file), "old bytes");
    const previous = { notebooks: [{ name, files: previousNames.map(name => ({ name })) }] };
    const accepted = [{ entry: { name, files: nextNames.map(name => ({ name })) } }];
    return { dir, files, previous, accepted };
  }

  it("G1 plans removal of gone.csv but preserves the data.csv case alias", () => {
    const { dir, files, previous, accepted } = fixture(["data.csv", "gone.csv"], ["DATA.csv"]);
    try {
      const plan = ingest.planStaleRemovals(dir, previous, new Set([name]), accepted, []);
      expect(plan.filter((action: { renameTo?: string }) => !action.renameTo).map((removal: { path: string }) => removal.path)).toEqual([join(files, "gone.csv")]);
      expect(readFileSync(join(files, "data.csv"), "utf8")).toBe("old bytes");
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it("G2 preserves a Unicode normalization alias in the removal plan", () => {
    const { dir, previous, accepted } = fixture(["caf\u00e9.csv"], ["cafe\u0301.csv"]);
    try {
      expect(ingest.planStaleRemovals(dir, previous, new Set([name]), accepted, [])).toEqual([]);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it("G5 preserves final sigma aliases while still removing gone.csv", () => {
    const { dir, files, previous, accepted } = fixture(["ς.csv", "gone.csv"], ["σ.csv"]);
    try {
      const plan = ingest.planStaleRemovals(dir, previous, new Set([name]), accepted, []);
      expect(plan.map((action: { path: string }) => action.path)).toEqual([join(files, "gone.csv")]);
      expect(plan.some((action: { renameTo?: string }) => action.renameTo)).toBe(false);
      expect(readFileSync(join(files, "ς.csv"), "utf8")).toBe("old bytes");
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it("G6 preserves sharp-s aliases without widening the rename branch", () => {
    const { dir, previous, accepted } = fixture(["straße.csv"], ["STRASSE.csv"]);
    try {
      expect(ingest.planStaleRemovals(dir, previous, new Set([name]), accepted, [])).toEqual([]);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it.skipIf(!caseInsensitive)("G3 re-ingests a case-only attachment rename on this case-insensitive filesystem", async () => {
    const dir = mkdtempSync(join(tmpdir(), "corpus-alias-ingest-"));
    try {
      await ingestCorpus(dir, [name], observable({ [name]: { "data.csv": Buffer.from("old bytes") } }, { minIntervalMs: 1 }).fetcher, quiet);
      const bytes = Buffer.from("new attachment bytes");
      await expect(ingestCorpus(dir, [name], observable({ [name]: { "DATA.csv": bytes } }, { minIntervalMs: 1 }).fetcher, quiet))
        .resolves.toEqual(expect.objectContaining({ entries: [expect.objectContaining({ name })], rejected: [] }));
      expect(verifyCorpus(dir)).toEqual({ ok: true, problems: [], missing: [] });
      expect(readFileSync(join(dir, "notebooks", "d3__a__2", "files", "DATA.csv"))).toEqual(bytes);
      expect(readdirSync(join(dir, "notebooks", "d3__a__2", "files"))).toEqual(["DATA.csv"]);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }, 30_000);

  it("G4 still removes two.csv when the next entry lists only one.csv", () => {
    const { dir, files, previous, accepted } = fixture(["one.csv", "two.csv"], ["one.csv"]);
    try {
      const plan = ingest.planStaleRemovals(dir, previous, new Set([name]), accepted, []);
      expect(plan.map((removal: { path: string }) => removal.path)).toEqual([join(files, "two.csv")]);
      ingest.applyRemovals(plan, quiet);
      expect(existsSync(join(files, "two.csv"))).toBe(false);
      expect(readFileSync(join(files, "one.csv"), "utf8")).toBe("old bytes");
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});

describe("ingestCorpus final verification", () => {
  const quiet = () => {};
  const a = "@d3/a";
  const b = "@d3/b";

  it("P1 throws for a missing kept module after writing the processed notebook", async () => {
    const dir = mkdtempSync(join(tmpdir(), "corpus-postcondition-"));
    try {
      await ingestCorpus(dir, [a, b], observable({ [a]: {}, [b]: {} }, { minIntervalMs: 1 }).fetcher, quiet);
      rmSync(join(dir, "notebooks", "d3__a", "module.js"));
      writeFileSync(join(dir, "NOTICE.md"), "stale notice");
      const bytes = Buffer.from("new B attachment\n");
      const error = await ingestCorpus(dir, [b], observable({ [b]: { "new.csv": bytes } }, { minIntervalMs: 1 }).fetcher, quiet)
        .then(() => undefined, (cause: Error) => cause);
      expect(readFileSync(join(dir, "notebooks", "d3__b", "files", "new.csv"))).toEqual(bytes);
      expect(readManifest(dir).notebooks.find((entry: { name: string }) => entry.name === b).files)
        .toContainEqual(expect.objectContaining({ name: "new.csv", sha256: sha(bytes) }));
      expect(readFileSync(join(dir, "NOTICE.md"), "utf8")).not.toBe("stale notice");
      expect(error).toBeInstanceOf(Error);
      expect(error!.message).toMatch(/^ingest finished writing but the corpus does not verify: /);
      expect(error!.message).toContain(`${a}: module.js is missing`);
      expect(error!.message).toMatch(/\. Restore with git or fix these and rerun\.$/);
      expect(error!.message).not.toMatch(/[\r\n]/);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }, 30_000);

  it("P2 throws for an unlisted attachment after writing an unchanged notebook", async () => {
    const dir = mkdtempSync(join(tmpdir(), "corpus-postcondition-"));
    try {
      const fetcher = () => observable({ [a]: { "one.csv": Buffer.from("one\n") } }, { minIntervalMs: 1 }).fetcher;
      await ingestCorpus(dir, [a], fetcher(), quiet);
      const folder = join(dir, "notebooks", "d3__a");
      const manifest = readFileSync(join(dir, "manifest.json"));
      const notice = readFileSync(join(dir, "NOTICE.md"));
      writeFileSync(join(folder, "files", "orphan.csv"), "orphan\n");
      writeFileSync(join(folder, "module.js"), "damaged module");
      writeFileSync(join(dir, "NOTICE.md"), "stale notice");
      const error = await ingestCorpus(dir, [a], fetcher(), quiet).then(() => undefined, (cause: Error) => cause);
      expect(readFileSync(join(folder, "module.js"), "utf8")).toBe(MODULE);
      expect(readFileSync(join(dir, "manifest.json"))).toEqual(manifest);
      expect(readFileSync(join(dir, "NOTICE.md"))).toEqual(notice);
      expect(readFileSync(join(folder, "files", "orphan.csv"), "utf8")).toBe("orphan\n");
      expect(error).toBeInstanceOf(Error);
      expect(error!.message).toMatch(/^ingest finished writing but the corpus does not verify: /);
      expect(error!.message).toContain(`${a}: files/orphan.csv is not in the manifest`);
      expect(error!.message).toMatch(/\. Restore with git or fix these and rerun\.$/);
      expect(error!.message).not.toMatch(/[\r\n]/);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }, 30_000);

  it("H1 escapes invisible characters from an unlisted filename in the final error", async () => {
    const dir = mkdtempSync(join(tmpdir(), "corpus-postcondition-"));
    const orphan = "orphan\u2028\u001b[2J.csv";
    try {
      const bytes = Buffer.from("one\n");
      const fetcher = () => observable({ [a]: { "one.csv": bytes } }, { minIntervalMs: 1 }).fetcher;
      await ingestCorpus(dir, [a], fetcher(), quiet);
      const folder = join(dir, "notebooks", "d3__a");
      writeFileSync(join(folder, "files", orphan), "orphan bytes");
      writeFileSync(join(folder, "module.js"), "damaged module");
      const error = await ingestCorpus(dir, [a], fetcher(), quiet).then(() => undefined, (cause: Error) => cause);
      // The write completed before the post-condition refused the unlisted file.
      expect(readFileSync(join(folder, "module.js"), "utf8")).toBe(MODULE);
      expect(readFileSync(join(folder, "files", "one.csv"))).toEqual(bytes);
      expect(error).toBeInstanceOf(Error);
      const message = error!.message;
      expect(message).toMatch(/^ingest finished writing but the corpus does not verify/);
      expect(message).toContain("orphan");
      expect(message).toContain("\\u2028");
      expect(message).toContain("\\u001b");
      expect(message).not.toMatch(/[\p{Cc}\p{Cf}\u2028\u2029]/u);
      expect(message.length).toBeLessThan(1_500);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }, 30_000);

  it("H2 keeps three control-heavy problems under 1500 characters without splitting escapes", async () => {
    const dir = mkdtempSync(join(tmpdir(), "corpus-postcondition-"));
    try {
      const fetcher = () => observable({ [a]: { "one.csv": Buffer.from("one\n") } }, { minIntervalMs: 1 }).fetcher;
      await ingestCorpus(dir, [a], fetcher(), quiet);
      const invisible = "\u001b\u0085\u2028\u2029\u202e\u{e0001}";
      for (let i = 0; i < 3; i++) {
        writeFileSync(join(dir, "notebooks", "d3__a", "files", `orphan${i}${invisible.repeat(15)}.csv`), "orphan bytes");
      }
      const error = await ingestCorpus(dir, [a], fetcher(), quiet).then(() => undefined, (cause: Error) => cause);
      expect(verifyCorpus(dir).problems).toHaveLength(3);
      expect(error).toBeInstanceOf(Error);
      const message = error!.message;
      expect(message).toMatch(/^ingest finished writing but the corpus does not verify/);
      for (const hex of ["001b", "0085", "2028", "2029", "202e", "db40", "dc01"]) expect(message).toContain(`\\u${hex}`);
      for (let i = 0; i < 3; i++) expect(message).toContain(`orphan${i}`);
      expect(message).not.toMatch(/[\p{Cc}\p{Cf}\u2028\u2029]/u);
      expect(message).not.toMatch(/\\u[0-9a-f]{0,3}(?=…|; |\. Restore)/);
      expect(message.length).toBeLessThan(1_500);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }, 30_000);

  it("P3 resolves an ordinary first ingest", async () => {
    const dir = mkdtempSync(join(tmpdir(), "corpus-postcondition-"));
    try {
      await expect(ingestCorpus(dir, [a], observable({ [a]: {} }, { minIntervalMs: 1 }).fetcher, quiet))
        .resolves.toEqual(expect.objectContaining({ entries: [expect.objectContaining({ name: a })], rejected: [] }));
      expect(verifyCorpus(dir)).toEqual({ ok: true, problems: [], missing: [] });
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }, 30_000);
});

describe("ingest cleanup attack guards", () => {
  const name = "@d3/a/2";
  const quiet = () => {};
  const files = { "one.csv": Buffer.from("one\n"), "obsolete.csv": Buffer.from("old\n") };
  async function fixture() {
    const dir = mkdtempSync(join(tmpdir(), "corpus-cleanup-"));
    await ingestCorpus(dir, [name], observable({ [name]: files }, { minIntervalMs: 1 }).fetcher, quiet);
    const previous = readManifest(dir);
    const next = { entry: { ...previous.notebooks[0], files: previous.notebooks[0].files.filter((file: { name: string }) => file.name === "one.csv") } };
    return { dir, previous, next, folder: join(dir, "notebooks", "d3__a__2") };
  }
  const cleanup = (dir: string, previous: unknown, next: unknown[]) => ingest.removeStaleCorpusEntries(dir, previous, new Set([name]), next, [], quiet);

  it("T2 refuses a linked rejected-notebook folder before writing anything", async () => {
    const { dir, folder } = await fixture();
    const outside = mkdtempSync(join(tmpdir(), "corpus-outside-"));
    try {
      writeFileSync(join(outside, "sentinel"), "untouched");
      rmSync(folder, { recursive: true });
      symlinkSync(outside, folder, "dir");
      const second = observable({ [name]: files }, { minIntervalMs: 1, tamper: (url, body) =>
        url.includes("/document/") ? Buffer.from(JSON.stringify({ ...JSON.parse(body.toString()), license: "gpl-3.0" })) : body });
      const before = snapshotFiles(dir);
      await expect(ingestCorpus(dir, [name], second.fetcher, quiet)).rejects.toThrow(/^"@d3\/a\/2": notebooks\/d3__a__2 is not a real directory; Nothing was written\.$/);
      expect(readFileSync(join(outside, "sentinel"), "utf8")).toBe("untouched");
      expect(lstatSync(folder).isSymbolicLink()).toBe(true);
      expect(snapshotFiles(dir)).toEqual(before);
    } finally { rmSync(dir, { recursive: true, force: true }); rmSync(outside, { recursive: true, force: true }); }
  }, 30_000);

  it.each(["../../escape.txt", "a/b.csv", "absolute"])("A2 ignores the previous attachment name %s", async kind => {
    const { dir, previous, next, folder } = await fixture();
    const outside = mkdtempSync(join(tmpdir(), "corpus-outside-"));
    try {
      const bad = kind === "absolute" ? join(outside, "escape.txt") : kind;
      const target = resolve(folder, "files", bad);
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, "untouched");
      previous.notebooks[0].files = [{ name: bad }];
      expect(() => cleanup(dir, previous, [next])).not.toThrow();
      expect(readFileSync(target, "utf8")).toBe("untouched");
    } finally { rmSync(dir, { recursive: true, force: true }); rmSync(outside, { recursive: true, force: true }); }
  }, 30_000);

  it("A2 containment holds even when the name predicate fails open", async () => {
    const { dir, previous, next } = await fixture();
    const outside = mkdtempSync(join(tmpdir(), "corpus-outside-"));
    const real = await vi.importActual<typeof import("./integrity.mjs")>("./integrity.mjs");
    try {
      const target = join(outside, "escape.txt");
      writeFileSync(target, "untouched");
      previous.notebooks[0].files = [{ name: target }];
      vi.mocked(isCorpusFileName).mockReturnValueOnce(true);
      cleanup(dir, previous, [next]);
      expect(vi.mocked(isCorpusFileName).mock.calls.at(-1)?.[0]).toBe(target);
      expect(readFileSync(target, "utf8")).toBe("untouched");
    } finally {
      vi.mocked(isCorpusFileName).mockReset().mockImplementation(real.isCorpusFileName);
      rmSync(dir, { recursive: true, force: true }); rmSync(outside, { recursive: true, force: true });
    }
  }, 30_000);

  it("A3 ignores an invalid previous notebook name", async () => {
    const { dir } = await fixture();
    try {
      const invalid = "../../outside";
      expect(() => ingest.removeStaleCorpusEntries(dir, { notebooks: [{ name: invalid, files: [] }] }, new Set([invalid]), [], [{ name: invalid }], quiet)).not.toThrow();
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }, 30_000);

  it("A4 never recursively removes a stale attachment that became a directory", async () => {
    const { dir, previous, next, folder } = await fixture();
    try {
      const target = join(folder, "files", "obsolete.csv");
      rmSync(target);
      mkdirSync(target);
      writeFileSync(join(target, "sentinel"), "untouched");
      expect(ingest.removeStaleCorpusEntries).toBeTypeOf("function");
      expect(() => cleanup(dir, previous, [next])).toThrow();
      expect(readFileSync(join(target, "sentinel"), "utf8")).toBe("untouched");
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }, 30_000);

  it.each(["notebooks", "files"])("does not remove through a linked %s parent", async parent => {
    const { dir, previous, next, folder } = await fixture();
    const outside = mkdtempSync(join(tmpdir(), "corpus-outside-"));
    try {
      const target = parent === "notebooks" ? join(dir, "notebooks") : join(folder, "files");
      const sentinel = parent === "notebooks" ? join(outside, "d3__a__2", "sentinel") : join(outside, "obsolete.csv");
      mkdirSync(dirname(sentinel), { recursive: true });
      writeFileSync(sentinel, "untouched");
      rmSync(target, { recursive: true });
      symlinkSync(outside, target, "dir");
      const before = snapshotFiles(dir);
      expect(() => ingest.removeStaleCorpusEntries(dir, previous, new Set([name]), parent === "files" ? [next] : [], parent === "notebooks" ? [{ name }] : [], quiet)).toThrow(/is not a real directory; Nothing was written/);
      expect(snapshotFiles(dir)).toEqual(before);
      expect(readFileSync(sentinel, "utf8")).toBe("untouched");
      expect(lstatSync(target).isSymbolicLink()).toBe(true);
    } finally { rmSync(dir, { recursive: true, force: true }); rmSync(outside, { recursive: true, force: true }); }
  }, 30_000);

  it("T1 ignores an over-long old attachment before deleting another notebook", async () => {
    const dir = mkdtempSync(join(tmpdir(), "corpus-plan-"));
    const a = "@d3/a";
    const b = "@d3/b";
    try {
      const notebooks = { [a]: { "one.csv": Buffer.from("one\n") }, [b]: {} };
      await ingestCorpus(dir, [a, b], observable(notebooks, { minIntervalMs: 1 }).fetcher, quiet);
      const manifest = readManifest(dir);
      manifest.notebooks.find((entry: { name: string }) => entry.name === b).files = [{ name: "x".repeat(256), bytes: 0, sha256: sha(""), committed: true }];
      writeManifest(dir, manifest);
      const second = observable(notebooks, { minIntervalMs: 1, tamper: (url, body) =>
        url === `https://api.observablehq.com/document/${a}` ? Buffer.from(JSON.stringify({ ...JSON.parse(body.toString()), license: "gpl-3.0" })) : body });
      await ingestCorpus(dir, [a, b], second.fetcher, quiet);
      expect(existsSync(join(dir, "notebooks", "d3__a"))).toBe(false);
      expect(readManifest(dir).notebooks).toEqual([expect.objectContaining({ name: b, files: [] })]);
      expect(verifyCorpus(dir)).toEqual({ ok: true, problems: [], missing: [] });
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }, 30_000);

  it.each(["EACCES", "directory"])("rejects %s before any write or removal", async kind => {
    const dir = mkdtempSync(join(tmpdir(), "corpus-plan-error-"));
    const a = "@d3/a";
    const b = "@d3/b";
    try {
      const notebooks = { [a]: { "one.csv": Buffer.from("one\n") }, [b]: { "old.csv": Buffer.from("old\n") } };
      await ingestCorpus(dir, [a, b], observable(notebooks, { minIntervalMs: 1 }).fetcher, quiet);
      const target = join(dir, "notebooks", "d3__b", "files", "old.csv");
      if (kind === "directory") {
        rmSync(target);
        mkdirSync(target);
        writeFileSync(join(target, "sentinel"), "untouched");
      }
      const before = snapshotFiles(dir);
      const realStat = fs.lstatSync;
      let reached = false;
      const stat = vi.spyOn(fs, "lstatSync").mockImplementation(((path, ...args) => {
        if (path === target) {
          reached = true;
          if (kind === "EACCES") throw Object.assign(new Error("private detail"), { code: "EACCES" });
        }
        return (realStat as (...args: unknown[]) => unknown)(path, ...args);
      }) as typeof fs.lstatSync);
      syncBuiltinESMExports();
      let error: Error | undefined;
      try {
        const second = observable({ [a]: notebooks[a], [b]: {} }, { minIntervalMs: 1, tamper: (url, body) =>
          url === `https://api.observablehq.com/document/${a}` ? Buffer.from(JSON.stringify({ ...JSON.parse(body.toString()), license: "gpl-3.0" })) : body });
        error = await ingestCorpus(dir, [a, b], second.fetcher, quiet).then(() => undefined, (cause: Error) => cause);
      } finally { stat.mockRestore(); syncBuiltinESMExports(); }
      expect(reached).toBe(true);
      expect(error).toBeInstanceOf(Error);
      expect(error!.message).toMatch(kind === "EACCES" ? /^"@d3\/b": .*EACCES.*Nothing was written\.$/ : /^"@d3\/b": .*not a file.*Nothing was written\.$/);
      expect(error!.message).not.toMatch(/[\r\n]/);
      expect(snapshotFiles(dir)).toEqual(before);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }, 30_000);

  it("T3 refuses a partial rerun with a missing kept folder, then repairs a full rerun", async () => {
    const dir = mkdtempSync(join(tmpdir(), "corpus-partial-rerun-"));
    const a = "@d3/a";
    const b = "@d3/b";
    try {
      const notebooks = { [a]: { "one.csv": Buffer.from("one\n") }, [b]: {} };
      await ingestCorpus(dir, [a, b], observable(notebooks, { minIntervalMs: 1 }).fetcher, quiet);
      const rejectedFetcher = () => observable(notebooks, { minIntervalMs: 1, tamper: (url, body) =>
        url === `https://api.observablehq.com/document/${a}` ? Buffer.from(JSON.stringify({ ...JSON.parse(body.toString()), license: "gpl-3.0" })) : body }).fetcher;
      await failManifestWrite(dir, () => ingestCorpus(dir, [a], rejectedFetcher(), quiet));
      expect(existsSync(join(dir, "notebooks", "d3__a"))).toBe(false);
      expect(readManifest(dir).notebooks.map((entry: { name: string }) => entry.name)).toEqual([a, b]);
      const before = snapshotFiles(dir);
      await expect(ingestCorpus(dir, [b], rejectedFetcher(), quiet)).rejects.toThrow('"@d3/a": its folder is missing; include it in this run');
      expect(snapshotFiles(dir)).toEqual(before);
      await ingestCorpus(dir, [a, b], rejectedFetcher(), quiet);
      expect(verifyCorpus(dir)).toEqual({ ok: true, problems: [], missing: [] });
      expect(readManifest(dir).rejected).toContainEqual(expect.objectContaining({ name: a }));
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }, 30_000);

  it("R1 repairs a rejected notebook after removals and an interrupted manifest write", async () => {
    const { dir, folder } = await fixture();
    try {
      const rejectedFetcher = () => observable({ [name]: files }, { minIntervalMs: 1, tamper: (url, body) =>
        url.includes("/document/") ? Buffer.from(JSON.stringify({ ...JSON.parse(body.toString()), license: "gpl-3.0" })) : body }).fetcher;
      await failManifestWrite(dir, () => ingestCorpus(dir, [name], rejectedFetcher(), quiet));
      expect(existsSync(folder)).toBe(false);
      await ingestCorpus(dir, [name], rejectedFetcher(), quiet);
      expect(verifyCorpus(dir)).toEqual({ ok: true, problems: [], missing: [] });
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }, 30_000);

  it("keeps a previous corpus byte-identical when the total byte limit throws", async () => {
    const { dir } = await fixture();
    try {
      const before = snapshotFiles(dir);
      const big = Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`f${i}.csv`, text(131072, String(i))]));
      const second = observable({ [name]: files, "@d3/b/2": big }, { minIntervalMs: 1, tamper: (url, body) =>
        url === `https://api.observablehq.com/document/${name}` ? Buffer.from(JSON.stringify({ ...JSON.parse(body.toString()), license: "gpl-3.0" })) : body });
      await expect(ingestCorpus(dir, [name, "@d3/b/2"], second.fetcher, quiet)).rejects.toThrow(/Nothing was written/);
      expect(snapshotFiles(dir)).toEqual(before);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }, 30_000);

  it("does removals only after every writeNotebook succeeds", async () => {
    const { dir, folder } = await fixture();
    try {
      const manifest = readFileSync(join(dir, "manifest.json"));
      const realWrite = fs.writeFileSync;
      const write = vi.spyOn(fs, "writeFileSync").mockImplementation(((target, ...args) => {
        if (target === join(folder, "module.js")) throw new Error("injected notebook write failure");
        (realWrite as (...args: unknown[]) => void)(target, ...args);
      }) as typeof fs.writeFileSync);
      syncBuiltinESMExports();
      try {
        await expect(ingestCorpus(dir, [name], observable({ [name]: { "one.csv": files["one.csv"] } }, { minIntervalMs: 1 }).fetcher, quiet)).rejects.toThrow("injected notebook write failure");
      } finally { write.mockRestore(); syncBuiltinESMExports(); }
      expect(readFileSync(join(folder, "files", "obsolete.csv"))).toEqual(files["obsolete.csv"]);
      expect(readFileSync(join(dir, "manifest.json"))).toEqual(manifest);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }, 30_000);
});

describe("storeLargeFile", () => {
  const file = { name: "over.csv", bytes: OVER_CAP.length, sha256: sha(OVER_CAP) };
  const partials = (dir: string) => storeList(dir).filter((f) => f.includes(".partial-"));

  it("refuses a symlink planted at its temporary name and writes nothing through it", () => {
    const dir = mkdtempSync(join(tmpdir(), "corpus-storage-"));
    const target = join(mkdtempSync(join(tmpdir(), "outside-")), "victim");
    writeFileSync(target, "untouched");
    mkdirSync(join(dir, ".cache", "files"), { recursive: true });
    symlinkSync(target, `${largeFilePath(dir, file.sha256)}.partial-${process.pid}`);
    const planted = `${largeFilePath(dir, file.sha256)}.partial-${process.pid}`;
    expect(() => storeLargeFile(dir, file, OVER_CAP)).toThrow(/EEXIST/);
    expect(readFileSync(target, "utf8")).toBe("untouched");
    expect(lstatSync(planted).isSymbolicLink()).toBe(true); // not ours, so not removed
    expect(existsSync(largeFilePath(dir, file.sha256))).toBe(false);
  });

  it("leaves no partial file when the rename fails", () => {
    const dir = mkdtempSync(join(tmpdir(), "corpus-storage-"));
    // A non-empty directory at the final name makes the rename fail.
    mkdirSync(largeFilePath(dir, file.sha256), { recursive: true });
    writeFileSync(join(largeFilePath(dir, file.sha256), "x"), "x");
    expect(() => storeLargeFile(dir, file, OVER_CAP)).toThrow();
    expect(partials(dir)).toEqual([]);
  });
});

describe("ingestCorpus manifest writes", () => {
  it("refuses a symlink planted at the manifest temporary name", async () => {
    const dir = mkdtempSync(join(tmpdir(), "corpus-manifest-link-"));
    const outside = mkdtempSync(join(tmpdir(), "corpus-outside-"));
    try {
      const name = "@d3/a/2";
      const fetcher = () => observable({ [name]: { "one.csv": Buffer.from("one\n") } }, { minIntervalMs: 1 }).fetcher;
      await ingestCorpus(dir, [name], fetcher(), () => {});
      const manifest = join(dir, "manifest.json");
      const before = readFileSync(manifest);
      const target = join(outside, "sentinel");
      writeFileSync(target, "untouched");
      const partial = `${manifest}.partial-${process.pid}`;
      symlinkSync(target, partial);
      await expect(ingestCorpus(dir, [name], fetcher(), () => {})).rejects.toThrow(/EEXIST/);
      expect(readFileSync(manifest)).toEqual(before);
      expect(readFileSync(target, "utf8")).toBe("untouched");
      expect(lstatSync(partial).isSymbolicLink()).toBe(true);
    } finally { rmSync(dir, { recursive: true, force: true }); rmSync(outside, { recursive: true, force: true }); }
  }, 30_000);

  it("keeps the previous manifest and leaves no temporary file after a half-write", async () => {
    const dir = mkdtempSync(join(tmpdir(), "corpus-manifest-write-"));
    const name = "@d3/a/2";
    const notebooks = { [name]: { "one.csv": Buffer.from("one\n") } };
    const quiet = () => {};
    try {
      await ingestCorpus(dir, [name], observable(notebooks, { minIntervalMs: 1 }).fetcher, quiet);
      expect(verifyCorpus(dir)).toEqual({ ok: true, problems: [], missing: [] });
      const manifest = join(dir, "manifest.json");
      const before = readFileSync(manifest);
      const listing = Object.keys(snapshotFiles(dir)).sort();
      const rootListing = readdirSync(dir).sort();
      const second = observable(notebooks, { minIntervalMs: 1, tamper: (url, body) =>
        url.includes("/document/") ? Buffer.from(JSON.stringify({ ...JSON.parse(body.toString()), title: "changed title" })) : body });
      await failManifestWrite(dir, () => ingestCorpus(dir, [name], second.fetcher, quiet));
      expect.soft(readFileSync(manifest).equals(before), "manifest bytes changed after half-write").toBe(true);
      expect(readdirSync(dir).sort()).toEqual(rootListing);
      expect(Object.keys(snapshotFiles(dir)).sort()).toEqual(listing);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }, 30_000);
});

describe("verifyCorpus and the storage rule", () => {
  it("reports a committed file over the per-file limit", async () => {
    const { dir, folder } = await corpus({ "a.csv": text(10) });
    writeFileSync(join(folder, "files", "a.csv"), OVER_CAP);
    const m = readManifest(dir);
    Object.assign(m.notebooks[0].files[0], { bytes: OVER_CAP.length, sha256: sha(OVER_CAP) });
    writeManifest(dir, m);
    expect(verifyCorpus(dir).problems).toEqual([`${NB}: files/a.csv is 131073 bytes, over the 131072 byte limit for a committed file`]);
  });

  it("reports committed files that total 5 MiB or more", async () => {
    const files = Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`f${i}.csv`, text(131072, `t${i}`)]));
    const { dir } = await corpus(files);
    expect(verifyCorpus(dir).problems).toEqual(["committed attachments total 5242880 bytes, at or over the 5242880 byte limit"]);
  }, 30_000);

  it("reports a file marked uncommitted that sits in the notebook folder", async () => {
    const { dir, folder } = await corpus({ "over.csv": OVER_CAP });
    writeFileSync(join(folder, "files", "over.csv"), OVER_CAP);
    expect(verifyCorpus(dir).problems).toEqual([`${NB}: files/over.csv is marked uncommitted but is in the notebook folder`]);
  });

  it("reports a file within the limit that is marked uncommitted", async () => {
    const { dir } = await corpus({ "over.csv": OVER_CAP });
    const m = readManifest(dir);
    m.notebooks[0].files[0].bytes = 100;
    writeManifest(dir, m);
    expect(verifyCorpus(dir).problems).toContain(`${NB}: files/over.csv is marked uncommitted but 100 bytes is within the 131072 byte limit`);
  });

  it("reports a stored large file whose bytes are wrong, and one whose size is wrong", async () => {
    const { dir } = await corpus({ "over.csv": OVER_CAP });
    const stored = largeFilePath(dir, sha(OVER_CAP));
    writeFileSync(stored, text(131073, "wrong"));
    expect(verifyCorpus(dir)).toEqual({ ok: false, problems: [`${NB}: files/over.csv in .cache/files does not match its sha256`], missing: [] });
    writeFileSync(stored, text(131074, "wrong"));
    expect(verifyCorpus(dir).problems).toEqual([`${NB}: files/over.csv in .cache/files is 131074 bytes, the manifest says 131073`]);
  });

  it("reports a stored large file that is a symlink, even to the right bytes", async () => {
    const { dir } = await corpus({ "over.csv": OVER_CAP });
    const stored = largeFilePath(dir, sha(OVER_CAP));
    const outside = join(mkdtempSync(join(tmpdir(), "outside-")), "copy");
    copyFileSync(stored, outside);
    rmSync(stored);
    symlinkSync(outside, stored);
    expect(verifyCorpus(dir).problems).toEqual([`${NB}: files/over.csv in .cache/files is a symlink`]);
  });

  it("lists an absent large file as missing, not as a problem, unless requireLarge", async () => {
    const { dir } = await corpus({ "a.csv": text(10), "over.csv": OVER_CAP });
    rmSync(join(dir, ".cache"), { recursive: true });
    expect(verifyCorpus(dir)).toEqual({ ok: true, problems: [], missing: [{ notebook: NB, file: "over.csv" }] });
    expect(verifyCorpus(dir, { requireLarge: true })).toEqual({
      ok: false,
      problems: [`${NB}: files/over.csv is data-missing (not in .cache/files; run node compat/corpus/ingest.mjs --fetch-large)`],
      missing: [{ notebook: NB, file: "over.csv" }],
    });
  });

  it("refuses an uncommitted entry whose sha256 is not a hash, without building a path from it", async () => {
    const { dir } = await corpus({ "over.csv": OVER_CAP });
    const m = readManifest(dir);
    m.notebooks[0].files[0].sha256 = "../../manifest.json";
    writeManifest(dir, m);
    expect(verifyCorpus(dir, { requireLarge: true }).problems).toEqual([`${NB}: files/over.csv is marked uncommitted without a valid sha256`]);
  });
});

describe("ingest.mjs --fetch-large", () => {
  const outcome = ({ log: _log, ...rest }: { log: unknown[] }) => rest;

  it("keeps no response between runs: a bad body once does not stop a good one on the rerun", async () => {
    const files = { "big.csv": OVER_CAP };
    const { dir } = await unfetched(files);
    const bad = observable({ [NB]: files }, { tamper: (_: string, b: Buffer) => Buffer.concat([b.subarray(0, -1), Buffer.from("!")]) });
    // Both runs offer a URL store: fetchLarge must not use it, or run 2 would replay run 1's bad body.
    const store = () => diskStore(join(dir, ".cache"));
    const r1 = await fetchLarge(dir, { ...bad.options, store: store() });
    expect(r1.failed).toEqual([`${NB}/big.csv: the bytes do not match the manifest sha256`]);
    expect(r1.log).toHaveLength(1);
    const good = observable({ [NB]: files });
    expect(outcome(await fetchLarge(dir, { ...good.options, store: store() }))).toEqual({ fetched: [`${NB}/big.csv`], cached: [], failed: [] });
    expect(good.requests).toHaveLength(1);
    expect(readFileSync(largeFilePath(dir, sha(OVER_CAP)))).toEqual(OVER_CAP);
  });

  /** A corpus whose large files were never fetched: the manifest lists them, .cache/files is empty. */
  async function unfetched(files: Files) {
    const c = await corpus(files);
    rmSync(join(c.dir, ".cache"), { recursive: true });
    return c;
  }

  it("fetches each missing large file once, verifies it, stores it, and a rerun makes zero requests", async () => {
    const files = { "a.csv": text(10), "big.csv": OVER_CAP, "bigger.csv": text(200_000, "b") };
    const { dir } = await unfetched(files);
    const first = observable({ [NB]: files });
    const r1 = outcome(await fetchLarge(dir, first.options));
    expect(r1).toEqual({ fetched: [`${NB}/big.csv`, `${NB}/bigger.csv`], cached: [], failed: [] });
    expect(first.requests.map((q) => q.url)).toEqual([`${FILE_HOST}${sha(`${NB}big.csv`)}`, `${FILE_HOST}${sha(`${NB}bigger.csv`)}`]);
    expect(storeList(dir).sort()).toEqual([sha(OVER_CAP), sha(files["bigger.csv"])].sort());
    expect(verifyCorpus(dir, { requireLarge: true })).toEqual({ ok: true, problems: [], missing: [] });

    const second = observable({ [NB]: files });
    expect(outcome(await fetchLarge(dir, second.options))).toEqual({ fetched: [], cached: [`${NB}/big.csv`, `${NB}/bigger.csv`], failed: [] });
    expect(second.requests).toEqual([]);
  });

  it("rethrows an escaping error with the log of the requests already made", async () => {
    const files = { "big.csv": OVER_CAP, "bigger.csv": text(200_000, "b") };
    const { dir } = await unfetched(files);
    const { options } = observable({ [NB]: files });
    // The second request throws something whose message cannot be read, so it escapes the per-file handling.
    const hostile = { get message(): string { throw new Error("unreadable message"); } };
    let calls = 0;
    const fetchImpl = (url: string, init: unknown) => (++calls === 2 ? Promise.reject({ get message() { throw hostile; } }) : options.fetchImpl(url));
    const error = await fetchLarge(dir, { ...options, fetchImpl, maxRetries: 0 }).then(() => undefined, (e: Error & { log?: unknown[] }) => e);
    expect(error).toBeInstanceOf(Error);
    expect(error!.log!.map((l: any) => l.status)).toEqual([200]);
  });

  it("goes through the fetcher's default spacing: request starts at least 3 s apart", async () => {
    const files = { "big.csv": OVER_CAP, "bigger.csv": text(200_000, "b") };
    const { dir } = await unfetched(files);
    const { options, requests } = observable({ [NB]: files }); // createFetcher's own default interval
    await fetchLarge(dir, options);
    expect(requests).toHaveLength(2);
    expect(requests[1].at - requests[0].at).toBeGreaterThanOrEqual(3000);
  });

  it("stores nothing when the body does not match its sha256 or its size", async () => {
    const files = { "big.csv": OVER_CAP };
    for (const tamper of [(_: string, b: Buffer) => Buffer.concat([b.subarray(0, -1), Buffer.from("!")]), (_: string, b: Buffer) => b.subarray(1)]) {
      const { dir } = await unfetched(files);
      const r = await fetchLarge(dir, observable({ [NB]: files }, { tamper }).options);
      expect(r.fetched).toEqual([]);
      expect(r.failed).toHaveLength(1);
      expect(r.failed[0]).toMatch(new RegExp(`^${NB}/big\\.csv: .*(sha256|bytes)`));
      expect(storeList(dir)).toEqual([]);
    }
  });

  it("checks the recorded URL before any request", async () => {
    const { dir } = await unfetched({ "big.csv": OVER_CAP });
    const m = readManifest(dir);
    m.notebooks[0].files[0].url = "https://evil.test/big.csv";
    writeManifest(dir, m);
    const { options, requests } = observable({});
    const r = await fetchLarge(dir, options);
    expect(r.failed).toEqual([`${NB}/big.csv: host "evil.test" is not static.observableusercontent.com`]);
    expect(requests).toEqual([]);
  });

  it("makes no request for a corpus where every file is committed", async () => {
    const { dir } = await corpus({ "a.csv": text(10) });
    const { options, requests } = observable({});
    expect(outcome(await fetchLarge(dir, options))).toEqual({ fetched: [], cached: [], failed: [] });
    expect(requests).toEqual([]);
  });
});

// spawnSync blocks, so vitest cannot interrupt a hung child; the per-spawn timeout turns a hang into a failure.
const CHILD_TIMEOUT_MS = 25_000;

describe("ingest.mjs --fetch-large keeps requests.log for the ingest run", () => {
  it("an ingest run logs to the tracked requests.log, a --fetch-large run to .cache/fetch-large.log", () => {
    expect(requestLogPath("/c", false)).toBe("/c/requests.log");
    expect(requestLogPath("/c", true)).toBe("/c/.cache/fetch-large.log");
  });

  it("writes its own git-ignored log in .cache and leaves requests.log byte-identical", async () => {
    const made = await corpus({ "over.csv": OVER_CAP });
    try {
      // macOS tmp is a symlink; ingest.mjs only runs its CLI when argv[1] is its real path.
      const dir = realpathSync(made.dir);
      rmSync(join(dir, ".cache"), { recursive: true });
      // ingest.mjs reads REQUIRE_ALLOWLIST from loader.mjs, which imports the Observable runtime; the copy finds both
      // packages the way the original does.
      for (const file of ["ingest.mjs", "integrity.mjs", "helper-stubs.mjs", "verify.mjs", "bundle.mjs", "loader.mjs", "helper-stub-count.mjs", "helper-map.mjs", "helper-policy.mjs"]) copyFileSync(join(here, file), join(dir, file));
      mkdirSync(join(dir, "node_modules", "@observablehq"), { recursive: true });
      const require = createRequire(import.meta.url);
      symlinkSync(dirname(require.resolve("acorn/package.json")), join(dir, "node_modules", "acorn"), "dir");
      const runtimeEntry = realpathSync(require.resolve("@observablehq/runtime"));
      const runtimeDir = runtimeEntry.slice(0, runtimeEntry.lastIndexOf("@observablehq/runtime") + "@observablehq/runtime".length);
      symlinkSync(runtimeDir, join(dir, "node_modules", "@observablehq", "runtime"), "dir");
      const log = "200 https://api.observablehq.com/document/@d3/x/2\n";
      writeFileSync(join(dir, "requests.log"), log);
      // fetch answers every request with the large file's bytes: the real fetcher, spacing and URL checks all run.
      const body = join(dir, "body.bin");
      writeFileSync(body, OVER_CAP);
      const preload = join(dir, "preload.mjs");
      writeFileSync(
        preload,
        `import { readFileSync } from "node:fs";\nglobalThis.fetch = async () => ({ status: 200, headers: { get: () => null }, arrayBuffer: async () => readFileSync(${JSON.stringify(body)}) });\n`,
      );
      const r = spawnSync(process.execPath, ["--import", preload, join(dir, "ingest.mjs"), "--fetch-large"], { encoding: "utf8", timeout: CHILD_TIMEOUT_MS });
      expect(r.status, r.stderr).toBe(0);
      expect(r.stdout).toContain("--fetch-large: 1 fetched");
      expect(storeList(dir)).toEqual([sha(OVER_CAP)]);
      expect(readFileSync(join(dir, "requests.log"), "utf8")).toBe(log);
      const own = readFileSync(join(dir, ".cache", "fetch-large.log"), "utf8").trim().split("\n");
      expect(own).toHaveLength(1);
      expect(own[0]).toMatch(/^200 https:\/\/static\.observableusercontent\.com\/files\//);
    } finally {
      rmSync(made.dir, { recursive: true, force: true });
    }
  }, 30_000);
});

describe("verify.mjs", () => {
  async function runnable() {
    const c = await corpus({ "a.csv": text(10), "over.csv": OVER_CAP });
    rmSync(join(c.dir, ".cache"), { recursive: true });
    for (const file of ["integrity.mjs", "helper-stubs.mjs", "verify.mjs"]) copyFileSync(join(here, file), join(c.dir, file));
    // integrity.mjs parses with acorn; the copy finds the package's acorn the way the original does.
    mkdirSync(join(c.dir, "node_modules"));
    symlinkSync(dirname(createRequire(import.meta.url).resolve("acorn/package.json")), join(c.dir, "node_modules", "acorn"), "dir");
    // The test run itself may be in CI (CI=true), which verify.mjs reads: each spawn sets it explicitly.
    const run = (args: string[], ci = "") =>
      spawnSync(process.execPath, [join(c.dir, "verify.mjs"), ...args], { encoding: "utf8", timeout: CHILD_TIMEOUT_MS, env: { ...process.env, CI: ci } });
    return run;
  }

  it("prints a skipped line for a missing large file and exits 0 locally", async () => {
    const r = (await runnable())([]);
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toBe(`skipped: data-missing: ${NB}/over.csv\n`);
    expect(r.stderr).toBe("");
  }, 30_000);

  it("fails on a missing large file with --require-large, and when CI=true", async () => {
    const run = await runnable();
    const problem = `${NB}: files/over.csv is data-missing (not in .cache/files; run node compat/corpus/ingest.mjs --fetch-large)\n`;
    for (const r of [run(["--require-large"]), run([], "true")]) {
      expect(r.status).toBe(1);
      expect(r.stderr).toBe(problem);
      expect(r.stdout).toBe("");
    }
  }, 30_000);

  it("refuses an unknown argument instead of ignoring it", async () => {
    const r = (await runnable())(["--require-larg"]);
    expect(r.status).toBe(2);
    expect(r.stderr).toMatch(/--require-larg/);
  }, 30_000);
});

describe("bundle with a missing large file", () => {
  it("renderBundle leaves the absent file out of files and lists it under missing", () => {
    const entry = { name: "@d3/a/2", files: [{ name: "big.csv", committed: false }, { name: "x.csv", committed: true }] };
    const read = (_: string, file: string) => (file === "x.csv" ? Buffer.from("a,b\n") : undefined);
    const out = renderBundle([entry], read, () => "", "0123456789abcdef-0123456789abcdef");
    expect(out).toContain('missing: ["big.csv"],');
    expect(out).toContain('["x.csv", bytes("a,b\\n")],');
    expect(out).not.toContain('["big.csv", bytes(');
  });

  it("generateBundle does not throw on an absent large file; the bundle loads and reports it", async () => {
    const { dir } = await corpus({ "a.csv": text(10), "over.csv": OVER_CAP });
    rmSync(join(dir, ".cache"), { recursive: true });
    expect(() => generateBundle(dir)).not.toThrow();
    const script = "const { NOTEBOOKS } = await import(process.argv[1]); const b = NOTEBOOKS[process.argv[2]]; console.log(JSON.stringify({ define: typeof b.define, files: [...b.files.keys()], missing: b.missing }));";
    const r = spawnSync(process.execPath, ["--input-type=module", "-e", script, `file://${join(dir, "bundle.generated.mjs")}`, FOLDER], { encoding: "utf8", timeout: CHILD_TIMEOUT_MS });
    expect(r.status, r.stderr).toBe(0);
    expect(JSON.parse(r.stdout)).toEqual({ define: "function", files: ["a.csv"], missing: ["over.csv"] });
  }, 30_000);

  it("embeds a large file from the store; without the store the bundle lists it missing and the build still works", async () => {
    const { dir } = await corpus({ "a.csv": text(10), "over.csv": OVER_CAP });
    expect(storeList(dir)).toEqual([sha(OVER_CAP)]);
    generateBundle(dir);
    const withStore = readFileSync(join(dir, "bundle.generated.mjs"), "utf8");
    expect(withStore).toContain('missing: [],');
    expect(withStore).toContain(`["over.csv", bytes(${JSON.stringify(OVER_CAP.toString("utf8"))})],`);
    rmSync(join(dir, ".cache"), { recursive: true });
    generateBundle(dir);
    const without = readFileSync(join(dir, "bundle.generated.mjs"), "utf8");
    expect(without).toContain('missing: ["over.csv"],');
    expect(without).not.toContain(JSON.stringify(OVER_CAP.toString("utf8")));
  });

  it("generateBundle leaves an identical bundle untouched", async () => {
    const { dir } = await corpus({ "a.csv": text(10) });
    generateBundle(dir);
    const file = join(dir, "bundle.generated.mjs");
    const old = new Date(1_000_000_000_000);
    utimesSync(file, old, old);
    generateBundle(dir);
    expect(statSync(file).mtimeMs).toBe(old.getTime());
  });

  it("attachmentReader reads a committed file from its folder and an uncommitted one from the store only", async () => {
    const { dir, entry } = await corpus({ "a.csv": text(10), "over.csv": OVER_CAP });
    const read = attachmentReader(dir);
    const [a, over] = entry.files;
    expect(read(NB, "a.csv", a)).toEqual(text(10));
    expect(read(NB, "over.csv", over)).toEqual(OVER_CAP);
    rmSync(join(dir, ".cache"), { recursive: true });
    expect(read(NB, "over.csv", over)).toBeUndefined();
  });

  it("attachmentReader refuses a stored file that does not match its sha256 instead of embedding it", async () => {
    const { dir, entry } = await corpus({ "over.csv": OVER_CAP });
    writeFileSync(largeFilePath(dir, sha(OVER_CAP)), text(131073, "wrong"));
    expect(() => attachmentReader(dir)(NB, "over.csv", entry.files[0])).toThrow(/over\.csv.*sha256/);
  });

  it("generateBundle still refuses a stored large file that does not match", async () => {
    const { dir } = await corpus({ "over.csv": OVER_CAP });
    writeFileSync(largeFilePath(dir, sha(OVER_CAP)), text(131073, "wrong"));
    expect(() => generateBundle(dir)).toThrow(/over\.csv in \.cache\/files does not match its sha256/);
  });
});
