import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import ts from "typescript";
import { select } from "d3-selection";

// Mutation audit: making FakeElement.setAttribute a no-op made Frame 1 attribute checks fail.
// Use the app's existing compiler to run the real adapter, without a test runner.
const source = readFileSync(new URL("../src/lib/fake-dom.ts", import.meta.url), "utf8");
const { outputText } = ts.transpileModule(source, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022 },
});
const { FakeDocument, readGpuCircleInstances } = await import(`data:text/javascript;base64,${Buffer.from(outputText).toString("base64")}`);

const frame1 = [
  { id: "a", x: -3, y: -1, r: 0.3 },
  { id: "b", x: -1, y: 1, r: 0.45 },
  { id: "c", x: 2, y: 0, r: 0.35 },
];
const frame2 = [
  { id: "b", x: -2, y: -0.5, r: 0.55 },
  { id: "c", x: 0.5, y: 1.25, r: 0.25 },
  { id: "d", x: 3, y: -1.5, r: 0.4 },
];

function draw(root, data) {
  select(root)
    .selectAll("circle")
    .data(data, (d) => d.id)
    .join("circle")
    .attr("id", (d) => d.id)
    .attr("cx", (d) => d.x)
    .attr("cy", (d) => d.y)
    .attr("r", (d) => d.r);
}

function byId(root) {
  return new Map(root.children.map((child) => [child.getAttribute("id"), child]));
}

function expectGpuInstances(root, expected) {
  assert.deepEqual(readGpuCircleInstances(root), expected);
}

function check(name, run) {
  try {
    run();
    console.log(`PASS ${name}`);
  } catch (error) {
    console.error(`FAIL ${name}: ${error.message}`);
    process.exitCode = 1;
  }
}

const root = new FakeDocument().documentElement;
let b;
let c;

check("Frame 1: creates three circles with GPU-facing attributes", () => {
  draw(root, frame1);
  assert.equal(root.children.length, 3);
  expectGpuInstances(root, frame1);
  const first = byId(root);
  b = first.get("b");
  c = first.get("c");
  assert.ok(b);
  assert.ok(c);
});

check("Frame 2: keyed join reuses b/c, removes a, and creates d", () => {
  const first = byId(root);
  draw(root, frame2);
  const second = byId(root);
  assert.equal(root.children.length, 3);
  assert.equal(second.get("b"), b);
  assert.equal(second.get("c"), c);
  assert.equal(second.has("a"), false);
  assert.equal(second.get("d") === first.get("a"), false);
  assert.equal(second.get("d").parentNode, root);
  expectGpuInstances(root, frame2);
});

check("Frame 3: exits remove every circle and GPU instance", () => {
  draw(root, []);
  assert.equal(root.children.length, 0);
  expectGpuInstances(root, []);
});

check("unsupported selector fails loudly", () => {
  assert.throws(() => root.querySelectorAll("circle.hot"), /not implemented in this spike/);
});
