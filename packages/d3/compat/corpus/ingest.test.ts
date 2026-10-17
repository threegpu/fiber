import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
// @ts-expect-error plain ESM scripts, not part of the typechecked package
import { attachmentUrlProblem, checkedAttachmentUrl, createFetcher, diskStore, extractImports, ingestNotebook, isNotebookVersion, isPermissive, logLine, markdownText, quoteRemote, rejectedLine, renderNotice, safeFileName, writeNotebook } from "./ingest.mjs";
// @ts-expect-error plain ESM scripts, not part of the typechecked package
import { folderFor, isNotebookName, MAX_FILE_NAME, scanModule, verifyCorpus } from "./integrity.mjs";
// @ts-expect-error plain ESM scripts, not part of the typechecked package
import { REQUIRE_ALLOWLIST } from "./loader.mjs";
// @ts-expect-error plain ESM scripts, not part of the typechecked package
import { loadHelperPolicy } from "./helper-map.mjs";

const sha = (b: string | Buffer) => createHash("sha256").update(b).digest("hex");

/** A fake clock: sleep advances now, so tests run instantly and spacing is exact. */
function clock() {
  let t = 1_000_000;
  return { now: () => t, sleep: async (ms: number) => void (t += ms), advance: (ms: number) => void (t += ms) };
}

function fakeFetch(script: Array<{ status: number; body?: string; headers?: Record<string, string> } | Error>) {
  const calls: Array<{ url: string; at?: number }> = [];
  const impl = async (url: string) => {
    calls.push({ url });
    const step = script[Math.min(calls.length - 1, script.length - 1)];
    if (step instanceof Error) throw step;
    return {
      status: step.status,
      headers: { get: (k: string) => step.headers?.[k.toLowerCase()] ?? null },
      arrayBuffer: async () => Buffer.from(step.body ?? ""),
    };
  };
  return { impl, calls };
}

describe("createFetcher", () => {
  it("spaces request starts by at least minIntervalMs", async () => {
    const c = clock();
    const starts: number[] = [];
    const f = createFetcher({
      fetchImpl: async () => {
        starts.push(c.now());
        return { status: 200, headers: { get: () => null }, arrayBuffer: async () => Buffer.from("x") };
      },
      sleep: c.sleep,
      now: c.now,
      minIntervalMs: 3000,
    });
    await f.get("https://e.test/a");
    await f.get("https://e.test/b");
    await f.get("https://e.test/c");
    expect(starts).toHaveLength(3);
    expect(starts[1] - starts[0]).toBeGreaterThanOrEqual(3000);
    expect(starts[2] - starts[1]).toBeGreaterThanOrEqual(3000);
  });

  it("on 429 waits for Retry-After, retries, and logs both attempts", async () => {
    const c = clock();
    const { impl, calls } = fakeFetch([{ status: 429, headers: { "retry-after": "7" } }, { status: 200, body: "ok" }]);
    const f = createFetcher({ fetchImpl: impl, sleep: c.sleep, now: c.now, minIntervalMs: 1000 });
    const t0 = c.now();
    const res = await f.get("https://e.test/a");
    expect(res.status).toBe(200);
    expect(calls).toHaveLength(2);
    expect(c.now() - t0).toBeGreaterThanOrEqual(7000);
    expect(f.log.map((l: { status: number }) => l.status)).toEqual([429, 200]);
  });

  it("backs off exponentially without Retry-After and gives up after maxRetries", async () => {
    const c = clock();
    const { impl, calls } = fakeFetch([{ status: 429 }]);
    const f = createFetcher({ fetchImpl: impl, sleep: c.sleep, now: c.now, minIntervalMs: 1000, maxRetries: 3 });
    await expect(f.get("https://e.test/a")).rejects.toThrow(/429/);
    expect(calls).toHaveLength(4); // first try + 3 retries, never more
  });

  it("retries a network error, then succeeds", async () => {
    const c = clock();
    const { impl, calls } = fakeFetch([new Error("ECONNRESET"), { status: 200, body: "ok" }]);
    const f = createFetcher({ fetchImpl: impl, sleep: c.sleep, now: c.now, minIntervalMs: 1000 });
    expect((await f.get("https://e.test/a")).status).toBe(200);
    expect(calls).toHaveLength(2);
  });

  it("does not retry a 404", async () => {
    const c = clock();
    const { impl, calls } = fakeFetch([{ status: 404 }]);
    const f = createFetcher({ fetchImpl: impl, sleep: c.sleep, now: c.now, minIntervalMs: 1000 });
    expect((await f.get("https://e.test/a")).status).toBe(404);
    expect(calls).toHaveLength(1);
  });

  it("never fetches the same URL twice in one run", async () => {
    const c = clock();
    const { impl, calls } = fakeFetch([{ status: 200, body: "same" }]);
    const f = createFetcher({ fetchImpl: impl, sleep: c.sleep, now: c.now, minIntervalMs: 1000 });
    await f.get("https://e.test/a");
    const again = await f.get("https://e.test/a");
    expect(calls).toHaveLength(1);
    expect(Buffer.from(again.body).toString()).toBe("same");
  });

  it("sends an identifying User-Agent", async () => {
    const c = clock();
    let seen: unknown;
    const f = createFetcher({
      fetchImpl: async (_url: string, init: { headers: Record<string, string> }) => {
        seen = init.headers["user-agent"];
        return { status: 200, headers: { get: () => null }, arrayBuffer: async () => Buffer.from("") };
      },
      sleep: c.sleep,
      now: c.now,
      userAgent: "test-agent/1",
    });
    await f.get("https://e.test/a");
    expect(seen).toBe("test-agent/1");
  });
});

describe("isPermissive", () => {
  it.each(["isc", "ISC", "mit", "bsd-3-clause", "apache-2.0", "0bsd"])("accepts %s", (l) => expect(isPermissive(l)).toBe(true));
  it.each(["gpl-3.0", "agpl-3.0", "lgpl-3.0", "", null, undefined, "cc-by-nc-4.0", "proprietary"])("rejects %s", (l) =>
    expect(isPermissive(l)).toBe(false),
  );
});

describe("extractImports", () => {
  it("finds notebook imports in cell sources and nothing else", () => {
    const nodes = [
      { id: 1, value: "# Title" },
      { id: 2, value: 'import {howto, altplot} from "@d3/example-components"' },
      { id: 3, value: "import {chart as c} from '@mbostock/lib/2'\nchart = 1" },
      { id: 4, value: 'html`<p>import x from "@not/an-import"</p>`' },
      { id: 5, value: "d3 = require('d3@7')" },
    ];
    expect(extractImports(nodes)).toEqual(["@d3/example-components", "@mbostock/lib/2"]);
  });
});

const DOC = (over: Record<string, unknown> = {}) =>
  JSON.stringify({
    id: "abc",
    slug: "bar-chart/2",
    version: 12,
    title: "Bar Chart",
    license: "isc",
    copyright: "Copyright 2017-2023 Observable, Inc.",
    update_time: "2024-01-01T00:00:00.000Z",
    nodes: [{ id: 1, value: "# Bar" }, { id: 2, value: 'import {howto} from "@d3/example-components"' }],
    files: [{ id: "f1", name: "alphabet.csv", url: "https://static.observableusercontent.com/files/f1", mime_type: "text/csv", size: 5 }],
    ...over,
  });

const MODULE = "export default function define(runtime, observer) {}\n";
function api(doc: string, file = "a,b\n1,2\n", mod = MODULE) {
  const c = clock();
  const impl = async (url: string) => {
    const body = url.includes("/document/") ? doc : url.endsWith(".js?v=4") ? mod : file;
    return { status: 200, headers: { get: () => null }, arrayBuffer: async () => Buffer.from(body) };
  };
  return createFetcher({ fetchImpl: impl, sleep: c.sleep, now: c.now, minIntervalMs: 1 });
}

describe("rejected notebook imports", () => {
  it("records the imported notebook name without query or resolution values", async () => {
    const mod = 'main.define("module 2", async () => runtime.module((await import("/@d3/color-legend.js?v=4&resolutions=x@3")).default));';
    const fetcher = api(DOC(), "", mod);
    const out = await ingestNotebook("@d3/bar-chart/2", fetcher);
    expect(out.rejected).toBe("module.js: import( at line 1");
    expect(out.imports).toEqual(["@d3/color-legend"]);
    expect(out.entry).toBeUndefined();
    expect(fetcher.log).toHaveLength(2); // no attachment request after refusal
  });

  it("sorts and de-duplicates names, including the /N form", async () => {
    const mod = 'import("/@d3/foo/2.js?v=4"); import("/@d3/color-legend.js"); import("/@d3/foo/2.js?resolutions=other@9");';
    const out = await ingestNotebook("@d3/x", api(DOC(), "", mod));
    expect(out.rejected).toMatch(/import\(/);
    expect(out.imports).toEqual(["@d3/color-legend", "@d3/foo/2"]);
  });

  it.each([
    '"/../../etc/passwd.js"',
    "someVariable",
    '"/@D3/Upper.js"',
    '"https://evil.example/x.js"',
    JSON.stringify("/@d3/a.js\u2028"),
    '"/@d3/foo/02.js?v=4"',
    '"/@d3/foo_bar.js"',
    '"/@d3/foo--bar.js"',
    '"/@d3/foo.js/extra"',
    '`/@d3/template.js`',
  ])("drops hostile or unsupported input %s while still refusing the notebook", async (source) => {
    const mod = `import(${source}); import("/@d3/valid.js?v=4");`;
    const out = await ingestNotebook("@d3/x", api(DOC(), "", mod));
    expect(out.rejected).toMatch(/import\(/);
    expect(out.imports).toEqual(["@d3/valid"]);
  });

  it("caps names at the first 50 after sorting and de-duplication", async () => {
    const names = Array.from({ length: 55 }, (_, i) => `@d3/helper-${i}`);
    const mod = [...names].reverse().flatMap((name) => Array(2).fill(`import("/${name}.js?v=4");`)).join("\n");
    const out = await ingestNotebook("@d3/x", api(DOC(), "", mod));
    expect(out.rejected).toMatch(/import\(/);
    expect(out.imports).toEqual([...names].sort().slice(0, 50));
  });

  it("records no names when the module does not parse", async () => {
    const out = await ingestNotebook("@d3/x", api(DOC(), "", 'import("/@d3/valid.js"); const = ;'));
    expect(out.rejected).toMatch(/does not parse/);
    expect(out.imports).toEqual([]);
  });

  it("ignores static imports, comments and string contents", async () => {
    const mod = 'import "/@d3/static.js"; /* import("/@d3/comment.js") */ const text = \'import("/@d3/string.js")\'; import("/@d3/valid.js");';
    const out = await ingestNotebook("@d3/x", api(DOC(), "", mod));
    expect(out.rejected).toMatch(/import\(/);
    expect(out.imports).toEqual(["@d3/valid"]);
  });
});

describe("ingestNotebook", () => {
  it("returns a manifest entry with versions, license, imports and sha256 of every byte kept", async () => {
    const fetcher = api(DOC());
    const out = await ingestNotebook("@d3/bar-chart/2", fetcher);
    expect(out.rejected).toBeUndefined();
    expect(out.entry).toMatchObject({
      name: "@d3/bar-chart/2",
      version: 12,
      title: "Bar Chart",
      license: "isc",
      copyright: "Copyright 2017-2023 Observable, Inc.",
      url: "https://observablehq.com/@d3/bar-chart/2",
      imports: ["@d3/example-components"],
      nodeCount: 2,
    });
    expect(out.entry.documentSha256).toBe(sha(out.documentText));
    expect(out.entry.moduleUrl).toBe("https://api.observablehq.com/@d3/bar-chart/2@12.js?v=4");
    expect(out.entry.moduleSha256).toBe(sha(MODULE));
    expect(out.moduleText).toBe(MODULE);
    expect(out.entry.files).toEqual([{ name: "alphabet.csv", bytes: 8, sha256: sha("a,b\n1,2\n"), url: "https://static.observableusercontent.com/files/f1", committed: true }]);
    expect(out.attachments.get("alphabet.csv")!.toString()).toBe("a,b\n1,2\n");
  });

  it("rejects a non-permissive license and keeps nothing", async () => {
    const out = await ingestNotebook("@x/y", api(DOC({ license: "gpl-3.0" })));
    expect(out.rejected).toMatch(/license/);
    expect(out.entry).toBeUndefined();
    expect(out.attachments).toBeUndefined();
  });

  it("rejects a notebook with no license", async () => {
    expect((await ingestNotebook("@x/y", api(DOC({ license: null })))).rejected).toMatch(/license/);
  });

  it("rejects a notebook whose compiled module cannot be fetched", async () => {
    const c = clock();
    const f = createFetcher({
      fetchImpl: async (url: string) => ({
        status: url.endsWith(".js?v=4") ? 404 : 200,
        headers: { get: () => null },
        arrayBuffer: async () => Buffer.from(url.includes("/document/") ? DOC() : "a,b\n"),
      }),
      sleep: c.sleep,
      now: c.now,
    });
    expect((await ingestNotebook("@d3/bar-chart/2", f)).rejected).toMatch(/module.*HTTP 404/);
  });

  it("reports a missing notebook instead of throwing", async () => {
    const c = clock();
    const f = createFetcher({
      fetchImpl: async () => ({ status: 404, headers: { get: () => null }, arrayBuffer: async () => Buffer.from("") }),
      sleep: c.sleep,
      now: c.now,
    });
    expect((await ingestNotebook("@x/missing", f)).rejected).toMatch(/404/);
  });
});

describe("verifyCorpus", () => {
  async function built() {
    const dir = mkdtempSync(join(tmpdir(), "corpus-"));
    const out = await ingestNotebook("@d3/bar-chart/2", api(DOC()));
    writeNotebook(dir, out);
    writeFileSync(join(dir, "manifest.json"), `${JSON.stringify({ notebooks: [out.entry] }, null, 2)}\n`);
    return { dir, out };
  }

  it("passes on an untouched corpus", async () => {
    const { dir } = await built();
    expect(verifyCorpus(dir)).toEqual({ ok: true, problems: [], missing: [] });
  });

  it("fails when a vendored file is edited", async () => {
    const { dir } = await built();
    writeFileSync(join(dir, "notebooks", "d3__bar-chart__2", "files", "alphabet.csv"), "a,b\n9,9\n");
    const r = verifyCorpus(dir);
    expect(r.ok).toBe(false);
    expect(r.problems.join("\n")).toMatch(/alphabet\.csv/);
  });

  it("fails when the compiled module is edited", async () => {
    const { dir } = await built();
    writeFileSync(join(dir, "notebooks", "d3__bar-chart__2", "module.js"), `${MODULE}// injected\n`);
    expect(verifyCorpus(dir).problems.join("\n")).toMatch(/module\.js does not match/);
  });

  it("fails when the document is edited or a listed file is missing", async () => {
    const { dir, out } = await built();
    const folder = join(dir, "notebooks", "d3__bar-chart__2");
    writeFileSync(join(folder, "document.json"), `${out.documentText} `);
    mkdirSync(join(folder, "x"), { recursive: true });
    expect(verifyCorpus(dir).problems.join("\n")).toMatch(/document\.json/);
  });

  it("fails on a manifest entry whose folder is gone", async () => {
    const dir = mkdtempSync(join(tmpdir(), "corpus-"));
    writeFileSync(join(dir, "manifest.json"), JSON.stringify({ notebooks: [{ name: "@d3/ghost", documentSha256: "x", files: [] }] }));
    expect(verifyCorpus(dir).ok).toBe(false);
  });

  it("every committed notebook carries a hashed compiled module", () => {
    const m = JSON.parse(readFileSync(join(__dirname, "manifest.json"), "utf8"));
    for (const n of m.notebooks) {
      expect(n.moduleSha256, n.name).toMatch(/^[0-9a-f]{64}$/);
      expect(n.moduleUrl, n.name).toContain(`@${n.version}.js?v=4`);
    }
  });

  it("the committed corpus verifies", () => {
    expect(verifyCorpus(join(__dirname))).toEqual({ ok: true, problems: [], missing: [] });
  });
});

describe("verifyCorpus checks the whole notebooks directory", () => {
  const NB = "@d3/bar-chart/2";
  /** A one-notebook corpus; `entries` builds the manifest's notebooks list from the real entry. */
  async function corpus(entries: (good: Record<string, unknown>) => unknown[] = (good) => [good]) {
    const dir = mkdtempSync(join(tmpdir(), "corpus-"));
    const out = await ingestNotebook(NB, api(DOC()));
    writeNotebook(dir, out);
    writeFileSync(join(dir, "manifest.json"), JSON.stringify({ notebooks: entries(out.entry) }));
    return { dir, notebooks: join(dir, "notebooks") };
  }
  const bounded = (problems: string[]) => {
    for (const p of problems) {
      expect(p).not.toMatch(/[\r\n]/);
      expect(p.length).toBeLessThan(200);
    }
  };

  it("reports a notebook listed twice once, and three times twice", async () => {
    expect(verifyCorpus((await corpus((g) => [g, g])).dir)).toEqual({ ok: false, problems: [`"${NB}": duplicate manifest entry`], missing: [] });
    expect(verifyCorpus((await corpus((g) => [g, g, g])).dir)).toEqual({
      ok: false,
      problems: [`"${NB}": duplicate manifest entry`, `"${NB}": duplicate manifest entry`],
      missing: [],
    });
  });

  it("reports a folder on disk that an empty manifest does not list", async () => {
    expect(verifyCorpus((await corpus(() => [])).dir)).toEqual({ ok: false, problems: ['notebooks/"d3__bar-chart__2" is not in the manifest'], missing: [] });
  });

  it("reports an extra directory, file, symlink and FIFO once each, without descending", async () => {
    const { dir, notebooks } = await corpus();
    mkdirSync(join(notebooks, "extra-dir", "deep"), { recursive: true });
    writeFileSync(join(notebooks, "extra-dir", "deep", "x.js"), "x");
    writeFileSync(join(notebooks, "extra-file"), "x");
    symlinkSync("d3__bar-chart__2", join(notebooks, "extra-link"));
    const fifo = spawnSync("mkfifo", [join(notebooks, "extra-fifo")]);
    const names = ["extra-dir", "extra-file", "extra-link", ...(fifo.status === 0 ? ["extra-fifo"] : [])];
    if (fifo.status !== 0) console.warn(`skipped the FIFO case: mkfifo unavailable (${fifo.error?.message ?? fifo.stderr})`);
    const r = verifyCorpus(dir);
    expect(r.ok).toBe(false);
    expect([...r.problems].sort()).toEqual(names.map((n) => `notebooks/"${n}" is not in the manifest`).sort());
  });

  it("ignores exactly a regular .DS_Store file directly in notebooks/", async () => {
    const { dir, notebooks } = await corpus();
    writeFileSync(join(notebooks, ".DS_Store"), "finder");
    expect(verifyCorpus(dir)).toEqual({ ok: true, problems: [], missing: [] });
  });

  it.each([
    [".DS_Store as a directory", (nb: string) => mkdirSync(join(nb, ".DS_Store")), ".DS_Store"],
    ["._x", (nb: string) => writeFileSync(join(nb, "._x"), "x"), "._x"],
    [".DS_Store.bak", (nb: string) => writeFileSync(join(nb, ".DS_Store.bak"), "x"), ".DS_Store.bak"],
    [".hidden", (nb: string) => writeFileSync(join(nb, ".hidden"), "x"), ".hidden"],
  ])("reports %s", async (_label, make, name) => {
    const { dir, notebooks } = await corpus();
    make(notebooks);
    expect(verifyCorpus(dir)).toEqual({ ok: false, problems: [`notebooks/${JSON.stringify(name)} is not in the manifest`], missing: [] });
  });

  it("reports .DS_Store inside a notebook folder as an unlisted file", async () => {
    const { dir, notebooks } = await corpus();
    writeFileSync(join(notebooks, "d3__bar-chart__2", ".DS_Store"), "finder");
    expect(verifyCorpus(dir)).toEqual({ ok: false, problems: [`${NB}: .DS_Store is not in the manifest`], missing: [] });
  });

  // The content behind the link is wrong, so a read through it would add a line of its own.
  it.each([
    ["a changed module", (folder: string) => writeFileSync(join(folder, "module.js"), "changed")],
    ["a directory for module.js", (folder: string) => (rmSync(join(folder, "module.js")), mkdirSync(join(folder, "module.js")))],
  ])("does not read through a notebooks directory that is a symlink (behind it: %s)", async (_label, spoil) => {
    const { dir, notebooks } = await corpus();
    const outside = mkdtempSync(join(tmpdir(), "outside-"));
    renameSync(notebooks, join(outside, "notebooks"));
    spoil(join(outside, "notebooks", "d3__bar-chart__2"));
    symlinkSync(join(outside, "notebooks"), notebooks);
    expect(verifyCorpus(dir)).toEqual({ ok: false, problems: ["notebooks is a symlink"], missing: [] });
  });

  it("reports a notebooks directory that cannot be listed (skipped as root: chmod does not bind root)", async (ctx) => {
    if (typeof process.getuid === "function" && process.getuid() === 0) return ctx.skip();
    const { dir, notebooks } = await corpus(() => []);
    chmodSync(notebooks, 0o000);
    try {
      expect(verifyCorpus(dir)).toEqual({ ok: false, problems: ["notebooks cannot be listed"], missing: [] });
    } finally {
      chmodSync(notebooks, 0o755);
    }
  });

  it.each([
    ["a regular file", (p: string) => (writeFileSync(p, "x"), true)],
    ["a FIFO", (p: string) => spawnSync("mkfifo", [p]).status === 0],
  ])("reports a notebooks that is %s, without opening it", async (_label, make) => {
    const { dir, notebooks } = await corpus(() => []);
    rmSync(notebooks, { recursive: true });
    if (make(notebooks) === false) return void console.warn("skipped: mkfifo unavailable");
    expect(verifyCorpus(dir)).toEqual({ ok: false, problems: ["notebooks is not a directory"], missing: [] });
  });

  it.each([
    ["a newline", "a\nb"],
    ["5000 characters", "x".repeat(5000)],
  ])("reports an unlisted folder whose name has %s as one bounded line", async (_label, name) => {
    const { dir, notebooks } = await corpus();
    // A 5000-character name cannot exist on disk: the bound is checked on the report for a long-but-real one.
    const onDisk = name.length > 200 ? "x".repeat(250) : name;
    mkdirSync(join(notebooks, onDisk));
    const r = verifyCorpus(dir);
    expect(r).toEqual({ ok: false, problems: [`notebooks/${JSON.stringify(onDisk.slice(0, 80))} is not in the manifest`], missing: [] });
    bounded(r.problems);
  });

  it("reports a folder whose name is the folder of a refused manifest name", async () => {
    const { dir, notebooks } = await corpus((g) => [g, { name: "@A/b", files: [] }]);
    mkdirSync(join(notebooks, "a__b"));
    expect(verifyCorpus(dir).problems).toEqual(['"@A/b": not a notebook name', 'notebooks/"a__b" is not in the manifest']);
  });
});

describe("verifyCorpus never reads outside a notebook folder", () => {
  const NB = "@d3/bar-chart/2";
  const FOLDER = "d3__bar-chart__2";
  async function corpus(extraFiles: Array<Record<string, unknown>> = []) {
    const dir = mkdtempSync(join(tmpdir(), "corpus-"));
    const out = await ingestNotebook(NB, api(DOC()));
    writeNotebook(dir, out);
    writeFileSync(join(dir, "manifest.json"), JSON.stringify({ notebooks: [{ ...out.entry, files: [...out.entry.files, ...extraFiles] }] }));
    return { dir, folder: join(dir, "notebooks", FOLDER) };
  }
  const bounded = (problems: string[]) => {
    for (const p of problems) {
      expect(p).not.toMatch(/[\r\n]/);
      expect(p.length).toBeLessThan(200);
    }
  };

  const NUL = String.fromCharCode(0);
  const badNames = ["../../manifest.json", "../x", "/etc/passwd", "a/b", "a\nb", "a\\b", `a${NUL}b`, ".", "..", "x".repeat(5000)];
  it.each(badNames.map((name) => [JSON.stringify(name).slice(0, 24), name]))(
    "refuses the attachment name %s without reading it, and still verifies its sibling",
    async (_label, name) => {
      const { dir } = await corpus([{ name, bytes: 1, sha256: sha("x") }]);
      const r = verifyCorpus(dir);
      expect(r).toEqual({ ok: false, problems: [`${NB}: files/${JSON.stringify(name.slice(0, 80))} is not a plain file name`], missing: [] });
      bounded(r.problems);
    },
  );

  it("accepts a plain name with a space and reports it only as missing", async () => {
    const { dir } = await corpus([{ name: "x y", bytes: 1, sha256: sha("x") }]);
    expect(verifyCorpus(dir).problems).toEqual([`${NB}: files/x y is missing`]);
  });

  it("does not accept a traversal target even when its sha256 matches", async () => {
    const { dir, folder } = await corpus([{ name: "../../sentinel.txt", bytes: 8, sha256: sha("sentinel") }]);
    const target = resolve(folder, "files", "../../sentinel.txt");
    expect(target.startsWith(dir)).toBe(true);
    writeFileSync(target, "sentinel");
    // The sentinel itself sits in notebooks/, unlisted.
    expect(verifyCorpus(dir)).toEqual({
      ok: false,
      problems: [`${NB}: files/"../../sentinel.txt" is not a plain file name`, 'notebooks/"sentinel.txt" is not in the manifest'],
      missing: [],
    });
  });

  it("still catches a changed sibling next to a refused name", async () => {
    const { dir, folder } = await corpus([{ name: "../x", bytes: 1, sha256: sha("x") }]);
    writeFileSync(join(folder, "files", "alphabet.csv"), "changed");
    expect(verifyCorpus(dir).problems).toEqual([`${NB}: files/alphabet.csv does not match its sha256`, `${NB}: files/"../x" is not a plain file name`]);
  });

  it.each([
    ["document.json", "document.json"],
    ["module.js", "module.js"],
    ["files/alphabet.csv", "files/alphabet.csv"],
  ])("reports %s replaced by a directory instead of throwing", async (path, label) => {
    const { dir, folder } = await corpus();
    rmSync(join(folder, path));
    mkdirSync(join(folder, path));
    let r: { ok: boolean; problems: string[] } = { ok: true, problems: [] };
    expect(() => (r = verifyCorpus(dir))).not.toThrow();
    expect(r).toEqual({ ok: false, problems: [`${NB}: ${label} is not a readable file`], missing: [] });
  });

  // Reading a FIFO with no writer blocks forever, so verifyCorpus runs in a child with a timeout: a hang fails.
  it("reports a FIFO in place of module.js instead of blocking on it", async () => {
    const { dir, folder } = await corpus();
    rmSync(join(folder, "module.js"));
    const fifo = spawnSync("mkfifo", [join(folder, "module.js")]);
    if (fifo.error || fifo.status !== 0) return void console.warn(`skipped: mkfifo unavailable (${fifo.error?.message ?? fifo.stderr})`);
    const script = "const { verifyCorpus } = await import(process.argv[1]); console.log(JSON.stringify(verifyCorpus(process.argv[2])));";
    const run = spawnSync(process.execPath, ["--input-type=module", "-e", script, pathToFileURL(join(__dirname, "integrity.mjs")).href, dir], {
      encoding: "utf8",
      timeout: 10_000,
    });
    expect(run.error).toBeUndefined();
    expect(run.status, run.stderr).toBe(0);
    expect(JSON.parse(run.stdout)).toEqual({ ok: false, problems: [`${NB}: module.js is not a readable file`], missing: [] });
  }, 15_000);

  // A symlink is never followed: a committed link to a file outside the corpus with the declared sha256
  // must not pass. symlinkSync can fail with EPERM (Windows without the privilege): those tests skip loudly.
  const link = (target: string, path: string) => {
    try {
      symlinkSync(target, path);
      return true;
    } catch (error) {
      console.warn(`skipped: cannot create a symlink (${(error as Error).message})`);
      return false;
    }
  };
  /** A corpus plus a directory outside it holding a byte-identical copy of the notebook folder. */
  async function corpusAndOutside() {
    const c = await corpus();
    const outside = mkdtempSync(join(tmpdir(), "outside-"));
    cpSync(c.folder, join(outside, "copy"), { recursive: true });
    return { ...c, copy: join(outside, "copy") };
  }

  it("does not accept a listed file that is a symlink to an outside file with the declared sha256", async () => {
    const { dir, folder, copy } = await corpusAndOutside();
    rmSync(join(folder, "files", "alphabet.csv"));
    if (!link(join(copy, "files", "alphabet.csv"), join(folder, "files", "alphabet.csv"))) return;
    expect(verifyCorpus(dir)).toEqual({ ok: false, problems: [`${NB}: files/alphabet.csv is a symlink`], missing: [] });
  });

  it("does not accept document.json or module.js as symlinks to matching outside files", async () => {
    const { dir, folder, copy } = await corpusAndOutside();
    for (const f of ["document.json", "module.js"]) {
      rmSync(join(folder, f));
      if (!link(join(copy, f), join(folder, f))) return;
    }
    expect(verifyCorpus(dir)).toEqual({ ok: false, problems: [`${NB}: document.json is a symlink`, `${NB}: module.js is a symlink`], missing: [] });
  });

  it("does not verify through a notebook folder that is a symlink to a valid copy", async () => {
    const { dir, folder, copy } = await corpusAndOutside();
    rmSync(folder, { recursive: true });
    if (!link(copy, folder)) return;
    expect(verifyCorpus(dir)).toEqual({ ok: false, problems: [`${NB}: folder is a symlink`], missing: [] });
  });

  // The outside copy differs from the manifest, so a read through the link would add a line of its own.
  it.each([
    ["changed bytes", (p: string) => writeFileSync(p, "changed"), "does not match its sha256"],
    ["a directory", (p: string) => (rmSync(p), mkdirSync(p)), "is not a readable file"],
  ])("does not read attachments through a files directory that is a symlink (outside copy has %s)", async (_label, spoil, readLine) => {
    const { dir, folder, copy } = await corpusAndOutside();
    spoil(join(copy, "files", "alphabet.csv"));
    rmSync(join(folder, "files"), { recursive: true });
    if (!link(join(copy, "files"), join(folder, "files"))) return;
    const r = verifyCorpus(dir);
    expect(r.problems).toContain(`${NB}: files is a symlink`);
    expect(r.problems.join("\n")).not.toContain(readLine);
    expect(r).toEqual({ ok: false, problems: [`${NB}: files is a symlink`], missing: [] });
  });

  it.each([
    ["a dangling listed file", "files/alphabet.csv", "nowhere.csv", true],
    ["a dangling unlisted link", "ghost", "nowhere", false],
    ["a loop", "files/loop", ".", false],
  ])("reports %s as a symlink without throwing or descending", async (_label, path, target, replaces) => {
    const { dir, folder } = await corpus();
    if (replaces) rmSync(join(folder, path));
    if (!link(target, join(folder, path))) return;
    let r: { ok: boolean; problems: string[] } = { ok: true, problems: [] };
    expect(() => (r = verifyCorpus(dir))).not.toThrow();
    expect(r).toEqual({ ok: false, problems: [`${NB}: ${path} is a symlink`], missing: [] });
  });

  // chmod 000 does not stop root, so this case cannot be built when the tests run as root.
  const isRoot = typeof process.getuid === "function" && process.getuid() === 0;
  it.skipIf(isRoot)("reports a folder that cannot be listed instead of throwing (skipped as root: chmod does not bind root)", async () => {
    const { dir, folder } = await corpus();
    const locked = join(folder, "locked");
    mkdirSync(locked);
    chmodSync(locked, 0o000);
    try {
      let r: { ok: boolean; problems: string[] } = { ok: true, problems: [] };
      expect(() => (r = verifyCorpus(dir))).not.toThrow();
      expect(r).toEqual({ ok: false, problems: [`${NB}: folder cannot be listed`], missing: [] });
    } finally {
      chmodSync(locked, 0o755);
    }
  });
});

describe("verifyCorpus reports a bad manifest instead of throwing", () => {
  /** A real one-notebook corpus whose manifest is then replaced by `manifest` (an object, or raw text). */
  async function corpusWith(manifest: (good: Record<string, unknown>) => unknown) {
    const dir = mkdtempSync(join(tmpdir(), "corpus-"));
    const out = await ingestNotebook("@d3/bar-chart/2", api(DOC()));
    writeNotebook(dir, out);
    const m = manifest(out.entry);
    writeFileSync(join(dir, "manifest.json"), typeof m === "string" ? m : JSON.stringify(m));
    return dir;
  }
  const oneLine = (problems: string[]) => {
    for (const p of problems) {
      expect(p).not.toMatch(/[\r\n]/);
      expect(p.length).toBeLessThan(200);
    }
  };

  const badNames = ["..", "@A/b", "@a__b/c", "x\ny", "n".repeat(5000)];
  it("reports each bad name and malformed entry once, and still verifies the good one", async () => {
    const dir = await corpusWith((good) => ({ notebooks: [...badNames.map((name) => ({ name, files: [] })), null, 42, good] }));
    let r: { ok: boolean; problems: string[] } = { ok: true, problems: [] };
    expect(() => (r = verifyCorpus(dir))).not.toThrow();
    expect(r.ok).toBe(false);
    expect(r.problems).toEqual([
      ...badNames.map((name) => `${JSON.stringify(name.slice(0, 80))}: not a notebook name`),
      "manifest entry 5 is malformed",
      "manifest entry 6 is malformed",
    ]);
    oneLine(r.problems);
  });

  it.each([
    ["missing", {}],
    ["null", { files: null }],
    ["a string", { files: "x" }],
  ])("reports an entry whose files list is %s", async (_label, over) => {
    const dir = await corpusWith((good) => {
      const entry: Record<string, unknown> = { ...good, ...over };
      if (!("files" in over)) delete entry.files;
      return { notebooks: [entry] };
    });
    expect(verifyCorpus(dir)).toEqual({ ok: false, problems: ["manifest entry 0 is malformed"], missing: [] });
  });

  it.each([
    ["an object", { notebooks: {} }],
    ["missing", {}],
  ])("reports a notebooks list that is %s", async (_label, manifest) => {
    expect(verifyCorpus(await corpusWith(() => manifest))).toEqual({ ok: false, problems: ["manifest.json has no notebooks list"], missing: [] });
  });

  it.each([["null"], ["[]"], ['"s"'], ["42"]])("reports a manifest that is just %s", async (text) => {
    expect(verifyCorpus(await corpusWith(() => text))).toEqual({ ok: false, problems: ["manifest.json has no notebooks list"], missing: [] });
  });

  it.each([
    ["null", [null]],
    ["a number", [42]],
    ["an empty object", [{}]],
    ["a number name", [{ name: 42 }]],
    ["an empty name", [{ name: "" }]],
    ["two bad ones", [null, { name: 42 }]],
  ])("reports a files element that is %s once, without throwing", async (_label, files) => {
    const dir = await corpusWith((good) => ({ notebooks: [{ ...good, files }] }));
    // The real attachment is still on disk but no longer listed, so it is reported as unlisted too.
    expect(verifyCorpus(dir)).toEqual({ ok: false, problems: ["manifest entry 0 is malformed", "@d3/bar-chart/2: files/alphabet.csv is not in the manifest"], missing: [] });
  });

  it("still verifies a good file next to a bad one", async () => {
    const dir = await corpusWith((good) => ({ notebooks: [{ ...good, files: [...(good.files as unknown[]), null] }] }));
    expect(verifyCorpus(dir)).toEqual({ ok: false, problems: ["manifest entry 0 is malformed"], missing: [] });
    writeFileSync(join(dir, "notebooks", "d3__bar-chart__2", "files", "alphabet.csv"), "changed");
    expect(verifyCorpus(dir).problems).toEqual(["@d3/bar-chart/2: files/alphabet.csv does not match its sha256", "manifest entry 0 is malformed"]);
  });

  it.each([
    ["an object with a broken toString", { toString: 1 }],
    ["an empty object", {}],
    ["an array", []],
    ["null", null],
  ])("reports a name that is %s as one bounded line", async (_label, name) => {
    const dir = await corpusWith(() => ({ notebooks: [{ name, files: [] }] }));
    let r: { ok: boolean; problems: string[] } = { ok: true, problems: [] };
    expect(() => (r = verifyCorpus(dir))).not.toThrow();
    // The notebook folder is still on disk, and no valid name lists it.
    expect(r).toEqual({ ok: false, problems: ["a non-string name: not a notebook name", 'notebooks/"d3__bar-chart__2" is not in the manifest'], missing: [] });
  });

  it("reports invalid JSON with a fixed text", async () => {
    expect(verifyCorpus(await corpusWith(() => '{"notebooks": [\n"x\u0000'))).toEqual({ ok: false, problems: ["manifest.json is not valid JSON"], missing: [] });
  });

  it("verify.mjs prints the problems and exits 1, with no stack trace", async () => {
    const dir = await corpusWith((good) => ({ notebooks: [{ name: "..", files: [] }, null, good] }));
    try {
      for (const file of ["integrity.mjs", "helper-stubs.mjs", "verify.mjs"]) copyFileSync(join(__dirname, file), join(dir, file));
      // integrity.mjs parses with acorn; the copy finds the package's acorn the way the original does.
      mkdirSync(join(dir, "node_modules"));
      symlinkSync(dirname(createRequire(import.meta.url).resolve("acorn/package.json")), join(dir, "node_modules", "acorn"), "dir");
      const run = spawnSync(process.execPath, [join(dir, "verify.mjs")], { encoding: "utf8", timeout: 25_000 });
      expect(run.error).toBeUndefined();
      expect(run.status).toBe(1);
      expect(run.stderr).toBe('"..": not a notebook name\nmanifest entry 1 is malformed\n');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 30_000);
});

describe("manifest on disk", () => {
  it("lists every notebook once, sorted, each with a permissive license", () => {
    const m = JSON.parse(readFileSync(join(__dirname, "manifest.json"), "utf8"));
    const names = m.notebooks.map((n: { name: string }) => n.name);
    expect(names).toEqual([...new Set(names)].sort());
    expect(names.length).toBeGreaterThanOrEqual(5);
    for (const n of m.notebooks) expect(isPermissive(n.license), n.name).toBe(true);
  });
});

describe("hostile input", () => {
  it.each(["../evil.csv", "a/b.csv", "..", ".", "", "x\\y.csv"])("rejects the attachment name %j", async (name) => {
    const out = await ingestNotebook("@d3/x", api(DOC({ files: [{ id: "f", name, url: "https://static.test/f" }] })));
    expect(out.rejected).toMatch(/plain file name/);
    expect(out.attachments).toBeUndefined();
  });

  it("rejects a notebook whose attachment cannot be fetched", async () => {
    const c = clock();
    const f = createFetcher({
      fetchImpl: async (url: string) => ({
        status: url.includes("/document/") || url.endsWith(".js?v=4") ? 200 : 403,
        headers: { get: () => null },
        arrayBuffer: async () => Buffer.from(url.includes("/document/") ? DOC() : url.endsWith(".js?v=4") ? MODULE : ""),
      }),
      sleep: c.sleep,
      now: c.now,
    });
    expect((await ingestNotebook("@d3/x", f)).rejected).toMatch(/attachment "alphabet\.csv": HTTP 403/);
  });
});

/** The api() fetcher, with every requested URL recorded. */
function recording(doc: string, file?: string, mod?: string) {
  const inner = api(doc, file, mod);
  const calls: string[] = [];
  return { calls, get: (url: string) => (calls.push(url), inner.get(url)) };
}

const committedNames = () => [
  ...JSON.parse(readFileSync(join(__dirname, "notebooks.json"), "utf8")).notebooks,
  ...JSON.parse(readFileSync(join(__dirname, "manifest.json"), "utf8")).notebooks.map((n: { name: string }) => n.name),
];

describe("notebook names", () => {
  const bad = ["..", ".", "", "/etc/passwd", "@a/b/../c", "@a/..", "@d3", "d3/bar", "@d3/bar-chart/2/", "@d3/bar chart", "@d3/x\n", "@d3/x?y=1", "@a/b/c", "@d3/bar-chart/2#x", "@d3/bar.chart"];
  it.each(bad)("refuses %j before any request", async (name) => {
    const f = recording(DOC());
    const out = await ingestNotebook(name, f);
    expect(out.rejected).toMatch(/notebook name/);
    expect(f.calls).toHaveLength(0);
  });

  it.each(["@d3/bar-chart/2", "@d3/x"])("accepts %j and requests it", async (name) => {
    const f = recording(DOC());
    const out = await ingestNotebook(name, f);
    expect(out.rejected).toBeUndefined();
    expect(f.calls[0]).toBe(`https://api.observablehq.com/document/${name}`);
  });

  it("every committed notebook name passes", () => {
    const names = committedNames();
    expect(names.length).toBeGreaterThanOrEqual(10);
    for (const name of names) expect(isNotebookName(name), name).toBe(true);
  });

  it.each(bad)("folderFor and writeNotebook throw on %j and write nothing", async (name) => {
    expect(() => folderFor(name)).toThrow(/notebook name/);
    const good = await ingestNotebook("@d3/bar-chart/2", api(DOC()));
    const dir = mkdtempSync(join(tmpdir(), "corpus-"));
    expect(() => writeNotebook(dir, { ...good, entry: { ...good.entry, name } })).toThrow(/notebook name/);
    expect(readdirSync(dir)).toEqual([]);
  });

  it("folderFor still maps a valid name", () => {
    expect(folderFor("@d3/bar-chart/2")).toBe("d3__bar-chart__2");
  });
});

describe("notebook names map to distinct folders", () => {
  // folderFor joins segments with "__": an underscore in a name, or a case difference on a case-insensitive
  // filesystem, would let two notebooks share one folder.
  it.each(["@a__b/c", "@a/b__c", "@D3/x", "@d3/X", "@d3/x_y", "@d_3/x", "@d3/x/2_0"])("refuses %j before any request", async (name) => {
    expect(isNotebookName(name)).toBe(false);
    expect(() => folderFor(name)).toThrow(/is not a notebook name/);
    const f = recording(DOC());
    expect((await ingestNotebook(name, f)).rejected).toBe(`${JSON.stringify(name)} is not a notebook name`);
    expect(f.calls).toHaveLength(0);
  });

  // A version is a positive integer with no leading zero: "@a/b/02" and "@a/b/2" would be two names, two
  // folders and two manifest entries for what may be one remote notebook.
  it.each(["@a/b/0", "@a/b/00", "@a/b/02", "@a/b/007", "@a/b/1x", "@a/b/-1", "@a/b/1/2"])("refuses the version in %j before any request", async (name) => {
    expect(isNotebookName(name)).toBe(false);
    expect(() => folderFor(name)).toThrow(/is not a notebook name/);
    const f = recording(DOC());
    expect((await ingestNotebook(name, f)).rejected).toBe(`${JSON.stringify(name)} is not a notebook name`);
    expect(f.calls).toHaveLength(0);
  });

  it.each(["@a/b/1", "@a/b/2", "@a/b/10", "@a/b/100", "@a/b"])("accepts the version in %j", (name) => {
    expect(isNotebookName(name)).toBe(true);
    expect(folderFor(name)).toBe(name.slice(1).replace(/\//g, "__"));
  });

  it("folderFor throws on a leading-zero version", () => {
    expect(() => folderFor("@a/b/02")).toThrow(/is not a notebook name/);
  });

  const distinctFolders = (names: string[]) => {
    const folders = names.map(folderFor);
    expect(new Set(folders).size).toBe(names.length);
    expect(new Set(folders.map((f: string) => f.toLowerCase())).size).toBe(names.length);
  };

  // A hyphen at a segment's edge or doubled would make two names share a bundle identifier, and a leading
  // hyphen would put a folder that reads as a flag into shell arguments.
  it.each(["@a-/b", "@a/-b", "@-/x", "@a/b-", "@a/b--2", "@a--b/c", "@-a/b"])("refuses the hyphen placement in %j before any request", async (name) => {
    expect(isNotebookName(name)).toBe(false);
    expect(() => folderFor(name)).toThrow(/is not a notebook name/);
    const f = recording(DOC());
    expect((await ingestNotebook(name, f)).rejected).toBe(`${JSON.stringify(name)} is not a notebook name`);
    expect(f.calls).toHaveLength(0);
  });

  it.each(["@d3/bar-chart/2", "@a/b-c", "@a-b/c-d/12"])("accepts %j", (name) => expect(isNotebookName(name)).toBe(true));

  it("every known name passes and gets its own folder, case-insensitively: gallery, committed and listed", () => {
    const gallery = JSON.parse(readFileSync(join(__dirname, "gallery-listing.json"), "utf8")).notebooks.map((n: { name: string }) => n.name);
    const names = [...new Set([...gallery, ...committedNames()])];
    expect(names.length).toBeGreaterThanOrEqual(148);
    for (const name of names) expect(isNotebookName(name), name).toBe(true);
    distinctFolders(names);
  });

  // Valid names: words from {a, b, 1} joined by single hyphens, owner and notebook, optional /N.
  const generated = () => {
    const words = ["a", "b", "1", "ab", "1a"];
    const segs = [...words, ...words.flatMap((w) => words.map((v) => `${w}-${v}`))];
    const names: string[] = [];
    for (const owner of segs) for (const nb of segs) for (const n of ["", "/1", "/2", "/12"]) names.push(`@${owner}/${nb}${n}`);
    for (const name of names) expect(isNotebookName(name), name).toBe(true);
    return names;
  };

  it("folderFor is injective over generated valid names, case-insensitively", () => {
    distinctFolders(generated());
  });

  it("the bundle identifier is injective over generated valid names", () => {
    // Recomputes bundle.mjs:10-11 (folderOf, identifier), which are not exported: if those change, change this.
    const identifier = (name: string) => `define_${folderFor(name).replace(/[^A-Za-z0-9_]/g, "_")}`;
    const names = generated();
    expect(new Set(names.map(identifier)).size).toBe(names.length);
  });
});

describe("notebook version", () => {
  // The version comes from the remote record and lands in the module URL path, the manifest and NOTICE.
  const bad: Array<[string, unknown]> = [
    ["a path escape", "1/../../other"],
    ["a dot path", "../x"],
    ["a query smuggle", "1.js?x="],
    ["a numeric string", "12"],
    ["a float", 12.5],
    ["a negative", -1],
    ["zero", 0],
    ["NaN, which JSON turns into null", NaN],
    ["null", null],
    ["missing", undefined],
    ["an array", [12]],
    ["an object", {}],
    ["an unsafe integer", 2 ** 60],
    ["a huge string", "9".repeat(5000)],
  ];
  it.each(bad)("refuses %s before requesting the module", async (_label, version) => {
    const f = recording(DOC({ version }));
    const out = await ingestNotebook("@d3/x", f);
    expect(out.rejected).toMatch(/^version .* is not a positive integer$/);
    expect(out.rejected.length).toBeLessThan(150);
    expect(out.entry).toBeUndefined();
    expect(f.calls).toEqual(["https://api.observablehq.com/document/@d3/x"]);
  });

  it("quotes the refused value", async () => {
    expect((await ingestNotebook("@d3/x", recording(DOC({ version: "1/../../other" })))).rejected).toBe('version "1/../../other" is not a positive integer');
    expect((await ingestNotebook("@d3/x", recording(DOC({ version: undefined })))).rejected).toBe("version undefined is not a positive integer");
  });

  it("requests the module for a positive integer version", async () => {
    const f = recording(DOC({ version: 585 }));
    const out = await ingestNotebook("@d3/x", f);
    expect(out.rejected).toBeUndefined();
    expect(out.entry.version).toBe(585);
    expect(f.calls[1]).toBe("https://api.observablehq.com/@d3/x@585.js?v=4");
  });

  it("every committed version passes", () => {
    const m = JSON.parse(readFileSync(join(__dirname, "manifest.json"), "utf8"));
    expect(m.notebooks.length).toBeGreaterThanOrEqual(5);
    for (const n of m.notebooks) expect(isNotebookVersion(n.version), n.name).toBe(true);
  });
});

describe("remote text in messages", () => {
  const ch = (...codes: number[]) => String.fromCharCode(...codes);
  // Every character that can end or fake a line: C0, DEL, C1, line and paragraph separators.
  const RAW = new RegExp(`[${ch(0)}-${ch(0x1f)}${ch(0x7f)}-${ch(0x9f)}${ch(0x2028, 0x2029)}]`);
  const nasty: Array<[string, string]> = [
    ["a newline", "mit\nvendored @x/y v1 (isc, 0 files)"],
    ["a carriage return", "a\rrejected @x/y: fake"],
    ["a line separator", `a${ch(0x2028)}b`],
    ["a paragraph separator", `a${ch(0x2029)}b`],
    ["a NEL", `a${ch(0x85)}b`],
    ["a NUL", `a${ch(0)}b`],
    ["5000 characters", "x".repeat(5000)],
  ];
  const clean = (reason: string, start: RegExp) => {
    expect(reason).toMatch(start);
    expect(reason).not.toMatch(RAW);
    expect(reason.length).toBeLessThan(250);
    const line = rejectedLine("@d3/x", reason);
    expect(line).not.toMatch(RAW);
    expect(line.split(/\r\n|\r|\n/)).toHaveLength(1);
  };
  /** Document, module and a 403 for every attachment. */
  const attachment403 = () => {
    const c = clock();
    return createFetcher({
      fetchImpl: async (url: string) => ({
        status: url.includes("/document/") || url.endsWith(".js?v=4") ? 200 : 403,
        headers: { get: () => null },
        arrayBuffer: async () => Buffer.from(url.includes("/document/") ? currentDoc : url.endsWith(".js?v=4") ? MODULE : ""),
      }),
      sleep: c.sleep,
      now: c.now,
      minIntervalMs: 1,
    });
  };
  let currentDoc = "";

  it.each(nasty)("quotes a license with %s", async (_label, license) => {
    clean((await ingestNotebook("@d3/x", recording(DOC({ license })))).rejected, /^license "/);
  });

  it.each(nasty)("quotes an unsafe attachment name with %s", async (_label, value) => {
    clean((await ingestNotebook("@d3/x", recording(DOC({ files: [{ id: "f", name: `${value}/`, url: FILE }] })))).rejected, /^attachment name "/);
  });

  // Valid-length plain names reach URL/fetch refusals; long names still exercise quote truncation at the limit.
  const plainNames = [...nasty, ["a quote", String.raw`a"b, c.csv`] as [string, string]]
    .filter(([, v]) => safeFileName(v))
    .map(([label, value]) => value.length > MAX_FILE_NAME ? [`${MAX_FILE_NAME} characters`, value.slice(0, MAX_FILE_NAME)] : [label, value]);
  const TRUNC = String.raw`( \(truncated from \d+ chars\))?`;
  it.each([FILE, "https://evil.test/f"])("quotes a 5000-character name before checking URL %s", async url => {
    const fetcher = recording(DOC({ files: [{ id: "f", name: "x".repeat(5000), url }] }));
    const out = await ingestNotebook("@d3/x", fetcher);
    clean(out.rejected, new RegExp(`^attachment name ".*"${TRUNC} is longer than ${MAX_FILE_NAME} characters$`));
    expect(fetcher.calls).toEqual(["https://api.observablehq.com/document/@d3/x", "https://api.observablehq.com/@d3/x@12.js?v=4"]);
  });

  it.each(plainNames)("quotes the attachment name with %s when its URL is refused", async (_label, name) => {
    clean((await ingestNotebook("@d3/x", recording(DOC({ files: [{ id: "f", name, url: "https://evil.test/f" }] })))).rejected, new RegExp(`^attachment ".*"${TRUNC}: host "evil\\.test"`));
  });

  it.each(plainNames)("quotes the attachment name with %s when its fetch fails", async (_label, name) => {
    currentDoc = DOC({ files: [{ id: "f", name, url: FILE }] });
    clean((await ingestNotebook("@d3/x", attachment403())).rejected, new RegExp(`^attachment ".*"${TRUNC}: HTTP 403$`));
  });

  it.each(nasty)("quotes an attachment URL with %s, once", async (_label, value) => {
    const reason = (await ingestNotebook("@d3/x", recording(DOC({ files: [{ id: "f", name: "a.csv", url: `https://[${value}` }] })))).rejected;
    clean(reason, new RegExp(`^attachment "a\\.csv": "https://\\[.*"${TRUNC} (is not a URL|carries user info)$`));
    expect(reason).not.toContain('\\"');
  });

  it("quotes a huge attachment host", async () => {
    const url = `https://${"a".repeat(60)}.${"b".repeat(60)}.test/f`;
    clean((await ingestNotebook("@d3/x", recording(DOC({ files: [{ id: "f", name: "a.csv", url }] })))).rejected, /^attachment "a\.csv": host "a+/);
  });

  // A JSON value too deep for JSON.stringify: parsing accepts it, quoting it must not throw.
  const deepDoc = (field: "license" | "name") => {
    let deep = "";
    for (let i = 0; i < 200_000; i++) deep = `[${deep}`;
    deep += "]".repeat(200_000);
    const doc = field === "license" ? DOC({ license: "__DEEP__" }) : DOC({ files: [{ id: "f", name: "__DEEP__", url: FILE }] });
    return doc.replace('"__DEEP__"', deep);
  };
  it.each(["license", "name"] as const)("survives a %s nested too deep to stringify", async (field) => {
    const out = await ingestNotebook("@d3/x", recording(deepDoc(field)));
    clean(out.rejected, field === "license" ? /^license \[unprintable array\] is not/ : /^attachment name \[unprintable array\] is not/);
  });

  it("quotes a notebook name that is not a notebook name", () => {
    const line = rejectedLine("bad\nname", "r");
    expect(line).toBe(String.raw`rejected "bad\nname": r`);
    expect(line.split(/\r\n|\r|\n/)).toHaveLength(1);
  });

  // Format characters (bidi overrides, marks, zero-width, BOM) can reorder or hide text in a terminal.
  const FORMAT = [0x202e, 0x200f, 0xfeff, 0x2066, 0x200b];
  const CF = new RegExp(`[${ch(...FORMAT)}]`);
  it.each(FORMAT.map((c) => [c.toString(16), `isc${ch(c)}cba`]))("escapes U+%s in a license and an attachment name", async (hex, value) => {
    const license = (await ingestNotebook("@d3/x", recording(DOC({ license: value })))).rejected;
    expect(license).not.toMatch(CF);
    expect(license).toContain(`\\u${hex.padStart(4, "0")}`);
    const name = (await ingestNotebook("@d3/x", recording(DOC({ files: [{ id: "f", name: value, url: "https://evil.test/f" }] })))).rejected;
    expect(name).not.toMatch(CF);
    expect(name).toContain(`\\u${hex.padStart(4, "0")}`);
  });

  it("leaves ordinary letters alone, accents and CJK included", () => {
    expect(quoteRemote("café")).toBe('"café"');
    expect(quoteRemote("数据.csv")).toBe('"数据.csv"');
    expect(quoteRemote("Ελληνικά ñ ü")).toBe('"Ελληνικά ñ ü"');
  });

  it("keeps the wording for well-formed values", async () => {
    expect((await ingestNotebook("@d3/x", recording(DOC({ license: "gpl-3.0" })))).rejected).toBe('license "gpl-3.0" is not on the permissive list');
    expect((await ingestNotebook("@d3/x", recording(DOC({ license: null })))).rejected).toBe('license "none" is not on the permissive list');
    expect((await ingestNotebook("@d3/x", recording(DOC({ license: undefined })))).rejected).toBe('license "none" is not on the permissive list');
    expect(rejectedLine("@d3/x", "HTTP 404 for https://api.observablehq.com/document/@d3/x")).toBe("rejected @d3/x: HTTP 404 for https://api.observablehq.com/document/@d3/x");
    expect(quoteRemote("plain")).toBe('"plain"');
    expect(quoteRemote(12.5)).toBe("12.5");
    expect(quoteRemote(undefined)).toBe("undefined");
  });
});

describe("attachment hosts", () => {
  const bad: Array<[string, RegExp]> = [
    ["https://evil.test/files/f1", /"evil\.test"/],
    ["https://static.observableusercontent.com.evil.test/f", /"static\.observableusercontent\.com\.evil\.test"/],
    ["https://evil.static.observableusercontent.com/f", /"evil\.static\.observableusercontent\.com"/],
    ["http://static.observableusercontent.com/files/f1", /https/],
    ["https://u:p@static.observableusercontent.com/files/f1", /user/],
    ["https://evil.test@static.observableusercontent.com/files/f1", /user/],
    ["https://static.observableusercontent.com:8443/files/f1", /port/],
    ["file:///etc/passwd", /https/],
    ["not a url", /not a URL/],
    ["/files/f1", /not a URL/],
  ];
  it.each(bad)("refuses %j without requesting it", async (url, reason) => {
    const f = recording(DOC({ files: [{ id: "f", name: "a.csv", url }] }));
    const out = await ingestNotebook("@d3/x", f);
    expect(out.rejected).toMatch(/attachment "a\.csv"/);
    expect(out.rejected).toMatch(reason);
    expect(f.calls).toHaveLength(2); // the document and the module, never the attachment
    expect(f.calls).not.toContain(url);
  });

  it.each([[["https://static.observableusercontent.com/files/f1"]], [42], [null], [undefined]])("refuses a url that is not a string: %j", async (url) => {
    const f = recording(DOC({ files: [{ id: "f", name: "a.csv", url }] }));
    const out = await ingestNotebook("@d3/x", f);
    expect(out.rejected).toMatch(/attachment "a\.csv": .* is not a string/);
    expect(f.calls).toHaveLength(2);
  });

  // The URL that was checked is the URL that is fetched and recorded: the normalized href, so an explicit
  // :443 is requested and kept without it.
  it("requests and records the checked href of an attachment, explicit :443 included", async () => {
    const raw = "https://static.observableusercontent.com:443/files/f1";
    const href = "https://static.observableusercontent.com/files/f1";
    const f = recording(DOC({ files: [{ id: "f", name: "a.csv", url: raw }] }));
    const out = await ingestNotebook("@d3/x", f);
    expect(out.rejected).toBeUndefined();
    expect(f.calls).toContain(href);
    expect(f.calls).not.toContain(raw);
    expect(out.entry.files.map((file: { url: string }) => file.url)).toEqual([href]);
  });

  it("checkedAttachmentUrl hands back the href it approved, or the problem", () => {
    expect(checkedAttachmentUrl("https://static.observableusercontent.com:443/files/../f1")).toEqual({ href: "https://static.observableusercontent.com/f1" });
    expect(checkedAttachmentUrl("https://evil.test/f").problem).toMatch(/"evil\.test"/);
    expect(checkedAttachmentUrl("https://evil.test/f").href).toBeUndefined();
  });

  it("every committed attachment URL passes", () => {
    const m = JSON.parse(readFileSync(join(__dirname, "manifest.json"), "utf8"));
    const urls = m.notebooks.flatMap((n: { files: Array<{ url: string }> }) => n.files.map((file) => file.url));
    expect(urls.length).toBeGreaterThanOrEqual(5);
    for (const url of urls) expect(attachmentUrlProblem(url), url).toBeUndefined();
  });
});

describe("scanModule", () => {
  const scan = (text: string) => scanModule(text, REQUIRE_ALLOWLIST);
  it.each(["fetch", "XMLHttpRequest", "WebSocket", "eval", "globalThis", "window", "document", "process"])("finds %s in code, with its line", (token) => {
    expect(scan(`const a = 1;\n\nconst b = ${token}.x(1);\n`)).toEqual([{ token, line: 3 }]);
  });

  it("finds new Function( and import(", () => {
    expect(scan("const f = new Function('return 1');")).toEqual([{ token: "Function", line: 1 }]);
    expect(scan("x;\nconst m = await import ('./x.js');")).toEqual([{ token: "import(", line: 2 }]);
  });

  it("matches whole identifiers only", () => {
    expect(scan("const fetchData = 1, windowSize = 2, myDocument = 3, processed = 4, evaluate = 5, $window = 6, window_ = 7, importer = 8;")).toEqual([]);
    expect(scan("const o = {}; o.fetch = 1;")).toEqual([{ token: "fetch", line: 1 }]);
  });

  it("ignores comments, string and template text, and regex literals", () => {
    const text = [
      "// fetch the document from the window",
      "/* eval globalThis process\n   import(x) */",
      'const s = "window \\" document", t = \'fetch\';',
      "const u = `the ${'document'} and process`;",
      "const r = /fetch|window/g, half = (a + b) / 2, c = a[0] / 2;",
    ].join("\n");
    expect(scan(text)).toEqual([]);
  });

  it("scans the code inside a template's ${}", () => {
    expect(scan("const s = `a ${ {k: 1}.k } b\n${ fetch(u) }`;")).toEqual([{ token: "fetch", line: 2 }]);
  });

  it("reads require's argument against the allowlist", () => {
    expect(scan('function _d3(require){return(\nrequire("d3@7")\n)}')).toEqual([]);
    expect(scan("x = require('d3')")).toEqual([]);
    expect(scan('x;\ny = require("lodash")')).toEqual([{ token: 'require("lodash")', line: 2 }]);
    expect(scan("y = require(name)")).toEqual([{ token: "require(<not a string literal>)", line: 1 }]);
    expect(scan("y = require(`d3${v}`)")).toEqual([{ token: "require(<not a string literal>)", line: 1 }]);
    expect(scan("const r = require; r('lodash')")).toEqual([{ token: "require(<not a string literal>)", line: 1 }]);
  });

  it("fails closed on what it cannot tokenize", () => {
    expect(scan('x;\nconst s = "abc\nfetch(u)')).toEqual([{ token: "<unterminated string>", line: 2 }]);
    expect(scan("x; /* fetch(u)")).toEqual([{ token: "<unterminated comment>", line: 1 }]);
    // The template never closes, but the parser fails at the end of input, where it wanted "}".
    expect(scan("const s = `abc ${fetch")).toEqual([{ token: "fetch", line: 1 }, { token: "<does not parse>", line: 1 }]);
    expect(scan("const s = `abc")).toEqual([{ token: "<unterminated template>", line: 1 }]);
    expect(scan("x;\nconst r = /abc")).toEqual([{ token: "<unterminated regex>", line: 2 }]);
    expect(scan("const f = \\u0066etch;")).toEqual([{ token: "<escape in identifier>", line: 1 }]);
    // The parser knows "/" after if (...) opens a regex, so there is no ambiguity left to refuse.
    expect(scan("if (x) /\"/.test(s); fetch(u)\n")).toEqual([{ token: "fetch", line: 1 }]);
    expect(scan("x = a++ / 2; s = '/'; fetch(u)")).toEqual([{ token: "fetch", line: 1 }]);
    expect(scan("x = o.return / 2; s = '/'; fetch(u)")).toEqual([{ token: "fetch", line: 1 }]);
  });

  // Each committed module is scanned with its own folder's helper map, as the start gate does.
  const corpusManifest = JSON.parse(readFileSync(join(__dirname, "manifest.json"), "utf8"));
  const policy = loadHelperPolicy(corpusManifest);
  const mapFor = (folder: string) => {
    expect(Object.hasOwn(policy, folder), `${folder} has a manifest entry`).toBe(true);
    return policy[folder];
  };
  const moduleOf = (folder: string) => readFileSync(join(__dirname, "notebooks", folder, "module.js"), "utf8");
  const folders = readdirSync(join(__dirname, "notebooks"));
  const scanIn = (folder: string, text: string) => scanModule(text, REQUIRE_ALLOWLIST, mapFor(folder));
  it("passes every committed notebook module, with its own helper map", () => {
    expect(folders.length).toBeGreaterThanOrEqual(5);
    for (const folder of folders) expect(scanIn(folder, moduleOf(folder)), folder).toEqual([]);
  });

  it.each(folders)("would catch fetch added to the code of %s, but not to its first markdown cell", (folder) => {
    const lines = moduleOf(folder).split("\n");
    const define = lines.findIndex((l) => l.startsWith("export default function define"));
    expect(define).toBeGreaterThan(0);
    const inCode = [...lines];
    inCode.splice(define + 1, 0, "  fetch(u);");
    expect(scanIn(folder, inCode.join("\n"))).toEqual([{ token: "fetch", line: define + 2 }]);
    // A notebook may open with a "// https://observablehq.com/..." comment line, so find the first markdown cell.
    const markdown = lines.findIndex((l) => l.startsWith("md`"));
    expect(markdown).toBeGreaterThan(0);
    expect(markdown).toBeLessThan(define);
    const inText = [...lines];
    inText.splice(markdown + 1, 0, "fetch(u) the document");
    expect(scanIn(folder, inText.join("\n"))).toEqual([]);
  });

  it("the map, not a lax scanner, admits a helper import, and one notebook's map does not admit another's", () => {
    const withHelpers = corpusManifest.notebooks.filter((e: { helpers?: object }) => Object.keys(e.helpers ?? {}).length > 0);
    expect(withHelpers.length).toBeGreaterThanOrEqual(2);
    const imports = (hits: { token: string }[]) => hits.filter((h) => h.token === "import(");
    withHelpers.forEach((entry: { name: string; id: string; version: number; helpers: object }, i: number) => {
      const folder = folderFor(entry.name);
      const text = moduleOf(folder);
      expect(imports(scanModule(text, REQUIRE_ALLOWLIST, {})).length, `${folder} with an empty map`).toBeGreaterThan(0);
      expect(scanIn(folder, text), `${folder} with its own map`).toEqual([]);
      // Each literal pins the importer's own id@version, so another notebook's map never matches it.
      for (const spec of Object.keys(entry.helpers)) expect(spec, folder).toContain(`resolutions=${entry.id}@${entry.version}`);
      const other = folderFor(withHelpers[(i + 1) % withHelpers.length].name);
      expect(imports(scanModule(text, REQUIRE_ALLOWLIST, mapFor(other))).length, `${folder} with ${other}'s map`).toBeGreaterThan(0);
    });
  });
});

describe("ingest scans the compiled module", () => {
  it("rejects a module that names fetch, with token and line, before fetching attachments", async () => {
    const f = recording(DOC(), undefined, "export default function define(runtime, observer) {\n  fetch('https://x.test');\n}\n");
    const out = await ingestNotebook("@d3/bar-chart/2", f);
    expect(out.rejected).toBe("module.js: fetch at line 2");
    expect(out.entry).toBeUndefined();
    expect(f.calls).toHaveLength(2);
  });

  it("quotes a token that holds the module's own text, so the reason stays one printable line", async () => {
    const mod = 'export default function define() { require("a\u2028b\u001b[2J"); }\n';
    const f = recording(DOC(), undefined, mod);
    const out = await ingestNotebook("@d3/bar-chart/2", f);
    expect(out.rejected).toMatch(/^module\.js: .*require.* at line 1$/);
    expect(out.rejected).not.toMatch(/[\u2028\u001b]/);
    expect(f.calls).toHaveLength(2);
  });

  // The reason lands on the console and in manifest.json: bounded, and a claim like "at line 9" written inside the
  // module's own text stays inside quotes.
  const rejectedFor = async (mod: string) => (await ingestNotebook("@d3/bar-chart/2", recording(DOC(), undefined, mod))).rejected as string;
  const claimsOutsideQuotes = (reason: string) => reason.replace(/"(?:[^"\\]|\\.)*"/g, '""').match(/at line/g)?.length;

  it("bounds a require literal of 5000 characters", async () => {
    const token = `require("${"A".repeat(5000)}")`;
    const reason = await rejectedFor(`${token};\n`);
    expect(reason).toBe(`module.js: ${quoteRemote(token)} at line 1`);
    expect(reason.length).toBeLessThan(200);
  });

  it("bounds a static import specifier of 3000 characters", async () => {
    const reason = await rejectedFor(`import "${"B".repeat(3000)}";\n`);
    expect(reason).toBe(`module.js: ${quoteRemote(`import "${"B".repeat(3000)}"`)} at line 1`);
    expect(reason.length).toBeLessThan(200);
  });

  it("lists the first 10 hits, then how many more", async () => {
    const reason = await rejectedFor("fetch;\n".repeat(2000));
    const first = Array.from({ length: 10 }, (_, i) => `fetch at line ${i + 1}`);
    expect(reason).toBe(`module.js: ${first.join("; ")}; and 1990 more`);
  });

  it("quotes a literal that spells another hit, so it cannot pass for one", async () => {
    const token = `require('a") at line 9; ok; require("b')`;
    const reason = await rejectedFor(`${token};\n`);
    expect(reason).toBe(`module.js: ${quoteRemote(token)} at line 1`);
    expect(claimsOutsideQuotes(reason)).toBe(1);
  });

  it("accepts a clean module and goes on to the attachments", async () => {
    const f = recording(DOC());
    const out = await ingestNotebook("@d3/bar-chart/2", f);
    expect(out.rejected).toBeUndefined();
    expect(f.calls).toHaveLength(3);
  });
});

type Route = { status: number; body?: string; location?: string };
/** A fake network keyed by URL. Every request is recorded with its start time and init; an unknown URL answers 418. */
function routed(routes: Record<string, Route>, minIntervalMs = 3000) {
  const c = clock();
  const calls: Array<{ url: string; at: number; init: { headers: Record<string, string>; redirect: string } }> = [];
  const fetchImpl = async (url: string, init: { headers: Record<string, string>; redirect: string }) => {
    calls.push({ url, at: c.now(), init });
    const r = routes[url] ?? { status: 418 };
    return {
      status: r.status,
      headers: { get: (k: string) => (k.toLowerCase() === "location" ? (r.location ?? null) : null) },
      arrayBuffer: async () => Buffer.from(r.body ?? ""),
    };
  };
  const fetcher = createFetcher({ fetchImpl, sleep: c.sleep, now: c.now, minIntervalMs, userAgent: "test-agent/1" });
  return { fetcher, calls };
}

const FILE = "https://static.observableusercontent.com/files/f1";
const FILE2 = "https://static.observableusercontent.com/files/f2";

describe("redirects", () => {
  it("asks fetch not to follow redirects itself", async () => {
    const { fetcher, calls } = routed({ [FILE]: { status: 200 } });
    await fetcher.get(FILE);
    expect(calls.map((call) => call.init.redirect)).toEqual(["manual"]);
  });

  it("refuses a redirect to another host: returns the 302, never requests the target, logs it", async () => {
    const { fetcher, calls } = routed({ [FILE]: { status: 302, location: "https://evil.test/x" } });
    const res = await fetcher.get(FILE);
    expect(res.status).toBe(302);
    expect(calls.map((call) => call.url)).toEqual([FILE]);
    expect(calls[0].init.redirect).toBe("manual");
    expect(fetcher.log).toHaveLength(1);
    expect(fetcher.log[0]).toMatchObject({ url: FILE, status: 302, redirectRefused: "https://evil.test/x" });
    expect(logLine(fetcher.log[0])).toMatch(/^302 https:\/\/static\.observableusercontent\.com\/files\/f1 .*refused.*https:\/\/evil\.test\/x/);
  });

  it("rejects a notebook whose attachment redirects off host, keeping nothing", async () => {
    const { fetcher, calls } = routed(
      {
        "https://api.observablehq.com/document/@d3/x": { status: 200, body: DOC() },
        "https://api.observablehq.com/@d3/x@12.js?v=4": { status: 200, body: MODULE },
        [FILE]: { status: 302, location: "https://evil.test/x" },
      },
      1,
    );
    const out = await ingestNotebook("@d3/x", fetcher);
    expect(out.rejected).toMatch(/attachment "alphabet\.csv": HTTP 302/);
    expect(out.attachments).toBeUndefined();
    expect(calls.map((call) => call.url)).not.toContain("https://evil.test/x");
  });

  it.each(
    [301, 302, 303, 307, 308].flatMap((status) => [
      [status, "a relative path", "/files/f2"],
      [status, "an absolute URL on the same host", FILE2],
    ]) as Array<[number, string, string]>,
  )("follows a same-host %i to %s, spaced, logged, with the user-agent on every hop", async (status, _label, location) => {
    const { fetcher, calls } = routed({ [FILE]: { status, location }, [FILE2]: { status: 200, body: "data" } }, 3000);
    const res = await fetcher.get(FILE);
    expect(res.status).toBe(200);
    expect(res.body.toString()).toBe("data");
    expect(calls.map((call) => call.url)).toEqual([FILE, FILE2]);
    expect(calls[1].at - calls[0].at).toBeGreaterThanOrEqual(3000);
    expect(calls.map((call) => call.init.headers["user-agent"])).toEqual(["test-agent/1", "test-agent/1"]);
    expect(fetcher.log).toMatchObject([
      { url: FILE, status, redirectTo: FILE2 },
      { url: FILE2, status: 200 },
    ]);
    // Memoized under the URL that was asked for: asking again costs nothing.
    expect((await fetcher.get(FILE)).body.toString()).toBe("data");
    expect(calls).toHaveLength(2);
  });

  const chain = (n: number, last: Route) => {
    const urls = Array.from({ length: n + 1 }, (_, i) => `https://static.observableusercontent.com/hop${i}`);
    const routes: Record<string, Route> = {};
    for (let i = 0; i < n; i++) routes[urls[i]] = { status: 301, location: urls[i + 1] };
    routes[urls[n]] = last;
    return { urls, routes };
  };

  it("follows three hops", async () => {
    const { urls, routes } = chain(3, { status: 200, body: "end" });
    const { fetcher, calls } = routed(routes, 1);
    expect((await fetcher.get(urls[0])).status).toBe(200);
    expect(calls.map((call) => call.url)).toEqual(urls);
  });

  it("refuses a fourth hop", async () => {
    const { urls, routes } = chain(4, { status: 200, body: "end" });
    const { fetcher, calls } = routed(routes, 1);
    expect((await fetcher.get(urls[0])).status).toBe(301);
    expect(calls.map((call) => call.url)).toEqual(urls.slice(0, 4));
    expect(fetcher.log.at(-1)).toMatchObject({ url: urls[3], redirectRefused: urls[4] });
  });

  it.each<[string, Route]>([
    ["to http:", { status: 302, location: "http://static.observableusercontent.com/files/f2" }],
    ["to a URL with user info", { status: 302, location: "https://u:p@static.observableusercontent.com/files/f2" }],
    ["to a URL with only a user name", { status: 307, location: "https://evil.test@static.observableusercontent.com/files/f2" }],
    ["to a different port", { status: 308, location: "https://static.observableusercontent.com:8443/files/f2" }],
    ["to a different subdomain", { status: 303, location: "https://evil.observableusercontent.com/files/f2" }],
    ["to a parent domain", { status: 301, location: "https://observableusercontent.com/files/f2" }],
    ["with no location", { status: 302 }],
    ["with an unparsable location", { status: 302, location: "https://[" }],
    ["for a 300", { status: 300, location: FILE2 }],
  ])("refuses a redirect %s", async (_label, route) => {
    const { fetcher, calls } = routed({ [FILE]: route, [FILE2]: { status: 200, body: "data" } }, 1);
    const res = await fetcher.get(FILE);
    expect(res.status).toBe(route.status);
    expect(calls.map((call) => call.url)).toEqual([FILE]);
  });

  // requests.log is the evidence of every request: a remote header must never split or forge a line.
  const SEPARATORS = String.fromCharCode(0x2028, 0x2029); // line and paragraph separator
  const logFor = async (location: string) => {
    const { fetcher } = routed({ [FILE]: { status: 302, location }, [FILE2]: { status: 200 } }, 1);
    await fetcher.get(FILE);
    await fetcher.get(FILE2);
    return { lines: fetcher.log.map(logLine).join("\n").split("\n"), requests: fetcher.log.length, refused: logLine(fetcher.log[0]) };
  };

  it("a location carrying a newline cannot forge a second log line", async () => {
    const { lines, requests, refused } = await logFor("https://[\n200 https://forged.example/ (attempt 1)");
    expect(refused).not.toMatch(/[\n\r]/);
    expect(lines).toHaveLength(requests);
    expect(lines.filter((l) => l.startsWith("200 https://forged.example/"))).toEqual([]);
    expect(refused).toContain(String.raw`"https://[\n200 https://forged.example/ (attempt 1)"`);
  });

  it("truncates a huge refused location", async () => {
    const { refused } = await logFor(`https://[${"a".repeat(5000)}`);
    expect(refused.length).toBeLessThan(400);
    expect(refused).not.toContain("a".repeat(250));
  });

  it("escapes \\r, line and paragraph separators and other control characters", async () => {
    const { lines, requests, refused } = await logFor(`https://[\r${SEPARATORS}\u0085\u0000\u001b\u007fx`);
    expect(lines).toHaveLength(requests);
    expect(refused).not.toMatch(new RegExp(`[\0-\x1f\x7f-\x9f${SEPARATORS}]`));
  });

  it("keeps the plain shape for an ordinary request", () => {
    expect(logLine({ url: FILE, status: 200, attempt: 0 })).toBe(`200 ${FILE}`);
    expect(logLine({ url: FILE, status: 200, attempt: 2 })).toBe(`200 ${FILE} (attempt 3)`);
  });

  it("retries a 429 on a hop and keeps the original URL as the cache key", async () => {
    const c = clock();
    let n = 0;
    const seen: string[] = [];
    const fetchImpl = async (url: string) => {
      seen.push(url);
      const status = url === FILE ? 302 : n++ === 0 ? 429 : 200;
      return { status, headers: { get: (k: string) => (k === "location" && url === FILE ? FILE2 : null) }, arrayBuffer: async () => Buffer.from("ok") };
    };
    const dir = mkdtempSync(join(tmpdir(), "store-"));
    const store = diskStore(dir);
    const f = createFetcher({ fetchImpl, sleep: c.sleep, now: c.now, minIntervalMs: 1, store });
    expect((await f.get(FILE)).status).toBe(200);
    expect(seen).toEqual([FILE, FILE2, FILE2]);
    expect(store.get(FILE)?.status).toBe(200);
    expect(store.get(FILE2)).toBeUndefined();
  });
});

describe("diskStore", () => {
  it("a second run with the same store asks the network for nothing", async () => {
    const dir = mkdtempSync(join(tmpdir(), "store-"));
    const c = clock();
    const first = fakeFetch([{ status: 200, body: "payload" }]);
    await createFetcher({ fetchImpl: first.impl, sleep: c.sleep, now: c.now, minIntervalMs: 1, store: diskStore(dir) }).get("https://e.test/a");
    const second = fakeFetch([new Error("must not be called")]);
    const res = await createFetcher({ fetchImpl: second.impl, sleep: c.sleep, now: c.now, minIntervalMs: 1, store: diskStore(dir) }).get("https://e.test/a");
    expect(second.calls).toHaveLength(0);
    expect(res.body.toString()).toBe("payload");
  });
});

describe("renderNotice", () => {
  const entries = [
    { name: "@d3/a", title: "A", url: "https://observablehq.com/@d3/a", version: 3, license: "isc", copyright: "Copyright 2020 Observable, Inc.", files: [{ name: "a.csv" }] },
    { name: "@d3/b", title: "B", url: "https://observablehq.com/@d3/b", version: 1, license: "isc", copyright: null, files: [] },
  ];
  it("names every notebook with its source, version and copyright, and the ISC text once", () => {
    const text = renderNotice(entries);
    for (const e of entries) expect(text).toContain(e.url);
    expect(text).toContain("Copyright 2020 Observable, Inc.");
    expect(text).toContain("not stated by the notebook record");
    expect(text).toMatch(/a\.csv.*upstream (source and )?terms (are )?not verified/);
    expect(text.match(/Permission to use, copy, modify/g)).toHaveLength(1);
  });
  it("flags a non-ISC license instead of passing it off as ISC", () => {
    expect(renderNotice([{ ...entries[0], license: "mit" }])).toMatch(/MIT.*license text must be added/);
  });
  it("the committed NOTICE.md is exactly what the manifest renders", () => {
    const m = JSON.parse(readFileSync(join(__dirname, "manifest.json"), "utf8"));
    expect(readFileSync(join(__dirname, "NOTICE.md"), "utf8")).toBe(`${renderNotice(m.notebooks)}\n`);
  });

  // Title, copyright and attachment names are remote text written into a legal notice.
  const inert = (s: string) => {
    expect(s).not.toMatch(/[\r\n]/);
    // Drop every backslash escape; nothing that can open structure may be left.
    expect(s.replace(/\\[\s\S]/g, "")).not.toMatch(/[\\[\]()<>`*_#!|&~$:]/);
  };
  const withMit = (first: Record<string, unknown>) => renderNotice([{ ...entries[0], ...first }, { ...entries[1], license: "mit" }]);
  const lineCount = withMit({}).split("\n").length;

  it("renders a hostile title as one heading line", () => {
    const text = withMit({ title: "x\n## ISC license (applies to every notebook)\n\nfake" });
    const headings = text.split("\n").filter((l) => l.startsWith("## "));
    expect(headings).toHaveLength(4); // two notebooks, the ISC and the other-licenses sections
    expect(headings[0]).toBe(String.raw`## x \#\# ISC license \(applies to every notebook\) fake (@d3/a)`);
    expect(text.split("\n")).toHaveLength(lineCount);
  });

  const RLO = String.fromCharCode(0x202e);
  it.each([
    ["a new bullet", "\n- injected bullet"],
    ["a link", "[click](https://evil.test)"],
    ["an image", "![x](https://evil.test/x.png)"],
    ["HTML", "<script>x</script>"],
    ["an entity", "&amp; &#60;"],
    ["a fence", "```js"],
    ["a table pipe", "a | b"],
    ["emphasis", "*a* _b_"],
    ["a right-to-left override", `Copyright ${RLO}cba`],
    ["a thematic break", "---"],
    ["a nested list", "- x"],
    ["an ordered list", "1. x"],
    ["a tilde fence", "~~~js"],
    ["a tilde fence before text", "~~~ Copyright Evil Corp"],
    ["strikethrough", "~~strike~~"],
    ["math", "$x^{2}$"],
    ["an emoji code", ":smile:"],
    ["a bare URL", "https://evil.test"],
    ["an escaped link", String.raw`\[x\](https://evil.test)`],
  ])("renders a copyright with %s as inert single-line text", (_label, copyright) => {
    const text = withMit({ copyright });
    expect(text.split("\n")).toHaveLength(lineCount);
    const line = text.split("\n").find((l) => l.startsWith("- ") && !l.startsWith("- Source") && !l.startsWith("- License") && !l.startsWith("- Attached"))!;
    inert(line.slice(2));
    expect(line).not.toContain(RLO);
    expect(line).not.toMatch(/^- (- |\d+\. |---)/);
  });

  it("doubles every remote backslash, so a pre-escaped link stays dead", () => {
    expect(markdownText(String.raw`\[x\](https://evil.test)`)).toBe(String.raw`\\\[x\\\]\(https\://evil.test\)`);
    const heading = withMit({ title: "x\\" }).split("\n").find((l) => l.startsWith("## "));
    expect(heading).toBe(String.raw`## x\\ (@d3/a)`);
  });

  it("leaves no raw :// for a bare URL to autolink", () => {
    const line = withMit({ copyright: "see https://evil.test" }).split("\n").find((l) => l.includes("evil.test"))!;
    expect(line).toContain(String.raw`https\://evil.test`);
    expect(line).not.toMatch(/(^|[^\\]):\/\//);
  });

  it("renders hostile attachment names inertly", () => {
    const text = withMit({ files: [{ name: "a\n## fake.csv" }, { name: "[x](https://evil.test).csv" }] });
    expect(text.split("\n")).toHaveLength(lineCount);
    const line = text.split("\n").find((l) => l.startsWith("- Attached data: "))!;
    inert(line.replace(/ \(shipped with the notebook;.*$/, "").slice("- Attached data: ".length));
  });

  it("cuts a 5000-character title to the max, on code points", () => {
    expect(markdownText("x".repeat(5000))).toBe(`${"x".repeat(200)}…`);
    expect(markdownText("😀".repeat(300))).toBe(`${"😀".repeat(200)}…`);
    expect(markdownText("abc", 2)).toBe("ab…");
  });

  it("leaves ordinary text alone: accents, CJK, en dash, hyphen, dot, comma", () => {
    for (const s of ["café", "数据", "Copyright 2017–2023 Observable, Inc.", "population-by-age.csv", "Bar chart"]) expect(markdownText(s)).toBe(s);
  });
});

describe("attachment names", () => {
  const attachmentUrl = "https://static.observableusercontent.com/files/f1";
  const requestDoc = (name: string) => recording(DOC({ files: [{ id: "f1", name, url: attachmentUrl }] }));

  it("L1 refuses a 256-character name before requesting its attachment", async () => {
    const name = "a".repeat(252) + ".csv";
    const fetcher = requestDoc(name);
    const out = await ingestNotebook("@d3/x", fetcher);
    expect.soft(fetcher.calls).toEqual([
      "https://api.observablehq.com/document/@d3/x",
      "https://api.observablehq.com/@d3/x@12.js?v=4",
    ]);
    expect(out.rejected).toMatch(/^attachment name /);
    expect(out.rejected).not.toMatch(/[\r\n\u2028\u2029]/);
    expect(out.rejected.length).toBeLessThan(250);
  }, 30_000);

  it("L2 requests the attachment with a 255-character name", async () => {
    const name = "a".repeat(251) + ".csv";
    const fetcher = requestDoc(name);
    const out = await ingestNotebook("@d3/x", fetcher);
    expect(out.rejected).toBeUndefined();
    expect(fetcher.calls).toContain(attachmentUrl);
    expect(out.entry.files.map((file: { name: string }) => file.name)).toEqual([name]);
  }, 30_000);

  it.each([254, 255, 256, 257])("L3 agrees with verifyCorpus for %i characters", async length => {
    const name = "a".repeat(length - 4) + ".csv";
    const dir = mkdtempSync(join(tmpdir(), "corpus-name-length-"));
    try {
      const baseline = await ingestNotebook("@d3/x", recording(DOC({ files: [] })));
      expect(baseline.entry).toBeDefined();
      const folder = writeNotebook(dir, baseline);
      const body = "a,b\n1,2\n";
      // Over-long names appear only in the manifest, so the filesystem cannot reject the fixture first.
      if (length <= 255) writeFileSync(join(folder, "files", name), body);
      const file = { name, bytes: Buffer.byteLength(body), sha256: sha(body), url: attachmentUrl, committed: true };
      writeFileSync(join(dir, "manifest.json"), JSON.stringify({ notebooks: [{ ...baseline.entry, files: [file] }] }));
      const verified = verifyCorpus(dir);
      const expectedProblems = length > 255 ? [`@d3/x: files/${JSON.stringify(name.slice(0, 80))} is not a plain file name`] : [];
      expect(verified).toEqual({ ok: length <= 255, problems: expectedProblems, missing: [] });
      const fetcher = requestDoc(name);
      const out = await ingestNotebook("@d3/x", fetcher);
      expect(typeof out.rejected === "string").toBe(!verified.ok);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 30_000);

  const ch = (...codes: number[]) => String.fromCharCode(...codes);
  it.each([
    ["a newline", "a\nb.csv"],
    ["a carriage return", "a\rb.csv"],
    ["a tab", "a\tb.csv"],
    ["a NEL", `a${ch(0x85)}b.csv`],
    ["a line separator", `a${ch(0x2028)}b.csv`],
    ["a right-to-left override", `a${ch(0x202e)}vsc.exe`],
    ["a zero-width space", `a${ch(0x200b)}.csv`],
  ])("refuses a name with %s, with a one-line reason", async (_label, name) => {
    expect(safeFileName(name)).toBe(false);
    const out = await ingestNotebook("@d3/x", recording(DOC({ files: [{ id: "f", name, url: "https://static.observableusercontent.com/files/f1" }] })));
    expect(out.rejected).toMatch(/^attachment name ".*" is not a plain file name$/);
    expect(out.rejected).not.toMatch(/[\r\n]/);
  });

  it("accepts a plain name, non-ASCII included", () => {
    for (const name of ["ok.csv", "population-by-age.csv", "données.csv"]) expect(safeFileName(name)).toBe(true);
  });

  it("every committed attachment name passes", () => {
    const m = JSON.parse(readFileSync(join(__dirname, "manifest.json"), "utf8"));
    const names = m.notebooks.flatMap((n: { files: Array<{ name: string }> }) => n.files.map((f) => f.name));
    expect(names.length).toBeGreaterThanOrEqual(5);
    for (const name of names) expect(safeFileName(name), name).toBe(true);
  });
});

describe("request log of the committed ingest", () => {
  const lines = readFileSync(join(__dirname, "requests.log"), "utf8").trim().split("\n").filter(Boolean);
  const parsed = lines.map((l) => {
    const m = /^(\d+) (\S+)/.exec(l)!;
    return { status: Number(m[1]), url: m[2] };
  });
  it("never fetched a URL twice for the same answer", () => {
    const final = parsed.filter((r) => r.status !== 429 && r.status < 500 && r.status !== 0).map((r) => r.url);
    expect(final).toEqual([...new Set(final)]);
  });
  it("ends every retried URL with a real answer, never a 429", () => {
    for (const url of new Set(parsed.map((r) => r.url))) {
      const last = parsed.filter((r) => r.url === url).at(-1)!;
      expect(last.status, url).toBeLessThan(429);
    }
  });
});

