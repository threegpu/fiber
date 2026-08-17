# Gaia — Procedural Grass Generation

> Author: Owen Yuwono (owenyuwono). License: MIT.
> Stack: Vite + Three.js r160 (WebGL2), pure ESM. 470 tests via node:test.

## What It Is

A genome-driven procedural grass generator. No authored 3D models anywhere.
Every blade, seed head, and field is derived from a 39-gene continuous vector
plus a deterministic seed. The only binary asset is a CC0 HDRI for lighting.

The CLAUDE.md reveals Gaia was forked from a tree generator — it shares the
"flora" schema naming convention and still has tree-era code parked (biosphere,
dendrogram, gallery SDF renderer). The grass specialization is complete and
clean.

---

## Architecture: Two Halves

### 1. Generation Pipeline (pure ESM, no Three.js, Node-testable)

```
PlanetEnvelope (gravity, medium, light, wind, aridity, temperature, starTemp)
  + seed
  -> randomGenome(env, seed)          genome.js         39-gene continuous vector
  -> buildSkeleton(genome, rng)       skeleton.js       clump of tiller chains
  -> solveProportions(graph, env, g)  proportions.js    radius taper, arch, droop
  -> generateFoliage(graph, genome)   foliage.js        seed-head instance set
  -> resolve(genome, env)             genome.js         sequences the above
```

### 2. Render Pipeline (Three.js)

- **Blade mesh**: `bladeMesh.js` walks the graph into merged tapered-ribbon
  BufferGeometry (midrib crease, cross-section curl, twist, per-vertex AO /
  swayFactor / colorSeed).
- **Material**: `MeshStandardMaterial` + `onBeforeCompile` injecting wind,
  color tint, procedural blade texture, and canopy shading model.
- **Field**: `InstancedMesh` with Poisson-disk scatter (`fieldScatter.js`).
- **Post**: RenderPass -> UnrealBloom -> SMAA -> OutputPass (ACES tonemap).

---

## Key Techniques

### Continuous Morphospace (the big idea)

All 39 genes are continuous floats in [0,1]. Lawn, meadow, cereal, wetland
forms are **regions of this space**, not `if (type === ...)` branches. The
15 presets in `presets.js` are pure gene-vector bookmarks with zero custom
logic. This means:

- Interpolation between any two presets produces a valid intermediate form.
- Mutation (perturbation of genes) produces nearby species.
- The slider UI works because each gene is a smooth continuous axis.

a vegetation species system might define three
palette families (meadow/jungle/autumn) as discrete recipe functions. Gaia's
approach would replace those with regions in a continuous gene space, letting
biome interpolation produce naturally graded transitions.

### Deterministic RNG with Frozen Draw Order

All randomness from `mulberry32` (a single-function 32-bit PRNG in `rng.js`).
The RNG draw order is FROZEN and documented per-draw in the file header.
Changing the count or order of draws reshuffles every downstream value.

**Rule**: new genes are appended AFTER the existing last draw. structuralSeed
is draw 19; blade-silhouette genes are draws 20+. This preserves backward
compatibility for existing seeds.

same pattern as a `mix32` detmath function — deterministic from
seed. The draw-order discipline is worth adopting for any genome-like system.

### Fractional-Count Crossfade

The trick for smooth gene interpolation on integer-valued properties (blade
count, segment count). Given fractional count x (e.g. 5.7 blades):

- Build floor(x) full elements.
- Build ONE extra element at weight `frac = x - floor(x)`.
- Scale that element's radius AND length by frac, so it grows in from zero.

At frac~0 the element is invisible; at frac~1 it matches full size. No
population discontinuity when the gene changes continuously.

### Blade Mesh Construction

`bladeMesh.js` builds ribbons with parallel-transport frames:

- **Per-node ring**: 2 vertices (LEFT/RIGHT) for flat blade, 3 vertices
  (LEFT/MIDRIB/RIGHT) with midrib crease, or 8-vertex ring for round tubes
  (stemRoundness > 0).
- **Taper**: constant width up to 60% height, then quadratic narrowing to
  tip. `bladeTaper` controls sharpness. Not a full-length triangle.
- **Blade silhouette**: `bladeShape` adds a sin-hump belly at `widestPos`.
  Produces lanceolate, strap, elliptic, acuminate shapes from two genes.
- **Cross-section curl**: parabolic channel that cups the blade width-wise.
  Normals tilt inward (concave shading).
- **Blade twist**: spirals the parallel-transport frame along the blade.
  Max ~1.25 turns at `bladeTwist=1`.
- **Stem roundness**: continuous flat-blade-to-round-tube axis. 0 = flat
  ribbon, 1 = circular culm (reeds, bamboo). Intermediate = thick stem.
- **Edge raggedness**: independent deterministic jitter on each edge vertex.

**Output attributes**: position, normal, UV, AO (0.55 base -> 1.0 tip),
swayFactor (0 base -> 1 tip), colorSeed (per-blade hash).

### Condition-Driven Color System

A multi-layer pigment stack in both JS (`computeColorAxes` in genome.js,
`colorStackRGB` in colorRamp.js) and GLSL (bladeMesh.js `bladeColorTint`):

```
Layer 0: Base green      <- chlorophyll vigour (fertility+water+shade)
Layer 1: Senescence      <- drought + heat -> gold -> straw
Layer 2: Anthocyanin     <- cold x light gate -> red/purple/bronze
Layer 3: Glaucous wax    <- aridity + sun -> blue-grey desaturation
Layer 4: Species hue     <- constrained shift (yellower <-> bluer)
Layer 5: Star spectrum   <- speculative (cool star -> redder/darker)
Layer 6: Per-blade var   <- colorSeed x uColorVariation
Layer 7: Base-tip grad   <- tips slightly lighter and yellower
```

The JS and GLSL versions use the same anchor colors (sRGB in JS, linear
RGB in shader). Environment drives axes live — climate sliders shift color
without regenerating the genome.

**Anchor colors (sRGB)**: pale #8CAF5A, deep #225A22, gold #D7C846,
straw #BEA56E, antho #8C3246, glaucous #6082B6.

### Procedural Blade Texture (Fragment Shader)

No image maps. All computed from UV coordinates per-fragment:

- **Longitudinal veins**: periodic in U, converging toward tip, domain-warped
  by fBM. Faded into the basal sheath.
- **Midrib band**: cubicPulse at U=0.5, wider near base.
- **Fibre mottle**: anisotropic fBM (high freq along blade length).
- **Tip/edge dryness**: smoothstep toward straw color at tips and edges.

Controlled by `uVeining` uniform. At 0 = smooth flat color (identity).

### Canopy Shading Model (Fragment Shader)

Three shader modifications via `onBeforeCompile`:

1. **Normal bias**: blend toward view-space up by k=0.65. Unifies shading
   across blades with different orientations. Eliminates per-blade sparkle.
2. **Wrap/half-Lambert diffuse**: `(dot(N,L) + 0.5) / 1.5` squared. Removes
   hard terminator while keeping energy near-correct.
3. **Thin-blade translucency**: additive backlight (`pow(dot(V,-L), 4) * 0.5`)
   gated to tips via swayFactor. Subsurface scatter approximation.

Plus a glaucous Fresnel rim for waxy species.

### Wind Displacement (Vertex Shader)

Simple world-space vertex displacement in `windGlsl.js`:

- **Primary gust**: sin wave along wind direction, phase = worldPos dot
  windDir + time. Amplitude = strength x flex x 1.2.
- **Turbulence**: irrational-ratio frequency (2.73x), breaks lockstep.
- **Cross-sway**: perpendicular component at 0.83x frequency, small (0.08x).
- **Flex curve**: `pow(swayFactor, 1.0)` — uniform bend along blade (vs
  1.5 exponent for trees where the base stays rigid).

`uWindStrength=0` guarantees zero displacement (exact rest pose).

Instancing-aware: the wind computes world position through instanceMatrix.

### Field Scatter (Bridson Poisson-Disk)

`fieldScatter.js` — deterministic blue-noise distribution:

- Bridson 2007 algorithm on XZ disc (radius=8, minDist=0.35).
- Per-instance decoration: Y-rotation, width scale [0.80-1.20], height
  scale [0.75-1.35], color jitter [-1, +1].
- Two-phase approach: sampling finalized before decoration draws (no
  interference).
- Produces ~1500 clumps in default 8m-radius disc.

### Mutation & Biosphere (Parked but Complete)

`mutate.js` — schema-driven, genome-agnostic mutation:

- Per-gene fire probability by tier: structural 6%, proportions 35%,
  cosmetic 80% (each multiplied by strength [0,1]).
- Continuous genes: U(-1,+1) x span x K x strength perturbation.
- K values: proportions 20% of range, cosmetic 35% of range.
- Every child gets a fresh structuralSeed regardless.

`biosphere.js` — phylogeny generator:

- Rolls one ancestral genome, then branch-mutates into N species.
- Weighted parent selection (sqrt decay + floor) produces both siblings
  and multi-generation depth.
- Each step uses a decorrelated seed (golden-ratio XOR).
- Returns `{ species[], tree: { nodes[] with divergence/depth } }`.

this is the machinery for a meadow ecology. One
ancestral grass genome produces a family of related species. Combined with
the field scatter, you get a multi-species meadow from one seed.

---

## What Extracts Into the Library

### Immediately Useful

1. **Continuous genome pattern** — schema-declared genes with tiers,
   deterministic draw order, environment-driven offsets. Replaces the
   discrete palette/recipe approach in vegetation-species.ts.

2. **Blade mesh builder** — ribbon geometry with parallel-transport,
   midrib, curl, twist, roundness. Our `bladeClump` in the library
   could adopt the silhouette genes (bladeShape, widestPos) and the
   cross-section curl for more varied grass shapes.

3. **Color pigment stack** — condition-driven rather than preset-driven
   color. Seven stacked layers driven by environment. Could replace
   hardcoded RGB tuples in a grass/tree material.

4. **Wind model** — the grass-tuned wind displacement (flex=1.0, higher
   amplitude, more turbulence) would be a direct drop-in for a `bakeFlex`
   / wind shader system.

5. **Field scatter** — Bridson Poisson-disk. Our `sphere-scatter` uses
   a simpler grid-based approach; the Poisson disk gives better blue-
   noise distribution without visible grid artifacts.

### Future Extraction

6. **Biosphere mutation** — schema-driven species families from a single
   ancestor. This is the path to diverse meadows where 5-10 related
   grass species coexist, each slightly different.

7. **Fractional-count crossfade** — the continuity trick for smooth
   integer-property transitions. Useful anywhere a gene controls a count.

---

## Known Limitations & Gotchas

- **onBeforeCompile is invisible to CI**: shader code is compiled only at
  runtime. Build and tests pass even when GLSL is broken.
- **Weep bug (tree code, parked)**: accumulated per-level rotation spirals
  on deep canopies. Not relevant to grass but noted.
- **No LOD**: structured for it (leaf texture takes resolution arg) but not
  wired. Field view at high instance counts needs it.
- **WebGL2 only**: no WebGPU path. The `onBeforeCompile` injection pattern
  is specific to Three.js's WebGL shader pipeline.
- **Single tonemap**: OutputPass does ACES. Setting sRGB on the renderer
  causes double-tonemapping ("muddy brown" bug).

---

## File Inventory

| File | Role | Three.js? | Testable? |
|------|------|-----------|-----------|
| genome.js | Gene vector + resolve pipeline | No | Yes |
| genomeSchema.js | 39-gene schema + distance metric | No | Yes |
| skeleton.js | Clump-of-tillers builder | No | Yes |
| proportions.js | Radius + arch + droop solver | No | Yes |
| foliage.js | Seed-head instance set | No | Yes |
| bladeMesh.js | Ribbon geometry + material | Partial | Geometry: Yes |
| windGlsl.js | GLSL wind strings | No | Yes |
| fieldScatter.js | Bridson Poisson-disk scatter | No | Yes |
| colorRamp.js | Pigment -> RGB mapping | No | Yes |
| biosphere.js | Phylogeny species families | No | Yes |
| mutate.js | Schema-driven mutation | No | Yes |
| presets.js | 15 named gene-vector bookmarks | No | Yes |
| rng.js | mulberry32 PRNG | No | Yes |
| viewer.js | Three.js scene + camera + post | Yes | No |
| main.js | UI wiring + boot | Yes (DOM) | No |
| environment.js | HDRI IBL loader | Yes | No |
| ground.js | Ground plane + shadow | Yes | No |
| renderModes.js | lit/unlit/wireframe/normals/ao | Yes | No |
| billboardField.js | Billboard-card field variant | Yes | No |
