# Abyssal Ocean — Spectral FFT Ocean (WebGL2)

> Author: squall01337. License: MIT.
> Stack: three.js r180, raw GLSL shaders, single HTML file (1603 lines).
> Requirements: WebGL2 + EXT_color_buffer_float.

## What It Is

A physically-based ocean in one HTML file. Same Tessendorf/JONSWAP/TMA spectrum
as Poseidon, but with a complete render pipeline: caustics on the seabed,
underwater rendering (Snell's window, TIR, volumetric fog), GPU buoyancy for
anchored objects, shoreline foam, screen-space reflections, and ACES tonemapping.
The control panel (35+ parameters in 6 groups) is the best API reference for the
unified ocean component.

WebGL2 only. The FFT runs as fragment-shader fullscreen passes (no compute
shaders). Porting to our stack means rewriting GLSL to TSL.

---

## Architecture

Single file, sectioned:

```
CONFIGURATION          N, cascades, tile sizes, mesh params
RENDERER               WebGL2 init, float extension checks
CAMERA                 free-look FPS controller
SHARED GLSL            sky (Preetham per-pixel), fbm noise, depth decode
PASS 1: h0(k)          initial spectrum from JONSWAP + Gaussian noise
PASS 2: time-dep       evolve h0 to time t → 4 packed complex fields
PASS 3: FFT            Cooley-Tukey butterfly (2 MRT slots at once)
PASS 4: unpack         normalise, fft-shift, build Jacobian, displacement maps
PASS 5: foam           temporal accumulation (inject + diffuse + decay)
PASS 6: height probe   1×1 readback for camera underwater detection + buoyancy
TERRAIN MATERIAL       sand/rock/grass, caustics, aerial fog
BUOYS                  GPU buoyancy: displaced + tilted by wave field
OCEAN MATERIAL         full water shading (see below)
BLOOM                  downsample + blur + composite
FINAL COMPOSITE        supersample resolve, underwater fog, ACES, sRGB
UI PANEL               hand-built HTML sliders, groups, presets
```

---

## Key Techniques

### 1. Spectrum (same as Poseidon)

JONSWAP + TMA + directional spreading. One spectrum layer (Poseidon has two:
local + swell). Parameters: wind speed, direction, fetch, depth, swell,
directionality, short-wave cutoff, amplitude.

### 2. FFT via fragment shaders

No compute shaders (WebGL2). The butterfly runs as fullscreen passes writing
to ping-pong render targets with 2 MRT attachments (two complex fields per
pass). Each direction needs log2(N) passes.

### 3. Caustics (Poseidon lacks this)

Inverse Jacobian of the refracted-ray mapping through the FFT surface.
For each terrain fragment:
1. Project world position up to the water surface along the sun direction
2. Sample slope derivatives at that position (finite differences, eps=0.4)
3. Compute the 2×2 Jacobian of the refracted-ray mapping
4. Caustic intensity = 1 / |J|, clamped

The caustic brightness is depth-attenuated (`exp(-depth * 0.055)`) and
modulated by sun elevation. Applied to terrain color as an additive term.

**Port effort: medium.** ~15 lines of GLSL. The slope derivatives come from
the same derivative maps Poseidon already produces. The TSL version would
use `texture().level(0)` sampling + `Fn()` node math.

### 4. Underwater rendering (Poseidon lacks this)

Two-part system:

**4a. Height probe (Pass 6):** a 1×1 render target samples the 3-cascade
displacement at the camera's XZ position. An iterative inverse-displacement
solve (4 iterations) finds the undisplaced position. Height is encoded to
RGBA8 for CPU readback (`readPixels`). This drives the `isUnderwater` flag
and buoy heights.

**4b. Underwater shading (in ocean material + final composite):**
- Camera below surface → `facing < 0` branch in ocean fragment
- Snell's window: `refract(-V, -N, 1.333)` — if total internal reflection
  (zero vector), use scattered light; otherwise sample sky through the
  refracted ray
- Volumetric fog in final composite: depth-based exponential fog with
  underwater color tint

**Port effort: high.** The height probe needs a WebGPU equivalent (compute
shader reading storage textures, or 1×1 render target + readback). The
underwater shading is ~20 lines of GLSL fragment logic, straightforward
to port to TSL. The composite pass is a post-processing step.

### 5. Buoyancy (Poseidon lacks this)

6 anchored buoy spheres. Each buoy's vertex shader:
1. Samples displacement from all 3 cascades at the anchor position
2. Iterative inverse displacement (4 iterations) for accurate surface point
3. Computes tilt from displacement gradient (finite differences)
4. Applies displacement + tilt to the buoy mesh

**Port effort: medium.** The vertex shader technique ports directly to TSL
`positionNode`. The gradient sampling is the same pattern as caustics.

### 6. Shoreline foam (Poseidon lacks this)

Where water depth is shallow (terrain close to surface), extra foam is
injected with a sinusoidal pattern modulated by fbm noise. Controlled by
`shoreWidth` parameter.

**Port effort: low.** ~5 lines in the foam section. Needs terrain height
lookup, which the unified world will have via the `height` plugin channel.

### 7. Refraction + absorption

Scene rendered behind the water surface is refracted (normal-based UV offset
on the scene color texture) and absorbed (Beer-Lambert `exp(-absorb * path)`).
In-scattered light adds the characteristic underwater tint. Three absorption
channels (R, G, B) control the water color at depth.

### 8. Screen-space reflections

40-step ray march in screen space. Falls back to sky reflection where the
ray exits the screen. Controlled by `ssr` toggle.

### 9. Full Preetham sky

Per-pixel Preetham atmospheric scattering (not a gradient). Shared between
sky dome, ocean reflection, terrain aerial fog, and underwater ambient.

---

## Control Surface (35+ parameters)

| Group | Parameter | Range | Count |
|---|---|---|---|
| Spectrum | wind speed, direction, fetch, depth, swell, directionality, short-wave cutoff, amplitude, choppiness, time scale | various | 10 |
| Foam | break threshold, injection, decay, coverage, shoreline width | various | 5 |
| Sun & sky | elevation, azimuth, turbidity, rayleigh, mie, mie G, sun intensity, sky gain | various | 8 |
| Water optics | clarity, absorption R/G/B, scatter color, subsurface color, subsurface strength, refraction | various | 8 |
| Render | exposure, bloom, glitter, SSR toggle, wireframe, supersample, FFT size | various | 7 |
| Presets | Tropical calm, Golden hour, Open storm, Glass morning | — | 4 |

---

## Feature Delta (what Abyssal has that Poseidon lacks)

| Feature | Lines of GLSL | Port effort | Quality tier |
|---|---|---|---|
| Caustics | ~15 | Medium (TSL nodes) | Tier 1 (full) |
| Underwater (Snell + TIR + fog) | ~25 + composite | High (readback + shading) | Tier 1 (full) |
| Height probe (1×1 readback) | ~15 | Medium (compute or RT) | Tier 1-2 |
| Buoyancy | ~30 (vertex shader) | Medium (positionNode) | Tier 1-2 |
| Shoreline foam | ~5 | Low (needs height channel) | Tier 2+ |
| Refraction + absorption | ~15 | Medium (scene texture) | Tier 2+ |
| SSR | ~20 | Medium (ray march) | Optional |
| Full Preetham sky | — | None (we have Sky component) | All tiers |
| Presets | — | Low (UI only) | All tiers |

---

## Notes

- The single-HTML-file format means no module boundaries. All passes share
  uniforms through closure. Extraction requires naming the boundaries.
- WebGL2 FFT (fragment passes) is slower than WebGPU compute. We don't need
  to port the FFT — Poseidon's compute FFT is faster and already TSL.
- The ACES tonemapping and supersampling are render pipeline concerns, not
  ocean-specific. They belong in the Effects system.
- The terrain material (sand/rock/grass with caustics) is a valuable reference
  for the terrain system's shading, separate from the ocean.
