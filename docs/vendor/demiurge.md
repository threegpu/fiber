# Demiurge — Procedural Planet Generation (WebGPU)

> Author: Owen Yuwono (owenyuwono). License: MIT.
> Stack: Three.js WebGPU + TypeScript, Vite. WebGPU required.

## What It Is

A seamless orbit-to-surface procedural planet. 500 km radius, 12 km relief.
Terrain is a pure function of `(seed, position)` — no heightmap, no authored
terrain. The simulation chain: tectonic plates -> uplift -> erosion -> climate
-> biomes -> wind -> weather -> clouds. Every landform is a consequence of
that chain.

This is the JavaScript sibling of Minos (Rust/Vulkan). They share the same
planet generation logic, golden-vector gated for byte-exact determinism.

---

## Architecture

### Simulation Chain

```
Tectonics  ->  plate boundaries, uplift forcing, volcanic arcs, rock hardness
Erosion    ->  stream-power (E = K·Q^m·S^n), lake filling, hardness modulation
Climate    ->  temperature, moisture, baked wind field (3-cell + Coriolis + vortex)
Process    ->  glacial, aeolian, karst weathering blended continuously
```

### Terrain LOD

Cube-sphere quadtree of 32x32 heightfield chunks. Screen-space-error
selection: split when projected size exceeds `resolution * targetTriPx`.
Frustum culling (dilated ~1 chunk). Skirts hide LOD cracks.

### Web Worker Meshing (Key Perf System)

Chunk meshing runs on N = `hardwareConcurrency - 1` workers. The terrain
function is ONE shared factory (`terrainSampler.ts`) — never forked.
Tectonics/climate bake once on main thread, shipped to workers via
`toBaked/fromBaked` (Object.create pattern — explicit scratch field init).

**Determinism is the contract**: worker output must be byte-identical to
main thread or chunk seams crack.

---

## Key Techniques

### 1. Tectonic Plates

- Voronoi plate cells on a cube-sphere grid.
- Plate boundaries: convergent, divergent, transform.
- Uplift forcing from convergence + volcanic arcs + hotspots.
- **Rock hardness field**: 4-term blend (crust age + arc proximity +
  crust type + FBM), with composition-scaled contrast.

### 2. Stream-Power Erosion

- `E = K · Q^m · S^n` on a 256^2 cube grid.
- Lake filling (depression filling).
- Hardness-modulated erodibility: hard rock -> ridges/mesas,
  soft rock -> basins/badlands.
- `EROSION_RES` fixed at 256 (512+ froze main thread).

### 3. Climate System

- Temperature from latitude + altitude.
- Moisture from wind-driven precipitation (rain shadow upwind).
- **Baked wind field**: 3-cell zonal circulation + Coriolis tilt +
  pressure-vortex swirls (Gaussian highs ~30°, lows ~60°).
- Equatorial doldrums taper.
- Transient weather layer (visualization-only): vortex drift +
  curl-noise eddies.

### 4. Process Palette (Weathering)

Continuous smoothstep-weighted blends, no mode switches:

| Process | Conditions | Effect |
|---------|-----------|--------|
| Fluvial | Baseline | Standard stream erosion |
| Glacial | Cold + elevated | Cirque/trough shapes |
| Aeolian | Windy + arid | Wind-aligned dunes |
| Karst | Wet + soluble rock | Dissolution sinkholes |

### 5. Volumetric Clouds

Full raymarched cloud layer through a spherical annulus:

- **Density**: Perlin-Worley (2-octave inverted Worley + Perlin FBM,
  blended by `uBillow`). Nubis remap-from-edge erosion.
- **Motion**: great-circle advection along baked wind field.
- **Coverage**: domain-warped weather map + latitude circulation bands +
  regional moisture/convergence. Three drivers sum into threshold.
- **Lighting**: dual-lobe Henyey-Greenstein (forward silver lining +
  weak back lobe). Multi-octave "multiscatter" Beer (Wrenninge/Hillaire).
  Beer-powder for dark edges. Altitude-graded ambient.
- **Performance**: empty-space skipping (bigStep scout + refined fine march).
  Distance LOD (48 steps close, 8 from orbit). Blue-noise dither.
  Optional half-res offscreen pass.

### 6. Atmospheric Scattering

- Blue glow at planet limb from orbit.
- Blue sky from surface (in-scattering).
- Per-channel Rayleigh reddening for sunrise/sunset.
- Sky floor (isotropic multiple-scattering approximation).
- Day/night fade.

### 7. Wind Visualization

- **Arrow overlay**: bearing-hue colored, animates with transient weather.
- **Streakline flow**: 8000 advected particles with ribbon trails,
  camera-cap LOD (visible hemisphere only). Great-circle advection
  along static mean wind.

---

## What Extracts Into the Library

### Immediately Useful

1. **Tectonic plate generation** — deterministic Voronoi plates with
   convergent/divergent boundaries, uplift forcing, and rock hardness.
   A complete planet geology pipeline.

2. **Stream-power erosion** — physically-based erosion with hardness
   modulation. Produces realistic mountain ranges and river valleys.

3. **Climate simulation** — latitude + altitude + wind-driven precipitation
   with rain shadow. Three-cell circulation + Coriolis + pressure vortices.

4. **Volumetric cloud techniques** — Perlin-Worley density, domain-warped
   weather maps, multi-octave Beer lighting, great-circle advection.

### Future Extraction

5. **Cube-sphere LOD system** — screen-space-error quadtree with worker-pool
   meshing. Our voxel terrain uses a different LOD approach; the
   screen-space error metric could inform it.

6. **Process palette** — continuous weathering blend (glacial/aeolian/karst)
   driven by climate. Produces varied terrain character from one heightfield.

7. **Wind field** — baked 3-cell + Coriolis + vortex system. Could drive
   procedural vegetation bending and cloud placement.

---

## Design Principles

- **Everything is a slider**: no dropdowns, no planet-type enums. Planet
  character emerges from continuous physical dials.
- **One physical dial per spectrum**: prefer Earth<->Venus<->Mercury on
  one slider over a mode list.
- **Continuous blends, never hard thresholds** on baked fields.
- **Determinism is the contract**: one shared sampler, bake-and-ship.

---

## Connection to Minos

Demiurge (JS/WebGPU) and Minos (Rust/Vulkan) share the same planet
generation logic. Minos ports Demiurge's tectonics, heightfield, and
climate byte-for-byte, gated by golden vectors. Demiurge is the reference
implementation; Minos is the native rendering engine. See the Minos notes
for the Rust side.
