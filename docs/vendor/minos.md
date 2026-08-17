# Minos — Procedural Planet Renderer (Rust/Vulkan)

> Author: Owen Yuwono (owenyuwono). License: MIT.
> Stack: Rust (edition 2021), Vulkan 1.3 via `ash`, custom RHI.
> Platform: Windows 11 / MSVC (developed and tested).

## What It Is

A Rust/Vulkan renderer for a procedural cube-sphere planet. The native
counterpart to Demiurge (JS/WebGPU). You orbit a ~50 km world, drop onto it,
and walk around on terrain meshed on demand. The long-term target: a
floating-origin solar system you fly between and land on.

This is the most ambitious repo in the collection. It integrates:
- **Tectonic planet generation** ported from Demiurge (golden-gated)
- **Voxel terrain** (transvoxel isosurface, on-demand, diggable)
- **FFT ocean** ported from Poseidon (3-cascade JONSWAP, foam, refraction)
- **Procedural trees** ported 1:1 from Dryad (golden-gated)
- **Volumetric clouds** with wind advection
- **Third-person character** with CPU-skinned gait solver
- **3-cascade CSM shadows** for terrain + character + trees
- **TAA** with Halton jitter and depth-aware reprojection
- **Aerial perspective** (Rayleigh scattering)

---

## Workspace Architecture

| Crate | Role | Deps |
|-------|------|------|
| minos-app | App shell, egui GUI, renderers, character | All below |
| minos-rhi | Vulkan RHI (frame bracket, pipelines, shadows, TAA) | ash |
| minos-render | Camera, frame uniforms, projection, TAA | minos-rhi |
| minos-planet | Heightfield, tectonics, erosion, climate, LOD | Pure |
| minos-jobs | Background worker pool for chunk meshing | std::thread |
| minos-voxel | Transvoxel mesher (pure, no Vulkan) | minos-planet |
| minos-flora | 1:1 Dryad port (pure, deterministic, golden-gated) | Pure |
| minos-nanite | Nanite-style virtualized geometry (opt-in) | metis |

Feature gates: default = `flora,voxel`. Each of voxel, flora, nanite is
self-contained and deletable.

---

## Key Techniques

### 1. Voxel Terrain (Default Renderer)

`density(p) = surface_radius(p_hat) - |p|` from baked HeightField.
Transvoxel (Lengyel transition cells) for crack-free LOD boundaries.

- **Async meshing**: N background worker threads, CPU cache decouples
  "meshed" from "resident" (no blank-on-LOD-change).
- **Triangle-exact grounding**: `SurfaceCollider` ray-casts the actual
  drawn voxel triangles (Moller-Trumbore). Character feet + flora ride
  this, NOT the analytic height function.
- **Caves** (WIP): 3-octave FBM carving below surface, seam-safe via
  global per-level radial lattice.
- **Edits** (WIP): sphere CSG dig/fill.

### 2. Flora — 1:1 Dryad Port

`minos-flora` is a faithful Rust port of the JS Dryad tree generator:

- **Golden contract**: `golden.rs` byte-compares `resolve()` output against
  a dryad-JS dump. Bar: rng draws exact (1e-12), geometry 1e-6.
- **Render**: Cook-Torrance PBR bark/leaf/ground, HDRI IBL (SH9 irradiance +
  roughness-mip equirect specular), PCF sun shadow self-cast.
- **Bark**: furrow-guided ridged-FBM with parallel-transport frame inherited
  across forks. Seamless on every axis.
- **Leaves**: superformula + venation textures on base-anchored curved strips.
  Flat + matte shading (no canopy sphere-normals).
- **Wind**: hierarchical bone-skinned (ported windSolver + windSkinGlsl).
  Editable arrow gizmo for wind direction.
- **Planet scatter**: deterministic lat-lon cell hash. Distance LOD:
  full geometry < 40m, crossfade to impostor billboard < 250m.
  Gated by `vegetation_density()` (same field that tints terrain green).

### 3. FFT Ocean

CPU JONSWAP spectrum -> `rustfft` inverse FFT -> displacement/slope/foam.
3 cascades at N=256, tiles [250, 17, 5] m (ported from Poseidon).

- **Projected grid**: screen-space lattice ray-cast to sea sphere in f64.
  Fills whole view (near + horizon) with screen-uniform density.
- **Tile blending**: per-tile rotation+offset breaks FFT repeat; 4 cells
  bilinearly blended — looks like crossing/multi-directional seas.
- **Wind-driven**: baked planet wind modulates amplitude/roughness/foam.
- **Refraction**: TAA path splits opaque -> refraction source -> 1x water
  pass with depth-based absorption.
- **Background worker**: sim runs on separate thread, double-buffered via
  Mutex. Keeps 60fps.

### 4. Volumetric Clouds

Fullscreen raymarch of a spherical cloud shell:

- **Coverage**: semi-Lagrangian advected by baked wind (background worker).
  Re-forms toward climate moisture, decays over time.
- **Density**: analytic in-shader noise (minos-rhi can't upload 3D textures).
- **Lighting**: dual-lobe HG + multi-octave Beer + Beer-powder.
- **TAA-on only** (composites over resolved opaque scene).

### 5. Camera-Relative Rendering

- CPU: f64 (glam::DVec3). GPU: f32.
- View is rotation-only with camera at origin each frame.
- Per-object translations: f64-subtracted then cast to f32.
- Planet-scale coordinates (~50km) stay precise.
- Reversed-Z depth throughout (D32_SFLOAT, compare GREATER, clear 0).

### 6. Third-Person Character

CPU-skinned procedural ~11-bone box humanoid:

- Hierarchical gait solver (legs/arms anti-phase, idle breathing).
- Feet ride SurfaceCollider (actual drawn voxel triangles).
- Camera-relative WASD movement, body yaws toward travel direction.
- Chase cam with 8-step occlusion march (camera never clips terrain).
- 1st/3rd person toggle (V key).

### 7. Shadow System

**3-cascade CSM** (player-centred, 20/40/80 m @ 4096^2):

- Casters: terrain + character + nearby trees.
- Receivers: terrain, character, trees (each shader has its own cascade
  sampling).
- 3x3 PCF with comparison sampler.
- Per-cascade bias scaling (coarser cascade -> bigger bias).
- Texel-snapped on player feet (no shadow crawl).
- VRAM: ~400MB for 3x4096^2x2 FiF. Auto-halves on alloc failure.

Plus **baked horizon self-shadow** for terrain (Nanite path only):
per-vertex max elevation angle in 4 azimuths, sun-direction-agnostic.

---

## What Extracts Into the Library

### Immediately Useful

1. **Projected-grid ocean mesh** — screen-space lattice ray-cast to sphere.
   No patch boundaries, screen-uniform density. The tile-blending trick
   breaks FFT repeat convincingly.

2. **Voxel terrain grounding** — ray-cast actual drawn triangles for
   character placement. Our character system currently uses analytic
   heightfield; this is more correct.

3. **Camera-relative f64->f32 pipeline** — the standard solution for
   planet-scale precision. Relevant for large-scale worlds.

### Future Extraction

4. **Transvoxel terrain** — on-demand isosurface meshing with async workers.
   The density function approach (SDF of heightfield) enables digging/caves.

5. **CSM shadow system** — player-centred cascaded shadow maps with
   per-cascade bias and tree shadow casting/receiving.

6. **Character gait solver** — hierarchical bone-driven walking animation
   from first principles. No rigged model needed.

---

## Determinism Gates

Two golden contracts:

1. **Planet -> Demiurge**: `minos-planet` gates against `golden.json`
   dumped from Demiurge. Tectonics bake at RES=512 to match seed-for-seed.
   28/30 samples byte-exact (2 degenerate pole samples carved out).

2. **Flora -> Dryad**: `minos-flora` gates against `golden.json` dumped
   from Dryad. Foliage count/position/scale/rotation/shape byte-compared.
   RNG draws exact (1e-12), geometry 1e-6 (cross-language trig ~1 ULP).

---

## Platform Notes

- Vulkan 1.3 required (dynamic rendering, synchronization2, timeline
  semaphores).
- Developed on Windows 11 / MSVC. Vendored C deps (metis) build clean.
- Tectonics bake at RES=512: ~18s debug, ~1-3s release (async loader).
- WGSL validated by naga in unit tests (shader errors caught without GPU).
