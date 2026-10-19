// Exercise the CLI against tiny exports, including a corpus chunk that stays lazy.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";

const script = fileURLToPath(new URL("./bundle-budget.mjs", import.meta.url));
const dist = mkdtempSync(join(tmpdir(), "bundle-budget-"));
const clean = "console.log('menu');";
const corpus = 'const notebooks = { "d3__arc-diagram": { files: new Map([["miserables.json", new Uint8Array()]]) } };';
const run = () => spawnSync(process.execPath, [script, dist], { encoding: "utf8" });
try {
  mkdirSync(join(dist, "chunks"));
  writeFileSync(join(dist, "chunks", "corpus.js"), corpus);
  writeFileSync(join(dist, "chunks", "menu.js"), clean);
  writeFileSync(join(dist, "index.html"), '<script src="/chunks/corpus.js" defer></script>');
  let result = run();
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /D3 test corpus.*chunks\/corpus\.js/);
  console.log("PASS  initial corpus script fails and names the script");

  writeFileSync(join(dist, "index.html"), '<script src="/chunks/menu.js" defer></script>');
  result = run();
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /index\.html/);
  assert.match(result.stdout, /chunks\/menu\.js/);
  assert.doesNotMatch(result.stdout, /corpus\.js/);
  console.log("PASS  corpus in an unloaded chunk stays outside the budget, and the table lists only initial scripts");

  // A guard that cannot find the marker anywhere would pass with the whole corpus inlined under another name.
  rmSync(join(dist, "chunks", "corpus.js"));
  result = run();
  assert.equal(result.status, 1, "an export with no marker in any script must not pass");
  assert.match(result.stderr, /marker.*no script in the export/);
  writeFileSync(join(dist, "index.html"), '<script src="/chunks/menu.js" defer></script>');
  writeFileSync(join(dist, "chunks", "menu.js"), corpus.replace("miserables.json", "renamed.json"));
  result = run();
  assert.equal(result.status, 1, "the corpus inlined under a renamed attachment must not pass");
  console.log("PASS  an export with no marker anywhere fails instead of passing blind");
  writeFileSync(join(dist, "chunks", "menu.js"), clean);
  writeFileSync(join(dist, "chunks", "corpus.js"), corpus);

  writeFileSync(join(dist, "chunks", "menu.js"), 'const index = { "d3__arc-diagram": { name: "@d3/arc-diagram", glyphs: [] } };');
  result = run();
  assert.equal(result.status, 0, "the code-free notebook index is not the corpus");
  console.log("PASS  notebook index alone does not count as the corpus");
  writeFileSync(join(dist, "chunks", "menu.js"), clean);

  const { initialScripts } = await import("./bundle-budget.mjs");
  writeFileSync(join(dist, "index.html"), `<script src='/chunks/menu.js?v=1'></script><script src="chunks/second.js"></script>`);
  writeFileSync(join(dist, "chunks", "second.js"), "// second script");
  const row = initialScripts(dist);
  assert.deepEqual(row.scripts, ["chunks/menu.js", "chunks/second.js"]);
  assert.equal(row.raw, Buffer.byteLength(clean) + Buffer.byteLength("// second script"));
  assert.equal(row.gzip, gzipSync(clean, { level: 9 }).length + gzipSync("// second script", { level: 9 }).length);
  console.log("PASS  raw and level-9 gzip bytes sum only initial scripts");

  writeFileSync(join(dist, "index.html"), '<!-- <script src="/chunks/corpus.js"></script> --><script src="/chunks/menu.js"></script>');
  assert.deepEqual(initialScripts(dist).scripts, ["chunks/menu.js"]);
  console.log("PASS  commented script tags do not load");

  writeFileSync(join(dist, "index.html"), '<script src="/chunks/missing.js"></script>');
  assert.equal(run().status, 1, "missing scripts cannot pass");
  writeFileSync(join(dist, "index.html"), "<p>no scripts</p>");
  assert.equal(run().status, 1, "empty script lists cannot pass");
  console.log("PASS  missing scripts and empty script lists fail");
} finally {
  rmSync(dist, { recursive: true, force: true });
}
