import { describe, expect, it } from "vitest";
// @ts-expect-error plain ESM script, not part of the typechecked package
import { applyRun, tally } from "./record.mjs";

const NOT_RUN = { web: "not run", ios: "not run", android: "not run" };
const doc = () => ({
  umbrella: { name: "d3", version: "7.9.0" },
  modules: [
    { name: "d3-a", class: "pure", platforms: { ...NOT_RUN } },
    { name: "d3-b", class: "pure", platforms: { ...NOT_RUN } },
    { name: "d3-c", class: "dom", platforms: { ...NOT_RUN } },
  ],
});
const golden = { "d3-a": { one: [1], two: [2] }, "d3-b": { one: "x" } };

describe("applyRun", () => {
  const run = {
    platform: "ios",
    engine: "hermes 0.99",
    results: { "d3-a": { one: [1], two: [2.0000000000000004] }, "d3-b": { one: "y" } },
  };

  it("fills the platform column for probed modules with status, engine and only the non-equal cases", () => {
    const out = applyRun(doc(), "ios", run, golden);
    expect(out.modules[0].platforms.ios).toMatchObject({ status: "close", engine: "hermes 0.99" });
    expect(Object.keys(out.modules[0].platforms.ios.cases)).toEqual(["two"]);
    expect(out.modules[1].platforms.ios).toMatchObject({ status: "different" });
    expect(out.modules[1].platforms.ios.cases.one).toMatchObject({ verdict: "different", at: "(root)" });
  });

  it("leaves other platforms and unprobed modules at 'not run', and does not mutate its input", () => {
    const before = doc();
    const out = applyRun(before, "ios", run, golden);
    expect(out.modules[0].platforms.web).toBe("not run");
    expect(out.modules[2].platforms).toEqual(NOT_RUN);
    expect(before).toEqual(doc());
  });

  it("rejects a platform that is not web, ios or android", () => {
    expect(() => applyRun(doc(), "windows", run, golden)).toThrow(/platform/);
  });

  it("a probed module the device did not report is 'missing', never silently skipped", () => {
    const out = applyRun(doc(), "ios", { ...run, results: { "d3-a": run.results["d3-a"] } }, golden);
    expect(out.modules[1].platforms.ios.status).toBe("missing");
  });
});

describe("tally", () => {
  it("counts statuses for a platform, including 'not run'", () => {
    const out = applyRun(doc(), "ios", { platform: "ios", engine: "e", results: { "d3-a": { one: [1], two: [2] }, "d3-b": { one: "y" } } }, golden);
    expect(tally(out, "ios")).toEqual({ equal: 1, different: 1, "not run": 1 });
    expect(tally(out, "web")).toEqual({ "not run": 3 });
  });
});
