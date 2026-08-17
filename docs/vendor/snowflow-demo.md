# snowflow — Procedural Snow Tech Demo (WebGPU / Babylon.js)

> Author: Maksymilian Dendura (Noniv). License: MIT.
> Stack: Vite + Babylon.js 9.18 + hand-written WGSL.
> Requires WebGPU. No WebGL fallback. Zero external assets.

## What It Is

A complete real-time snow world: terrain, deformation, character, cloth,
five spells, snow-surfing, sky, post-processing. Everything is generated
on the GPU at load time. No textures, no meshes, no HDRIs, no animation
data in the repo. 3.22ms GPU frame at 1440p on RTX 5070 Ti with 15-19
draw calls and ~353k triangles.

The most technically ambitious repo in the collection. Every system is
hand-rolled in WGSL. The deformation buffer (persistent snow state) and
the clipmap terrain are directly applicable to heightfield terrain systems.

---

## Architecture

```
src/
  main.js               entry point + frame orchestration
  core/
    settings.js          all tunable parameters (single source of truth)
    input.js             pointer lock + WASD + spells
    camera.js            spring-arm camera rig
    perf.js              frame timing + per-system breakdown
    loading.js           isReady gate (no mid-frame pipeline compiles)
    gpuUtil.js           GPU helpers (whenReady, texture creation)
    mat4.js              minimal mat4 ops
  terrain/
    heightfield.js       layered gradient noise -> 4096² RG32F bake
    clipmapMesh.js       nested-ring clipmap: 8 rings, 333k tris, 1 draw
    deformation.js       persistent snow state: 2x 2048² RGBA16F ping-pong
    terrain.js           orchestrator: mesh + heightfield + deform + material
  render/
    sky.js               Nishita atmosphere + SH irradiance + mip specular
    shadows.js           3 hand-rolled cascades, world-space PCSS
    depthPass.js         camera-space depth prepass + specular mask
  character/
    character.js         orchestrator: skeleton + geometry + cloth + contact
    build.js             procedural geometry from bone table
    figure.js            18-bone skeleton, IK feet
    cloth.js             4-panel Verlet cloth (36x12, Catmull-Rom -> 72x32)
    controller.js        locomotion: distance-driven gait, planted feet
    snowContact.js       foot deformation brush writes
  vfx/
    particles.js         pooled GPU particles (spray, fallout)
    surfWake.js          swept-mesh surf wake (96x3 spine data texture)
  spells/
    spellSystem.js       orchestrator: 5 spells, shared water body
    waterBody.js         1 mesh, 1 draw, 8 strands (shared construction)
    sweep.js             crescent wave + channel + berms
    ribbon.js            held stream tracking hand/aim
    bloom.js             targeted eruption (crater + column + fallout)
    crystallize.js       hexagonal ice prisms, golden-angle spiral
    vortex.js            3 helices of lifted snow
    bending.js           figure-eight precession for ribbon
    crystals.js          crystal geometry + facet normals from dFdx/dFdy
    spellLights.js       4 pooled dynamic lights, shared subsurface
  post/
    postChain.js         TAA, bloom, volumetric shafts, DoF, SSR, tonemap
  ui/
    overlay.js           settings + perf overlay (F1)
  shaders/
    lib/                 shared WGSL includes
      clipmap.wgsl       vertex placement + CDLOD morphing
      terrain.wgsl       heightfield sampling + world-to-UV
      deform.wgsl        deformation buffer read
      noise.wgsl         gradient noise + FBM
      shading.wgsl       snow shading (subsurface, GGX, glints)
      shadowLookup.wgsl  PCSS shadow sampling
      atmosphere.wgsl    Nishita scattering
      wake.wgsl          surf wake spine evaluation
      water.wgsl         water material (refraction, chromatic dispersion)
      crystal.wgsl       ice prism geometry
      spellLights.wgsl   shared dynamic light pool
      ridge.wgsl         far-range heightfield raymarching
      charSkin.wgsl      character material
      postCommon.wgsl    shared post-processing utilities
    snow.vertex.wgsl     terrain beauty pass vertex
    snow.fragment.wgsl   snow material fragment
    deformSim.fragment.wgsl   deformation simulation (scroll + relax + splat)
    ... (30+ shader files total)
```

---

## Key Techniques

### 1. Nested-Ring Clipmap (1 Draw Call Terrain)

`clipmapMesh.js` + `lib/clipmap.wgsl` — 8 concentric rings, 160 quads per
side, 8.5cm inner spacing, ~870m radius. One static vertex buffer holds all
rings. Vertices carry only `(gridIndex, ringLevel)`. The vertex shader places
them every frame from the camera position.

Crack-free by construction:
- Each ring snaps its origin to 2x its own spacing (parity-stable).
- CDLOD morphing blends outer-band vertices toward the coarser lattice.
  By the ring boundary, morph is 1.0 and both rings describe the same surface.
- Alternating quad diagonals prevent shading-seam corduroy.
- Bicubic B-spline height fetch (4 bilinear taps) eliminates faceting on
  smooth dunes.

a heightfield terrain system benefits directly. The clipmap is
a proven way to render it in one draw call with LOD, no CPU rebuild, no
streaming, no per-frame upload.

### 2. Persistent Snow Deformation

`deformation.js` + `deformSim.fragment.wgsl` — two 2048² RGBA16F targets,
80m coverage (3.9cm texels), ping-ponged by one full-screen pass per frame.
Toroidal addressing (`fract(worldXZ / size)`) so the window follows the
player with zero buffer copies.

Channels: depression depth, displaced mass, compression, ice. The displaced-
mass channel is what makes berms (raised edges along trails) instead of flat
footprints.

Relaxation: anisotropic diffusion (berms slump 3x faster than packed
trenches), wind-driven infill, slow exponential decay (~71% survives 1 min).
The relaxation step is time-banked to avoid half-float ULP underflow at
frame cadence.

All writes go through one `brush()` call: feet, surf wake, all five spells.
The displacement feeds both the beauty pass and all shadow cascades through
a shared include, so trails self-shadow and berms break the silhouette.

block-granularity voxel edits could benefit. This
continuous deformation buffer is the sub-block detail layer for
terrain-surface effects (footprints, vehicle tracks, spell impacts). The
toroidal-addressing trick eliminates the "copy on scroll" cost.

### 3. Snow Material (Multi-Scale Shading)

`snow.fragment.wgsl` + `lib/shading.wgsl` — multi-scale normals (baked
macro slope + analytic sastrugi/ripples + three tiled detail scales +
triplanar on steep faces). Lighting model:
- Wrapped diffuse
- Back-scatter subsurface with depth-dependent blue tint
- GGX specular
- SH ambient with solved snow bounce
- Procedural view-dependent glints gated on grazing angle
- Surface state channels: compression, wetness, ice (read by the material,
  not separate materials)

### 4. World-Space PCSS Shadows

`shadows.js` + `lib/shadowLookup.wgsl` — three hand-rolled cascades.
Blocker search -> penumbra estimate -> rotated Poisson filter. Texel-snapped
in world space, stabilised against a rotation-invariant bounding sphere.
Written from scratch because the terrain has no CPU geometry matching what
is drawn (Babylon's cascade generator can't be used).

### 5. Swept-Mesh Surf Wake

`surfWake.js` + `wake.vertex.wgsl` — the snow-surf wake is a mesh, not
particles. A 96x3 data texture holds the spine (path resampled every 30cm).
The mesh is a static lattice of `(column, row, side)` placed entirely in
the vertex shader. Cross-section is a breaking wave from a turning-tangent
integral. Amplitude and curl resolve per side from the carve angle.
Peak wall 2.4m, collapse at 0.88s. 4.6KB upload per frame regardless of
wake length.

### 6. Procedural Character (Zero Assets)

`character/` — 18-bone skeleton from a table of numbers. Geometry lofted at
load. Locomotion from a distance-driven stance/swing machine with IK feet
that literally cannot slide (planted once, held absolutely fixed).
Verlet cloth (4 panels, 36x12 solve -> 72x32 render via Catmull-Rom).
Shell fur at hood/cuffs. Everything to the GPU in one small texture per frame.

### 7. Nishita Atmosphere + IBL

`sky.js` + `lib/atmosphere.wgsl` — single-scattering integration with
multi-scattering approximation. Iteratively-solved snow bounce. Baked to
equirectangular LUT + SH irradiance + mip-based specular. The sun elevation
slider correctly drags horizon warmth, zenith gradient, ambient tint, and
direct colour all together. Far range is heightfield-raymarch on the skybox
with cast shadows from a short sun march.

### 8. Post Chain

`postChain.js` — TAA (Halton jitter, depth reprojection, variance clipping,
5-tap Catmull-Rom history), bloom (3 levels, thresholded in exposed units,
Karis-averaged prefilter), volumetric light shafts (sky visibility integral
along ray to sun, self-fading at high sun), DoF (slight, focal plane
tracking spring arm), SSR (ice only, gated on prepass mask), AgX/ACES
tonemap, adaptive sharpen, grain, vignette.

---

## What Extracts Into the Library

### Immediately Useful

1. **Clipmap terrain** — one draw call, GPU-placed, crack-free LOD. The
   implementation is clean and the WGSL is well-commented. Directly
   applicable to heightfield terrain.

2. **Deformation buffer** — persistent terrain state with toroidal
   addressing. The `brush()` API is exactly what "footprints in snow/sand"
   needs. The relaxation model (anisotropic diffusion, wind infill, decay)
   makes trails look alive.

3. **Snow/terrain material** — multi-scale normals, subsurface, glints.
   The surface-state-channel approach (compression/wetness/ice modify one
   material rather than switching materials) is the right pattern for
   terrain variety.

4. **Swept-mesh wake** — a mesh on a spine, placed in the vertex shader.
   Generalises to boat wakes, ski trails, any path-following deformation
   effect.

### Future Extraction

5. **PCSS shadow cascades** — hand-rolled cascades with world-space
   filtering. We may need custom cascades for the same reason (terrain
   geometry lives only on the GPU).

6. **Nishita atmosphere** — analytic sky that responds to sun elevation.
   Better than a static HDRI for dynamic time-of-day.

7. **Verlet cloth** — 36x12 solve upsampled to 72x32 render mesh. The
   decoupled tessellation/simulation is a useful pattern for character
   clothing.

8. **Post chain** — TAA + bloom + volumetric shafts + DoF + SSR as
   individual WGSL passes. Each is self-contained and well-documented.

---

## Integration Considerations

- **Babylon.js, not Three.js**: all rendering code uses Babylon's API.
  The WGSL shaders are portable; the JS orchestration code is not.
  Extraction means reading the technique from the WGSL and reimplementing
  the host side in Three.js/TSL.
- **Hand-written WGSL**: no abstraction layer. The shaders are clean and
  well-commented, making them readable as technique documentation.
  Translating to TSL is straightforward for most passes.
- **Zero allocation in render loop**: every buffer sized at construction,
  every write into pre-allocated typed arrays. Good discipline to match.
- **isReady gate**: all materials and pipelines are warmed behind the
  loading screen. No mid-frame pipeline compiles. Worth adopting.
- **VRAM**: ~350MB (4096² heightfield, 2x 2048² deformation, 3x 2048²
  shadow cascades, sky/detail LUTs). The deformation buffer alone is
  modest at ~32MB for two RGBA16F targets.

---

## File Inventory

| File | Role |
|------|------|
| main.js | Entry point + frame orchestration |
| settings.js | All tunable parameters |
| clipmapMesh.js | 8-ring clipmap, 333k tris, 1 draw call |
| heightfield.js | Layered noise -> 4096² RG32F bake |
| deformation.js | Persistent snow state (2x 2048² RGBA16F) |
| terrain.js | Orchestrator: mesh + height + deform + material |
| sky.js | Nishita atmosphere + IBL bake |
| shadows.js | 3 PCSS cascades, world-space filtering |
| depthPass.js | Depth prepass + specular mask |
| character.js | Skeleton + geometry + cloth + contact |
| surfWake.js | Swept-mesh snow-surf wake |
| spellSystem.js | 5 spells + shared water body + light pool |
| postChain.js | TAA + bloom + shafts + DoF + SSR + tonemap |
| overlay.js | Settings + perf overlay |
| lib/clipmap.wgsl | Vertex placement + CDLOD morphing |
| lib/shading.wgsl | Snow material (subsurface, GGX, glints) |
| deformSim.fragment.wgsl | Deformation simulation pass |
