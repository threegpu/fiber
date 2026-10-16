// Run a vendored Observable notebook (its compiled module) with Observable's open-source runtime,
// without a browser. The notebook's own cell code is never edited. What this file supplies is the
// notebook's environment, and every part of it is local and explicit:
//
//   d3              the d3 you pass in, with create() bound to YOUR document (a GpuDocument), so there is
//                   no global document to install and two notebooks never share one
//   width           a number you choose
//   md              a tag that records its text (documentation cells; nothing renders it here)
//   FileAttachment  reads only the vendored bytes you pass in, by file name; the URL the notebook names
//                   is never used, so there is no way for it to reach the network
//   require         an allowlist of exactly the d3 names below; anything else throws
//
// No fetch, no XMLHttpRequest, no eval, no dynamic import. Cells you do not ask for (observe) and that no
// observed cell needs are never computed, so documentation cells needing Plot or Inputs never run.

import { Runtime } from "@observablehq/runtime";
import { registerRuntime, unregisterRuntime, stubInvocations, stubUsage } from "./helper-stub-count.mjs";

export const REQUIRE_ALLOWLIST = ["d3", "d3@7", "d3@7.9.0"];

const decode = (bytes) => new TextDecoder("utf-8").decode(bytes);

function attachment(name, bytes, d3) {
  const parse = (text, parser, rows, { typed = false, array = false } = {}) => {
    if (array) return rows(text);
    return typed ? parser(text, d3.autoType) : parser(text);
  };
  return {
    name,
    async url() {
      return `vendored:${name}`;
    },
    async arrayBuffer() {
      return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
    },
    async text() {
      return decode(bytes);
    },
    async json() {
      return JSON.parse(decode(bytes));
    },
    async csv(options) {
      return parse(decode(bytes), d3.csvParse, d3.csvParseRows, options);
    },
    async tsv(options) {
      return parse(decode(bytes), d3.tsvParse, d3.tsvParseRows, options);
    },
  };
}

// With a root, the first d3.create("svg") returns that element, so a chart draws straight into the host's
// tree (for <D3>, its own root) and no copying is needed. Any later create() makes an ordinary new element.
function bindD3(d3, document, root) {
  let rootFree = root !== undefined;
  const create = (name) => {
    if (rootFree && name === "svg") {
      rootFree = false;
      return d3.select(root);
    }
    return d3.select(d3.creator(name).call(document.documentElement));
  };
  return Object.assign(Object.create(null), d3, { create });
}

const md = (strings, ...values) => ({ kind: "md", text: String.raw({ raw: strings }, ...values) });

const deferred = () => {
  let resolve;
  const promise = new Promise((r) => (resolve = r));
  return { promise, resolve };
};

/**
 * Run a vendored notebook and collect the values of the cells in `observe`.
 *
 * - define: the notebook's compiled module default export
 * - document: a GpuDocument (anything with documentElement) that d3.create builds into
 * - d3: the d3 namespace
 * - files: attachment file name to bytes (Buffer or Uint8Array)
 * - root: optional element the first d3.create("svg") returns (see bindD3)
 * - observe: names of the cells whose values you want
 *
 * Rejects if an observed cell never settles within timeoutMs.
 *
 * @param {{ define: any, document: { documentElement: any }, d3: any, files: Map<string, Uint8Array>,
 *           root?: any, width?: number, observe?: string[], timeoutMs?: number }} options
 * @returns {Promise<{ values: Map<string, any>, errors: Map<string, any>, dispose: () => void, stubUse: { own: string[], spoofed: number }, readStubUse: () => { own: string[], spoofed: number }, helperStubs: () => string[] }>}
 */
export async function runNotebook({ define, document, d3, files, root, width = 640, observe = [], timeoutMs = 10_000 }) {
  const fallbackStart = stubInvocations(undefined);
  const values = new Map();
  const errors = new Map();
  const pending = new Map(observe.map((name) => [name, deferred()]));
  let runtime;
  let timer;
  let failure;
  // The scoring interval runs from run start until the page publishes its result;
  // the notebook code is not sandboxed, so a call after publication cannot change a published result.
  const readStubUse = () => ({ own: runtime ? stubUsage(runtime) : [], spoofed: stubInvocations(undefined) - fallbackStart });
  const helperStubs = () => [...new Set([...(runtime ? stubUsage(runtime) : []), ...stubUsage(undefined).slice(fallbackStart)])];
  const dispose = () => {
    try { runtime?.dispose(); } finally { unregisterRuntime(runtime); }
  };
  const result = { values, errors, dispose, readStubUse, helperStubs, stubUse: { own: [], spoofed: 0 } };
  try {
    const bound = bindD3(d3, document, root);

    const require = async (name) => {
      if (!REQUIRE_ALLOWLIST.includes(name)) throw new Error(`require(${JSON.stringify(name)}) is not on the allowlist (${REQUIRE_ALLOWLIST.join(", ")})`);
      return bound;
    };
    // A builtin whose value is a function is called to produce its value, so functions are wrapped.
    runtime = new Runtime({ d3: bound, width, md: () => md, require: () => require }, () => undefined);
    registerRuntime(runtime);
    runtime.fileAttachments = () => (name) => {
      const bytes = files.get(name);
      if (!bytes) throw new Error(`Unable to load file: ${name} (not among the vendored attachments)`);
      return attachment(name, bytes, bound);
    };

    const observer = (name) =>
      name !== undefined && pending.has(name)
        ? {
            fulfilled(value) {
              errors.delete(name);
              values.set(name, value);
              pending.get(name).resolve();
            },
            rejected(error) {
              values.delete(name);
              errors.set(name, error);
              pending.get(name).resolve();
            },
          }
        : undefined;

    runtime.module(define, observer);

    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => {
        const waiting = [...pending].filter(([name]) => !values.has(name) && !errors.has(name)).map(([name]) => name);
        reject(new Error(`notebook timed out after ${timeoutMs} ms waiting for: ${waiting.join(", ")}`));
      }, timeoutMs);
    });
    await Promise.race([Promise.all([...pending.values()].map((d) => d.promise)), timeout]);
    return result;
  } catch (error) {
    failure = error instanceof Error ? error : new Error(String(error));
    throw failure;
  } finally {
    clearTimeout(timer);
    try { dispose(); } finally {
      result.stubUse = readStubUse();
      if (failure) Object.assign(failure, { stubUse: result.stubUse, helperStubs: helperStubs() });
    }
  }
}
