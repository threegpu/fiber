import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
// @ts-expect-error standalone ESM script
import { buildCoverage, classify, webStatus } from "./coverage.mjs";

const FEATURE_CHARSET = /^[A-Za-z0-9:_.+-]+$/;

const read = (name: string) => JSON.parse(readFileSync(new URL(name, import.meta.url), "utf8"));
const web = read("./results/twin-web.json");
type Row = { slug: string; error?: string; failures: string[] };
const messages = (row: Row): string[] => [row.error, ...row.failures].filter((m): m is string => typeof m === "string");
const allMessages: string[] = web.rows.flatMap(messages);
const realMessage = (part: string) => {
  const message = allMessages.find(m => m.includes(part) && !/^(capture failed|\d+ browser console error)/.test(m));
  expect(message, `real corpus message containing ${part}`).toBeTypeOf("string");
  return message!;
};
const unknown = (message: string) => expect(classify(message)).toEqual({ feature: "unknown", severity: "blocks", evidence: message });
// Reporting only: keep numbers/label text; remove runner prefixes and browser stack frames.
const normalize = (message: string) => message.replace(/^capture failed: /, "")
  .replace(/^notebook:\S+ (?:svg|gpu) reference font: /, "")
  .replace(/^notebook @[^:\r\n]+, cell [^:\r\n]+: /, "").replace(/^page error: /, "").split("\n")[0];
const renderer = (subject: string) => `SVG ${subject} is not supported in @react-native-three/d3`;
const selector = (value: string) => `GpuElement.querySelectorAll(${value}) is not implemented in @react-native-three/d3`;

describe("classify real web failures", () => {
  it.each([
    ["SVG text stroke is not supported", "svg:text-stroke"],
    ["SVG filled paths with intersecting contours", "svg:path-intersecting-contours"],
    ["SVG title is not supported", "svg:title"],
    ["SVG style is not supported", "svg:style-element"],
    ["SVG mix-blend-mode is not supported", "svg:mix-blend-mode"],
    ["Invalid SVG path data at 14", "svg:path-data-invalid"],
    ["querySelectorAll(.tick:last-of-type text)", "selector:querySelectorAll:pseudo-class"],
    ["querySelectorAll(*)", "selector:querySelectorAll:universal"],
    ["empty SVG text capture: no measurable label ink", "text:empty-capture"],
    ["notebook timed out after 30000", "run:timeout"],
    ["Waiting failed: 120000ms exceeded", "run:timeout"],
    ["this.addEventListener is not a function", "dom:addEventListener"],
    ["reading 'uid'", "notebook:undefined-member:uid"],
    ["reading 'button'", "notebook:undefined-member:button"],
    ["reading 'feature'", "notebook:undefined-member:feature"],
    ["reading 'mesh'", "notebook:undefined-member:mesh"],
    ["reading 'radio'", "notebook:undefined-member:radio"],
    ["reading 'range'", "notebook:undefined-member:range"],
    ["reading 'select'", "notebook:undefined-member:select"],
    ["reading 'slice'", "notebook:undefined-member:slice"],
    ["reading 'toggle'", "notebook:undefined-member:toggle"],
    ["html is not a function", "notebook:not-a-function:html"],
    ["values is not iterable", "notebook:not-iterable"],
    ["Failed to construct 'URL': Invalid URL", "notebook:invalid-url"],
  ])("names %s as %s", (part, feature) => {
    const message = realMessage(part);
    expect(classify(message)).toEqual({ feature, severity: "blocks", evidence: message });
  });

  it.each([
    [".tick:first-of-type text", "pseudo-class"],
    [".tick:not(:first-of-type) line", "pseudo-class"],
    [".tick:last-of-type text", "pseudo-class"],
    ["*", "universal"],
    ["path", "other"],
    [".untrusted\u001b[31m\u202e", "other"],
  ])("selector kind never includes selector text: %j", (value, kind) => {
    expect(classify(selector(value))).toEqual({ feature: `selector:querySelectorAll:${kind}`, severity: "blocks", evidence: selector(value) });
  });

  const providers = [
    ["undefined-member", (id: string) => `Cannot read properties of undefined (reading '${id}')`],
    ["not-a-function", (id: string) => `${id} is not a function`],
  ] as const;
  describe.each(providers)("identifier validation: %s", (kind, messageFor) => {
    it.each(["uid", "$", "_name9", "a".repeat(40)])("accepts a complete identifier of at most 40 characters: %j", id => {
      const message = messageFor(id);
      expect(classify(message)).toEqual({ feature: `notebook:${kind}:${id}`, severity: "blocks", evidence: message });
    });
    it.each(["has space", "has\nnewline", "trailing\n", "ansi\u001b[31m", "bidi\u202e", "a".repeat(41), "", "9name", "object.name"])("rejects invalid identifier without copying it into a feature: %j", id => {
      const message = messageFor(id);
      unknown(message);
      unknown(`notebook:demo svg reference font: notebook @d3/demo, cell chart: ${message}`);
    });
  });

  it.each([
    "", "page error: ", "notebook:demo gpu reference font: ",
    "notebook:demo svg reference font: notebook @d3/demo, cell chart: ",
    "notebook:demo gpu reference font: page error: ",
  ])("unwraps known runner prefixes and keeps original evidence: %j", prefix => {
    const message = `${prefix}Cannot read properties of undefined (reading 'uid')`;
    expect(classify(message)).toEqual({ feature: "notebook:undefined-member:uid", severity: "blocks", evidence: message });
  });

  it.each(["0", "1", "9999999"])("accepts a bounded timeout number: %s", n => {
    for (const message of [`notebook timed out after ${n} ms waiting for: chart`, `Waiting failed: ${n}ms exceeded`, `Waiting failed: ${n} ms exceeded`]) {
      expect(classify(message)).toEqual({ feature: "run:timeout", severity: "blocks", evidence: message });
    }
  });
  it.each(["", "10000000", "-1", "1.5", "1e3", "NaN", "12\n3", "１２"])("rejects an unbounded or malformed timeout: %j", n => {
    unknown(`notebook timed out after ${n} ms waiting for: chart`);
    unknown(`Waiting failed: ${n}ms exceeded`);
  });

  it.each([
    renderer("text strokes"), renderer("titles"), renderer("styles"), renderer("mix-blend-modes"),
    "SVG filled paths with intersecting contour are not supported in @react-native-three/d3",
    "Invalid SVG path data at NaN in @react-native-three/d3",
    "GpuElement.querySelectorAll(*) is implemented in @react-native-three/d3",
    "empty SVG text capture: measurable label ink",
    "this.removeEventListener is not a function",
    "value is not iterable",
    "Failed to construct 'URL': Valid URL",
    "Cannot read properties of null (reading 'uid')",
    "notebook timed out after 30000 ms waiting for: other",
  ])("leaves adversarial look-alikes unknown: %s", unknown);

  it("keeps existing specific rules before new matches", () => {
    for (const [message, feature, severity] of [
      [`SVG path children are not supported; ${renderer("text stroke")}`, "svg:path-children", "blocks"],
      [`SVG text children are not supported; ${renderer("text stroke")}`, "svg:text-children", "blocks"],
      [`D3 font lacks glyph "x" (U+2190); ${renderer("title")}`, "font:glyph-U+2190", "blocks"],
      [`SVG style attribute "${renderer("style")}" is not parsed`, "svg:style-attribute", "warns"],
    ]) expect(classify(message)).toEqual({ feature, severity, evidence: message });
    const textChildren = realMessage("SVG text children are not supported");
    expect(classify(textChildren).feature).toBe("svg:text-children");
  });

  it("ignores capture and console echoes so duplication is idempotent", () => {
    for (const message of allMessages.filter(m => !/^(capture failed|\d+ browser console error)/.test(m))) {
      expect(classify(`capture failed: ${message}`)).toBeNull();
      expect(classify(`capture failed: capture failed: ${message}`)).toBeNull();
      expect(classify(`1 browser console error(s): ${message}`)).toBeNull();
    }
    const row = web.rows.find((r: Row) => r.slug === "d3__diverging-stacked-bar-chart__2");
    expect(row).toBeDefined();
    expect(row.error).toContain('D3 font lacks glyph "←" (U+2190)');
    expect(classify(row.error)).toEqual({ feature: "font:glyph-U+2190", severity: "blocks", evidence: row.error });
    expect(row.failures).toEqual([`capture failed: ${row.error}`]);
    expect(classify(row.failures[0])).toBeNull();
    const manifest = read("./manifest.json");
    const build = (failures: string[]) => buildCoverage({ manifest, web: { rows: [{ ...row, failures }] } });
    const withEcho = build(row.failures);
    const withoutEcho = build([]);
    expect(withEcho.totals).toEqual(withoutEcho.totals);
    expect(withEcho.rows.map((r: any) => [r.missing, r.score])).toEqual(withoutEcho.rows.map((r: any) => [r.missing, r.score]));
  });

  it("reproduces the distinct recorded message set without normalizing failure details", () => {
    const normalized = [...new Set(allMessages.map(normalize))].sort();
    process.stdout.write(`Web messages: ${new Set(allMessages).size} raw; ${normalized.length} without runner prefixes/stacks\n`);
    expect(normalized).toHaveLength(314);
    expect(normalized).toContain("Cannot read properties of undefined (reading 'uid')");
    expect(normalized).toContain('D3 font lacks glyph "←" (U+2190)');
    expect(normalized).toContain("Waiting failed: 120000ms exceeded");
    expect(normalized.some(m => m.startsWith("capture failed: ") || m.includes("\n"))).toBe(false);
    process.stdout.write(`Normalized messages:\n${normalized.map(m => JSON.stringify(m)).join("\n")}\n`);
  });

  it("counts every remaining unknown message and explains every failing corpus row", () => {
    const remaining = [...new Set(allMessages.filter(m => classify(m)?.feature === "unknown"))].sort();
    process.stdout.write(`Distinct unknown web messages: ${remaining.length}\n${remaining.slice(0, 10).map(m => JSON.stringify(m)).join("\n")}\n`);
    expect(remaining).toHaveLength(2);
    expect(remaining.every(m => m.includes("helper not vendored: @d3/color-legend"))).toBe(true);
    for (const message of allMessages) {
      const result = classify(message);
      if (result) {
        expect(result.feature.length, message).toBeGreaterThan(0);
        expect(result.feature, message).toMatch(FEATURE_CHARSET);
      }
    }
    expect(web.rows).toHaveLength(111);
    for (const row of web.rows) {
      if (webStatus(row) !== "pass") expect(messages(row).some(m => classify(m) !== null), row.slug).toBe(true);
    }
  });
});

// Notebook text must not make scoring stall or create a feature outside the corpus vocabulary.
describe("classify hostile repeated prefixes", () => {
  it.each([
    ["querySelectorAll", "GpuElement.querySelectorAll(".repeat(20_000)],
    ["SVG style attribute", "SVG style attribute ".repeat(25_000)],
    ["font glyph", 'font lacks glyph "'.repeat(Math.ceil(500_000 / 'font lacks glyph "'.length)).slice(0, 500_000)],
  ])("classifies %s repeated prefixes in under 100 ms", (_rule, message) => {
    const start = performance.now();
    classify(message);
    const elapsed = performance.now() - start;
    expect(elapsed, `took ${elapsed.toFixed(3)} ms for ${message.length} bytes`).toBeLessThan(100);
  }, 60_000);
});
