# Tiamat — Particle-Based Fluid Dynamics (WebGPU)

> Author: Owen Yuwono (owenyuwono). License: MIT.
> Stack: Three.js v0.184 (WebGPU path) + raw WGSL compute/render. TypeScript, Vite.
> WebGPU required for GPU path; CPU SPH + WebGL2 fallback exists.

## What It Is

A real-time fluid simulation sandbox. Three solver architectures — SPH
(production-ready), FLIP (disabled, WIP), and Euler (disabled, WIP) — all
running in WebGPU compute shaders. The fluid is raymarched as a volumetric
water surface with PBR shading, foam, spray, and refraction.

---

## Architecture

### GPU Pipeline (`src/gpu/`) — Zero CPU Readback

Single WebGPU device handles compute and render. One command encoder per frame.

**Three solvers sharing one interface** (`encodeStep`, `uploadInitialPositions`,
`getDensityFieldBuffer`, `updateSimConfig`):

| Solver | Type | Status |
|--------|------|--------|
| SPH (`GPUCompute.ts`) | Lagrangian particles | Production |
| FLIP (`FLIPCompute.ts`) | Hybrid PIC/FLIP (MAC grid) | Disabled |
| Euler (`EulerCompute.ts`) | Pure grid Navier-Stokes | Disabled |

**Shared params struct**: 128 bytes, 32 fields, identical layout across all
solvers so the renderer doesn't care which is active.

### SPH Pipeline (per frame)

```
clearGrid -> insertParticles -> [substeps x (density -> forces -> integrate)]
-> clearDensityField -> splatDensity (atomic u32)
-> bufferToTexture (u32 -> rg32float 3D texture, 100^3, 3x3x3 box filter)
-> render: clear -> floor -> water (fullscreen tri, alpha blend)
```

### Rendering — Raymarched Volume

`WebGPURenderer.ts` orchestrates:
- **3D density texture** (100^3, `rg32float`, shared between compute and render)
- **Water raymarcher** (`waterRaymarch.wgsl`): 400 steps, step size 0.025,
  fullscreen triangle
- **Floor** (`floor.wgsl`): textured sand slab

---

## Key Techniques

### 1. SPH (Smoothed Particle Hydrodynamics)

- **Spatial hash grid**: MAX_PER_CELL=16, prime-number hash.
  Cell indices offset by halfContainer so all indices are non-negative
  (negative i32 caused asymmetric turbulence — discovered in debugging).
- **Pairwise kernels**: density and force computation over neighbor particles.
- **Tait equation of state**: pressure from density, gamma=7. Negative
  pressure clamped to 0 (prevents tensile instability at free surface).
- **XSPH smoothing**: applied to position update (Monaghan formulation),
  epsilon=0.15.
- **Mirror boundary forces**: pressure-based mirror particles at all 6 walls
  (replaced wall springs — smoother boundary behavior).
- **Velocity damping**: `vel *= 1.0 - 1.5 * dt` for settling stability.

**Critical constraint**: wall springs, XSPH, dt, boundary damping, stiffness,
and MAX_PER_CELL are tightly coupled. Don't change one without revalidating
the rest.

### 2. PBR Volumetric Water Shading

`waterRaymarch.wgsl` — a full PBR water renderer:

- **Normals**: 6-tap central difference on the density field.
- **Specular**: GGX/Cook-Torrance (roughness 0.06 water, 0.5 foam).
- **Volumetric shadows**: 16 steps toward light source per hit sample.
- **AO**: 4 density-field samples along normal.
- **Absorption**: per-channel Beer-Lambert (R=3.0, G=1.0, B=0.4 — tropical
  turquoise palette).
- **Refraction**: Snell's law (IOR 1.33), refracted ray intersects floor
  plane and samples sand texture.
- **Reflection**: sky gradient based on reflected ray, blended by Fresnel.
- **Tone mapping**: ACES filmic.

### 3. Foam System (Ihmsen 2012-inspired)

Three physics-based foam sources stored in density field G channel:

1. **XSPH impact** (turbulence): `impact * 5`
2. **Trapped-air potential** (converging flows): `trappedAir * 3`
3. **Kinetic-surface metric** (fast surface particles): `kineticSurface * 0.5`

Foam noise texture (256x256 Worley from `generateWorleyNoise.ts`) adds
bubble granularity. Temporal decay in `clearDensityField.wgsl` for
persistence.

### 4. Spray/Bubble Particle System

8192-slot ring buffer, emitted from `integrate.wgsl`:

- **Spray**: airborne droplets from surface particles
  (densityRatio < 0.8, emissionPotential > 1.5). Ballistic with gravity/drag.
- **Bubbles**: submerged air from converging flows
  (densityRatio > 1.2, trappedAir > 2.0). Rise with buoyancy.
- **Spray->foam**: re-entering water injects foam via atomicAdd.
- **Bubble trail**: foam injected as they rise; burst into foam at surface.

Rendered as additive point sprites (`sprayRender.wgsl`).

### 5. FLIP Solver (WIP, Disabled)

Hybrid PIC/FLIP on a staggered MAC grid:

- P2G (particles to grid): transfer momentum to 6 staggered face velocity
  buffers.
- Pressure projection: Jacobi iteration (40 iters).
- G2P (grid to particles): FLIP velocity delta transfer.

**Known bug**: gravity double-counting in the FLIP delta. Pre-gravity
velocity storage needed in G2P so the delta correctly carries gravity +
pressure correction.

### 6. Euler Solver (WIP, Disabled)

Pure grid Navier-Stokes:

- Semi-Lagrangian RK2 velocity advection.
- 80-iteration Jacobi pressure projection.
- Velocity extrapolation into air cells (Bridson section 6.3).
- Upwind density advection with 4 substeps.
- Fixed O(n^3) cost regardless of fluid volume.

---

## What Extracts Into the Library

### Immediately Useful

1. **SPH spatial hash** — the prime-number hash with symmetric offset trick.
   General-purpose GPU particle neighbor search.

2. **Volumetric water raymarcher** — density field -> PBR water surface.
   The Beer-Lambert absorption + Fresnel + GGX approach could replace our
   simpler water material.

3. **Foam from physics** — the three-source foam system (turbulence +
   trapped air + kinetic surface) produces physically-motivated whitecaps.

### Future Extraction

4. **SPH solver** — real-time particle fluid for waterfalls, rivers, splash
   effects. 100k particles at 60fps on desktop GPU.

5. **FLIP/Euler grid solvers** — once debugged, these give incompressible
   flow (better for large bodies of water).

---

## Design Decisions

- **Fixed container size (4x4x4)**: more particles = denser, not bigger.
  Avoids raymarcher coverage issues.
- **Zero CPU readback**: density field stays on GPU as shared 3D texture.
  No staging buffer round-trip.
- **GPU throttling**: `device.queue.onSubmittedWorkDone()` prevents queue
  buildup and thermal throttling.
- **Splat radius floor of 2 cells**: prevents single-cell blocky artifacts.

---

## File Inventory

| File | Role |
|------|------|
| src/gpu/GPUCompute.ts | SPH solver (WebGPU compute) |
| src/gpu/FLIPCompute.ts | FLIP solver (disabled) |
| src/gpu/EulerCompute.ts | Euler solver (disabled) |
| src/gpu/WebGPURenderer.ts | Render pipeline orchestrator |
| src/gpu/shaders/*.wgsl | All WGSL compute + render shaders |
| src/sph/simulation.ts | CPU SPH fallback |
| src/sph/constants.ts | Physics tuning parameters |
| src/rendering/WaterRenderer.ts | WebGL2 GLSL raymarching fallback |
| src/rendering/DensityField.ts | CPU density splatting fallback |
| src/ui/ | Algorithm picker, control panel, stats |
