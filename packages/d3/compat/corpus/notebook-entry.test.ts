import { afterEach, describe, expect, it, vi } from "vitest";
vi.mock("./notebooks.generated.mjs", () => ({
  NOTEBOOK_INDEX: { d3__missing: { name: "@d3/missing", glyphs: ["→"] } },
  loadNotebooks: vi.fn(async () => ({ NOTEBOOKS: {} })),
}));
// @ts-expect-error generated ESM data
import { loadNotebooks } from "./notebooks.generated.mjs";
import { isNotebookFixture, notebookNeedsArrowFont, runNotebookFixture } from "../../../../apps/example/src/lib/d3-notebook-fixture";
afterEach(() => vi.clearAllMocks());
describe("notebook fixture index boundary", () => {
  it("recognizes the index synchronously without loading the payload", () => {
    expect(isNotebookFixture("notebook:d3__missing")).toBe(true);
    expect(notebookNeedsArrowFont("notebook:d3__missing")).toBe(true);
    expect(loadNotebooks).not.toHaveBeenCalled();
  });
  it.each(["__proto__", "constructor", "toString", "hasOwnProperty"])("rejects inherited slug %s", (slug) => {
    expect(isNotebookFixture(`notebook:${slug}`)).toBe(false);
    expect(notebookNeedsArrowFont(`notebook:${slug}`)).toBe(false);
  });
  it("an indexed slug missing from the loaded payload throws, without a substitute", async () => {
    await expect(runNotebookFixture("notebook:d3__missing", {} as any, {} as any)).rejects.toThrow("notebook payload is missing indexed notebook: d3__missing");
    expect(loadNotebooks).toHaveBeenCalledTimes(1);
  });
  it("refuses unknown slugs without loading any code", async () => {
    await expect(runNotebookFixture("notebook:constructor", {} as any, {} as any)).rejects.toThrow("no vendored notebook for notebook:constructor");
    expect(loadNotebooks).not.toHaveBeenCalled();
  });
});
