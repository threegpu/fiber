import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
// @ts-expect-error plain ESM scripts, not part of the typechecked package
import { attachmentUrlProblem, createFetcher, diskStore, extractImports, ingestNotebook, isPermissive, renderNotice, writeNotebook } from "./ingest.mjs";
// @ts-expect-error plain ESM scripts, not part of the typechecked package
import { folderFor, isNotebookName, scanModule, verifyCorpus } from "./integrity.mjs";
// @ts-expect-error plain ESM scripts, not part of the typechecked package
import { REQUIRE_ALLOWLIST } from "./loader.mjs";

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
    expect(out.entry.files).toEqual([{ name: "alphabet.csv", bytes: 8, sha256: sha("a,b\n1,2\n"), url: "https://static.observableusercontent.com/files/f1" }]);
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
    expect(verifyCorpus(dir)).toEqual({ ok: true, problems: [] });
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
    expect(verifyCorpus(join(__dirname))).toEqual({ ok: true, problems: [] });
  });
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
    expect((await ingestNotebook("@d3/x", f)).rejected).toMatch(/alphabet\.csv: HTTP 403/);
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
    expect(out.rejected).toMatch(/attachment a\.csv/);
    expect(out.rejected).toMatch(reason);
    expect(f.calls).toHaveLength(2); // the document and the module, never the attachment
    expect(f.calls).not.toContain(url);
  });

  it("requests an attachment on the Observable host, explicit :443 included", async () => {
    const url = "https://static.observableusercontent.com:443/files/f1";
    const f = recording(DOC({ files: [{ id: "f", name: "a.csv", url }] }));
    const out = await ingestNotebook("@d3/x", f);
    expect(out.rejected).toBeUndefined();
    expect(f.calls).toContain(url);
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

  const modules = readdirSync(join(__dirname, "notebooks")).map((d) => join(__dirname, "notebooks", d, "module.js"));
  it("passes every committed notebook module", () => {
    expect(modules.length).toBeGreaterThanOrEqual(5);
    for (const path of modules) expect(scan(readFileSync(path, "utf8")), path).toEqual([]);
  });

  it.each(modules)("would catch fetch added to the code of %s, but not to its first markdown cell", (path) => {
    const lines = readFileSync(path, "utf8").split("\n");
    const define = lines.findIndex((l) => l.startsWith("export default function define"));
    expect(define).toBeGreaterThan(0);
    const inCode = [...lines];
    inCode.splice(define + 1, 0, "  fetch(u);");
    expect(scan(inCode.join("\n"))).toEqual([{ token: "fetch", line: define + 2 }]);
    expect(lines[1].startsWith("md`")).toBe(true);
    const inText = [...lines];
    inText.splice(2, 0, "fetch(u) the document");
    expect(scan(inText.join("\n"))).toEqual([]);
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

  it("accepts a clean module and goes on to the attachments", async () => {
    const f = recording(DOC());
    const out = await ingestNotebook("@d3/bar-chart/2", f);
    expect(out.rejected).toBeUndefined();
    expect(f.calls).toHaveLength(3);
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

