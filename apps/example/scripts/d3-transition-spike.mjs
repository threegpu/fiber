import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import ts from "typescript";
import { select } from "d3-selection";
import "d3-transition";

// Mutation audit: making FakeElement.setAttribute a no-op made in-flight samples fail.
// Use the app's existing compiler to run the real adapter, without a test runner.
const source = readFileSync(new URL("../src/lib/fake-dom.ts", import.meta.url), "utf8");
const { outputText } = ts.transpileModule(source, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022 },
});
const { FakeDocument } = await import(`data:text/javascript;base64,${Buffer.from(outputText).toString("base64")}`);

function wait(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

async function check(name, run) {
  try {
    await run();
    console.log(`PASS ${name}`);
  } catch (error) {
    console.error(`FAIL ${name}: ${error.message}`);
    process.exitCode = 1;
  }
}

await check("d3-transition patches the real d3-selection prototype", () => {
  const root = new FakeDocument().documentElement;
  assert.equal(typeof select(root).transition, "function");
});

await check("750ms cy transition interpolates through the shared fake DOM", async () => {
  const root = new FakeDocument().documentElement;
  const circle = root.ownerDocument.createElementNS(root.namespaceURI, "circle");
  root.appendChild(circle);
  circle.setAttribute("cy", "0");

  const transition = select(circle).transition().duration(750).attr("cy", "10");
  const finished = transition.end();

  await wait(225);
  const first = Number(circle.getAttribute("cy"));
  await wait(225);
  const second = Number(circle.getAttribute("cy"));

  assert.ok(first > 0 && first < 10, `30% sample must be in-flight, got ${first}`);
  assert.ok(second > 0 && second < 10, `60% sample must be in-flight, got ${second}`);
  assert.notEqual(first, second, "30% and 60% samples must differ");

  await finished;
  assert.equal(circle.getAttribute("cy"), "10");
});
