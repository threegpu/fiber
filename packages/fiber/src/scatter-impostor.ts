import * as THREE from "three/webgpu";
import { bakeImpostorAtlas, impostorMaterial, type ImpostorAtlas } from "./impostor";
import type { ScatterSpecies } from "./scatter";

export interface ScatterImpostor {
  atlas: ImpostorAtlas;
  material: ReturnType<typeof impostorMaterial>;
  geometry: THREE.PlaneGeometry;
  /** Convert a root placement into the padded card's centre and size. */
  localMatrix: THREE.Matrix4;
  dispose(): void;
}

// Array identity and placement parameters are not part of the visual recipe.
// Replace geometry/materials (or mark a material needsUpdate) to request a new
// bake. Live wind uniforms do not invalidate a static snapshot every frame.
export function scatterImpostorRecipeKey(species: ScatterSpecies): string {
  const materials = Array.isArray(species.material) ? species.material : [species.material];
  return JSON.stringify([species.name, species.geometry.uuid, materials.map((m) => [m.uuid, m.version])]);
}

interface Entry {
  promise: Promise<ScatterImpostor | null>;
  value?: ScatterImpostor;
}

/** One Scatter owner's cache, bound to exactly one renderer for its lifetime. */
export class ScatterImpostorCache {
  private entries = new Map<string, Entry>();
  private disposed = false;

  constructor(readonly renderer: THREE.WebGPURenderer) {}

  peek(species: ScatterSpecies): ScatterImpostor | undefined {
    return this.entries.get(scatterImpostorRecipeKey(species))?.value;
  }

  request(species: ScatterSpecies): Promise<ScatterImpostor | null> {
    if (this.disposed) return Promise.resolve(null);
    const key = scatterImpostorRecipeKey(species);
    const existing = this.entries.get(key);
    if (existing) return existing.promise;

    const entry: Entry = { promise: Promise.resolve(null) };
    this.entries.set(key, entry);
    // Defer work until after effect setup. An owner discarded by StrictMode
    // never starts a bake. Cache the promise before starting any GPU work.
    entry.promise = Promise.resolve().then(async () => {
      const current = () => !this.disposed && this.entries.get(key) === entry;
      if (!current()) return null;
      // Borrow the actual near geometry and its complete material groups.
      // bakeImpostorAtlas clones the mesh and owns only its capture resources.
      const source = new THREE.Mesh(species.geometry, species.material);
      const atlas = await bakeImpostorAtlas(this.renderer, source);
      if (!current()) { atlas.dispose(); return null; }
      let material: ReturnType<typeof impostorMaterial> | undefined;
      let geometry: THREE.PlaneGeometry | undefined;
      try {
        material = impostorMaterial(atlas, { instanced: true });
        geometry = new THREE.PlaneGeometry(1, 1);
        const extent = 2 * atlas.meta.halfExtent;
        const localMatrix = new THREE.Matrix4().makeTranslation(atlas.meta.centre)
          .scale(new THREE.Vector3(extent, extent, extent));
        const ownedMaterial = material, ownedGeometry = geometry;
        entry.value = {
          atlas, material, geometry, localMatrix,
          dispose() { ownedMaterial.dispose(); ownedGeometry.dispose(); atlas.dispose(); },
        };
        return entry.value;
      } catch (error) {
        material?.dispose(); geometry?.dispose(); atlas.dispose();
        throw error;
      }
    });
    return entry.promise;
  }

  /** Evict removed/replaced recipes; pending results dispose themselves. */
  retain(species: ScatterSpecies[]): void {
    const keys = new Set(species.map(scatterImpostorRecipeKey));
    for (const [key, entry] of this.entries) {
      if (keys.has(key)) continue;
      this.entries.delete(key);
      entry.value?.dispose();
    }
  }

  dispose(): void {
    this.disposed = true;
    for (const entry of this.entries.values()) entry.value?.dispose();
    this.entries.clear();
  }
}
