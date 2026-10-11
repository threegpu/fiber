import assert from "node:assert/strict";
import { test } from "node:test";
import { assertViewportSize } from "./twin-viewport.mjs";

test("rejects the scatterplot's former aspect-fitted CSS viewport", () => {
  assert.throws(() => assertViewportSize("GPU CSS bounds", { width: 400, height: 258.609375 }, 400, 300), /GPU CSS bounds: expected 400x300/);
});

test("rejects screenshot dimensions that differ from the nominal viewport", () => {
  assert.throws(() => assertViewportSize("screenshot", { width: 400, height: 259 }, 400, 300), /screenshot: expected 400x300/);
});

test("accepts only the exact nominal size without rounding", () => {
  assertViewportSize("surface", { width: 400, height: 300 }, 400, 300);
  assert.throws(() => assertViewportSize("surface", { width: 400, height: 299.999 }, 400, 300));
});
