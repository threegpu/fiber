// d3 7 ships no type declarations.
// @ts-ignore
import * as d3 from "d3";
import type { GpuElement } from "@threegpu/d3";
// Plain ESM shared with the Node tests in packages/d3/compat/corpus. No types.
// @ts-ignore
import { NOTEBOOK_INDEX, loadNotebooks } from "../../../../packages/d3/compat/corpus/notebooks.generated.mjs";
// @ts-ignore
import { runNotebook } from "../../../../packages/d3/compat/corpus/loader.mjs";

// A vendored Observable notebook as a twin fixture: `notebook:d3__bar-chart__2`.
// The notebook's own `chart` cell runs unmodified; its first d3.create("svg") is the host's root element.
export const NOTEBOOK_PREFIX = "notebook:";
export const NOTEBOOK_WIDTH = 928;

type Notebook = { name: string; glyphs: string[]; define: unknown; files: Map<string, Uint8Array> };
const books = NOTEBOOK_INDEX as Record<string, Pick<Notebook, "name" | "glyphs">>;

export const NOTEBOOK_SLUGS: string[] = Object.keys(books).sort();
export const slugOf = (fixture: string) => fixture.slice(NOTEBOOK_PREFIX.length);
export const isNotebookFixture = (fixture: string) => fixture.startsWith(NOTEBOOK_PREFIX) && Object.prototype.hasOwnProperty.call(books, slugOf(fixture));

/** The default font lacks "\u2192"; a notebook whose code uses it needs the symbols face (notebooks.generated.mjs records the glyphs). */
export const notebookNeedsArrowFont = (fixture: string) => isNotebookFixture(fixture) && books[slugOf(fixture)].glyphs.includes("\u2192");

export type StubUse = { own: string[]; spoofed: number };
export type NotebookRun = { dispose(): void; stubUse(): StubUse; helperStubs(): string[] };
type NotebookResult = { error?: string; helperStubs: string[] };
const failures = new WeakMap<Error, NotebookResult>();
const used = (usage: StubUse) => usage.own.length > 0 || usage.spoofed > 0;
const helperMessage = (usage: StubUse) => usage.spoofed > 0
  ? `unattributed helper stub use (${usage.spoofed} calls during the scoring interval)`
  : `helper not vendored: ${usage.own[0]}`;

/** Only scorer-created errors can carry helper metadata; notebook error text is not evidence. */
export function notebookFailure(error: unknown): NotebookResult {
  return error instanceof Error && failures.has(error) ? failures.get(error)!
    : { error: error instanceof Error ? error.message : String(error), helperStubs: [] };
}

/** Re-read usage synchronously immediately before the page publishes its result. */
export function publishNotebookResult(run: NotebookRun | undefined, publish: (result: NotebookResult) => void): void {
  const usage = run?.stubUse();
  publish({ ...(usage && used(usage) ? { error: helperMessage(usage) } : {}), helperStubs: run?.helperStubs() ?? [] });
}

/** Run the notebook's chart cell into `root` (an SVG root element of `document`). */
export async function runNotebookFixture(fixture: string, root: Element | GpuElement, document: { documentElement: unknown }): Promise<NotebookRun> {
  if (!isNotebookFixture(fixture)) throw new Error(`no vendored notebook for ${fixture}`);
  const { NOTEBOOKS } = await loadNotebooks();
  const slug = slugOf(fixture);
  if (!Object.prototype.hasOwnProperty.call(NOTEBOOKS, slug)) throw new Error(`notebook payload is missing indexed notebook: ${slug}`);
  const book = (NOTEBOOKS as Record<string, Notebook>)[slug];
  const helperError = (usage: StubUse, helperStubs: string[]) => {
    const error = new Error(`notebook ${book.name}: ${helperMessage(usage)}`);
    failures.set(error, { error: error.message, helperStubs });
    return error;
  };
  const run = await runNotebook({ define: book.define, document, d3, files: book.files, root, width: NOTEBOOK_WIDTH, observe: ["chart"], timeoutMs: 30_000 }).catch((error: Error & { stubUse: StubUse; helperStubs: string[] }) => {
    if (used(error.stubUse)) throw helperError(error.stubUse, error.helperStubs);
    throw error;
  });
  if (used(run.stubUse)) throw helperError(run.stubUse, run.helperStubs());
  if (run.errors.size > 0) {
    const [name, error] = [...run.errors.entries()][0] as [string, Error];
    throw new Error(`notebook ${book.name}, cell ${name}: ${error?.message ?? error}`);
  }
  return { dispose: run.dispose, stubUse: run.readStubUse, helperStubs: run.helperStubs };
}
