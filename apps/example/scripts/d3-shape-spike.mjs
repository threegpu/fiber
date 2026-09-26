import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import ts from "typescript";
import { arc, line, curveLinear, curveNatural } from "d3-shape";

// Mutation audit: CURVE_SEGMENTS = 1 made the natural and quadratic checks fail.
// Use the app's existing compiler to run the real adapter, without a test runner.
const source = readFileSync(new URL("../src/lib/gpu-path-context.ts", import.meta.url), "utf8");
const { outputText } = ts.transpileModule(source, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022 },
});
const { GpuPathContext } = await import(`data:text/javascript;base64,${Buffer.from(outputText).toString("base64")}`);

function check(name, run) {
  try {
    run();
    console.log(`PASS ${name}`);
  } catch (error) {
    console.error(`FAIL ${name}: ${error.message}`);
    process.exitCode = 1;
  }
}

const data = [[0, 0], [1, 2], [2, 1], [3, 3]];
const points = data.map(([x, y]) => ({ x, y }));
const ctx = new GpuPathContext();

check("curveLinear: one subpath, exact input points", () => {
  line().curve(curveLinear).context(ctx)(data);
  assert.deepEqual(ctx.subpaths(), [points]);
});

check("curveNatural: tessellated, exact endpoints", () => {
  ctx.reset();
  line().curve(curveNatural).context(ctx)(data);
  const paths = ctx.subpaths();
  assert.equal(paths.length, 1);
  assert.ok(paths[0].length > data.length);
  assert.deepEqual(paths[0][0], points[0]);
  assert.deepEqual(paths[0].at(-1), points.at(-1));
  for (const point of points) assert.ok(paths[0].some((p) => p.x === point.x && p.y === point.y));
});

check("subpaths, closePath, and reset", () => {
  ctx.reset();
  ctx.moveTo(1, 2);
  ctx.lineTo(3, 4);
  ctx.closePath();
  ctx.moveTo(5, 6);
  assert.deepEqual(ctx.subpaths(), [[{ x: 1, y: 2 }, { x: 3, y: 4 }, { x: 1, y: 2 }], [{ x: 5, y: 6 }]]);
  ctx.reset();
  assert.deepEqual(ctx.subpaths(), []);
  ctx.lineTo(7, 8);
  assert.deepEqual(ctx.subpaths(), [[{ x: 7, y: 8 }]]);
});

check("quadratic and cubic sampling: midpoint and endpoint", () => {
  ctx.reset();
  ctx.moveTo(0, 0);
  ctx.quadraticCurveTo(1, 2, 2, 0);
  assert.equal(ctx.subpaths()[0].length, 21);
  assert.deepEqual(ctx.subpaths()[0][10], { x: 1, y: 1 });
  assert.deepEqual(ctx.subpaths()[0].at(-1), { x: 2, y: 0 });
  ctx.bezierCurveTo(2, 2, 4, 2, 4, 0);
  assert.deepEqual(ctx.subpaths()[0][30], { x: 3, y: 1.5 });
  assert.deepEqual(ctx.subpaths()[0].at(-1), { x: 4, y: 0 });
});

check("unsupported d3 arc throws explicitly", () => {
  ctx.reset();
  assert.throws(
    () => arc().context(ctx)({ innerRadius: 0, outerRadius: 1, startAngle: 0, endAngle: Math.PI }),
    /GpuPathContext\.arc is not implemented in this spike/,
  );
});
