import assert from "node:assert/strict";
import { isNotebookFixture, notebookNeedsArrowFont } from "../src/lib/d3-notebook-fixture";

let failures = 0;
for (const slug of ["constructor", "__proto__", "toString", "hasOwnProperty", "valueOf"]) {
  const fixture = `notebook:${slug}`;
  try {
    assert.doesNotThrow(() => {
      assert.equal(isNotebookFixture(fixture), false);
      assert.equal(notebookNeedsArrowFont(fixture), false);
    });
    console.log(`PASS  inherited slug ${slug} is unknown and needs no arrow font`);
  } catch (error) {
    failures++;
    console.error(`FAIL  inherited slug ${slug}: ${error instanceof Error ? error.message : error}`);
  }
}
assert.equal(isNotebookFixture("notebook:d3__bar-chart__2"), true);
console.log("PASS  a vendored notebook slug is recognized");
if (failures > 0) process.exit(1);
