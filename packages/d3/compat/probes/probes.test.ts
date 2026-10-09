import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
// @ts-expect-error plain ESM scripts, not part of the typechecked package
import { PROBES } from "./cases.mjs";
// @ts-expect-error plain ESM scripts, not part of the typechecked package
import { norm, runProbes } from "./run.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const golden = JSON.parse(readFileSync(join(here, "golden.json"), "utf8"));
const modules = JSON.parse(readFileSync(join(here, "..", "modules.json"), "utf8")).modules as Array<{
  name: string;
  class: string;
}>;

// Not pure, but probed too: d3-format (locale-aware formatting), d3-interpolate (one DOM function),
// d3-force and d3-timer (host timers; both are deterministic enough for a Node golden).
const EXTRA = ["d3-force", "d3-format", "d3-interpolate", "d3-timer"];
const expected = [...modules.filter((m) => m.class === "pure").map((m) => m.name), ...EXTRA].sort();

describe("probe coverage", () => {
  it("probes every pure module plus the four host/partial ones, and nothing else", () => {
    expect(Object.keys(PROBES).sort()).toEqual(expected);
    expect(expected).toHaveLength(23);
  });

  it.each(expected)("%s has at least 3 cases", (name) => {
    expect(Object.keys(PROBES[name]).length).toBeGreaterThanOrEqual(3);
  });
});

describe("golden file", () => {
  it("no case throws, and none returns an empty value", async () => {
    const actual = await runProbes();
    for (const [name, cases] of Object.entries(actual as Record<string, Record<string, unknown>>)) {
      for (const [key, value] of Object.entries(cases)) {
        expect(value, `${name}/${key}`).not.toEqual(expect.objectContaining({ error: expect.anything() }));
        expect(["undefined", null, [], {}, ""], `${name}/${key} is empty`).not.toContainEqual(value);
      }
    }
  });

  it("Node reproduces golden.json exactly", async () => {
    expect(await runProbes()).toEqual(golden);
  });

  it("is independent of time zone and locale", () => {
    const env = { ...process.env, TZ: "Pacific/Kiritimati", LC_ALL: "de_DE.UTF-8", LANG: "de_DE.UTF-8" };
    const out = execFileSync(process.execPath, [join(here, "run.mjs")], { env, encoding: "utf8" });
    expect(JSON.parse(out)).toEqual(golden);
  });
});

describe("norm", () => {
  it("tags values JSON would lose", () => {
    expect(norm([NaN, Infinity, -Infinity, -0, undefined, new Date(0), new Map([[1, 2]]), new Set([3])])).toEqual([
      "NaN",
      "Infinity",
      "-Infinity",
      "-0",
      "undefined",
      { date: "1970-01-01T00:00:00.000Z" },
      { map: [[1, 2]] },
      { set: [3] },
    ]);
  });
});
