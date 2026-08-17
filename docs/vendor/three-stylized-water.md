# three-stylized-water — Uber Stylized Water (WebGPU TSL)

> Author: norio (port); original MatrixRex (Unity). License: MIT.
> Stack: Vite + Three.js r185 WebGPURenderer + TSL.
> Requires WebGPU. No WebGL fallback. TypeScript throughout.

## What It Is

A 1:1 port of MatrixRex's Uber Stylized Water (Unity URP) to Three.js
WebGPU using TSL nodes. All eight Unity presets (anime, clear, genshin,
murky, oldschool, tropical, wavy, wavy2) work out of the box. Every
feature from the Unity shader is implemented: Gerstner waves, depth-based
colour, refraction, caustics, surface/intersection/shoreline foam, planar
reflections, specular, and shadow.

This is the most complete stylized-water TSL reference in the collection.

---

## Architecture

```
src/water/
  WaterMaterial.ts       composition: all layers -> MeshBasicNodeMaterial
  uniforms.ts            every Unity property as a TSL uniform (with sRGB handling)
  presets.ts             the 8 Unity .mat presets as JSON
  nodes/
    waves.ts             Gerstner wave (2-wave, analytical normals)
    depth.ts             depth-based colour (shallow/deep, world-space falloff)
    baseColor.ts         base water colour from depth
    normals.ts           two-direction panning normal maps + distance blend
    specular.ts          Phong specular (size/hardness shaping) + shadow
    refraction.ts        screen-space refraction with depth checks
    caustics.ts          parallax-based pseudo-projected caustics
    surfaceFoam.ts       surface foam + underwater parallax layer
    intersection.ts      intersection foam (object edges)
    shoreline.ts         animated shore waves
    reflection.ts        planar reflections + env probes + Fresnel
    types.ts / utils.ts  shared types and layer-composition helpers
src/rendering/
  FramePacer.ts          30/60fps adaptive pacer
  renderResolution.ts    DPR/pixel budget management
src/scene/
  demoScene.ts           terrain + meshes + scene setup
  cams.ts                fixed camera poses
src/ui/
  inspector.ts           lil-gui panel wired to every uniform
  urlState.ts            preset/camera/uniform overrides via URL params
```

---

## Key Techniques

### 1. Gerstner Waves (TSL)

`waves.ts` — two-wave composition. Each wave takes length, height, speed,
direction, sharpness. Displacement and analytic normals are computed in one
pass. The displacement is applied as `positionNode`; the fragment recalculates
at the displaced world position for crest colour. Direct port of Unity's
`SG_GersterWaveGenerator`.

### 2. Depth-Based Color + Shore Fade

`depth.ts` — reads the depth buffer, converts to world-space linear depth.
Exponential falloff blends shallow/deep colour. Shore fade is a separate
smoothstep on depth for alpha transparency at edges.

### 3. Layer Composition (Alpha Chain)

`WaterMaterial.ts` — the same layering order as Unity URP:
caustics -> underwater -> intersection -> shoreline -> wave crest -> surface foam.
Each layer uses `colorLayerAlpha` (colour blend) or `layerAlpha` (alpha accumulation).
The final alpha respects refraction mode and shore fade.

### 4. Screen-Space Refraction

`refraction.ts` — distorts the screen UV by the water normal, re-samples the
depth at the distorted UV, and checks that the refracted point is behind the
water surface. Falls back to undistorted when the refracted point is in front.

### 5. Parallax Caustics

`caustics.ts` — projects caustic texture onto underwater surfaces using
parallax offset from the water surface depth. Distortion by a second noise
texture adds movement. Distance fade prevents far-field aliasing.

### 6. Intersection + Shoreline Foam

`intersection.ts` — depth-based edge detection with dissolve noise.
`shoreline.ts` — animated shore waves using time-scrolled masks with
dissolve. Both use the same noise-mask-to-alpha pattern.

### 7. sRGB Color Space Handling

`uniforms.ts` — reproduces Unity's colour space rules. HDR colour properties
(shallow, deep, specular) store linear values directly. Non-HDR properties
store sRGB and are converted on upload via `gammaColorToLinear`. Getting this
wrong shifts the entire palette (the note: "pale cream foam in murky").

### 8. Presets as Data

`presets.ts` — the 8 Unity `.mat` files extracted as JSON. A `unityPropToKey`
map renames `_1st_Wave_Length` -> `Wave1_Length`. The inspector panel can
switch presets at runtime and every uniform updates.

---

## What Extracts Into the Library

### Immediately Useful

1. **Stylized water material** — complete composable water with presets.
   The layer-composition pattern (depth -> colour -> foam -> caustics ->
   refraction -> specular -> reflection) is the production recipe.

2. **Gerstner waves in TSL** — vertex displacement + analytical normals.
   Two waves, tunable direction/speed/sharpness. Drop-in for any water plane.

3. **Intersection foam** — the "objects touching water" foam ring. We need
   this for anything sitting in water (terrain edges, rocks, boats).

4. **Shoreline animation** — time-scrolled shore waves. The current
   `docs/water-field.md` notes this as a gap.

5. **Preset system** — 8 presets covering anime/realistic/murky styles.
   Direct input for the game schema's water configuration.

### Future Extraction

6. **Planar reflections** — the reflection pass + Fresnel blend. Expensive
   (re-renders the scene from a mirrored camera) but correct for flat water.

7. **Caustics technique** — parallax-projected caustics look good at a
   fraction of the cost of ray-traced caustics. Worth extracting as a
   reusable node.

---

## Integration Considerations

- **WebGPU + TSL only**: perfect fit. Our renderer is WebGPURenderer and
  all new shader work uses TSL.
- **MeshBasicNodeMaterial**: the water is fully unlit with manual lighting
  (specular node). A common pattern in TSL materials.
- **Depth buffer access**: uses `screenUV` + depth texture. This is built
  into Three.js WebGPU; works out of the box.
- **Texture assets**: 7 textures (foam, noise, normal, caustic). Small,
  tileable. Would need to be bundled or procedurally generated.
- **No simulation**: this is a pure visual shader (Gerstner + layered FX).
  Complements rather than replaces the simulated water field. It's the
  visual layer; the sim provides gameplay-relevant depth/flow.

---

## File Inventory

| File | Role |
|------|------|
| WaterMaterial.ts | Final composition: all layers -> material |
| uniforms.ts | Every Unity property as TSL uniform + sRGB handling |
| presets.ts | 8 Unity presets as JSON |
| waves.ts | Gerstner wave (2-wave, analytical normals) |
| depth.ts | Depth-based colour (shallow/deep, falloff, shore fade) |
| baseColor.ts | Base water colour from depth |
| normals.ts | Two-direction panning normal maps + distance blend |
| specular.ts | Phong specular with size/hardness + shadow layer |
| refraction.ts | Screen-space refraction with depth checks |
| caustics.ts | Parallax-based pseudo-projected caustics |
| surfaceFoam.ts | Surface foam + underwater parallax layer |
| intersection.ts | Intersection foam (edge detection + dissolve) |
| shoreline.ts | Animated shore waves |
| reflection.ts | Planar reflections + env probes + Fresnel |
| FramePacer.ts | 30/60fps adaptive rendering |
| demoScene.ts | Scene setup (terrain, meshes, lighting) |
| inspector.ts | lil-gui panel wired to all uniforms |
