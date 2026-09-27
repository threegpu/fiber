import { test } from "node:test";
import assert from "node:assert/strict";
import { assertMutationFailure } from "./compositing-gate.mjs";

test("requires a failed process and a measured interior violation", () => {
  const evidence = { errors: [], results: [{ interiorMax: 27, rawMathMax: 27 }] };
  assert.doesNotThrow(() => assertMutationFailure(1, evidence, "element"));
  assert.throws(() => assertMutationFailure(0, evidence, "element"));
  assert.throws(() => assertMutationFailure(null, evidence, "element"));
});

test("rejects setup and browser failures without strict pixel evidence", () => {
  assert.throws(() => assertMutationFailure(1, { errors: [], results: [] }, "encoding"));
  assert.throws(() => assertMutationFailure(1, {
    errors: ["WebGPU device failed"], results: [{ interiorMax: 27 }],
  }, "encoding"));
  assert.throws(() => assertMutationFailure(1, {
    errors: [], results: [{ interiorMax: 1, rawMathMax: 1, edgeMax: 255 }],
  }, "orientation"));
});

test("exact controls reject one byte while ordinary interiors allow it", () => {
  assert.doesNotThrow(() => assertMutationFailure(1, {
    errors: [], results: [{ controlled: true, interiorMax: 1 }],
  }, "group"));
  assert.throws(() => assertMutationFailure(1, {
    errors: [], results: [{ interiorMax: 1 }],
  }, "group"));
});
