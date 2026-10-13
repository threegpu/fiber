import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const here = dirname(fileURLToPath(import.meta.url));

/** Static `import ... from "./x.mjs"` edges between the corpus scripts. bundle.generated.mjs is data, not a script. */
function importGraph() {
  const graph = new Map<string, string[]>();
  for (const file of readdirSync(here).filter((f) => f.endsWith(".mjs") && f !== "bundle.generated.mjs")) {
    const source = readFileSync(join(here, file), "utf8");
    const targets = [...source.matchAll(/^import\b[^;]*?\bfrom\s*["']\.\/([\w.-]+\.mjs)["']/gm)].map((m) => m[1]);
    graph.set(file, targets);
  }
  return graph;
}

function findCycle(graph: Map<string, string[]>) {
  const done = new Set<string>();
  const walk = (node: string, path: string[]): string[] | undefined => {
    if (path.includes(node)) return [...path.slice(path.indexOf(node)), node];
    if (done.has(node)) return undefined;
    for (const next of graph.get(node) ?? []) {
      const cycle = walk(next, [...path, node]);
      if (cycle) return cycle;
    }
    done.add(node);
    return undefined;
  };
  for (const node of graph.keys()) {
    const cycle = walk(node, []);
    if (cycle) return cycle;
  }
  return undefined;
}

describe("corpus script imports", () => {
  it("the import scan sees the edges it is supposed to see", () => {
    const graph = importGraph();
    expect(graph.get("ingest.mjs")).toContain("bundle.mjs");
    expect(graph.get("verify.mjs")?.length).toBeGreaterThan(0);
  });

  it("have no import cycle", () => {
    expect(findCycle(importGraph())?.join(" -> ")).toBeUndefined();
  });
});
