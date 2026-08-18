# Poseidon — FFT Ocean Simulation (WebGPU)

> Author: Owen Yuwono (owenyuwono). License: MIT.
> Stack: Vite + Three.js WebGPURenderer + TSL (Three Shading Language).
> Requires WebGPU (Chrome/Edge 113+, Safari 18+). No WebGL fallback.

## What It Is

A real-time Tessendorf-style spectral ocean. The inverse FFT runs entirely
in WebGPU compute shaders. Three wave cascades cover swell through ripples
without visible tiling. Adapted from gasgiant/FFT-Ocean (MIT), implementing
Tessendorf 2001 and Horvath 2015.

This is the only WebGPU-native repo in the collection. It uses Three.js's
new node-based material system (TSL) throughout — no raw WGSL.

---

## Architecture

```
params.js           tunable parameters (single source of truth)
Ocean.js             orchestrator: shared state, cascades, FFT, maps
  OceanCascade.js    one wave band: h0, conjugate, time-dependent spectra
  spectrum.js        Horvath/JONSWAP spectrum math (TSL compute)
  fft.js             GPU butterfly IFFT (Stockham, TSL compute)
  maps.js            spatial assembly: displacement + derivatives + foam
  gaussianNoise.js   CPU Gaussian noise (Box-Muller, shared by cascades)
oceanSurfaceMaterial.js   vertex displacement + water shading (TSL)
sky.js               analytic sky gradient (Rayleigh-ish)
spray.js             GPU ballistic spray particles
detailTexture.js     baked tiling noise for sub-grid detail
main.js              scene setup + render loop
gui.js               lil-gui panel
```

---

## Key Techniques

### 1. GPU Butterfly IFFT (Stockham)

`fft.js` — precomputed butterfly table + log2(N) horizontal/vertical
compute passes:

- **Butterfly table**: CPU-precomputed twiddle factors and index pairs,
  uploaded as a vec4 attributeArray. Each entry = (tw.re, tw.im, idxA, idxB).
- **Stockham ping-pong**: even steps read field/write scratch, odd steps
  reverse. After logN steps result is in the original field buffer.
- **Inverse DFT**: twiddle factors are conjugated (`.y.negate()`) in the
  compute kernel. Unnormalized (no 1/N^2) to match h0 amplitude calibration.
- **Final permute**: in-place (-1)^(x+y) sign flip to reconcile centered
  spectrum.
- **Barrier model**: each step is a separate `renderer.compute()` call
  (WebGPU has no barrier inside a pass). Independent fields share a step's
  call for efficiency.

For N=256: 8 horizontal + 8 vertical + 1 permute = 17 compute dispatches
per field, 4 fields per cascade, 3 cascades = 204 dispatches per frame.
Batched by step index so each dispatch handles all independent fields.

### 2. Multi-Cascade Wave System

3 cascades with disjoint wavenumber bands:

| Cascade | Patch Size | Role |
|---------|-----------|------|
| 0 | 250 m | Swell + large rollers |
| 1 | 17 m | Medium waves |
| 2 | 5 m | Ripples + chop |

Hand-off wavenumber = `(2*pi / L_next) * boundaryFactor(6)`. Each cascade
gets its own FFT grid but shares one Gaussian noise field.

a water system might use a
simulated fluid field. This spectral approach is orthogonal — it gives
visual ocean surface quality (height, normal, foam) from physical spectrum
parameters, not simulation. Could serve as the detail layer the water-field
doc mentions.

### 3. Horvath / JONSWAP Directional Spectrum

`spectrum.js` — the frequency-domain wave energy distribution:

- **JONSWAP amplitude**: peak enhancement (gamma) on a Pierson-Moskowitz
  base, from fetch length + wind speed.
- **TMA depth correction**: shallow-water dispersion modification.
  Uses `omega * sqrt(depth/g)` with piecewise quadratic/constant taper.
- **Donelan-Banner directional spreading**: `cosine2s(theta, s)` with
  `s = spreadPower(omega, peakOmega)`. Spread power transitions from
  `omega^5 * 6.97` below peak to `omega^-2.5 * 9.77` above peak.
- **Short-wave fade**: `exp(-fadeConst^2 * |k|^2)` suppresses numerical
  noise at high wavenumbers.
- **Two spectrum layers**: local wind-sea + swell, each with independent
  wind speed/direction/fetch/spread. Swell is slower, more directional,
  longer fetch.

All math is written in TSL nodes (not raw WGSL), making it portable to
any Three.js backend that supports TSL compute.

### 4. Choppy Displacement + Fold-Aware Normals

Four frequency-domain fields per cascade, each inverse-FFTed:

| Field | Contents |
|-------|----------|
| DxDz | Horizontal displacement (choppy) |
| DyDxz | Height + cross-derivative |
| DyxDyz | Height slope (x and z) |
| DxxDzz | Displacement Jacobian diagonal |

The surface material samples these as textures:
- **Vertex position**: `(x + lambda*Dx, Dy, z + lambda*Dz)`.
  `lambda` (choppiness) scales horizontal displacement.
- **Normal**: from slope fields, fold-aware:
  `slopeX = dDy/dx / (1 + lambda*dDx/dx)` (Jacobian denominator prevents
  inversion at wave crests where displacement folds).

### 5. Foam from Displacement Jacobian

`maps.js` — the Jacobian of horizontal displacement detects wave breaking:

```
J = (1 + lambda*dDx/dx) * (1 + lambda*dDz/dz) - (lambda*dDz/dx)^2
```

When J < 0, the surface has folded (wave breaks). A persistent per-texel
`turbulence` value:
- **Snaps down** on a fold (foam appears instantly with the crash).
- **Recovers slowly** toward 1 (foam lingers and dissipates).
- `foamDecay` controls recovery rate.

The surface shader reads turbulence from displacement.w and converts it
to foam coverage via `smoothstep(0.2, 0.9, threshold - turb)`.

### 6. Surface Shading (Unlit, Manual PBR)

`oceanSurfaceMaterial.js` — `MeshBasicNodeMaterial` (unlit) with manual
lighting in the fragment node:

- **Fresnel**: Schlick `0.02 + 0.98 * (1 - NdotV)^5`.
- **Sky reflection**: analytic sky color (horizon/zenith gradient) sampled
  from reflected ray (clamped to upper hemisphere).
- **Subsurface scatter**: `pow(dot(V, -H), 4) * sssStrength * heightFactor`.
  SSS is stronger on wave crests (heightFactor from world Y).
- **Deep water body**: `mix(deepColor, scatterColor, 0.12 + sss)`.
- **Final water**: `mix(body, reflection, fresnel)`.
- **Foam**: accumulated Jacobian foam from displacement maps. Bubbly texture
  from detail noise at two scrolling scales. Shaded as near-Lambertian
  surface (sun + sky dot product), not flat paint.
- **Sub-grid detail**: baked tiling noise texture at two scrolling scales
  perturbs the normal. Breaks up surface uniformity at close range.

### 7. GPU Ballistic Spray (Optional)

`spray.js` — 24,000 particles in storage buffers:

- **Respawn**: dead particles sample a random position near the camera.
  If the ocean's Jacobian at that point indicates breaking (foam threshold
  exceeded), respawn with a small upward kick + wind-dominated velocity.
- **Integration**: live particles integrate ballistically (gravity + wind).
- **Render**: instanced sprite billboards. Dead particles get zero scale.
- **Data flow**: reads displacement/foam textures directly via
  `textureLoad` in compute.

Currently disabled by default. Wind-dominated trajectory (ripped off crest,
blown downwind, falls by gravity).

### 8. Three.js TSL (Three Shading Language)

The entire codebase uses TSL — Three.js's node-based shader language:

```js
import { Fn, instanceIndex, float, vec2, sin, cos, ... } from 'three/tsl';

const kernel = Fn(() => {
  const id = instanceIndex;
  const tw = vec2(data.x, data.y.negate());
  dst.element(id).assign(a.add(cmul(tw, b)));
})().compute(N * N);
```

TSL compiles to WGSL for WebGPU (or GLSL for WebGL, though this project
targets WebGPU only). The benefit: all shader code is plain JavaScript,
debuggable and composable without string manipulation.

---

## What Extracts Into the Library

### Immediately Useful

1. **FFT ocean surface** — displacement + normal + foam maps that tile and
   animate. Could feed terrain water planes as a texture-space effect.

2. **JONSWAP spectrum parameters** — wind speed, direction, fetch, depth
   produce physically-grounded wave shapes. Meaningful controls for a game
   designer vs arbitrary wave constants.

3. **Jacobian foam** — the "wave breaks exactly where physics says" foam
   that builds and decays. Replaces hand-placed foam textures.

4. **Surface shading model** — Fresnel + subsurface scatter + reflected sky
   + foam composition. A complete water recipe.

### Future Extraction

5. **Multi-cascade tiling** — the disjoint-band trick for wide spectra
   without visible repetition. Our water field has a moving-window
   limitation; cascades are the standard answer.

6. **Spray particles** — GPU-driven particles that read the breaking map.
   Visual polish for stormy seas.

7. **TSL patterns** — the whole project demonstrates how to write compute
   shaders in TSL. Relevant for WebGPU renderers (a WebGPURenderer is already
   WebGPU-capable via Three.js).

---

## Control Surface (from gui.js)

| Group | Parameter | Range | Update cost |
|---|---|---|---|
| Sea state | wind speed | 0-30 m/s | recompute h0 |
| Sea state | wind direction | 0-360° | recompute h0 |
| Sea state | amplitude | 0-2 | recompute h0 |
| Sea state | directionality | 0-1 | recompute h0 |
| Sea state | choppiness (lambda) | 0-2.5 | uniform |
| Sea state | time scale | 0-3 | JS |
| Foam | threshold | -0.5 to 1.5 | uniform |
| Foam | coverage | 0.2-8 | uniform |
| Foam | decay | 0.02-1 | uniform |
| Surface | detail noise | 0-0.5 | uniform |
| Surface | subsurface | 0-3 | uniform |
| Sun & sky | azimuth | 0-360° | uniform |
| Sun & sky | elevation | 0-90° | uniform |
| Colors | deep, scatter, foam, skyHorizon, skyZenith | hex | uniform |
| Spray | break threshold, emit rate, burst speed, size, opacity, radius | various | uniform |

---

## Integration Delta vs Abyssal Ocean

| Feature | Poseidon | Abyssal | Port effort |
|---|---|---|---|
| FFT pipeline | WebGPU compute (TSL) | WebGL2 GLSL | Already our stack |
| Spectrum | JONSWAP + TMA + Donelan-Banner | Same model | Equivalent |
| Cascades | 3, disjoint bands | 3, disjoint bands | Equivalent |
| Foam | Jacobian accumulate/decay | Same + shoreline width | Shoreline: low |
| Surface shading | Fresnel + SSS + foam + detail | Same + absorption RGB | Absorption: low |
| Caustics | None | Inverse Jacobian refracted-ray | Medium (GLSL→TSL) |
| Underwater | None | Depth probe, Snell's window, TIR, volumetric fog | High (6 GLSL passes→TSL) |
| Buoyancy | None | GPU height readback, tilt | Medium (readback pattern) |
| Sky | Simple gradient + sun disc | Full Preetham per-pixel | Low (we have Sky component) |
| Presets | None | 4 named presets | Low (UI only) |
| Spray | GPU ballistic (disabled) | None | Already built |

---

## Integration Considerations

- **WebGPU only**: no WebGL fallback. The FFT compute requires WebGPU.
  Tier 4 (animated plane) falls back to WaterMesh for WebGL2.
- **Compute dispatch count**: ~204 dispatches/frame for 3 cascades at N=256.
  On mobile this may need N=128 or 2 cascades. Quality tier controls this.
- **TSL throughout**: already our stack. No GLSL→TSL port needed for the
  base ocean; only Abyssal's caustic/underwater passes need porting.
- **Texture format**: rgba16f StorageTexture. Check mobile float storage
  support; may need rgba8unorm with range encoding on low-end.
- **React wrapper**: Ocean.js is class-based. Needs a React component that
  creates the Ocean instance on mount, calls evolve() in useFrame, and
  disposes on unmount.
- **Plugin channels**: the Ocean can provide `height` (vec2 → xz lookup),
  `normal`, `foam` as plugin channels. Caustics/underwater/buoyancy
  consume them.

---

## File Inventory

| File | Role |
|------|------|
| Ocean.js | Orchestrator: cascades, FFT, maps, per-frame evolve |
| OceanCascade.js | One wave band: h0 + conjugate + time-dependent spectra |
| spectrum.js | JONSWAP + TMA + spreading (TSL compute) |
| fft.js | Stockham butterfly IFFT (TSL compute) |
| maps.js | Displacement/derivative/foam map assembly |
| gaussianNoise.js | CPU Box-Muller Gaussian noise |
| oceanSurfaceMaterial.js | Vertex displacement + water fragment shading |
| sky.js | Analytic sky gradient |
| spray.js | GPU ballistic spray particles |
| detailTexture.js | Baked tiling noise for sub-grid detail |
| params.js | Single source of truth for all tunable parameters |
| main.js | Scene, camera, render loop |
| gui.js | lil-gui live tuning panel |
| debugView.js | Height map + spectrum debug views |
| hud.js | FPS/resolution overlay |
