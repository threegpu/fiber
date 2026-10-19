import assert from "node:assert/strict";
import ts from "typescript";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

// Compare only the ported chart body. Imports, data, and the component wrapper
// are not part of Observable's chart cell.
function chartBody(source) {
  const tree = ts.createSourceFile("chart.ts", source, ts.ScriptTarget.Latest, true);
  const chart = tree.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text.startsWith("draw"));
  assert.ok(chart?.body, "missing chart function");
  return source.slice(chart.body.getStart(tree) + 1, chart.body.end - 1).replace(/^\n|\n$/g, "");
}

for (const name of ["bar-chart", "line-chart", "scatterplot"]) {
  const original = fileURLToPath(new URL(`../src/lib/d3-examples-original/${name}.ts`, import.meta.url));
  const adapted = fileURLToPath(new URL(`../src/lib/d3-examples/${name}.ts`, import.meta.url));
  const before = chartBody(readFileSync(original, "utf8"));
  const after = chartBody(readFileSync(adapted, "utf8"));
  assert.equal(before.split('const svg = d3.create("svg")').length, 2);
  const expected = before.replace('const svg = d3.create("svg")', 'const svg = d3.select(svgRoot)');
  assert.equal(after, expected, `${name}: changes beyond the root create/select line`);
  const beforeLines = before.split("\n");
  const afterLines = after.split("\n");
  assert.equal(afterLines.length, beforeLines.length);
  const changed = beforeLines.filter((line, index) => line !== afterLines[index]);
  assert.equal(changed.length, 1, `${name}: expected exactly one changed chart line`);
  console.log(`${name}: 1 changed chart line (required 1)`);
  console.log(`- ${changed[0]}\n+ ${afterLines[beforeLines.indexOf(changed[0])]}`);
}
