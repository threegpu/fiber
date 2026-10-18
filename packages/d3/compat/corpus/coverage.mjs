// Build compat/corpus/coverage.json: one row per vendored notebook, three platform columns, and the named
// features that stood in the way. It only combines recorded results (the web twin gate, the native runs, the
// known-defects list): it measures nothing itself, and a platform nobody ran says "not run", never pass.
//   node compat/corpus/coverage.mjs

import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { HELPER_POLICY } from "./helper-stubs.mjs";
import { readCorpusAnalyses, fingerprintAnalyser, summarisePartitions } from "./partition.mjs";
import { profileFingerprint as runnerProfileFingerprint } from "./runner-profile.mjs";

const PLATFORMS = ["web", "ios", "android"];
// Only web is scored against pixels. A native "rendered" means the notebook ran and the log had no ERROR,
// so it counts toward renders and never toward correct until a native pixel gate exists.
const PIXEL_GATED = ["web"];
const SEVERITY = ["warns", "degrades", "blocks"];

export function hasStyleAttributeWarning(message) {
  const prefix = "SVG style attribute ";
  const suffix = " is not parsed";
  for (const line of message.split(/[\r\n\u2028\u2029]/)) {
    const start = line.indexOf(prefix);
    if (start >= 0 && line.indexOf(suffix, start + prefix.length) >= 0) return true;
  }
  return false;
}

// The package was renamed; recorded logs keep the old name, so both name the same failure.
const SELECTOR_SUFFIXES = [") is not implemented in @threegpu/d3", ") is not implemented in @react-native-three/d3"];

export function querySelectorAllMatch(message) {
  const prefix = "GpuElement.querySelectorAll(";
  for (const line of message.split(/[\r\n]/)) {
    const start = line.indexOf(prefix);
    if (start < 0) continue;
    const groupStart = start + prefix.length;
    let best = null;
    for (const suffix of SELECTOR_SUFFIXES) {
      let suffixIndex = line.lastIndexOf(suffix);
      while (suffixIndex >= groupStart) {
        if (!/\w/.test(line[suffixIndex + suffix.length] ?? "")) {
          if (!best || suffixIndex > best.index) best = { index: suffixIndex, end: suffixIndex + suffix.length };
          break;
        }
        suffixIndex = line.lastIndexOf(suffix, suffixIndex - 1);
      }
    }
    if (best) return [line.slice(start, best.end), line.slice(groupStart, best.index)];
  }
  return null;
}

/** A failure or warning message -> the missing feature it names, or null if it is only informational. */
export function classify(message) {
  const m = String(message);
  // Console-error echoes restate (or, from a slow page, misattribute) other messages: never a feature.
  if (/^\d+ browser console error|^capture failed/.test(m)) return null;
  let hit;
  if (/SVG path children are not supported/.test(m)) return { feature: "svg:path-children", severity: "blocks", evidence: m };
  if (/SVG text children are not supported/.test(m)) return { feature: "svg:text-children", severity: "blocks", evidence: m };
  // The producer emits one code point; a longer hostile group falls to unknown, which is still blocks.
  if ((hit = /font lacks glyph "(.{1,8}?)" \(U\+([0-9A-Fa-f]+)\)/.exec(m))) return { feature: `font:glyph-U+${hit[2].toUpperCase().padStart(4, "0")}`, severity: "blocks", evidence: m };
  if (/is blank on the GPU where the SVG has ink|ink ratio [\d.]+ is outside \[0\.4, 2\.2\]/.test(m)) return { feature: "text:thin-glyph-ink-at-small-size", severity: "degrades", evidence: m };
  if (/chart ink ratio/.test(m)) return { feature: "text:chart-ink-ratio", severity: "degrades", evidence: m };
  if (/ink edge differs/.test(m)) return { feature: "text:position", severity: "degrades", evidence: m };
  if (/non-text pixels differ|geometry layer differs|text pixels escaped/.test(m)) return { feature: "geometry:pixel-difference", severity: "blocks", evidence: m };
  if (/could not pair text labels/.test(m)) return { feature: "text:label-count-mismatch", severity: "blocks", evidence: m };
  if (hasStyleAttributeWarning(m)) return { feature: "svg:style-attribute", severity: "warns", evidence: m };
  if (/masks cover|largest label mask/.test(m)) return { feature: "text:mask-size-over-calibration", severity: "warns", evidence: m };

  // Notebook/browser text can imitate any of these messages. That is acceptable: these rules only
  // name failures, never grant a pass. Feature names use fixed vocabulary or a complete checked id.
  if (/SVG text stroke is not supported in @(?:threegpu|react-native-three)\/d3\b/.test(m)) return { feature: "svg:text-stroke", severity: "blocks", evidence: m };
  if (/SVG filled paths with intersecting contours are not supported in @(?:threegpu|react-native-three)\/d3\b/.test(m)) return { feature: "svg:path-intersecting-contours", severity: "blocks", evidence: m };
  if (/SVG title is not supported in @(?:threegpu|react-native-three)\/d3\b/.test(m)) return { feature: "svg:title", severity: "blocks", evidence: m };
  if (/SVG style is not supported in @(?:threegpu|react-native-three)\/d3\b/.test(m)) return { feature: "svg:style-element", severity: "blocks", evidence: m };
  if (/SVG mix-blend-mode is not supported in @(?:threegpu|react-native-three)\/d3\b/.test(m)) return { feature: "svg:mix-blend-mode", severity: "blocks", evidence: m };
  if (/Invalid SVG path data at \d+ in @(?:threegpu|react-native-three)\/d3\b/.test(m)) return { feature: "svg:path-data-invalid", severity: "blocks", evidence: m };
  if ((hit = querySelectorAllMatch(m))) {
    const kind = /:last-of-type|:first-of-type|:not\(/.test(hit[1]) ? "pseudo-class" : hit[1] === "*" ? "universal" : "other";
    return { feature: `selector:querySelectorAll:${kind}`, severity: "blocks", evidence: m };
  }
  if (/empty SVG text capture: no measurable label ink/.test(m)) return { feature: "text:empty-capture", severity: "blocks", evidence: m };
  if (/(?:^|: )(?:notebook timed out after \d{1,7} ms waiting for: chart|Waiting failed: \d{1,7} ?ms exceeded)$/.test(m)) return { feature: "run:timeout", severity: "blocks", evidence: m };

  // Remove only the runner's known prefixes; do not match a valid suffix of an invalid identifier.
  const detail = m.replace(/^notebook:\S+ (?:svg|gpu) reference font: /, "")
    .replace(/^notebook @[^:\r\n]+, cell [^:\r\n]+: /, "").replace(/^page error: /, "");
  // Without the m flag, $ already rejects a trailing newline.
  // Comparing the complete match with id is an extra guard.
  const identifier = (id) => /^[A-Za-z_$][\w$]{0,39}$/.exec(id)?.[0] === id;
  if (detail === "this.addEventListener is not a function") return { feature: "dom:addEventListener", severity: "blocks", evidence: m };
  if ((hit = /^Cannot read properties of undefined \(reading '([\s\S]*)'\)$/.exec(detail)) && identifier(hit[1])) return { feature: `notebook:undefined-member:${hit[1]}`, severity: "blocks", evidence: m };
  if ((hit = /^([\s\S]*) is not a function$/.exec(detail)) && identifier(hit[1])) return { feature: `notebook:not-a-function:${hit[1]}`, severity: "blocks", evidence: m };
  if (detail === "values is not iterable") return { feature: "notebook:not-iterable", severity: "blocks", evidence: m };
  if (detail === "Failed to construct 'URL': Invalid URL") return { feature: "notebook:invalid-url", severity: "blocks", evidence: m };
  return { feature: "unknown", severity: "blocks", evidence: m };
}

export function webStatus(row) {
  if (row.error) return "error";
  // A run that used a helper stub failed, whatever else the row says (native turns it into run-error).
  if (row.helperStubs !== undefined && !(Array.isArray(row.helperStubs) && row.helperStubs.length === 0)) return "error";
  if (row.pass) return "pass";
  if (row.nonTextDiffPx === 0 && row.geometryDiffPx === 0 && row.textResidualPx === 0) return "pixel-pass-text-fail";
  return "fail";
}

const drop = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined));

export function buildCoverage({ manifest, web, native = {}, defects = {}, analyses = {}, analyserFingerprint, profileFingerprint }) {
  const slugOf = (name) => name.replace(/^@/, "").replace(/\//g, "__");
  const rows = [...manifest.notebooks]
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((n) => {
      const slug = slugOf(n.name);
      const found = new Map();
      const dataErrors = [];
      const add = (platform, c) => {
        if (!c) return;
        const prior = found.get(c.feature);
        if (!prior) found.set(c.feature, { ...c, platforms: [platform], count: 1 });
        else {
          prior.count++;
          if (!prior.platforms.includes(platform)) prior.platforms.push(platform);
          if (SEVERITY.indexOf(c.severity) > SEVERITY.indexOf(prior.severity)) prior.severity = c.severity;
        }
      };
      const note = (platform, message) => add(platform, classify(message));
      const helpers = (platform, row) => {
        if (row.helperStubs === undefined) return;
        if (!Array.isArray(row.helperStubs)) { dataErrors.push(`${platform}: helperStubs is not a list`); return; }
        for (const id of new Set(row.helperStubs)) {
          if (!HELPER_POLICY.includes(id)) { dataErrors.push(`${platform}: invalid helperStubs id ${JSON.stringify(id)}`); continue; }
          add(platform, { feature: `helper:${id}`, severity: "blocks", evidence: "trusted scorer helperStubs" });
        }
      };

      const w = web?.rows?.find((r) => r.slug === slug);
      const webCol = w
        ? drop({ status: webStatus(w), labels: w.labels, nonTextDiffPx: w.nonTextDiffPx, geometryDiffPx: w.geometryDiffPx, textResidualPx: w.textResidualPx, maxEdge: w.maxEdge, chartInkRatio: w.chartInkRatio, failures: w.failures, warnings: w.warnings, error: w.error, helperStubs: w.helperStubs })
        : "not run";
      if (w) for (const message of [w.error, ...(w.failures ?? []), ...(w.warnings ?? [])].filter(Boolean)) note("web", message);

      if (w) helpers("web", w);
      const col = { web: webCol };
      for (const p of ["ios", "android"]) {
        const v = native[p]?.notebooks?.[slug];
        if (!v) {
          col[p] = "not run";
          continue;
        }
        col[p] = drop({ status: v.status, counts: v.counts, error: v.error, helperStubs: v.helperStubs, warnings: v.warnings, diagnostics: v.diagnostics, defects: v.status === "rendered" && (defects[p] ?? []).length ? defects[p].map((d) => d.id) : undefined });
        helpers(p, v);
        for (const message of [v.error, ...(v.warnings ?? [])].filter(Boolean)) note(p, message);
      }

      const renders = PLATFORMS.filter((p) => (p === "web" ? col.web !== "not run" && col.web.status !== "error" : col[p] !== "not run" && col[p].status === "rendered")).length;
      const correct = PIXEL_GATED.filter((p) => col[p] !== "not run" && col[p].status === "pass").length;
      const missing = [...found.values()].sort((a, b) => SEVERITY.indexOf(b.severity) - SEVERITY.indexOf(a.severity) || a.feature.localeCompare(b.feature));
      return { example: n.name, slug, version: n.version, license: n.license, ...col, missing, ...(dataErrors.length ? { dataErrors } : {}), score: { renders, correct, correctOf: PIXEL_GATED.length, of: PLATFORMS.length } };
    });
  const sum = (key) => rows.reduce((total, r) => total + r.score[key], 0);
  const coverage = {
    totals: { examples: rows.length, platformsPerExample: PLATFORMS.length, renders: sum("renders"), correct: sum("correct"), correctOf: sum("correctOf"), of: rows.length * PLATFORMS.length },
    knownDefects: defects,
    rows,
  };
  // Verdicts, scores and totals are final before this read-only join. Partition never selects rows.
  const joined = {};
  const notebookByName = new Map(manifest.notebooks.map(n => [n.name, n]));
  coverage.rows = rows.map(row => {
    const analysis = analyses instanceof Map ? analyses.get(row.example) : analyses[row.example];
    if (!analysis) return row;
    joined[row.example] = analysis;
    return {
      ...row,
      moduleSha256: notebookByName.get(row.example).moduleSha256,
      partition: {
        label: analysis.label, flags: analysis.flags, blockers: analysis.blockers, uncertain: analysis.uncertain,
        closureSize: analysis.closure.length, evidenceCount: analysis.evidence.length,
      },
    };
  });
  if (Object.keys(joined).length) coverage.partition = summarisePartitions(joined, { analyserFingerprint, profileFingerprint });
  return coverage;
}

if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  const here = dirname(fileURLToPath(import.meta.url));
  const read = (p) => JSON.parse(readFileSync(join(here, p), "utf8"));
  const manifest = read("manifest.json");
  const coverage = buildCoverage({
    manifest,
    analyses: readCorpusAnalyses(manifest, here),
    analyserFingerprint: fingerprintAnalyser(),
    profileFingerprint: runnerProfileFingerprint,
    web: read("results/twin-web.json"),
    native: { ios: read("results/native-ios.json"), android: read("results/native-android.json") },
    defects: read("known-defects.json"),
  });
  writeFileSync(join(here, "coverage.json"), `${JSON.stringify(coverage, null, 2)}\n`);
  const t = coverage.totals;
  console.log(`coverage.json: ${t.examples} notebooks x ${t.platformsPerExample} platforms; renders ${t.renders}/${t.of}, correct ${t.correct}/${t.correctOf} (web only)`);
  for (const r of coverage.rows) console.log(`  ${r.slug.padEnd(20)} web=${(r.web.status ?? r.web).padEnd(21)} ios=${(r.ios.status ?? r.ios).padEnd(13)} android=${(r.android.status ?? r.android).padEnd(13)} missing: ${r.missing.map((m) => m.feature).join(", ") || "-"}`);
}
