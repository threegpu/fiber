import { describe, expect, it } from "vitest";
import { DEFAULT_UNIFORM_BUFFER_LIMIT, MAX_SHARED_CAPACITY, instanceCapacity, uniformBufferLimitOf } from "./instance-capacity";

// three's rule (nodes/accessors/Instance.js, createInstanceMatrixNode): matrixCount * 16 * 4 bytes at or under the
// device's uniform buffer limit takes the UNIFORM BUFFER path, which bakes a per-mesh `NodeBuffer_<id>` into the
// shader source (one program per mesh); above it, the instanced-attribute path, whose source is shared.
const usesUniformBuffer = (capacity: number, limit: number) => capacity * 16 * 4 <= limit;

describe("instanceCapacity", () => {
  it("lifts every small batch above the uniform buffer limit so meshes share one shader", () => {
    for (const limit of [16384, DEFAULT_UNIFORM_BUFFER_LIMIT, 1 << 19]) {
      for (const count of [0, 1, 3, 100, 1023, 1024, 1025, limit / 64 - 1, limit / 64, limit / 64 + 1]) {
        expect(usesUniformBuffer(instanceCapacity(count, limit), limit), `count ${count}, limit ${limit}`).toBe(false);
      }
    }
  });

  it("is the smallest such capacity, and never less than the instances asked for", () => {
    expect(instanceCapacity(0)).toBe(1025);
    expect(instanceCapacity(3)).toBe(1025);
    expect(instanceCapacity(1024)).toBe(1025);
    expect(instanceCapacity(1025)).toBe(1025);
    expect(instanceCapacity(5000)).toBe(5000);
    expect(instanceCapacity(10, 16384)).toBe(257);
  });

  it("never allocates more than MAX_SHARED_CAPACITY matrices to buy shader sharing", () => {
    // A device that reports a huge uniform limit would need limit / 64 matrices (1 GiB: 16.7 million, 1 GiB per mesh).
    // Past the ceiling the batch keeps its own size and its own shader, which is the old behaviour, not a new cost.
    expect(MAX_SHARED_CAPACITY).toBe(16384);
    expect(instanceCapacity(10, 1 << 20)).toBe(10); // would need 16385 matrices
    expect(instanceCapacity(10, 1 << 30)).toBe(10);
    expect(instanceCapacity(10, 4 * 2 ** 30)).toBe(10);
    expect(instanceCapacity(5000, 1 << 30)).toBe(5000);
    expect(instanceCapacity(10, MAX_SHARED_CAPACITY * 64 - 64)).toBe(MAX_SHARED_CAPACITY);
    expect(instanceCapacity(10, MAX_SHARED_CAPACITY * 64)).toBe(10);
  });

  it("falls back to the default limit for a missing or nonsense limit", () => {
    for (const limit of [undefined, Number.NaN, 0, -5, Number.POSITIVE_INFINITY]) expect(instanceCapacity(3, limit as number)).toBe(1025);
  });
});

describe("uniformBufferLimitOf", () => {
  it("reads the limit three itself uses, renderer.backend.capabilities.getUniformBufferLimit()", () => {
    const gl = { backend: { capabilities: { getUniformBufferLimit() { return this === gl.backend.capabilities ? 262144 : -1; } } } };
    expect(uniformBufferLimitOf(gl)).toBe(262144);
  });

  it("is the default when three throws because the device does not exist yet", () => {
    const gl = { backend: { capabilities: { getUniformBufferLimit(): number { throw new TypeError("Cannot read properties of undefined (reading 'limits')"); } } } };
    expect(uniformBufferLimitOf(gl)).toBe(DEFAULT_UNIFORM_BUFFER_LIMIT);
  });

  it("is the default when the renderer has no backend (a WebGL fallback, a test double, no renderer yet)", () => {
    expect(uniformBufferLimitOf(undefined)).toBe(DEFAULT_UNIFORM_BUFFER_LIMIT);
    expect(uniformBufferLimitOf({})).toBe(DEFAULT_UNIFORM_BUFFER_LIMIT);
    expect(uniformBufferLimitOf({ backend: {} })).toBe(DEFAULT_UNIFORM_BUFFER_LIMIT);
    expect(uniformBufferLimitOf({ backend: { capabilities: { getUniformBufferLimit: () => "big" } } })).toBe(DEFAULT_UNIFORM_BUFFER_LIMIT);
  });
});
