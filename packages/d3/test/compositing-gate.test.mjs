import { test } from "node:test";
import assert from "node:assert/strict";
import { assertMutationFailure } from "./compositing-gate.mjs";

const evidence = (mutation, results, extra = {}) => ({
  mutation, mutationApplied: true, errors: [], failure: { kind: "pixel" }, results, ...extra,
});

test("requires a failed process and a measured interior violation", () => {
  const result = evidence("element", [{ interiorMax: 27, rawMathMax: 27 }]);
  assert.doesNotThrow(() => assertMutationFailure(1, result, "element"));
  assert.throws(() => assertMutationFailure(0, result, "element"));
  assert.throws(() => assertMutationFailure(null, result, "element"));
});

test("rejects setup and browser failures without strict pixel evidence", () => {
  assert.throws(() => assertMutationFailure(1, evidence("encoding", []), "encoding"));
  assert.throws(() => assertMutationFailure(1, evidence("encoding", [{ interiorMax: 27 }], {
    errors: ["WebGPU device failed"],
  }), "encoding"));
  assert.throws(() => assertMutationFailure(1, evidence("orientation", [
    { interiorMax: 1, rawMathMax: 1, edgeMax: 255 },
  ]), "orientation"));
});

test("exact controls reject one byte while ordinary interiors allow it", () => {
  assert.doesNotThrow(() => assertMutationFailure(1, evidence("group", [
    { controlled: true, interiorMax: 1 },
  ]), "group"));
  assert.throws(() => assertMutationFailure(1, evidence("group", [{ interiorMax: 1 }]), "group"));
});

test("accepts measured reuse interiors before the strict scene rows run", () => {
  assert.doesNotThrow(() => assertMutationFailure(1, evidence("group", [
    { reusedOpacityTarget: true, stage: "initial", interiorMax: 191, maxDifference: 191 },
  ]), "group"));
  assert.throws(() => assertMutationFailure(1, evidence("group", [
    { reusedOpacityTarget: true, stage: "initial", maxDifference: 191 },
  ]), "group"));
});

test("rejects wrong, unapplied, or setup-failed mutations despite old pixel evidence", () => {
  const rows = [{ interiorMax: 191 }];
  assert.throws(() => assertMutationFailure(1, evidence("element", rows), "group"));
  assert.throws(() => assertMutationFailure(1, evidence("group", rows, { mutationApplied: false }), "group"));
  assert.throws(() => assertMutationFailure(1, evidence("group", rows, { failure: { kind: "execution" } }), "group"));
  assert.throws(() => assertMutationFailure(1, evidence("group", rows, { failure: undefined }), "group"));
});
