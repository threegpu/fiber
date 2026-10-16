// d3 7 ships no type declarations.
// @ts-ignore
import * as d3 from "d3";
import type { GpuElement } from "@react-native-three/d3";
// Plain ESM shared with the Node tests in packages/d3/compat/corpus. No types.
// @ts-ignore
import { NOTEBOOKS } from "../../../../packages/d3/compat/corpus/bundle.generated.mjs";
// @ts-ignore
import { runNotebook } from "../../../../packages/d3/compat/corpus/loader.mjs";

// A vendored Observable notebook as a twin fixture: `notebook:d3__bar-chart__2`.
// The notebook's own `chart` cell runs unmodified; its first d3.create("svg") is the host's root element.
export const NOTEBOOK_PREFIX = "notebook:";
export const NOTEBOOK_WIDTH = 928;

type Notebook = { name: string; glyphs: string[]; define: unknown; files: Map<string, Uint8Array> };
const books = NOTEBOOKS as Record<string, Notebook>;

export const NOTEBOOK_SLUGS: string[] = Object.keys(books).sort();
export const slugOf = (fixture: string) => fixture.slice(NOTEBOOK_PREFIX.length);
export const isNotebookFixture = (fixture: string) => fixture.startsWith(NOTEBOOK_PREFIX) && slugOf(fixture) in books;

/** The default font lacks "\u2192"; a notebook whose code uses it needs the symbols face (bundle.generated.mjs records the glyphs). */
export const notebookNeedsArrowFont = (fixture: string) => isNotebookFixture(fixture) && books[slugOf(fixture)].glyphs.includes("\u2192");

export type NotebookRun = { dispose(): void };

/** Run the notebook's chart cell into `root` (an SVG root element of `document`). */
export async function runNotebookFixture(fixture: string, root: Element | GpuElement, document: { documentElement: unknown }): Promise<NotebookRun> {
  const book = books[slugOf(fixture)];
  if (!book) throw new Error(`no vendored notebook for ${fixture}`);
  const helperError = (usage: { stubUsage: string[] }) => new Error(`notebook ${book.name}: helper not vendored: ${usage.stubUsage[0]}`);
  const run = await runNotebook({ define: book.define, document, d3, files: book.files, root, width: NOTEBOOK_WIDTH, observe: ["chart"], timeoutMs: 30_000 }).catch((error: Error & { stubUse?: number; stubUsage: string[] }) => {
    if (error.stubUse && error.stubUse > 0) throw helperError(error);
    throw error;
  });
  if (run.stubUse > 0) {
    run.dispose();
    throw helperError(run);
  }
  if (run.errors.size > 0) {
    const [name, error] = [...run.errors.entries()][0] as [string, Error];
    run.dispose();
    throw new Error(`notebook ${book.name}, cell ${name}: ${error?.message ?? error}`);
  }
  return run as NotebookRun;
}
