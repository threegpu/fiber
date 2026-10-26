import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
import sharp from "sharp";

const rgba = async (image) => sharp(Buffer.from(image.split(",")[1], "base64")).ensureAlpha().raw().toBuffer();
export async function checkPlacement(page, kind, artifacts) {
  const rows = await page.evaluate((kind) => window.d3PlacementProof(kind), kind);
  const results = [];
  for (const row of rows) {
    const actual = await rgba(row.actual), expected = await rgba(row.expected), unplaced = await rgba(row.unplaced);
    let max = 0, changed = 0, moved = 0;
    for (let i = 0; i < actual.length; i += 4) {
      let different = false;
      for (let c = 0; c < 4; c++) { const delta = Math.abs(actual[i + c] - expected[i + c]); max = Math.max(max, delta); different ||= delta !== 0; }
      if (different) changed++;
      if (actual.subarray(i, i + 4).some((v, c) => v !== unplaced[i + c])) moved++;
    }
    results.push({ kind, value: row.value, dpr: row.dpr, max, changed, moved });
  }
  writeFileSync(resolve(artifacts, `placement-${kind}.json`), JSON.stringify(results, null, 2));
  console.log(JSON.stringify({ placement: kind, results }));
  for (const row of results) {
    const identity = row.value.x === 0 && row.value.y === 0 && row.value.scale === 1;
    if (!identity) assert.ok(row.moved > 0, `placement ignored: ${JSON.stringify(row)}`);
    assert.equal(row.max, 0, `placement differs from baked transform: ${JSON.stringify(row)}`);
  }
}
