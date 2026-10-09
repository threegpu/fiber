import { mkdirSync, mkdtempSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
// @ts-expect-error plain ESM script, not part of the typechecked package
import { CLASSES, buildInventory, findPackageDir, scanModule, withExistingPlatforms } from "./inventory.mjs";

const here = dirname(fileURLToPath(import.meta.url));

function fakeModule(files: Record<string, string>) {
  const dir = mkdtempSync(join(tmpdir(), "d3-compat-"));
  mkdirSync(join(dir, "src"));
  for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, "src", name), text);
  return dir;
}

describe("scanModule rules", () => {
  it("classes a math-only module pure with no reasons", () => {
    const row = scanModule("fake", "1.0.0", fakeModule({ "a.js": "export const f = (x) => x * 2;\n" }));
    expect(row).toMatchObject({ class: "pure", flaggedFiles: 0, totalFiles: 1, reasons: [] });
  });

  it.each([
    ["network", 'export const g = (u) => fetch(u).then((r) => r.text());'],
    ["canvas", "export const c = (el) => el.getContext('2d');"],
    ["events", 'export const e = (s) => s.on("wheel.zoom", () => {});'],
    ["dom", "export const d = () => document.createElement('div');"],
    ["dom", 'import {select} from "d3-selection"; export const t = (n) => select(n);'],
    ["host", "export const h = () => performance.now();"],
    ["host", 'import {timer} from "d3-timer"; export const s = (f) => timer(f);'],
  ])("flags %s", (cls, source) => {
    const row = scanModule("fake", "1.0.0", fakeModule({ "pure.js": "export const p = 1;\n", "x.js": source }));
    expect(row.class).toBe(cls);
    expect(row.flaggedFiles).toBe(1);
    expect(row.totalFiles).toBe(2);
    expect(row.reasons).toEqual([expect.objectContaining({ file: "x.js", class: cls })]);
  });

  it("takes the most severe class across files", () => {
    const row = scanModule(
      "fake",
      "1.0.0",
      fakeModule({ "a.js": "export const a = performance.now();", "b.js": "export const b = (u) => fetch(u);" }),
    );
    expect(row.class).toBe("network");
    expect(row.reasons.map((r: { class: string }) => r.class).sort()).toEqual(["host", "network"]);
  });

  it("ignores tokens that appear only in comments", () => {
    const row = scanModule(
      "fake",
      "1.0.0",
      fakeModule({ "a.js": "// uses document and fetch( in the browser\n/* window, wheel */\nexport const a = 1;\n" }),
    );
    expect(row.class).toBe("pure");
  });

  it("does not treat a URL's // as a comment", () => {
    const row = scanModule(
      "fake",
      "1.0.0",
      fakeModule({ "a.js": 'const ns = "http://www.w3.org/2000/svg"; export const a = document.createElementNS(ns, "g");' }),
    );
    expect(row.class).toBe("dom");
  });
});

describe("d3 7.x inventory", () => {
  const umbrellaDir = findPackageDir("d3", here);
  const umbrella = JSON.parse(readFileSync(join(umbrellaDir, "package.json"), "utf8"));
  const inventory = buildInventory(here);
  const byName = new Map<string, { class: string; flaggedFiles: number; totalFiles: number }>(
    inventory.modules.map((m: { name: string; class: string; flaggedFiles: number; totalFiles: number }) => [m.name, m]),
  );

  it("has exactly the 30 modules of the pinned d3 umbrella", () => {
    expect(umbrella.version).toBe("7.9.0");
    expect(inventory.umbrella).toEqual({ name: "d3", version: "7.9.0" });
    expect(inventory.modules).toHaveLength(30);
    expect(inventory.modules.map((m: { name: string }) => m.name)).toEqual(Object.keys(umbrella.dependencies).sort());
  });

  it("uses only known classes", () => {
    for (const m of inventory.modules) expect(CLASSES).toContain(m.class);
  });

  // Anchors come from what each module does, not from the scan: if a rule drifts, these fail.
  it.each(["d3-array", "d3-scale", "d3-shape", "d3-hierarchy", "d3-color", "d3-path"])("%s is pure", (name) => {
    expect(byName.get(name)?.class).toBe("pure");
  });
  it.each(["d3-selection", "d3-axis", "d3-transition"])("%s is dom", (name) => {
    expect(byName.get(name)?.class).toBe("dom");
  });
  it.each(["d3-drag", "d3-zoom", "d3-brush"])("%s is events", (name) => {
    expect(byName.get(name)?.class).toBe("events");
  });
  it("d3-fetch is network; d3-timer, d3-format and d3-force (its simulation ticks on d3-timer) are host", () => {
    expect(byName.get("d3-fetch")?.class).toBe("network");
    for (const name of ["d3-timer", "d3-format", "d3-force"]) expect(byName.get(name)?.class).toBe("host");
  });
  it("d3-interpolate is dom through a minority of its files", () => {
    const m = byName.get("d3-interpolate")!;
    expect(m.class).toBe("dom");
    expect(m.flaggedFiles).toBeGreaterThan(0);
    expect(m.flaggedFiles).toBeLessThan(m.totalFiles / 2);
  });

  it("the committed modules.json matches a fresh scan (classes are never hand-written)", () => {
    const committed = JSON.parse(readFileSync(join(here, "modules.json"), "utf8"));
    const strip = (doc: { modules: Array<Record<string, unknown>> }) => ({
      ...doc,
      modules: doc.modules.map(({ platforms: _platforms, ...row }) => row),
    });
    expect(strip(committed)).toEqual(strip(JSON.parse(JSON.stringify(inventory))));
  });
});

describe("withExistingPlatforms", () => {
  const NOT_RUN = { web: "not run", ios: "not run", android: "not run" };
  const fresh = { umbrella: { name: "d3", version: "7.9.0" }, modules: [{ name: "d3-a", class: "pure", platforms: { ...NOT_RUN } }, { name: "d3-b", class: "dom", platforms: { ...NOT_RUN } }] };

  it("keeps recorded platform results across a rescan", () => {
    const recorded = { status: "equal", engine: "e", cases: {} };
    const existing = { modules: [{ name: "d3-a", class: "pure", platforms: { ...NOT_RUN, ios: recorded } }] };
    const out = withExistingPlatforms(fresh, existing);
    expect(out.modules[0].platforms).toEqual({ ...NOT_RUN, ios: recorded });
    expect(out.modules[1].platforms).toEqual(NOT_RUN);
  });

  it("takes class and files from the fresh scan, not from the old file", () => {
    const existing = { modules: [{ name: "d3-a", class: "dom", platforms: { ...NOT_RUN } }] };
    expect(withExistingPlatforms(fresh, existing).modules[0].class).toBe("pure");
  });

  it("works when there is no existing file", () => {
    expect(withExistingPlatforms(fresh, undefined)).toEqual(fresh);
  });
});


describe("findPackageDir in a pnpm layout", () => {
  // pnpm links node_modules/d3 into .pnpm/d3@x/node_modules/d3 and puts d3's own dependencies beside it,
  // not above the link. A hoisted layout hides this, which is how a clean CI install broke.
  it("finds a sub-module that sits beside the real d3, not above the link", () => {
    const root = mkdtempSync(join(tmpdir(), "d3-pnpm-"));
    const store = join(root, "node_modules", ".pnpm", "d3@1.0.0", "node_modules");
    for (const name of ["d3", "d3-brush"]) {
      mkdirSync(join(store, name), { recursive: true });
      writeFileSync(join(store, name, "package.json"), JSON.stringify({ name, version: "1.0.0" }));
    }
    mkdirSync(join(root, "app", "node_modules"), { recursive: true });
    mkdirSync(join(root, "app", "compat"));
    symlinkSync(join(store, "d3"), join(root, "app", "node_modules", "d3"));

    const umbrella = findPackageDir("d3", join(root, "app", "compat"));
    expect(realpathSync(findPackageDir("d3-brush", umbrella))).toBe(realpathSync(join(store, "d3-brush")));
  });
  it("still throws when the module is nowhere", () => {
    const root = mkdtempSync(join(tmpdir(), "d3-pnpm-"));
    expect(() => findPackageDir("d3-nope", root)).toThrow(/not installed/);
  });
});
