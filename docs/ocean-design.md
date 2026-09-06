# Ocean Component — Design

> Status: Design. Deliverable for OCEAN-D.
> Supersedes the existing `Water` component (`packages/fiber/src/water.tsx`).
> Sources: [Poseidon analysis](vendor/poseidon.md), [Abyssal analysis](vendor/abyssal-ocean.md).

## What it is

A unified FFT ocean system. Poseidon's WebGPU compute pipeline (already
TSL) provides the base: 3-cascade Tessendorf spectrum, butterfly IFFT,
Jacobian foam, Fresnel + SSS shading. Abyssal's feature delta fills the
gaps: caustics, underwater rendering, buoyancy, shoreline foam.

Four quality tiers scale from full render to a simple reflective plane.
The component plugs into the plugin contract, providing height/normal/foam
channels that other capabilities consume.

Subpath: `@react-native-three/fiber/ocean`

---

## Component signature

```tsx
import { Ocean, TROPICAL, STORM } from "@react-native-three/fiber/ocean";

<Ocean />                         // zero-config: "surface" tier, sensible defaults
<Ocean tier="full" />             // everything: caustics, underwater, 3 cascades
<Ocean tier="choppy" />           // 3 cascades @ 64 res, no caustics/underwater, mobile
<Ocean tier="simple" />           // WaterMesh reflective plane (no FFT)
<Ocean {...TROPICAL} />           // named preset spread into props
<Ocean windSpeed={20} swell={0.8} foamCoverage={3} />  // stormy custom
```

---

## Props

Every prop is independent, continuous, and defaulted. `<Ocean />` with
zero props renders a usable ocean.

### Spectrum (sea state)

| Prop | Type | Default | Range | Unit | Update cost |
|------|------|---------|-------|------|-------------|
| `windSpeed` | number | 10 | 0–30 | m/s | recompute h0 |
| `windDirection` | number | 180 | 0–360 | degrees | recompute h0 |
| `fetch` | number | 500 | 100–2000 | km | recompute h0 |
| `depth` | number | 200 | 1–500 | m | recompute h0 |
| `swell` | number | 0.3 | 0–1 | — | recompute h0 |
| `swellDirection` | number | 220 | 0–360 | degrees | recompute h0 |
| `directionality` | number | 0.7 | 0–1 | — | recompute h0 |
| `amplitude` | number | 1 | 0–2 | — | recompute h0 |
| `choppiness` | number | 1.5 | 0–2.5 | — | uniform |
| `timeScale` | number | 1 | 0–3 | — | JS |

`windSpeed` and `windDirection` define the primary wind-sea. `swell` and
`swellDirection` add a secondary long-period wave from a different
direction (Poseidon's two-layer spectrum). `fetch` is how far the wind
has blown — longer fetch builds bigger waves. `depth` affects wave shape
near shore via TMA correction.

These are sea-state parameters, not instantaneous wind. They are
independent of the `wind` plugin channel (which drives grass/spray, not
the spectrum).

### Foam

| Prop | Type | Default | Range | Unit |
|------|------|---------|-------|------|
| `foamThreshold` | number | 0.4 | -0.5–1.5 | — |
| `foamCoverage` | number | 1 | 0.2–8 | — |
| `foamDecay` | number | 0.1 | 0.02–1 | — |
| `foamColor` | ColorRepresentation | "#ffffff" | — | — |
| `shoreWidth` | number | 10 | 0–50 | m |

Foam builds from the displacement Jacobian (wave breaking) and decays
over time. `shoreWidth` adds extra foam where water depth is shallow —
requires the `height` plugin channel from terrain.

### Water optics

| Prop | Type | Default | Range | Unit |
|------|------|---------|-------|------|
| `waterColor` | ColorRepresentation | "#001e0f" | — | — |
| `scatterColor` | ColorRepresentation | "#00443a" | — | — |
| `absorption` | [r, g, b] | [0.2, 0.05, 0.01] | 0–1 each | — |
| `clarity` | number | 0.5 | 0–1 | — |
| `subsurface` | number | 1.5 | 0–3 | — |
| `refraction` | number | 0.02 | 0–0.1 | — |

`absorption` is an RGB triplet controlling Beer-Lambert light extinction
at depth. Blue absorbs least, so deep water looks blue. `subsurface`
controls subsurface scattering intensity (SSS) — stronger on wave crests.

### Surface detail

| Prop | Type | Default | Range |
|------|------|---------|-------|
| `detailNoise` | number | 0.15 | 0–0.5 |

Procedurally generated tiling noise perturbs the normal at close range.
Breaks up surface uniformity without requiring a texture asset.

### Mesh and quality

| Prop | Type | Default | Notes |
|------|------|---------|-------|
| `tier` | `"full"` \| `"surface"` \| `"choppy"` \| `"simple"` | `"surface"` | See tier table |
| `size` | number | 500 | Patch extent in meters |
| `segments` | number | 128 | Render mesh subdivisions (vertex grid) |
| `resolution` | 64 \| 256 | per tier | FFT texture size (compute grid). 128/512 (odd log2 N) are held back pending the transform fix — see the ocean-hardening milestone. |

`segments` controls the render mesh vertex density. `resolution`
controls the FFT compute texture size — higher produces finer spectral
detail but costs more dispatches. They are independent.

### Render features

| Prop | Type | Default | Tier |
|------|------|---------|------|
| `caustics` | boolean | per tier | full |
| `underwater` | boolean | per tier | full |
| `ssr` | boolean | false | full, surface |
| `spray` | boolean | false | full, surface |

**Tier × boolean semantics:** `undefined` uses the tier default.
`true` forces on where the tier's resources permit — on `simple` tier
(no FFT maps), `caustics={true}` is a dev-mode warning, not an error.
`false` forces off regardless of tier.

### Integration

| Prop | Type | Default | Notes |
|------|------|---------|-------|
| `level` | number | 0 | World Y of water surface |
| `sunDirection` | [x, y, z] | [0.58, 0.58, 0] | Normalized direction to sun. Fallback when no Sky channel. |

`sunDirection` is used for specular highlights, subsurface scatter, and
caustic projection. It is a normalized direction vector (not a position).

**Precedence rule** (applies to all integration props):
explicit prop > plugin channel > built-in default.

---

## Quality tiers

Each tier is a budget preset. The tier sets defaults for resolution,
cascade count, and which render features are active. Individual props
can still override.

| | full | surface | choppy | simple |
|---|---|---|---|---|
| **FFT** | yes | yes | yes | no |
| **Resolution** | 256 | 256 | 64 | — |
| **Cascades** | 3 | 3 | 3 | — |
| **Foam** | Jacobian + shore | Jacobian | Jacobian | — |
| **Shading** | Fresnel + SSS + absorption | Fresnel + SSS | Fresnel + SSS | WaterMesh reflective |
| **Caustics** | yes | no | no | no |
| **Underwater** | yes | no | no | no |
| **Spray** | optional | optional | no | no |
| **SSR** | optional | optional | no | no |
| **Height probe** | yes (buoyancy) | yes | no | no |
| **Compute dispatches** | ~19/frame | ~19/frame | ~15/frame | 0 |
| **Target** | desktop | desktop | mobile | low-end |

`simple` tier uses `WaterMesh` internally — the same reflective plane
the current `Water` component renders. No compute shaders, no FFT.
This is the cheap tier for low-end devices, not a WebGL2 compat path
(the repo is WebGPU-only).

**Perf gate:** the FFT extraction task must verify that `surface` tier
(256 × 3 cascades) hits target frame rate on a mid-tier mobile device.
If it fails, the default tier drops to `choppy` — a one-line change if
caught early, a public API break if caught late.

**Tier changes and node identity.** Switching tiers swaps FFT resources
(different resolution, different cascade count). A tier change is a
re-registration: channel node handles are replaced, channel versions
bump, and consumers rebuild their materials. This matches the plugin
contract's identity invariant — the node handle is immutable for one
registration's lifetime, and a tier change is a new registration.

---

## Plugin channels

Ocean registers as a plugin via the plugin contract.

### Provides

| Channel | CPU view | GPU view (TSL node) | Notes |
|---------|----------|---------------------|-------|
| `waterLevel` | `number` | — | World Y of the surface |
| `waterHeight` | `(x: number, z: number) => number` | displacement node | Displaced height at world XZ. CPU view uses the height probe for buoyancy. GPU node feeds vertex displacement. |
| `waterNormal` | — | normal node | Surface normal from slope fields. |
| `waterFoam` | — | foam node | Jacobian foam coverage (0–1). |
| `caustics` | — | intensity node | Caustic brightness at world XZ (tier full only). Zero node when disabled. |

**Amendment (2026-09-04, `unified-ocean`).** The shipped v1 provides **only
`waterHeight`, cpu-only, camera-locked** — `() => number`, the surface height
directly under the camera (what underwater fog needs). The `(x, z) => number`
generalization and the displacement `node` view land with buoyancy. This is the
plugin contract's first real use by a capability; the other four channels stay
deferred to the Unified world milestone.

**Height probe mechanism.** The CPU view of `waterHeight` is synchronous
but reads from an async GPU readback — the value is necessarily 1–2
frames old. The probe renders a low-res (1×1 or small grid) displacement
lookup into a readback buffer each frame. An iterative
inverse-displacement solve (4 fixed-point iterations) corrects for
Lagrangian horizontal displacement (`choppiness > 0`). On tiers without
a height probe, the CPU view returns `level` (flat approximation).

**Staleness contract:** consumers of `waterHeight.cpu()` receive the
most recent completed readback. The value lags by 1–2 frames. This is
acceptable for buoyancy (smooth motion) but not for frame-accurate
collision. Document this on the channel.

### Consumes

| Channel | Required | Source | Purpose |
|---------|----------|--------|---------|
| `height` | optional | Terrain / Planet | Shoreline foam, caustic depth, underwater seabed |
| `wind` | optional | Wind | Spray direction, optional spectrum modulation |
| `sunDirection` | optional | Sky | Sun vector for specular, SSS, caustics |

When `height` is not provided, shoreline foam is disabled and caustics
assume infinite depth. When `wind` is not provided, spray uses the
ocean's own `windDirection`. When `sunDirection` is not provided,
the `sunDirection` prop is used.

### Plugin definition

```typescript
export const OceanPlugin = definePlugin({
  name: "ocean",
  provides: {
    waterLevel:  { cpu: "number", required: true },
    waterHeight: { cpu: "(x: number, z: number) => number", node: "Node", required: true },
    waterNormal: { node: "Node" },
    waterFoam:   { node: "Node" },
    caustics:    { node: "Node" },
  },
  consumes: {
    height:       { optional: true },
    wind:         { optional: true },
    sunDirection: { optional: true },
  },
  renderPass: "transparent",
  renderOrder: 0,
});
```

---

## Sky and Wind integration

### Sky

Ocean needs a sun direction for specular, SSS, and caustic projection.
Three resolution paths, in priority order:

1. **Explicit prop** — `sunDirection={[0.58, 0.58, 0]}` on Ocean.
   Highest priority.
2. **Plugin channel** — if Sky provides `sunDirection`, Ocean consumes
   it. Both components stay in sync automatically.
3. **Ocean default** — `[0.58, 0.58, 0]`. Works for quick setup.

### Wind

Sea-state `windSpeed`/`windDirection` props are independent of the wind
plugin channel. The spectrum defines average conditions over hours; the
wind bus defines instantaneous gusts.

When the `wind` channel is available, Ocean uses it for:
- Spray particle trajectories (blown downwind)
- Optional surface ripple modulation (detail noise intensity)

It does NOT override spectrum `windSpeed`/`windDirection` — those are
sea-state params, not weather.

---

## Control surface

Groups match the props sections. Each group maps to a `<Group>` in the
ControlPanel v2.

### Spectrum group (10 controls)

| Control | Type | Label | Unit |
|---------|------|-------|------|
| windSpeed | Slider | Wind speed | m/s |
| windDirection | Slider | Wind dir | ° |
| fetch | Slider | Fetch | km |
| depth | Slider | Depth | m |
| swell | Slider | Swell | — |
| swellDirection | Slider | Swell dir | ° |
| directionality | Slider | Spread | — |
| amplitude | Slider | Amplitude | — |
| choppiness | Slider | Choppiness | — |
| timeScale | Slider | Time scale | — |

### Foam group (5 controls)

| Control | Type | Label | Unit |
|---------|------|-------|------|
| foamThreshold | Slider | Threshold | — |
| foamCoverage | Slider | Coverage | — |
| foamDecay | Slider | Decay | — |
| foamColor | ColorPicker | Foam color | — |
| shoreWidth | Slider | Shore width | m |

### Water optics group (8 controls)

| Control | Type | Label | Unit |
|---------|------|-------|------|
| waterColor | ColorPicker | Water color | — |
| scatterColor | ColorPicker | Scatter color | — |
| absorption[0] | Slider | Absorb R | — |
| absorption[1] | Slider | Absorb G | — |
| absorption[2] | Slider | Absorb B | — |
| clarity | Slider | Clarity | — |
| subsurface | Slider | Subsurface | — |
| refraction | Slider | Refraction | — |

### Sun and sky group (3 controls)

| Control | Type | Label | Unit |
|---------|------|-------|------|
| sunElevation | Slider | Elevation | ° |
| sunAzimuth | Slider | Azimuth | ° |
| detailNoise | Slider | Detail noise | — |

Sun elevation/azimuth are derived controls that compute `sunDirection`
from angles. Only shown when no Sky component is mounted.

### Render group (5 controls)

| Control | Type | Label |
|---------|------|-------|
| tier | Select | Quality |
| caustics | Toggle | Caustics |
| underwater | Toggle | Underwater |
| ssr | Toggle | SSR |
| spray | Toggle | Spray |

### Presets bar

| Preset | Character |
|--------|-----------|
| Tropical calm | Low wind, high clarity, warm scatter, gentle swell |
| Golden hour | Low sun elevation, warm tones, medium waves |
| Open storm | High wind, high foam coverage, dark water, strong swell |
| Glass morning | Near-zero wind, max clarity, flat surface, high SSS |

---

## Presets

Presets are named prop objects, not an enum. Spread them into Ocean.

```typescript
export const TROPICAL: Partial<OceanProps> = {
  windSpeed: 5, swell: 0.2, clarity: 0.8,
  waterColor: "#003322", scatterColor: "#007755",
  subsurface: 2, foamCoverage: 0.5,
};

export const STORM: Partial<OceanProps> = {
  windSpeed: 25, swell: 0.8, amplitude: 1.5,
  foamCoverage: 4, foamDecay: 0.05,
  waterColor: "#001108", clarity: 0.2,
};

export const GOLDEN_HOUR: Partial<OceanProps> = {
  windSpeed: 8, swell: 0.4, subsurface: 2.5,
  scatterColor: "#884422", sunDirection: [0.37, 0.19, 0.61],
};

export const GLASS: Partial<OceanProps> = {
  windSpeed: 1, swell: 0.05, clarity: 0.95,
  subsurface: 2.5, foamCoverage: 0.2,
  detailNoise: 0.05,
};
```

```tsx
<Ocean {...TROPICAL} windSpeed={7} />  // preset + override
```

---

## File structure

```
packages/fiber/src/
  ocean.tsx            Ocean component, OceanPlugin definition, presets
  ocean-fft.ts         FFT core: butterfly IFFT, spectrum init, cascade mgmt
  ocean-material.ts    Surface shading: Fresnel, SSS, foam, absorption (TSL)
  ocean-caustics.ts    Caustic pass: inverse Jacobian of refracted rays (TSL)
  ocean-underwater.ts  Underwater: height probe, Snell's window, TIR, fog (TSL)
```

The existing `water.tsx` stays as-is. `Ocean` with `tier="simple"` uses
`WaterMesh` internally (same path). The `Water` component is not
deprecated yet — it remains available at `/water`.

---

## Scope exclusions

This design does NOT cover:

- **FFT implementation details** — covered by the FFT extraction task.
- **GLSL-to-TSL port mechanics** — covered by the caustics/underwater tasks.
- **Bloom / tonemapping / supersampling** — render pipeline concerns.
  Belong in the Effects system, not the ocean.
- **Terrain caustic material integration** — terrain consumes the
  `caustics` channel; its material changes are a terrain task.
- **Screen-space reflections implementation** — marked optional,
  designed when there's a working SSR pass in the Effects system.
- **Buoyancy hook API** — `useOceanHeight` convenience hook designed
  when buoyancy is built. The channel provides the data; the hook
  is a consumer concern.
