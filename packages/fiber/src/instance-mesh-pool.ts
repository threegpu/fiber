import { useLayoutEffect, useState } from "react";
import { useThree } from "@react-three/fiber";
import * as THREE from "three/webgpu";

/**
 * Scatter batches borrow their InstancedMesh from here instead of making one per mount.
 *
 * three uploads a mesh's instance matrices (64 KB at the shared capacity, see instance-capacity.ts) the first
 * time it draws, and never frees that buffer when the mesh leaves the scene: the buffer is keyed by objects
 * inside three that app code cannot reach, and only a geometry dispose reaches them (and species geometry is
 * shared). A chunk that streams out and another that streams in used to cost one new upload each, forever:
 * /world made 815 of them in 30 s and freed none. A mesh that is handed back and reused is uploaded once, so
 * the buffers made track the most meshes alive at once, not how many chunks have streamed by.
 */
type Material = THREE.Material | THREE.Material[];

const pools = new WeakMap<object, WeakMap<THREE.BufferGeometry, WeakMap<Material, Map<number, THREE.InstancedMesh[]>>>>();
/** Where a mesh goes back to, and whether it is waiting there. */
const homes = new WeakMap<THREE.InstancedMesh, { free: THREE.InstancedMesh[]; waiting: boolean }>();

function freeList(gl: object, geometry: THREE.BufferGeometry, material: Material, capacity: number): THREE.InstancedMesh[] {
  let byGeometry = pools.get(gl);
  if (!byGeometry) pools.set(gl, (byGeometry = new WeakMap()));
  let byMaterial = byGeometry.get(geometry);
  if (!byMaterial) byGeometry.set(geometry, (byMaterial = new WeakMap()));
  let byCapacity = byMaterial.get(material);
  if (!byCapacity) byMaterial.set(material, (byCapacity = new Map()));
  let list = byCapacity.get(capacity);
  if (!list) byCapacity.set(capacity, (list = []));
  return list;
}

/** A mesh nobody else holds: a released one if there is one, else a new one. `release` hands it back. */
export function takeInstancedMesh(gl: object, geometry: THREE.BufferGeometry, material: Material, capacity: number): THREE.InstancedMesh {
  const free = freeList(gl, geometry, material, capacity);
  const mesh = free.pop() ?? new THREE.InstancedMesh(geometry, material, capacity);
  homes.set(mesh, { free, waiting: false });
  // What the last holder left behind. The matrices stay: the next holder writes the ones it draws.
  mesh.count = capacity;
  mesh.visible = true; // Suspense hides a subtree's meshes before its cleanups hand them back
  mesh.position.set(0, 0, 0);
  mesh.boundingSphere = null;
  mesh.boundingBox = null;
  return mesh;
}

export function releaseInstancedMesh(mesh: THREE.InstancedMesh): void {
  const home = homes.get(mesh);
  if (!home || home.waiting) return;
  home.waiting = true;
  home.free.push(mesh);
}

/**
 * A mesh for the life of the calling component, or null on the first render: it is taken in a layout effect
 * (so a render React throws away takes nothing) and the component renders again before paint. Render it with
 * `<primitive object={mesh} dispose={null} />`. It is released on unmount and when the geometry, material or
 * capacity changes; StrictMode's cleanup-then-effect on a live component releases it and takes it straight back.
 */
export function useRecycledInstancedMesh(geometry: THREE.BufferGeometry, material: Material, capacity: number): THREE.InstancedMesh | null {
  const gl = useThree((state) => state.gl) as unknown as object;
  const [held, setHeld] = useState<THREE.InstancedMesh | null>(null);
  useLayoutEffect(() => {
    const mesh = takeInstancedMesh(gl, geometry, material, capacity);
    setHeld(mesh);
    return () => releaseInstancedMesh(mesh);
  }, [gl, geometry, material, capacity]);
  // After a key change `held` is the mesh just released, for one render: a stale mesh may be someone else's now.
  const fits = held && held.geometry === geometry && held.material === material && held.instanceMatrix.count === capacity;
  return fits ? held : null;
}
