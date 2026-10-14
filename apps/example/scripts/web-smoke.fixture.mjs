// Where the web smoke is lenient, and where it is not. A canvas that vanished because the environment's
// WebGPU could not run the scene is a SKIP (printed, never a pass). Everything a layout bug produces fails.
import assert from "node:assert/strict";
import { verdict } from "./web-smoke.mjs";

const box = (width, height, left = 0, top = 0) => ({ left, top, right: left + width, bottom: top + height, width, height });

const gpu = ["console: RangeError: Failed to execute 'createBuffer' on 'GPUDevice': createBuffer failed, size (288) is too large for the implementation when mappedAtCreation == true"];
const otherGpu = ["console: Error: WebGPURenderer: Invalid blending: 99"];

const cases = [
  ["sized canvas, nothing else", { route: "/sky", rect: box(1280, 736) }, "ok"],
  ["flex: 0 wrapper 928x0 stays a failure, even with the known error on the page", { route: "/water", rect: box(928, 0), problems: gpu }, "fail"],
  ["canvas never appeared", { route: "/water", error: "no canvas in 40 s" }, "fail"],
  ["canvas never appeared, with the known error", { route: "/water", error: "no canvas in 40 s", problems: gpu }, "fail"],
  ["canvas vanished, page reported nothing", { route: "/water", problems: [] }, "fail"],
  ["canvas vanished, an unrelated page error", { route: "/water", problems: ["pageerror: x is not a function"] }, "fail"],
  ["canvas vanished after a different WebGPU error (a scene bug), even on /water", { route: "/water", problems: otherGpu }, "fail"],
  ["canvas vanished after the known error on a route that is not allowlisted", { route: "/sky", problems: gpu }, "fail"],
  ["canvas vanished after the known error on /water: skipped, not failed", { route: "/water", problems: gpu }, "skip"],
  ["HUD over the panel", { route: "/sky", rect: box(1280, 736), hud: box(100, 90, 1140, 72), panel: box(260, 736, 1020, 64) }, "fail"],
  ["HUD clear of the panel", { route: "/sky", rect: box(1280, 736), hud: box(100, 90, 8, 600), panel: box(260, 736, 1020, 64) }, "ok"],
];

for (const [name, row, want] of cases) {
  assert.equal(verdict(row), want, name);
  console.log(`PASS  ${name}`);
}
