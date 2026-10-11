import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { copyFileSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { defaultRepertoire } from "./repertoire.mjs";

const root = fileURLToPath(new URL(".", import.meta.url));
const source = resolve(root, "Roboto-Regular.ttf");
assert.equal(createHash("sha256").update(readFileSync(source)).digest("hex"), "56a45233d29f11b4dfb86d248e921939d115778f87325e7ae8cc108383d6664d", "Roboto source bytes changed");
const work = mkdtempSync(resolve(tmpdir(), "d3-font-"));
copyFileSync(source, resolve(work, "Roboto-Regular.ttf"));
writeFileSync(resolve(work, "charset.txt"), String.fromCodePoint(...defaultRepertoire));
const generated = spawnSync("pnpm", ["dlx", "msdf-bmfont-xml@2.8.0", "-f", "json", "-o", "Roboto-msdf", "-i", "charset.txt", "-s", "64", "-r", "8", "-m", "1024,1024", "-d", "6", "-p", "1", "-b", "0", "-t", "msdf", "Roboto-Regular.ttf"], { cwd: work, stdio: "inherit" });
assert.equal(generated.status, 0, "Atlas generation failed");
const metrics = JSON.parse(readFileSync(resolve(work, "Roboto-Regular.json"), "utf8"));
assert.deepEqual(metrics.chars.map((glyph) => glyph.id).sort((a, b) => a - b), [...defaultRepertoire].sort((a, b) => a - b));
assert.equal(metrics.common.pages, 1, "Runtime needs a single atlas");
for (const glyph of metrics.chars) {
  assert.ok(glyph.index > 0, `Source has no glyph U+${glyph.id.toString(16).toUpperCase()}`);
  assert.ok(glyph.id === 32 || glyph.id === 160 || (glyph.width > 0 && glyph.height > 0), `Missing bitmap U+${glyph.id.toString(16).toUpperCase()}`);
}
for (const file of ["Roboto-Regular.json", "Roboto-msdf.png"]) {
  for (const destination of [root, resolve(root, "../../src/fonts")]) copyFileSync(resolve(work, file), resolve(destination, file));
  console.log(`${file}: ${createHash("sha256").update(readFileSync(resolve(work, file))).digest("hex")}`);
}
