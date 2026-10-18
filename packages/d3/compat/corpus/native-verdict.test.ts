import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
// @ts-expect-error plain ESM script, not part of the typechecked package
import { verdictFor } from "./native-verdict.mjs";

// Real Metro log windows from the iOS 27 simulator run (compat/corpus/results/native-logs).
const here = dirname(fileURLToPath(import.meta.url));
const real = (name: string) => readFileSync(join(here, "results", "native-logs", name), "utf8");

const ran = (slug: string, counts = { rect: 1, path: 0, circle: 0, text: 2 }) => ` LOG  D3NOTEBOOK ${JSON.stringify({ slug, platform: "ios", ok: true, counts })}\n`;

describe("verdictFor", () => {
  it("rendered: the notebook ran and nothing failed afterwards", () => {
    expect(verdictFor("a", ran("a"))).toEqual({ status: "rendered", counts: { rect: 1, path: 0, circle: 0, text: 2 } });
  });

  it("render-error: it ran, then the renderer threw; the message is kept (leading space and all)", () => {
    const log = `${ran("a")} ERROR  [Error: SVG path children are not supported in @threegpu/d3]\n`;
    expect(verdictFor("a", log)).toMatchObject({ status: "render-error", error: "SVG path children are not supported in @threegpu/d3", counts: { rect: 1 } });
  });

  it("run-error: the notebook itself failed", () => {
    const log = ` LOG  D3NOTEBOOK ${JSON.stringify({ slug: "a", platform: "ios", ok: false, error: "boom" })}\n`;
    expect(verdictFor("a", log)).toEqual({ status: "run-error", error: "boom" });
  });

  it("no-status: the route never reported, with any errors it did log", () => {
    expect(verdictFor("a", " ERROR  [Error: Unable to load script]\n")).toEqual({ status: "no-status", errors: ["Unable to load script"] });
    expect(verdictFor("a", "")).toEqual({ status: "no-status", errors: [] });
  });

  it("ignores another notebook's status line", () => {
    expect(verdictFor("a", ran("b"))).toMatchObject({ status: "no-status" });
    expect(verdictFor("a", ran("b") + ran("a"))).toEqual({ status: "rendered", counts: { rect: 1, path: 0, circle: 0, text: 2 } });
  });
});

describe("verdictFor: malformed records", () => {
  const malformed = " LOG  D3NOTEBOOK {x}\n";

  it("fails closed without throwing on a malformed record", () => {
    let verdict: ReturnType<typeof verdictFor>;
    expect(() => { verdict = verdictFor("a", malformed); }).not.toThrow();
    expect(verdict!.status).toBe("run-error");
    expect(verdict!.error).toMatch(/malformed/i);
  });

  it("a valid record cannot erase a malformed record for the same notebook", () => {
    const verdict = verdictFor("a", malformed + ran("a"));
    expect(verdict.status).toBe("run-error");
    expect(verdict.error).toMatch(/malformed/i);
  });

  it("the CLI keeps scoring other notebooks after a malformed record", () => {
    const dir = mkdtempSync(join(tmpdir(), "d3-native-verdict-"));
    try {
      writeFileSync(join(dir, "a.log"), malformed);
      writeFileSync(join(dir, "b.log"), ran("b"));
      const out = join(dir, "out.json");
      const child = spawnSync(process.execPath, [join(here, "native-verdict.mjs"), "ios", dir, out, "a", "b"], { encoding: "utf8", timeout: 10_000 });
      expect(child.error).toBeUndefined();
      expect(child.status, child.stderr).toBe(0);
      const doc = JSON.parse(readFileSync(out, "utf8"));
      expect(doc.notebooks.a.status).toBe("run-error");
      expect(doc.notebooks.b.status).toBe("rendered");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("verdictFor: unreadable records", () => {
  const record = (fields: object) => ` LOG  D3NOTEBOOK ${JSON.stringify({ slug: "a", platform: "ios", ...fields })}\n`;

  it.each([
    ["error object", { ok: false, error: { toString: null } }],
    ["helper stub object", { ok: true, helperStubs: [{ toString: null }] }],
  ])("fails closed without throwing on an unreadable %s", (_kind, fields) => {
    let verdict: ReturnType<typeof verdictFor>;
    expect(() => { verdict = verdictFor("a", record(fields)); }).not.toThrow();
    expect(verdict!).toMatchObject({ status: "run-error", error: "unreadable D3NOTEBOOK record" });
  });

  it("the CLI keeps scoring other notebooks after an unreadable record", () => {
    const dir = mkdtempSync(join(tmpdir(), "d3-native-verdict-"));
    try {
      writeFileSync(join(dir, "a.log"), record({ ok: false, error: { toString: null } }));
      writeFileSync(join(dir, "b.log"), ran("b"));
      const out = join(dir, "out.json");
      const child = spawnSync(process.execPath, [join(here, "native-verdict.mjs"), "ios", dir, out, "a", "b"], { encoding: "utf8", timeout: 10_000 });
      expect(child.error).toBeUndefined();
      expect(child.status, child.stderr).toBe(0);
      const doc = JSON.parse(readFileSync(out, "utf8"));
      expect(doc.notebooks.a.status).toBe("run-error");
      expect(doc.notebooks.b.status).toBe("rendered");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("verdictFor: record size limit", () => {
  const oversized = { status: "run-error", error: "oversized D3NOTEBOOK record (over 65536 characters)" };
  const huge = () => JSON.stringify({ slug: "a", ok: true, counts: { rect: "a".repeat(1_000_000) } });
  const line = (text: string) => ` LOG  D3NOTEBOOK ${text}\n`;

  it("R1 rejects a million-character counts string before JSON.parse and keeps a compact failure", () => {
    const log = line(huge());
    const parse = vi.spyOn(JSON, "parse");
    try {
      const verdict = verdictFor("a", log);
      expect(parse.mock.calls.length).toBe(0);
      expect(JSON.stringify(verdict).length).toBeLessThan(1_000);
      expect(verdict).toEqual(oversized);
    } finally { parse.mockRestore(); }
  });

  it("R2 allows exactly 65536 record characters and rejects 65537", () => {
    const counts = { rect: 1, path: 0, circle: 0, text: 2 };
    const base = { slug: "a", ok: true, counts, pad: "" };
    const pad = "a".repeat(65_536 - JSON.stringify(base).length);
    const exact = JSON.stringify({ ...base, pad });
    const over = JSON.stringify({ ...base, pad: pad + "a" });
    expect(exact.length).toBe(65_536);
    expect(over.length).toBe(65_537);
    expect(verdictFor("a", line(exact))).toEqual({ status: "rendered", counts });
    expect(verdictFor("a", line(over))).toEqual(oversized);
  });

  it("R4 the CLI isolates an oversized string from an honest notebook", () => {
    const dir = mkdtempSync(join(tmpdir(), "d3-native-record-size-"));
    try {
      writeFileSync(join(dir, "a.log"), line(huge()));
      writeFileSync(join(dir, "b.log"), ran("b"));
      const out = join(dir, "out.json");
      const child = spawnSync(process.execPath, [join(here, "native-verdict.mjs"), "ios", dir, out, "a", "b"], { encoding: "utf8", timeout: 10_000 });
      expect(child.error).toBeUndefined();
      expect(child.status, child.stderr).toBe(0);
      expect(existsSync(out)).toBe(true);
      const bytes = readFileSync(out);
      expect(bytes.length).toBeLessThan(100_000);
      const doc = JSON.parse(bytes.toString("utf8"));
      expect(doc.notebooks.a).toEqual(oversized);
      expect(doc.notebooks.b.status).toBe("rendered");
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it("R5 keeps an honest 20000-character notebook error", () => {
    const error = "e".repeat(20_000);
    expect(verdictFor("a", line(JSON.stringify({ slug: "a", ok: false, error })))).toEqual({ status: "run-error", error });
  });

  it("malformed records take precedence over oversized records in either order", () => {
    for (const log of [line(huge()) + line("{x}"), line("{x}") + line(huge())]) {
      expect(verdictFor("a", log)).toEqual({ status: "run-error", error: "malformed D3NOTEBOOK record" });
    }
  });
});

describe("verdictFor: record budgets", () => {
  const unusable = { status: "run-error", error: "unusable D3NOTEBOOK record (too deep or too large)" };
  const oversized = { status: "run-error", error: "oversized D3NOTEBOOK record (over 65536 characters)" };
  const nested = (depth: number, leaf = "0") => '{"x":'.repeat(depth) + leaf + "}".repeat(depth);
  const record = (counts: string) => ` LOG  D3NOTEBOOK {"slug":"a","ok":true,"counts":${counts}}\n`;
  const amplification = () => record(nested(2_000, JSON.stringify(Array(100_000).fill(0))));

  it("E1/R3 rejects oversized indentation amplification in under 100 ms", () => {
    const log = amplification();
    const start = performance.now();
    const verdict = verdictFor("a", log);
    const elapsed = performance.now() - start;
    expect(elapsed).toBeLessThan(100);
    expect(JSON.stringify(verdict).length).toBeLessThan(1_000);
    expect(verdict).toEqual(oversized);
  });

  it("small deeply nested counts still reach the structural budget", () => {
    const log = record(nested(2_000, "[0,0,0,0,0]"));
    expect(log.length).toBeLessThan(65_536);
    expect(verdictFor("a", log)).toEqual(unusable);
  });

  it("E2 keeps depth 8 counts and rejects depth 9", () => {
    const counts = nested(8);
    expect(verdictFor("a", record(counts))).toEqual({ status: "rendered", counts: JSON.parse(counts) });
    expect(verdictFor("a", record(nested(9)))).toEqual(unusable);
  });

  it("counts the array and each primitive against the 1000-node limit", () => {
    const counts = Array(999).fill(0);
    expect(verdictFor("a", record(JSON.stringify(counts)))).toEqual({ status: "rendered", counts });
    expect(verdictFor("a", record(JSON.stringify([...counts, 0])))).toEqual(unusable);
  });

  it("budgets the helper union across individually small records", () => {
    const log = [0, 500].map(start => ` LOG  D3NOTEBOOK ${JSON.stringify({
      slug: "a", ok: true, helperStubs: Array.from({ length: 500 }, (_, i) => `@helper/${start + i}`),
    })}\n`).join("");
    expect(verdictFor("a", log)).toEqual(unusable);
  });

  it("E3 rejects 100000 helper ids quickly without retaining them", () => {
    const helperStubs = Array.from({ length: 100_000 }, (_, i) => `@helper/${i}`);
    const log = ` LOG  D3NOTEBOOK ${JSON.stringify({ slug: "a", ok: true, helperStubs })}\n`;
    const start = performance.now();
    const verdict = verdictFor("a", log);
    expect(performance.now() - start).toBeLessThan(1_000);
    expect(JSON.stringify(verdict).length).toBeLessThan(1_000);
    expect(verdict).toEqual(oversized);
  });

  it("E4 keeps 5000 unique warnings on an honest rendered record", () => {
    const warnings = Array.from({ length: 5_000 }, (_, i) => `warning ${i}`);
    const verdict = verdictFor("a", warnings.map(w => ` WARN ${w}\n`).join("") + ran("a"));
    expect(verdict.status).toBe("rendered");
    expect(verdict.warnings).toEqual(warnings);
  });

  it("E5 the CLI isolates amplification to one notebook and writes compact output", () => {
    const dir = mkdtempSync(join(tmpdir(), "d3-native-budget-"));
    try {
      writeFileSync(join(dir, "a.log"), amplification());
      writeFileSync(join(dir, "b.log"), ran("b"));
      const out = join(dir, "out.json");
      const child = spawnSync(process.execPath, [join(here, "native-verdict.mjs"), "ios", dir, out, "a", "b"], { encoding: "utf8", timeout: 10_000 });
      expect(child.error).toBeUndefined();
      expect(child.status, child.stderr).toBe(0);
      expect(existsSync(out)).toBe(true);
      const bytes = readFileSync(out);
      expect(bytes.length).toBeLessThan(100_000);
      const doc = JSON.parse(bytes.toString("utf8"));
      expect(doc.notebooks.a).toEqual(oversized);
      expect(doc.notebooks.b.status).toBe("rendered");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("verdictFor: deeply nested records", () => {
  const deep = '{"x":'.repeat(20_000) + "0" + "}".repeat(20_000);
  const helperLog = ` LOG  D3NOTEBOOK {"slug":"a","ok":true,"helperStubs":[${deep}]}\n`;
  const countsLog = ` LOG  D3NOTEBOOK {"slug":"a","ok":true,"counts":${deep}}\n`;

  it.each([
    ["helperStubs", helperLog],
    ["counts", countsLog],
  ])("returns a serializable failure for deeply nested %s", (_field, log) => {
    let verdict: ReturnType<typeof verdictFor>;
    expect(() => { verdict = verdictFor("a", log); }).not.toThrow();
    expect(() => JSON.stringify(verdict!, null, 2)).not.toThrow();
    expect(verdict!).toEqual({ status: "run-error", error: "oversized D3NOTEBOOK record (over 65536 characters)" });
    expect(verdict!.status).not.toBe("rendered");
  });

  it("the CLI keeps scoring other notebooks after an unserializable record", () => {
    const dir = mkdtempSync(join(tmpdir(), "d3-native-verdict-"));
    try {
      writeFileSync(join(dir, "a.log"), helperLog);
      writeFileSync(join(dir, "b.log"), ran("b"));
      const out = join(dir, "out.json");
      const child = spawnSync(process.execPath, [join(here, "native-verdict.mjs"), "ios", dir, out, "a", "b"], { encoding: "utf8", timeout: 10_000 });
      expect(child.error).toBeUndefined();
      expect(child.status, child.stderr).toBe(0);
      expect(existsSync(out)).toBe(true);
      const doc = JSON.parse(readFileSync(out, "utf8"));
      expect(doc.notebooks.a.status).toBe("run-error");
      expect(doc.notebooks.b.status).toBe("rendered");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

// The notebook shares the page's realm and can log forged records. A recorded failure must never be erased.
describe("verdictFor: competing records", () => {
  const record = (fields: object) => ` LOG  D3NOTEBOOK ${JSON.stringify({ slug: "a", platform: "ios", ...fields })}\n`;
  const stubFailure = record({ ok: false, error: "helper stub used: notebook a imported @x/y", helperStubs: ["@x/y"] });
  const forged = record({ ok: true, counts: { rect: 1, path: 0, circle: 0, text: 2 }, helperStubs: [] });

  it("(a) a stub failure followed by a forged success stays a failure, stubs kept", () => {
    const v = verdictFor("a", stubFailure + forged);
    expect(v.status).toBe("run-error");
    expect(v.error).toBe("helper stub used: notebook a imported @x/y");
    expect(v.helperStubs).toEqual(["@x/y"]);
  });

  it("(b) a success followed by a failure is a failure", () => {
    expect(verdictFor("a", ran("a") + record({ ok: false, error: "boom" }))).toMatchObject({ status: "run-error", error: "boom" });
  });

  it("(c) two identical success records are competing records: a diagnostic and a failure", () => {
    const v = verdictFor("a", ran("a") + ran("a"));
    expect(v.status).toBe("run-error");
    expect(v.diagnostics).toEqual(["competing records: 2 D3NOTEBOOK records for a"]);
    expect(v.error).toBe("competing records: 2 D3NOTEBOOK records for a");
  });

  it("(d) one success record alone still renders", () => {
    expect(verdictFor("a", forged)).toEqual({ status: "rendered", counts: { rect: 1, path: 0, circle: 0, text: 2 }, helperStubs: [] });
  });

  it("(e) helperStubs is the union across records", () => {
    const v = verdictFor("a", record({ ok: false, error: "x", helperStubs: ["@x/y", "@p/q"] }) + record({ ok: false, error: "y", helperStubs: ["@p/q", "@m/n"] }));
    expect(v.status).toBe("run-error");
    expect([...v.helperStubs].sort()).toEqual(["@m/n", "@p/q", "@x/y"]);
  });

  it("an empty error string is still a failure (an honest new Error(\"\") rejection)", () => {
    expect(verdictFor("a", record({ ok: false, error: "" }))).toMatchObject({ status: "run-error", error: "notebook reported failure" });
    expect(verdictFor("a", record({ ok: false, error: "", helperStubs: ["@x/y"] }))).toMatchObject({ status: "run-error", error: "notebook reported failure", helperStubs: ["@x/y"] });
    // A present error field fails even beside ok:true.
    expect(verdictFor("a", record({ ok: true, error: "", counts: {} }))).toMatchObject({ status: "run-error", error: "notebook reported failure" });
  });

  it("an ok record that names a stub is a failure", () => {
    expect(verdictFor("a", record({ ok: true, counts: {}, helperStubs: ["@x/y"] }))).toMatchObject({ status: "run-error", error: "helper stub used: @x/y", helperStubs: ["@x/y"] });
  });

  it("keeps warnings, deduplicated, without turning them into failures", () => {
    const w = " WARN  [@threegpu/d3] The SVG style attribute is not parsed.\n";
    const v = verdictFor("a", ran("a") + w + w);
    expect(v.status).toBe("rendered");
    expect(v.warnings).toEqual(["[@threegpu/d3] The SVG style attribute is not parsed."]);
  });

  it("strips terminal colour codes", () => {
    expect(verdictFor("a", `\u001b[33m WARN \u001b[0m  careful\n${ran("a")}`).warnings).toEqual(["careful"]);
  });
});

describe("the real iOS logs", () => {
  it("bar chart renders, donut hits the loud text-children failure", () => {
    expect(verdictFor("d3__bar-chart__2", real("ios/d3__bar-chart__2.log"))).toMatchObject({ status: "rendered", counts: { rect: 26, text: 40 } });
    expect(verdictFor("d3__donut-chart__2", real("ios/d3__donut-chart__2.log"))).toMatchObject({
      status: "render-error",
      // A recorded log: it was captured before the rename to @threegpu/d3 and keeps the old name.
      error: "SVG text children are not supported in @react-native-three/d3",
    });
  });
});
