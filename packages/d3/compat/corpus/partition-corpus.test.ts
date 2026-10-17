import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
// @ts-expect-error standalone scripts
import { analyseNotebook, analyseCorpus, readCorpusAnalyses, fingerprintAnalyser, summarisePartitions, formatPartitionReport, LABELS } from "./partition.mjs";
// @ts-expect-error standalone scripts
import { RUNNER_PROFILE, fingerprintProfile, profileFingerprint } from "./runner-profile.mjs";
// @ts-expect-error standalone scripts
import { buildCoverage, webStatus } from "./coverage.mjs";
// @ts-expect-error standalone scripts
import { verdictFor } from "./native-verdict.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const read = (path: string) => JSON.parse(readFileSync(join(here, path), "utf8"));
const sha = (bytes: string | Buffer) => createHash("sha256").update(bytes).digest("hex");
const source = `function _chart(d3) { return d3.create("svg").node(); }
export default function define(runtime, observer) { const main = runtime.module(); main.define("chart", ["d3"], _chart); return main; }`;
const notebook = (name: string, bytes = source) => ({ name, version: 1, license: "isc", moduleSha256: sha(bytes) });
const fingerprints = { analyserFingerprint: "analyser-v1", profileFingerprint };
const derived = (notebooks = [notebook("@d3/a")], text = source, profile = RUNNER_PROFILE, analyserFingerprint = "analyser-v1") => buildCoverage({
  manifest: { notebooks }, analyses: analyseCorpus({notebooks}, () => Buffer.from(text), profile),
  analyserFingerprint, profileFingerprint: fingerprintProfile(profile),
});

describe("partition persistence and fingerprints", () => {
  it("joins analysis after verdicts and keeps default callers unchanged", () => {
    const manifest = { notebooks: [notebook("@d3/a")] };
    const original = buildCoverage({ manifest });
    expect(original).not.toHaveProperty("partition");
    expect(original.rows[0]).not.toHaveProperty("partition");
    const joined = derived();
    expect(joined.rows[0].partition).toEqual({label: "static-svg-candidate", flags: ["svg"], blockers: [], uncertain: [], closureSize: 1, evidenceCount: expect.any(Number)});
    expect(joined.rows[0].partition.evidenceCount).toBeGreaterThan(0);
    expect(joined.rows[0].moduleSha256).toBe(sha(source));
    expect(joined.partition).toMatchObject({counts: {"static-svg-candidate": 1}, candidateRunSlots: {svg: 3, html: 0}, ...fingerprints});
    expect(joined.rows[0].web).toBe("not run");
    expect(joined.totals).toEqual(original.totals);
  });
  it("verifies source bytes before analysis and names a mismatched notebook", () => {
    const manifest = {notebooks: [notebook("@d3/a")]};
    expect(() => analyseCorpus(manifest, () => Buffer.from(source + "\n"))).toThrow("@d3/a: module.js does not match its sha256");
    const neverRun = 'throw new Error("never execute notebook source");\n' + source;
    expect(Object.keys(analyseCorpus({notebooks: [notebook("@d3/a", neverRun)]}, () => Buffer.from(neverRun)))).toEqual(["@d3/a"]);
  });
  it("analyser fingerprint includes profile bytes as well as analyser bytes and acorn version", () => {
    const input = {analyserBytes: Buffer.from("analyser"), profileBytes: Buffer.from("profile"), acornVersion: "8.18.0"};
    expect(fingerprintAnalyser(input)).toBe(fingerprintAnalyser({ ...input }));
    for (const change of [{analyserBytes: Buffer.from("changed")}, {profileBytes: Buffer.from("changed")}, {acornVersion: "changed"}]) {
      expect(fingerprintAnalyser({...input, ...change})).not.toBe(fingerprintAnalyser(input));
    }
    expect(fingerprintAnalyser()).toMatch(/^[0-9a-f]{64}$/);
  });
  it("independently invalidates for module bytes, membership, analyser code and runner profile", () => {
    const base = JSON.stringify(derived());
    const changedText = source + "\n// changed bytes\n";
    expect(JSON.stringify(derived([notebook("@d3/a", changedText)], changedText))).not.toBe(base);
    expect(JSON.stringify(derived([notebook("@d3/a"), notebook("@d3/b")]))).not.toBe(base);
    expect(JSON.stringify(derived([]))).not.toBe(base);
    expect(JSON.stringify(derived(undefined, undefined, undefined, "analyser-v2"))).not.toBe(base);
    const profile = {...RUNNER_PROFILE, providedNames: RUNNER_PROFILE.providedNames.filter((n: string) => n !== "d3")};
    const changedProfile = derived(undefined, undefined, profile);
    expect(changedProfile.rows[0].partition.label).toBe("needs-unavailable");
    expect(changedProfile.partition.profileFingerprint).not.toBe(profileFingerprint);
    expect(JSON.stringify(changedProfile)).not.toBe(base);
  });
  it("does not let partition labels alter any verdict, score, total, or row membership", () => {
    const manifest = read("manifest.json");
    const web = read("results/twin-web.json");
    const native = {ios: read("results/native-ios.json"), android: read("results/native-android.json")};
    const defects = read("known-defects.json");
    const baseline = buildCoverage({manifest, web, native, defects});
    const analyses = readCorpusAnalyses(manifest, here);
    const strip = (doc: any) => ({...doc, partition: undefined, rows: doc.rows.map(({partition, moduleSha256, ...row}: any) => row)});
    for (let seed = 0; seed < LABELS.length; seed++) {
      const labelAt = (index: number) => LABELS[(index * 7 + seed) % LABELS.length];
      const changed = Object.fromEntries(Object.entries(analyses).map(([name, value]: [string, any], index) => [name, {...value, label: labelAt(index)}]));
      const changedWeb = {...web, rows: web.rows.map((row: any, i: number) => ({...row, partition: {label: labelAt(i)}}))};
      const changedNative = Object.fromEntries(Object.entries(native).map(([platform, run]) => [platform, {...run, notebooks: Object.fromEntries(Object.entries(run.notebooks).map(([slug, row]: [string, any], i) => [slug, {...row, partition: {label: labelAt(i)}}]))}]));
      const result = buildCoverage({manifest, web: changedWeb, native: changedNative, defects, analyses: changed, ...fingerprints});
      expect(result.rows).toHaveLength(111);
      expect(strip(result)).toEqual(strip(baseline));
    }
    // A read is forbidden even when its value happens not to change the result.
    const row = {pass: true, get partition(): never { throw new Error("verdict read partition"); }};
    expect(webStatus(row)).toBe("pass");
    const log = {slug: "a", ok: true, counts: {path: 1}};
    const expected = verdictFor("a", `D3NOTEBOOK ${JSON.stringify(log)}`);
    for (const label of LABELS) expect(verdictFor("a", `D3NOTEBOOK ${JSON.stringify({...log, partition: {label}})}`)).toEqual(expected);
  });
  it("reports exclusive counts, overlapping flags, separate slots, and uncertainty examples", () => {
    const analyses = Object.fromEntries(Array.from({length: 4}, (_, i) => [`@d3/n${i}`, {...analyseNotebook(source), label: "unknown", uncertain: ["unresolved-output"]}]));
    const summary = summarisePartitions(analyses, fingerprints);
    expect(summary.counts.unknown).toBe(4);
    expect(summary.flagCounts.svg).toBe(4);
    expect(Object.values(summary.counts).reduce((a: number, b: any) => a + b, 0)).toBe(4);
    const report = formatPartitionReport(analyses, fingerprints);
    expect(report).toContain("Primary counts (sum = 4)");
    expect(report).toContain("unresolved-output: 4 (@d3/n0, @d3/n1, @d3/n2)");
    expect(report).toContain("WARNING");
    expect(report).toContain("Candidate run slots: svg=0 html=0");
  });
});

describe("the real vendored corpus partition", () => {
  const manifest = read("manifest.json");
  const analyses = readCorpusAnalyses(manifest, here);
  it("labels all 111 notebooks and proves every candidate return and no-chart graph", () => {
    expect(Object.keys(analyses)).toHaveLength(111);
    const summary = summarisePartitions(analyses, fingerprints);
    process.stdout.write(`Real corpus primary counts: ${JSON.stringify(summary.counts)}\n`);
    expect(Object.values(summary.counts).reduce((a: number, b: any) => a + b, 0)).toBe(111);
    for (const [name, a] of Object.entries(analyses) as Array<[string, any]>) {
      expect(LABELS, name).toContain(a.label);
      if (a.label.startsWith("static-")) {
        expect(a.closure, name).toContain("chart");
        expect(a.returnTraces.length, name).toBeGreaterThan(0);
        expect(a.returnTraces.every((t: any) => ["svg", "html"].includes(t.kind) && t.line > 0 && t.path[0] === "chart"), name).toBe(true);
        expect(a.uncertain, name).toEqual([]);
        expect(a.blockers, name).toEqual([]);
      }
      if (a.label === "no-chart") {
        expect(a.graphComplete, name).toBe(true);
        expect(a.evidence, name).toContainEqual(expect.objectContaining({graph: "complete"}));
      }
    }
  });
  it("rebuilds byte-identical analysis and coverage", () => {
    expect(JSON.stringify(readCorpusAnalyses(manifest, here))).toBe(JSON.stringify(analyses));
    const inputs = {manifest, analyses, analyserFingerprint: fingerprintAnalyser(), profileFingerprint};
    expect(JSON.stringify(buildCoverage(inputs))).toBe(JSON.stringify(buildCoverage(inputs)));
  });
});
