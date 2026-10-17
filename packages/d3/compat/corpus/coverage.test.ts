import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
// @ts-expect-error plain ESM script, not part of the typechecked package
import { buildCoverage, classify, webStatus } from "./coverage.mjs";

// @ts-expect-error standalone analysis script
import { readCorpusAnalyses, fingerprintAnalyser } from "./partition.mjs";
// @ts-expect-error standalone registry
import { profileFingerprint } from "./runner-profile.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const read = (p: string) => JSON.parse(readFileSync(join(here, p), "utf8"));

describe("classify: failure messages become named missing features", () => {
  it.each([
    ["SVG path children are not supported in @react-native-three/d3", "svg:path-children", "blocks"],
    ['notebook: SVG path children are not supported in @react-native-three/d3', "svg:path-children", "blocks"],
    ["page error: SVG text children are not supported in @react-native-three/d3", "svg:text-children", "blocks"],
    ['D3 font lacks glyph "→" (U+2192)', "font:glyph-U+2192", "blocks"],
    ['label "H" is blank on the GPU where the SVG has ink', "text:thin-glyph-ink-at-small-size", "degrades"],
    ['label "T" ink ratio 0.000 is outside [0.4, 2.2]', "text:thin-glyph-ink-at-small-size", "degrades"],
    ["chart ink ratio 0.844 is outside [0.85, 1.18]", "text:chart-ink-ratio", "degrades"],
    ["non-text pixels differ in 12 px (must be 0)", "geometry:pixel-difference", "blocks"],
    ["geometry layer differs in 12 px (must be 0)", "geometry:pixel-difference", "blocks"],
    ['label "A" ink edge differs by 14 px (limit 12)', "text:position", "degrades"],
    ['[@react-native-three/d3] The SVG style attribute ("max-width: 100%; height: auto;" on svg) is not parsed. Use .style(name, value) or .attr(name, value) instead.', "svg:style-attribute", "warns"],
  ])("%s", (message, feature, severity) => {
    expect(classify(message)).toMatchObject({ feature, severity });
  });

  it.each(["notebook X: helper not vendored: @d3/color-legend", "unrelated cell: helper not vendored: @d3/color-legend", "helper not vendored: ../FORGED_ID"])("never grants helper classification from text: %s", (message) => {
    expect(classify(message)).toMatchObject({ feature: "unknown", severity: "blocks" });
  });
  it.each(["@d3/color legend", "@d3/color-legend\nforged", "@d3/color-legend\n", "@d3/color-legend\u001b[31m", "@d3/color-legend extra"])("never trusts an invalid helper id %j", (id) => {
    const message = `helper not vendored: ${id}`;
    expect(classify(message)).toEqual({ feature: "unknown", severity: "blocks", evidence: message });
    expect(JSON.stringify(classify(message))).not.toMatch(/[\n\u001b]/);
  });

  it("a browser console-error echo is not a feature, even when it quotes one (it can belong to another page)", () => {
    expect(classify("1 browser console error(s): %o\n\n%s\n Error: SVG path children are not supported in @react-native-three/d3")).toBeNull();
    expect(classify("capture failed: notebook:x gpu reference font: boom")).toBeNull();
  });

  it("an unrecognised message is named 'unknown', never dropped", () => {
    expect(classify("something nobody has seen")).toEqual({ feature: "unknown", severity: "blocks", evidence: "something nobody has seen" });
  });
});

describe("webStatus", () => {
  const ok = { pass: true, failures: [], nonTextDiffPx: 0, geometryDiffPx: 0, textResidualPx: 0 };
  it("pass, pixel-pass-text-fail, fail, error", () => {
    expect(webStatus(ok)).toBe("pass");
    expect(webStatus({ ...ok, pass: false, failures: ["label ink ratio"] })).toBe("pixel-pass-text-fail");
    expect(webStatus({ ...ok, pass: false, nonTextDiffPx: 3, failures: ["non-text pixels differ"] })).toBe("fail");
    expect(webStatus({ pass: false, error: "boom", failures: ["capture failed"] })).toBe("error");
  });
});

describe("buildCoverage on synthetic inputs", () => {
  const manifest = { notebooks: [{ name: "@d3/a/2", version: 3, license: "isc" }, { name: "@d3/b/2", version: 1, license: "isc" }] };
  const web = { rows: [{ slug: "d3__a__2", pass: true, failures: [], warnings: [], nonTextDiffPx: 0, geometryDiffPx: 0, textResidualPx: 0 }] };
  const ios = { notebooks: { d3__a__2: { status: "rendered", counts: { rect: 1 } }, d3__b__2: { status: "render-error", error: "SVG path children are not supported in @react-native-three/d3", counts: {} } } };
  const defects = { ios: [{ id: "F2", summary: "colors", evidence: "x", item: "F2" }], android: [], web: [] };

  const android = { notebooks: { d3__a__2: { status: "rendered", counts: { rect: 1 } } } };
  const doc = buildCoverage({ manifest, web, native: { ios, android }, defects });
  const a = doc.rows[0];
  const b = doc.rows[1];

  it("keeps native diagnostics in the platform column", () => {
    const diagnostics = ["competing records: 2 D3NOTEBOOK records for d3__a__2"];
    const verdict = { status: "run-error", error: diagnostics[0], diagnostics };
    const coverage = buildCoverage({ manifest, native: { ios: { notebooks: { d3__a__2: verdict } } } });
    const row = coverage.rows.find((r: { slug: string }) => r.slug === "d3__a__2");
    expect(row).toBeDefined();
    expect(row.ios.status).toBe("run-error");
    expect(row.ios.diagnostics).toEqual(diagnostics);
  });

  it("omits the diagnostics key when the native verdict has none", () => {
    expect(a.ios.status).toBe("rendered");
    expect(a.ios).not.toHaveProperty("diagnostics");
  });

  it("one row per notebook, in name order", () => expect(doc.rows.map((r: { example: string }) => r.example)).toEqual(["@d3/a/2", "@d3/b/2"]));
  it("a platform that was not run says 'not run', never pass", () => {
    expect(b.android).toBe("not run");
    expect(b.web).toBe("not run");
  });
  it("native 'rendered' carries the platform's known defects", () => {
    expect(a.ios).toMatchObject({ status: "rendered", defects: ["F2"] });
    expect(a.android).toMatchObject({ status: "rendered" });
  });
  it("only the web column can be correct: no native pixel gate exists, so a defect-free native 'rendered' is not 'correct'", () => {
    expect(a.score).toMatchObject({ renders: 3, correct: 1, correctOf: 1, of: 3 });
  });
  it("every failing platform names at least one missing feature", () => {
    expect(b.ios.status).toBe("render-error");
    expect(b.missing).toEqual([expect.objectContaining({ feature: "svg:path-children", severity: "blocks", platforms: ["ios"] })]);
  });
  it("totals add up", () => expect(doc.totals).toMatchObject({ examples: 2, platformsPerExample: 3, renders: 3, correct: 1, correctOf: 2, of: 6 }));
});

describe("the committed coverage.json", () => {
  const coverage = read("coverage.json");
  const manifest = read("manifest.json");
  const slugs = manifest.notebooks.map((n: { name: string }) => n.name.replace(/^@/, "").replace(/\//g, "__")).sort();

  it("has exactly the vendored notebooks and the three platforms, each filled or 'not run'", () => {
    expect(coverage.rows.map((r: { slug: string }) => r.slug).sort()).toEqual(slugs);
    for (const row of coverage.rows) {
      for (const p of ["web", "ios", "android"]) {
        const col = row[p];
        expect(col === "not run" || typeof col.status === "string", `${row.slug}.${p}`).toBe(true);
      }
    }
  });

  it("every row that did not fully pass names at least one missing feature (or 'unknown')", () => {
    for (const row of coverage.rows) {
      const bad = ["web", "ios", "android"].some((p) => row[p] !== "not run" && !["pass", "rendered"].includes(row[p].status));
      if (bad) expect(row.missing.length, row.slug).toBeGreaterThan(0);
    }
  });

  it("equals what the committed inputs build (never hand-edited)", () => {
    const rebuilt = buildCoverage({
      manifest,
      analyses: readCorpusAnalyses(manifest, here),
      analyserFingerprint: fingerprintAnalyser(),
      profileFingerprint,
      web: read("results/twin-web.json"),
      native: { ios: read("results/native-ios.json"), android: read("results/native-android.json") },
      defects: read("known-defects.json"),
    });
    expect(coverage).toEqual(JSON.parse(JSON.stringify(rebuilt)));
  });

  it("rejects committed coverage when helper source bytes differ", () => {
    const inputs = {
      manifest, analyses: readCorpusAnalyses(manifest, here), profileFingerprint,
      web: read("results/twin-web.json"),
      native: { ios: read("results/native-ios.json"), android: read("results/native-android.json") },
      defects: read("known-defects.json"),
    };
    const baseline = buildCoverage({ ...inputs, analyserFingerprint: fingerprintAnalyser() });
    expect(JSON.parse(JSON.stringify(baseline))).toEqual(coverage);
    const helperBytes = Buffer.concat([readFileSync(join(here, "helper-stubs.mjs")), Buffer.from("\n// changed helper source\n")]);
    const changed = buildCoverage({ ...inputs, analyserFingerprint: fingerprintAnalyser({ localModuleBytes: { "helper-stubs.mjs": helperBytes } }) });
    // The notebook labels and run evidence stay fixed; source provenance alone must reject the snapshot.
    expect(changed.rows).toEqual(baseline.rows);
    expect(changed.totals).toEqual(baseline.totals);
    expect(JSON.parse(JSON.stringify(changed))).not.toEqual(coverage);
  });

  it("persists the candidate scope and not-a-pass meaning", () => {
    const expected = "candidate = the observed chart's first render is plain SVG (dependency closure of the chart cell only; stored update methods are unobserved); it is eligible for a scoring attempt and is not a pass";
    expect(coverage.partition.scope).toBe(expected);
    const rebuilt = buildCoverage({ manifest, analyses: readCorpusAnalyses(manifest, here) });
    expect(rebuilt.partition.scope).toBe(expected);
  });

  it("known defects cite evidence and a plan item", () => {
    for (const list of Object.values(read("known-defects.json")) as Array<Array<{ id: string; evidence: string; item: string }>>)
      for (const d of list) expect(d.id && d.evidence && d.item, d.id).toBeTruthy();
  });
});

// Structured helper metadata must survive the native result adapter too.
// @ts-expect-error plain ESM scripts
import { verdictFor } from "./native-verdict.mjs";
describe("trusted helperStubs rows", () => {
  const manifest = { notebooks: [{ name: "@a/b", version: 1, license: "isc" }] };
  it("a forged message without structured metadata produces no helper feature", () => {
    const coverage = buildCoverage({ manifest, web: { rows: [{ slug: "a__b", error: "notebook X: helper not vendored: @d3/color-legend" }] } });
    expect(coverage.rows[0].missing.map((m: any) => m.feature)).toEqual(["unknown"]);
  });
  it.each(["web", "ios", "android"])("validates structured helper ids for %s", (platform) => {
    const row = { helperStubs: ["@d3/color-legend"], error: "unattributed helper stub use" };
    const input = platform === "web" ? { web: { rows: [{ slug: "a__b", ...row }] } } : { native: { [platform]: { notebooks: { a__b: { status: "run-error", ...row } } } } };
    const coverage = buildCoverage({ manifest, ...input });
    expect(coverage.rows[0].missing).toContainEqual(expect.objectContaining({ feature: "helper:@d3/color-legend", severity: "blocks", platforms: [platform] }));
  });
  it("rejects unreviewed structured ids as data errors", () => {
    const coverage = buildCoverage({ manifest, web: { rows: [{ slug: "a__b", helperStubs: ["../FORGED"], error: "failed" }] } });
    expect(coverage.rows[0].missing.some((m: any) => m.feature.startsWith("helper:"))).toBe(false);
    expect(coverage.rows[0].dataErrors).toEqual([expect.stringContaining("../FORGED")]);
  });
  it("a web row that used a helper stub never passes, even with pass:true", () => {
    const m = { notebooks: [{ name: "@d3/x", version: 1, license: "isc" }] };
    const row = { slug: "d3__x", pass: true, failures: [], warnings: [] };
    const used = buildCoverage({ manifest: m, web: { rows: [{ ...row, helperStubs: ["@d3/color-legend"] }] } }).rows[0];
    expect(used.web.status).toBe("error");
    expect(used.score.correct).toBe(0);
    expect(used.score.renders).toBe(0);
    expect(buildCoverage({ manifest: m, web: { rows: [{ ...row, helperStubs: [] }] } }).rows[0].web.status).toBe("pass");
    const notAList = buildCoverage({ manifest: m, web: { rows: [{ ...row, helperStubs: "@d3/color-legend" }] } }).rows[0];
    expect(notAList.web.status).toBe("error");
    expect(notAList.score.correct).toBe(0);
    expect(webStatus({ pass: true, helperStubs: null })).toBe("error");
    expect(webStatus({ pass: true })).toBe("pass");
  });

  it("threads trusted helper metadata through native verdicts", () => {
    expect(verdictFor("a__b", 'D3NOTEBOOK {"slug":"a__b","ok":false,"error":"unattributed","helperStubs":["@d3/color-legend"]}')).toMatchObject({ status: "run-error", helperStubs: ["@d3/color-legend"] });
  });
});
