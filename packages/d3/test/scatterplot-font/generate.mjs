// Build the example-only font without changing D3's bundled default assets.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import sharp from "sharp";

const root = fileURLToPath(new URL(".", import.meta.url));
const repo = resolve(root, "../../../..");
const source = resolve(root, "NotoSansSymbols-Regular.ttf");
const hash = (path) => createHash("sha256").update(readFileSync(path)).digest("hex");
assert.equal(hash(source), "8f02f31959bbdf6061547a188248e13f84dc5fdd940326ec494675f453f072bb");
const work = mkdtempSync(resolve(tmpdir(), "d13-b-explicit-generate-"));
copyFileSync(source, resolve(work, "NotoSansSymbols-Regular.ttf"));
writeFileSync(resolve(work, "charset.txt"), "→");
const generation = spawnSync("pnpm", ["dlx", "msdf-bmfont-xml@2.8.0", "-f", "json", "-o", "Arrow-msdf", "-i", "charset.txt", "-s", "64", "-r", "8", "-m", "1024,1024", "-d", "6", "-p", "1", "-b", "0", "-t", "msdf", "NotoSansSymbols-Regular.ttf"], { cwd: work, stdio: "inherit" });
assert.equal(generation.status, 0);
const metrics = JSON.parse(readFileSync(resolve(repo, "packages/d3/src/fonts/Roboto-Regular.json")));
const symbols = JSON.parse(readFileSync(resolve(work, "NotoSansSymbols-Regular.json")));
assert.equal(metrics.chars.length, 203);
assert.deepEqual(symbols.chars.map((glyph) => glyph.id), [0x2192]);
const arrow = symbols.chars[0];
assert.ok(arrow.index > 0 && arrow.width > 0 && arrow.height > 0);
const height = metrics.common.scaleH;
const output = resolve(repo, "apps/example/src/lib/fonts");
mkdirSync(output, { recursive: true });
await sharp(resolve(repo, "packages/d3/src/fonts/Roboto-msdf.png"))
  .extend({ top: 0, bottom: symbols.common.scaleH + 1, left: 0, right: 0, background: { r: 0, g: 0, b: 0 } })
  .composite([{ input: resolve(work, "Arrow-msdf.png"), left: 0, top: height + 1 }])
  .png().toFile(resolve(output, "Scatterplot-msdf.png"));
metrics.info.face = "Scatterplot Roboto with Symbols";
metrics.pages = ["Scatterplot-msdf.png"];
metrics.common.scaleH += symbols.common.scaleH + 1;
metrics.chars.push({ ...arrow, x: 0, y: height + 1, yoffset: arrow.yoffset - symbols.common.base + metrics.common.base });
writeFileSync(resolve(output, "Scatterplot.json"), JSON.stringify(metrics, null, 2) + "\n");
for (const file of ["Scatterplot.json", "Scatterplot-msdf.png"]) console.log(`${file}: ${hash(resolve(output, file))}`);
