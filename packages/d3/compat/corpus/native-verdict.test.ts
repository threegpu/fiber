import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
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
    const log = `${ran("a")} ERROR  [Error: SVG path children are not supported in @react-native-three/d3]\n`;
    expect(verdictFor("a", log)).toMatchObject({ status: "render-error", error: "SVG path children are not supported in @react-native-three/d3", counts: { rect: 1 } });
  });

  it("run-error: the notebook itself failed", () => {
    const log = ` LOG  D3NOTEBOOK ${JSON.stringify({ slug: "a", platform: "ios", ok: false, error: "boom" })}\n`;
    expect(verdictFor("a", log)).toEqual({ status: "run-error", error: "boom" });
  });

  it("no-status: the route never reported, with any errors it did log", () => {
    expect(verdictFor("a", " ERROR  [Error: Unable to load script]\n")).toEqual({ status: "no-status", errors: ["Unable to load script"] });
    expect(verdictFor("a", "")).toEqual({ status: "no-status", errors: [] });
  });

  it("ignores another notebook's status line, and uses the last line for this one", () => {
    expect(verdictFor("a", ran("b"))).toMatchObject({ status: "no-status" });
    expect(verdictFor("a", ran("a", { rect: 1, path: 0, circle: 0, text: 1 }) + ran("a", { rect: 9, path: 0, circle: 0, text: 9 }))).toMatchObject({ counts: { rect: 9 } });
  });

  it("keeps warnings, deduplicated, without turning them into failures", () => {
    const w = " WARN  [@react-native-three/d3] The SVG style attribute is not parsed.\n";
    const v = verdictFor("a", ran("a") + w + w);
    expect(v.status).toBe("rendered");
    expect(v.warnings).toEqual(["[@react-native-three/d3] The SVG style attribute is not parsed."]);
  });

  it("strips terminal colour codes", () => {
    expect(verdictFor("a", `\u001b[33m WARN \u001b[0m  careful\n${ran("a")}`).warnings).toEqual(["careful"]);
  });
});

describe("the real iOS logs", () => {
  it("bar chart renders, donut hits the loud path-children failure", () => {
    expect(verdictFor("d3__bar-chart__2", real("ios/d3__bar-chart__2.log"))).toMatchObject({ status: "rendered", counts: { rect: 26, text: 40 } });
    expect(verdictFor("d3__donut-chart__2", real("ios/d3__donut-chart__2.log"))).toMatchObject({
      status: "render-error",
      error: "SVG path children are not supported in @react-native-three/d3",
    });
  });
});
