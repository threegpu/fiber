import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createElement, StrictMode } from "react";
import { act, create } from "react-test-renderer";
import * as THREE from "three/webgpu";
import { bakeImpostorAtlas, type ImpostorAtlas } from "./impostor";
import { ScatterImpostorCache } from "./scatter-impostor";
import { Scatter, SphereScatter, SCATTER_IMPOSTOR_TIER, placeSpecies, type ScatterSpecies } from "./scatter";
import type { ChunkDescriptor } from "./chunks";
import { DEFAULT_UNIFORM_BUFFER_LIMIT } from "./instance-capacity";
import { takeInstancedMesh, useRecycledInstancedMesh } from "./instance-mesh-pool";

vi.mock("./impostor", async (original) => ({
  ...await original<typeof import("./impostor")>(),
  bakeImpostorAtlas: vi.fn(),
}));
const scene = vi.hoisted(() => ({ renderer: {}, chunks: [] as ChunkDescriptor[] }));
vi.mock("@react-three/fiber", async (original) => ({
  ...await original<typeof import("@react-three/fiber")>(),
  useThree: (select: (state: { gl: unknown }) => unknown) => select({ gl: scene.renderer }),
}));
vi.mock("./chunks", async (original) => ({
  ...await original<typeof import("./chunks")>(),
  useChunkGrid: () => scene.chunks,
}));

beforeAll(() => { (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true; });
beforeEach(() => { vi.mocked(bakeImpostorAtlas).mockReset(); });

function speciesFixture(): ScatterSpecies {
  return {
    name: "tree", geometry: new THREE.BoxGeometry(2, 6, 2),
    material: [new THREE.MeshStandardNodeMaterial(), new THREE.MeshStandardNodeMaterial({ alphaTest: 0.4 })],
    density: 30, maxTier: 6, impostor: true, scale: [0.7, 1.3],
  };
}
function atlasFixture(): ImpostorAtlas {
  return {
    color: new THREE.Texture({ width: 2048, height: 2048 }), normal: new THREE.Texture(), depth: new THREE.Texture(),
    grid: 8, meta: { atlasSize: 2048, centre: new THREE.Vector3(1, 3, -2), radius: 4, halfExtent: 4.2 },
    dispose: vi.fn(),
  };
}
function deferredBake() {
  let resolve!: (atlas: ImpostorAtlas) => void;
  vi.mocked(bakeImpostorAtlas).mockReturnValue(new Promise((done) => { resolve = done; }));
  return resolve;
}
const renderer = () => scene.renderer as THREE.WebGPURenderer;

/**
 * The distinct InstancedMesh objects the batches have written matrices into. Each mount's layout effect writes to
 * ITS OWN ref'd mesh, so the set grows by one per mount and not at all for an in-place update. (react-test-renderer's
 * `.instance` calls createNodeMock on every read and returns a new object each time, so it cannot show a remount.)
 */
const trackers: Array<() => void> = [];
afterEach(() => { while (trackers.length) trackers.pop()!(); }); // a failed assertion must not leak the spy into the next test
function trackMeshes() {
  const touched = new Set<THREE.InstancedMesh>();
  const original = THREE.InstancedMesh.prototype.setMatrixAt;
  const spy = vi.spyOn(THREE.InstancedMesh.prototype, "setMatrixAt").mockImplementation(function (this: THREE.InstancedMesh, index: number, matrix: THREE.Matrix4) {
    touched.add(this);
    return original.call(this, index, matrix);
  });
  const restore = () => spy.mockRestore();
  trackers.push(restore);
  return { touched, restore };
}

describe("Scatter's renderer-bound impostor owner", () => {
  it("shares an in-flight and ready bake by species recipe, using the actual near geometry and material groups", async () => {
    const finish = deferredBake();
    const owner = new ScatterImpostorCache(renderer());
    const species = speciesFixture();
    const first = owner.request(species);
    // A new species/material-array wrapper and changed density do not rebake.
    const second = owner.request({ ...species, density: 500, material: [...species.material as THREE.Material[]] });
    expect(second).toBe(first);
    expect(owner.peek(species)).toBeUndefined();
    await Promise.resolve();
    expect(bakeImpostorAtlas).toHaveBeenCalledTimes(1);
    const [actualRenderer, source] = vi.mocked(bakeImpostorAtlas).mock.calls[0];
    expect(actualRenderer).toBe(renderer());
    expect((source as THREE.Mesh).geometry).toBe(species.geometry);
    expect((source as THREE.Mesh).material).toBe(species.material);
    expect(source.matrix.equals(new THREE.Matrix4())).toBe(true);
    finish(atlasFixture());
    const value = (await first)!;
    expect(await second).toBe(value);
    expect(await owner.request(species)).toBe(value);
    expect(owner.peek(species)).toBe(value);
    expect(bakeImpostorAtlas).toHaveBeenCalledTimes(1);
    expect(value.material.uniforms.parallaxScale.value).toBe(0);
    expect(value.material.uniforms.blendMode.value).toBe(0);
    const disposeMaterial = vi.spyOn(value.material, "dispose");
    const disposeGeometry = vi.spyOn(value.geometry, "dispose");
    const disposeSource = vi.spyOn(species.geometry, "dispose");
    owner.dispose(); owner.dispose();
    expect(value.atlas.dispose).toHaveBeenCalledTimes(1);
    expect(disposeMaterial).toHaveBeenCalledTimes(1);
    expect(disposeGeometry).toHaveBeenCalledTimes(1);
    expect(disposeSource).not.toHaveBeenCalled();
  });

  it("separates renderers and changed visual recipes; releases replaced recipes", async () => {
    vi.mocked(bakeImpostorAtlas).mockImplementation(async () => atlasFixture());
    const owner = new ScatterImpostorCache(renderer());
    const other = new ScatterImpostorCache({} as THREE.WebGPURenderer);
    const species = speciesFixture();
    const original = (await owner.request(species))!;
    expect(await other.request(species)).not.toBe(original);
    const replacement = { ...species, geometry: new THREE.BoxGeometry() };
    const replaced = (await owner.request(replacement))!;
    expect(replaced).not.toBe(original);
    const changedMaterial = { ...replacement, material: new THREE.MeshStandardNodeMaterial() };
    await owner.request(changedMaterial);
    changedMaterial.material.needsUpdate = true;
    await owner.request(changedMaterial);
    expect(bakeImpostorAtlas).toHaveBeenCalledTimes(5);
    owner.retain([changedMaterial]);
    expect(original.atlas.dispose).toHaveBeenCalledTimes(1);
    expect(replaced.atlas.dispose).toHaveBeenCalledTimes(1);
    expect(owner.peek(species)).toBeUndefined();
    owner.dispose(); other.dispose();
  });

  it("skips discarded owners and disposes late bake results after unload or recipe removal", async () => {
    const species = speciesFixture();
    const discarded = new ScatterImpostorCache(renderer());
    const skipped = discarded.request(species);
    discarded.dispose();
    expect(await skipped).toBeNull();
    expect(bakeImpostorAtlas).not.toHaveBeenCalled();
    for (const remove of [false, true]) {
      const finish = deferredBake();
      const owner = new ScatterImpostorCache(renderer());
      const pending = owner.request(species);
      await Promise.resolve();
      if (remove) owner.retain([]); else owner.dispose();
      const atlas = atlasFixture();
      finish(atlas);
      expect(await pending).toBeNull();
      expect(atlas.dispose).toHaveBeenCalledTimes(1);
      expect(owner.peek(species)).toBeUndefined();
      owner.dispose();
    }
  });

  it("caches a failed request instead of retrying with every far chunk", async () => {
    vi.mocked(bakeImpostorAtlas).mockRejectedValue(new Error("capture failed"));
    const owner = new ScatterImpostorCache(renderer());
    const species = speciesFixture();
    await expect(owner.request(species)).rejects.toThrow("capture failed");
    await expect(owner.request(species)).rejects.toThrow("capture failed");
    expect(bakeImpostorAtlas).toHaveBeenCalledTimes(1);
    expect(owner.peek(species)).toBeUndefined();
    owner.dispose();
  });
});

it("keeps thinning and maxTier filtering for species without impostors", async () => {
  const species = { ...speciesFixture(), impostor: false, maxTier: 1 };
  const provider = { heightAt: () => 0 };
  scene.chunks = [0, 1, 2].map((tier) => ({ key: `${tier},0`, cx: tier, cz: 0, tier, physics: false }));
  let root!: ReturnType<typeof create>;
  await act(async () => {
    root = create(createElement(Scatter, { species: [species], provider, getFocus: () => ({ x: 0, z: 0 }) }));
  });
  const batches = root.root.findAllByType("primitive");
  expect(batches).toHaveLength(2);
  batches.forEach((batch, tier) => {
    expect(batch.props.object.geometry).toBe(species.geometry);
    expect(batch.props.count).toBe(placeSpecies(species, provider, tier, 0, 64, tier).length);
    // Allocated above the uniform buffer limit so every batch shares one shader (see instance-capacity.ts).
    expect(batch.props.object.instanceMatrix.count * 64).toBeGreaterThan(DEFAULT_UNIFORM_BUFFER_LIMIT);
  });
  expect(bakeImpostorAtlas).not.toHaveBeenCalled();
  await act(async () => { root.unmount(); });
});

it("remounts far chunks at full density from one bake, preserves placements, and survives a tier crossing", async () => {
  const finish = deferredBake();
  const species = speciesFixture();
  const provider = { heightAt: (x: number, z: number) => 0.01 * x + 0.02 * z };
  scene.chunks = [
    { key: "0,0", cx: 0, cz: 0, tier: 0, physics: true },
    { key: "1,0", cx: 1, cz: 0, tier: SCATTER_IMPOSTOR_TIER, physics: false },
    { key: "2,0", cx: 2, cz: 0, tier: 5, physics: false },
  ];
  const props = { species: [species], provider, getFocus: () => ({ x: 0, z: 0 }), chunkSize: 64 };
  const element = () => createElement(StrictMode, null, createElement(Scatter, props));
  let root!: ReturnType<typeof create>;
  await act(async () => {
    root = create(element());
  });
  expect(bakeImpostorAtlas).toHaveBeenCalledTimes(1); // Including StrictMode's effect replay.
  const before = root.root.findAllByType("primitive");
  expect(before).toHaveLength(3);
  before.forEach((batch) => expect(batch.props.object.geometry).toBe(species.geometry));
  const atlas = atlasFixture();
  await act(async () => { finish(atlas); });
  const batches = root.root.findAllByType("primitive");
  expect(batches[0].props.object.geometry).toBe(species.geometry);
  const farGeometry = batches[1].props.object.geometry as THREE.PlaneGeometry;
  const farMaterial = batches[1].props.object.material as THREE.Material;
  expect(farGeometry).toBeInstanceOf(THREE.PlaneGeometry);
  expect(batches[2].props.object.geometry).toBe(farGeometry);
  expect(batches[2].props.object.material).toBe(farMaterial);
  const expectedLocal = new THREE.Matrix4().makeTranslation(atlas.meta.centre)
    .scale(new THREE.Vector3().setScalar(2 * atlas.meta.halfExtent));
  for (let chunk = 0; chunk < batches.length; chunk++) {
    const placements = placeSpecies(species, provider, chunk, 0, 64, 0);
    expect(placements.length).toBeGreaterThan(0);
    expect(batches[chunk].props.count).toBe(placements.length);
    // Every batch, near (ScatterBatch) and far (ImpostorBatch), is allocated above the uniform buffer limit.
    expect(batches[chunk].props.object.instanceMatrix.count * 64).toBeGreaterThan(DEFAULT_UNIFORM_BUFFER_LIMIT);
    if (chunk === 0) continue;
    expect(batches[chunk].props.frustumCulled).toBe(false);
    expect(batches[chunk].props.dispose).toBeNull();
    const mesh = batches[chunk].props.object as THREE.InstancedMesh;
    placements.forEach((placement, index) => {
      const actual = new THREE.Matrix4();
      mesh.getMatrixAt(index, actual);
      const expected = placement.clone().multiply(expectedLocal);
      expect(actual.elements).toEqual(Array.from(new Float32Array(expected.elements)));
      // The padded scale changes only the card, never the placed tree's centre.
      const centre = new THREE.Vector3().setFromMatrixPosition(actual);
      expect(centre.distanceTo(atlas.meta.centre.clone().applyMatrix4(placement))).toBeLessThan(1e-4);
    });
  }
  const disposeMaterial = vi.spyOn(farMaterial, "dispose");
  const tracker = trackMeshes();
  scene.chunks = scene.chunks.map((c) => ({ ...c, tier: c.cx === 1 ? 0 : SCATTER_IMPOSTOR_TIER }));
  await act(async () => { root.update(element()); });
  const afterCrossing = root.root.findAllByType("primitive");
  expect(afterCrossing[1].props.object.geometry).toBe(species.geometry);
  // ScatterStreaming keys each chunk by `${chunk}`, and each batch by its geometry. A change of representation
  // (full mesh <-> impostor card) must create a new host mesh instead of swapping geometry on a live WebGPU
  // mesh: chunk 0 (mesh to card) and chunk 1 (card to mesh). Impostor tier 5 -> SCATTER_IMPOSTOR_TIER draws the
  // same card geometry, so chunk 2 is updated in place: its one existing mesh, plus two fresh mounts that
  // StrictMode attaches twice each (1 + 2 x 2 = 5). Remounting every chunk would give 3 x 2 = 6. Not asserted as
  // an exact 5: how many times StrictMode re-attaches a ref in react-test-renderer is React's to change. The
  // strict guard is the thinning test below, which does not use StrictMode.
  expect(tracker.touched.size).toBeLessThan(6);
  tracker.restore();
  expect(bakeImpostorAtlas).toHaveBeenCalledTimes(1);
  expect(disposeMaterial).not.toHaveBeenCalled();
  await act(async () => { root.unmount(); });
  expect(disposeMaterial).toHaveBeenCalledTimes(1);
  expect(atlas.dispose).toHaveBeenCalledTimes(1);
});

describe("SphereScatter's batches share one shader like the flat path", () => {
  it("allocates every InstancedMesh above the uniform buffer limit and draws only its instances", () => {
    scene.chunks = [];
    const species = { ...speciesFixture(), impostor: false, material: new THREE.MeshStandardNodeMaterial() } as ScatterSpecies;
    let root!: ReturnType<typeof create>;
    act(() => {
      root = create(createElement(SphereScatter, {
        provider: { radius: 1e6, heightAt: () => 0 },
        speciesAt: () => [species],
        centre: [0, 1, 0],
        extent: 16,
        cellSize: 4,
        tiers: [1, 3],
      }));
    });
    const meshes = root.root.findAllByType("primitive");
    expect(meshes.length).toBeGreaterThan(0);
    for (const mesh of meshes) {
      expect(mesh.props.count).toBeGreaterThan(0);
      expect(mesh.props.count).toBeLessThanOrEqual(1024);
      expect(mesh.props.object.instanceMatrix.count).toBeGreaterThanOrEqual(mesh.props.count);
      expect(mesh.props.object.instanceMatrix.count * 64).toBeGreaterThan(DEFAULT_UNIFORM_BUFFER_LIMIT);
    }
  });
});

describe("Scatter keeps a live mesh across tier changes that do not change what is drawn", () => {
  const provider = { heightAt: (x: number, z: number) => 0.01 * x + 0.02 * z };
  const chunkSize = 64;
  const makeRoot = async (species: ScatterSpecies) => {
    const props = { species: [species], provider, getFocus: () => ({ x: 0, z: 0 }), chunkSize };
    const element = () => createElement(Scatter, props);
    let root!: ReturnType<typeof create>;
    await act(async () => {
      root = create(element());
    });
    return { root, element };
  };

  it("thins a plain species in place: same host mesh, same capacity, new count and matrices", async () => {
    const species = { ...speciesFixture(), impostor: false, maxTier: 6, density: 120 } as ScatterSpecies;
    const dense = placeSpecies(species, provider, 0, 0, chunkSize, 0);
    const thin = placeSpecies(species, provider, 0, 0, chunkSize, 2);
    // A guard on the fixture: the two tiers must really differ, or the test proves nothing.
    expect(thin.length).toBeGreaterThan(0);
    expect(thin.length).toBeLessThan(dense.length);

    scene.chunks = [{ key: "0,0", cx: 0, cz: 0, tier: 0, physics: true }];
    const tracker = trackMeshes();
    const { root, element } = await makeRoot(species);
    const before = root.root.findAllByType("primitive");
    expect(before).toHaveLength(1);
    expect(before[0].props.count).toBe(dense.length);
    expect(tracker.touched.size).toBe(1);
    const [host] = [...tracker.touched];
    const capacityBefore = before[0].props.object.instanceMatrix.count;

    scene.chunks = [{ key: "0,0", cx: 0, cz: 0, tier: 2, physics: true }];
    await act(async () => { root.update(element()); });
    const after = root.root.findAllByType("primitive");
    expect(after).toHaveLength(1);
    // The same mesh took the new matrices: nothing was unmounted, so nothing was created, uploaded or leaked.
    expect(tracker.touched.size).toBe(1);
    expect(after[0].props.object.instanceMatrix.count).toBe(capacityBefore);
    expect(after[0].props.count).toBe(thin.length);
    thin.forEach((placement, index) => {
      const actual = new THREE.Matrix4();
      host.getMatrixAt(index, actual);
      expect(actual.elements).toEqual(Array.from(new Float32Array(placement.elements)));
    });
    // The direction that can break: back to the dense tier. The count grows past what the mesh held, so the slots
    // [thin.length, dense.length) must be WRITTEN (a layout effect that did not re-run would leave identity
    // matrices there and draw those plants at the origin), and the buffer must be flagged for upload again.
    const versionThin = host.instanceMatrix.version;
    scene.chunks = [{ key: "0,0", cx: 0, cz: 0, tier: 0, physics: true }];
    await act(async () => { root.update(element()); });
    expect(root.root.findAllByType("primitive")[0].props.count).toBe(dense.length);
    expect(tracker.touched.size).toBe(1);
    expect(host.instanceMatrix.version).toBeGreaterThan(versionThin);
    dense.forEach((placement, index) => {
      const actual = new THREE.Matrix4();
      host.getMatrixAt(index, actual);
      expect(actual.elements).toEqual(Array.from(new Float32Array(placement.elements)));
    });
    tracker.restore();
    await act(async () => { root.unmount(); });
  });

  it("still remounts when the tier change swaps the geometry (mesh to impostor card)", async () => {
    const finish = deferredBake();
    const species = speciesFixture();
    scene.chunks = [{ key: "0,0", cx: 0, cz: 0, tier: 0, physics: true }];
    const tracker = trackMeshes();
    const { root, element } = await makeRoot(species);
    await act(async () => { finish(atlasFixture()); });
    expect(tracker.touched.size).toBe(1);
    scene.chunks = [{ key: "0,0", cx: 0, cz: 0, tier: SCATTER_IMPOSTOR_TIER, physics: false }];
    await act(async () => { root.update(element()); });
    const far = root.root.findAllByType("primitive")[0];
    expect(far.props.object.geometry).toBeInstanceOf(THREE.PlaneGeometry);
    // A different geometry is a different mesh: the near mesh was left behind, a card mesh was mounted.
    expect(tracker.touched.size).toBe(2);
    tracker.restore();
    await act(async () => { root.unmount(); });
  });
});

describe("Scatter recycles the meshes of chunks that stream out", () => {
  const provider = { heightAt: (x: number, z: number) => 0.01 * x + 0.02 * z };
  const chunkSize = 64;
  const plain = () => ({ ...speciesFixture(), impostor: false, maxTier: 6, density: 120 }) as ScatterSpecies;
  const chunk = (cx: number): ChunkDescriptor => ({ key: `${cx},0`, cx, cz: 0, tier: 0, physics: true });
  const mount = async (species: ScatterSpecies, strict: boolean) => {
    const props = { species: [species], provider, getFocus: () => ({ x: 0, z: 0 }), chunkSize };
    const element = () => strict ? createElement(StrictMode, null, createElement(Scatter, props)) : createElement(Scatter, props);
    let root!: ReturnType<typeof create>;
    await act(async () => { root = create(element()); });
    return { root, element };
  };
  const drawn = (root: ReturnType<typeof create>) => root.root.findAllByType("primitive").map((p) => p.props.object as THREE.InstancedMesh);

  it("gives a chunk that arrives the mesh a chunk that left just freed, so no new matrix buffer is made", async () => {
    scene.chunks = [chunk(0)];
    const tracker = trackMeshes();
    const { root, element } = await mount(plain(), false);
    expect(drawn(root)).toHaveLength(1);
    expect(tracker.touched.size).toBe(1);
    const [first] = drawn(root);

    scene.chunks = [chunk(1)];
    await act(async () => { root.update(element()); });
    const [second] = drawn(root);
    // Chunk 1 has its own placements; the guard is that the reused mesh now holds THEM (react-test-renderer
    // applies no primitive props, so `count` is not checked here; the real-GPU probe covers it).
    const placements = placeSpecies(plain(), provider, 1, 0, chunkSize, 0);
    expect(placements.length).toBeGreaterThan(0);
    const written = new THREE.Matrix4();
    second.getMatrixAt(0, written);
    expect(written.elements).toEqual(Array.from(new Float32Array(placements[0].elements)));
    expect(second).toBe(first);
    expect(tracker.touched.size).toBe(1);
    tracker.restore();
    await act(async () => { root.unmount(); });
  });

  it("never lets two live chunks share a mesh, with StrictMode running every effect twice", async () => {
    scene.chunks = [chunk(0), chunk(1)];
    const tracker = trackMeshes();
    const { root, element } = await mount(plain(), true);
    const live = drawn(root);
    expect(live).toHaveLength(2);
    expect(new Set(live).size).toBe(2);
    expect(tracker.touched.size).toBe(2);

    // One leaves, a third arrives: it may take the freed mesh, never the one still on screen.
    const stays = live[1];
    scene.chunks = [chunk(1), chunk(2)];
    await act(async () => { root.update(element()); });
    const after = drawn(root);
    expect(after).toHaveLength(2);
    expect(new Set(after).size).toBe(2);
    expect(after).toContain(stays);
    expect(tracker.touched.size).toBe(2);
    tracker.restore();
    await act(async () => { root.unmount(); });
  });

  it("never returns a released mesh while its capacity changes, and frees it for the next holder", async () => {
    const geometry = new THREE.BoxGeometry(1, 1, 1);
    const material = new THREE.MeshBasicNodeMaterial();
    const seen: Array<{ capacity: number; mesh: THREE.InstancedMesh | null }> = [];
    const Probe = ({ capacity }: { capacity: number }) => {
      const mesh = useRecycledInstancedMesh(geometry, material, capacity);
      seen.push({ capacity, mesh });
      return null;
    };
    let root!: ReturnType<typeof create>;
    await act(async () => { root = create(createElement(Probe, { capacity: 1025 })); });
    const small = seen.at(-1)!.mesh!;
    expect(small.instanceMatrix.count).toBe(1025);
    await act(async () => { root.update(createElement(Probe, { capacity: 2000 })); });
    const large = seen.at(-1)!.mesh!;
    expect(large.instanceMatrix.count).toBe(2000);
    expect(large).not.toBe(small);
    // Between the capacity change and the new mesh, a render got null, never the mesh that was just released.
    for (const { capacity, mesh } of seen) if (mesh) expect(mesh.instanceMatrix.count).toBe(capacity);
    expect(seen.some((entry) => entry.capacity === 2000 && entry.mesh === null)).toBe(true);
    expect(takeInstancedMesh(scene.renderer, geometry, material, 1025)).toBe(small);
    // The same for a new geometry: one render of nothing, then a mesh built on that geometry.
    const swaps: Array<{ g: THREE.BufferGeometry; mesh: THREE.InstancedMesh | null }> = [];
    const other = new THREE.BoxGeometry(2, 2, 2);
    const Swap = ({ g }: { g: THREE.BufferGeometry }) => {
      const mesh = useRecycledInstancedMesh(g, material, 2000);
      swaps.push({ g, mesh });
      return null;
    };
    await act(async () => { root.update(createElement(Swap, { g: geometry })); });
    await act(async () => { root.update(createElement(Swap, { g: other })); });
    expect(swaps.at(-1)!.mesh!.geometry).toBe(other);
    // Every render got a mesh built on the geometry it asked for, or nothing: never the one just released.
    for (const { g, mesh } of swaps) if (mesh) expect(mesh.geometry).toBe(g);
    expect(swaps.some((entry) => entry.g === other && entry.mesh === null)).toBe(true);
    await act(async () => { root.unmount(); });
    expect(takeInstancedMesh(scene.renderer, geometry, material, 2000)).toBe(large);
  });
});
