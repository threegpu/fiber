// What check.mjs may call a clean typecheck. A tsc run that exits non-zero must either report an error
// in the example's own src (fail), or report only errors in library source (not scoped here), and a
// run that reports nothing recognisable did not typecheck anything (fail).
import assert from "node:assert/strict";
import { classifyTsc } from "./tsc-output.mjs";

const cases = [
  ["own error", "src/app/x.tsx(3,1): error TS2307: Cannot find module 'q'.", { own: 1, foreign: 0, unlocated: 0, ran: true }],
  ["library error only", "../../packages/fiber/src/a.ts(9,2): error TS2322: nope.", { own: 0, foreign: 1, unlocated: 0, ran: true }],
  ["unlocated error (bad tsconfig)", "error TS5083: Cannot read file '/x/does-not-exist.json'.", { own: 0, foreign: 0, unlocated: 1, ran: true }],
  ["tsc binary missing", "npm error npx canceled due to missing packages and no YES option: [\"typescript\"]\n", { own: 0, foreign: 0, unlocated: 0, ran: false }],
  ["empty output", "", { own: 0, foreign: 0, unlocated: 0, ran: false }],
  ["own and library", "src/a.ts(1,1): error TS1005: x\n../b/c.ts(2,2): error TS2304: y", { own: 1, foreign: 1, unlocated: 0, ran: true }],
];

for (const [name, out, want] of cases) {
  const got = classifyTsc(out);
  assert.deepEqual({ own: got.own.length, foreign: got.foreign, unlocated: got.unlocated.length, ran: got.ran }, want, name);
  console.log(`PASS  ${name}`);
}
