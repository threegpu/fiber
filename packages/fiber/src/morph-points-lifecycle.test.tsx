import React, { Activity, StrictMode } from "react";
import { act, create } from "react-test-renderer";
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import { InstancedBufferGeometry, SpriteNodeMaterial } from "three/webgpu";
import { MorphPoints } from "./morph-points";

// React runs the real component and resources; only the Canvas frame subscription is absent.
vi.mock("@react-three/fiber", () => ({ useFrame: () => {} }));
beforeAll(() => {
  (
    globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true;
});

it("releases GPU resources again after an Activity hide/show reuses its geometry", async () => {
  const geometries = vi.spyOn(InstancedBufferGeometry.prototype, "dispose");
  const materials = vi.spyOn(SpriteNodeMaterial.prototype, "dispose");
  const from = new Float32Array([-1, 0, 0, 1, 0, 0]);
  const to = new Float32Array([0, -1, 0, 0, 1, 0]);
  const app = (mode: "visible" | "hidden") => (
    <Activity mode={mode}>
      <MorphPoints from={from} to={to} />
    </Activity>
  );
  let root!: ReturnType<typeof create>;
  await act(async () => {
    root = create(app("visible"));
  });
  const first = root.root.findByType("mesh").props;
  await act(async () => root.update(app("hidden")));
  expect(
    geometries.mock.contexts.filter((item) => item === first.geometry),
  ).toHaveLength(1);
  await act(async () => root.update(app("visible")));
  expect(root.root.findByType("mesh").props.geometry).toBe(first.geometry);
  await act(async () => root.unmount());
  expect(
    geometries.mock.contexts.filter((item) => item === first.geometry),
  ).toHaveLength(2);
  expect(
    materials.mock.contexts.filter((item) => item === first.material),
  ).toHaveLength(2);
});
afterEach(() => vi.restoreAllMocks());

it("StrictMode keeps live resources; a data change replaces the mesh and frees both old resources", async () => {
  const geometries = vi.spyOn(InstancedBufferGeometry.prototype, "dispose");
  const materials = vi.spyOn(SpriteNodeMaterial.prototype, "dispose");
  const from = new Float32Array([-1, 0, 0, 1, 0, 0]);
  const to = new Float32Array([0, -1, 0, 0, 1, 0]);
  let root!: ReturnType<typeof create>;
  await act(async () => {
    root = create(
      <StrictMode>
        <MorphPoints from={from} to={to} />
      </StrictMode>,
    );
  });
  const first = root.root.findByType("mesh").props;
  expect(first.geometry.instanceCount).toBe(2);
  expect(geometries.mock.contexts).not.toContain(first.geometry);
  expect(materials.mock.contexts).not.toContain(first.material);

  await act(async () =>
    root.update(
      <StrictMode>
        <MorphPoints from={from} to={to} progress={1} />
      </StrictMode>,
    ),
  );
  expect(root.root.findByType("mesh").props.geometry).toBe(first.geometry);
  expect(geometries.mock.contexts).not.toContain(first.geometry);

  await act(async () =>
    root.update(
      <StrictMode>
        <MorphPoints from={from.slice()} to={to} />
      </StrictMode>,
    ),
  );
  const second = root.root.findByType("mesh").props;
  expect(second.geometry).not.toBe(first.geometry);
  expect(
    geometries.mock.contexts.filter((geometry) => geometry === first.geometry),
  ).toHaveLength(1);
  expect(
    materials.mock.contexts.filter((material) => material === first.material),
  ).toHaveLength(1);
  expect(geometries.mock.contexts).not.toContain(second.geometry);

  await act(async () => root.unmount());
  expect(
    geometries.mock.contexts.filter((geometry) => geometry === second.geometry),
  ).toHaveLength(1);
  expect(
    materials.mock.contexts.filter((material) => material === second.material),
  ).toHaveLength(1);
});
