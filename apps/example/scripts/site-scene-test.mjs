// Test-only response rewriting. The served production files remain unchanged.
import assert from "node:assert/strict";
import ts from "typescript";

export async function rewriteSceneModule(page, rewrite) {
  const result = { applied: 0, errors: [] };
  await page.setRequestInterception(true);
  page.on("request", (request) => {
    if (!/\/experience-scene-[a-f0-9]+\.js$/.test(new URL(request.url()).pathname)) {
      void request.continue().catch(() => {});
      return;
    }
    void (async () => {
      try {
        const response = await fetch(request.url());
        assert(response.ok, "Production scene module must load");
        const original = await response.text();
        const body = rewrite(original);
        assert.notEqual(body, original, "Requested test substitution must reach the real scene module");
        result.applied++;
        await request.respond({ status: 200, contentType: "application/javascript", body });
      } catch (error) {
        result.errors.push(String(error));
        await request.abort().catch(() => {});
      }
    })();
  });
  return result;
}

// Capture the real D3 drawing input; optionally hold only poseMark's time input.
// These substitutions affect the response under test, never the exported files.
export function instrumentScene(source, { holdMarkTime = false } = {}) {
  const tree = ts.createSourceFile("scene.js", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const edits = [];
  let charts = 0, poses = 0;
  const visit = (node) => {
    if (ts.isCallExpression(node)) {
      const expression = node.expression.getText(tree);
      if (/\.drawChart\)$/.test(expression)) {
        charts++;
        edits.push([node, `(window.__chartDraws=(window.__chartDraws||0)+1,window.__chartRoot=${node.arguments[0].getText(tree)},${node.getText(tree)})`]);
      }
      if (holdMarkTime && /\.poseMark\)$/.test(expression)) {
        poses++;
        assert.equal(node.arguments.length, 4);
        const args = node.arguments.map(arg => arg.getText(tree));
        args[3] = "0";
        edits.push([node, `(${expression}(${args.join(",")}),${args[0]}.position.y-=(window.__anchorOffset||0)/(window.__anchorZoom||1))`]);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(tree);
  assert.equal(charts, 1, "Must capture the real chart draw input exactly once");
  if (holdMarkTime) assert.equal(poses, 1, "Must hold only the real mark pose's time input");
  for (const [node, text] of edits.sort((a, b) => b[0].getStart(tree) - a[0].getStart(tree))) source = source.slice(0, node.getStart(tree)) + text + source.slice(node.end);
  return source;
}
