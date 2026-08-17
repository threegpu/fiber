# Dryad — Procedural Tree Generation

> Author: Owen Yuwono (owenyuwono). License: MIT.
> Stack: Vite + Three.js r160 (WebGL2), pure ESM. `vite-plugin-glsl` for GLSL imports.

## What It Is

The tree-focused counterpart to Gaia (grass). Same genome-driven continuous
morphospace, same deterministic RNG discipline, but a much deeper pipeline:
recursive branching, pipe-model proportions, allometric scaling, procedural
bark, Gielis superformula leaf sprites, hierarchical skeletal wind, and a
root system. This is the parent codebase — Gaia was forked from it.

The shared infrastructure (genome schema, mutation, biosphere, mulberry32 RNG,
color ramp) is nearly identical between the two repos. This document focuses
on what Dryad adds.

---

## Architecture (shared skeleton, different flesh)

### Generation Pipeline (pure ESM, Node-testable)

```
PlanetEnvelope + seed
  -> randomGenome(env, seed)          genome.js         continuous gene vector
  -> deriveTraits(genome)             allometry.js      size-driven scaling laws
  -> buildSkeleton(genome, rng)       skeleton.js       RECURSIVE branch graph
  -> solveProportions(graph, env, g)  proportions.js    pipe model + gravity droop
  -> generateFoliage(graph, genome)   foliage.js        leaf-cluster instances (SoA)
  -> growRootSystem(graph, genome)    roots.js          taproot + lateral + buttress
  -> resolve(genome, env)             genome.js         sequences the above
```

### Render Pipeline (Three.js)

- **Branch mesh**: ONE merged tapered-tube BufferGeometry (parallel-transport
  framed, fork joints bridged, per-vertex AO + bone wind indices).
- **Bark material**: MeshStandardMaterial + onBeforeCompile injecting
  furrow-guided FBM procedural bark.
- **Leaf mesh**: ONE InstancedMesh of alpha-cutout cards with procedural
  leaf sprites (Gielis superformula + space colonization veins).
- **Wind**: hierarchical per-bone rotation matrices uploaded as DataTexture.
- **Post**: same as Gaia (Bloom -> SMAA -> OutputPass with ACES).

---

## Key Techniques (what Dryad adds beyond Gaia)

### 1. Allometry — Physical Scaling Laws

`allometry.js` is the ONE place genes are coupled, and it's via physical
law, not archetype identity. `trunkHeight` drives a master `sizeFactor`:

```
sizeFactor(0.0) = 0.45   (short bush)
sizeFactor(0.5) = 1.00   (identity — no change)
sizeFactor(1.0) = 10.0   (tall tree)
```

Below 0.5: linear ramp. Above 0.5: exponential `10^(2*(t-0.5))`.

The sizeFactor then couples:
- **Girth**: radius proportional to sizeFactor^GIRTH_EXP (currently 0 = decoupled)
- **Leaf area**: cluster card size proportional to sizeFactor^0.5
- **Tier count**: whorl tiers proportional to sizeFactor^0.7
- **Branch order**: +round(log10(size) * 2) recursion levels
- **Root scale**: proportional to sizeFactor^1.0

**Identity-centered**: at sizeFactor=1 every derived value is exactly 1.0
(or additive 0), so default presets are byte-identical.

the library.s `branchingPlant` takes discrete
height/girth/tier parameters. Allometric coupling would make a single
"size" slider produce coherent trees instead of needing manual coordination.

### 2. Recursive Branching Skeleton

Unlike Gaia's linear tiller chains, Dryad's `skeleton.js` builds a true
recursive branch graph:

- Trunk -> primary branches -> secondary -> fine twigs.
- MAX_BONES ~900 (not a render limit — mesh reads graph directly).
- Fractional-count crossfade on branch counts (same trick as Gaia's tillers).
- Key genes: `branchiness`, `branchFactorN`, `branchAngle`, `lengthRatio`,
  `apicalBias` (suppresses laterals), `tillering`, `radialOrder`.

### 3. Pipe Model Proportions

`proportions.js` uses the **pipe model** (Leonardo's rule) for radii:
the sum of cross-sectional areas of child branches equals the parent's.
This is how real trees work — and it's why the seed never sets thickness.

Additional passes:
- Gravity droop accumulation down each branch chain.
- Tip taper toward terminal nodes.
- Weep (willow cascade) — a post-pass. Known bug: accumulates spiral.

### 4. Procedural Bark (Furrow-Guided FBM)

`barkMaterial.js` — the bark is NOT voronoi. It's **furrow-guided FBM**:

- **Cylinder embedding**: `cos(around)/sin(around)` on the branch frame
  gives seamless wrap with no UV seam.
- **Furrow flow coordinates**: the FBM organic ridges follow branch direction
  plus furrow guides, not an arbitrary UV mapping.
- **Furrow count**: driven by `barkScale` gene, rounded to integer for
  seamless wrap. Range controlled by `BARK_FURROW_MIN/MAX`.
- **Horizontal cross-fractures** (S1 term): thin recessed cracks that chop
  vertical ridges into stacked oak-scale plates. Driven by `barkPlates` gene.
  Zero = strict no-op.
- **Analytic normal**: finite-difference the furrow height in around/along
  directions. Tilt in VIEW space via `vViewTangent` (modelMatrix not
  available in fragment).
- **Color genes**: `barkHue` (grey -> warm brown/red), `barkLightness`
  (dark -> pale/birch).
- **Debug mode**: `furrows` render mode shows the raw furrow field for tuning.

the library.s `branchingPlant` uses a simple brown
MeshStandardMaterial. The furrow-guided FBM bark could be extracted as a
library material — the cylinder-embedding trick avoids UV seams on
procedural tubes.

### 5. Leaf Sprites — Gielis Superformula + Space Colonization Veins

`leafTexture.js` generates procedural leaf sprites (no image files):

**Shape** — Gielis superformula:
```js
superformulaPoint(theta, { m, n1, n2, n3, a, b })
```
Five genes control the shape:
- `leafWidth` — breadth
- `leafLength` — axial stretch
- `leafTip` — n1 sharpness
- `leafSerration` — margin teeth (serration frequency modulation)
- `leafLobing` — m parameter for palmate/maple shapes

Simple ovate at `leafLobing=0`. Math is pure + Node-tested.

**Veins** — space colonization (Runions algorithm):
Grows a midrib-to-margin vein network. The algorithm places attractor
points at the leaf margin, then iteratively grows vein segments toward
the nearest unoccupied attractors. Produces realistic branching vein
patterns.

**Cluster rendering** — the production mode. One multi-leaf sprite per
anchor point. Each sprite composites 5-8 individual leaves at varied
angles/scales into one alpha-cutout card. This keeps instance count sane
while reading as dense foliage.

### 6. Canopy Sphere-Normals

Leaves are lit by an **outward-from-canopy-center** normal rather than
their geometric face normal. This makes the crown shade as a soft sphere
(volume) instead of a collection of flat cards. The effect is a smooth
light-to-shadow gradient across the canopy — the single biggest visual
upgrade over naive leaf rendering.

Combined with `exposure` (0=inner/shaded, 1=outer/sunlit) per instance,
this gives believable canopy depth.

a foliage material could adopt canopy sphere-normals
for a significant visual upgrade with zero geometry cost.

### 7. Hierarchical Skeletal Wind

Three components:

**windSolver.js** (pure, no Three.js):
- Per-bone local rotation from time + deterministic phase (Wang hash) +
  stiffness.
- Top-down composition: world_child = world_parent * local_child.
- Pivot-rotation matrices (T(pivot) * R(axis, angle) * T(-pivot)).
- Output: Float32Array of 4x4 column-major matrices.

**windSkinGlsl.js** (shared GLSL):
- Bone-skinning displacement injected into both bark and leaf materials.
- Leaf instances get flutter/tumble on top of bone-follow.

**Viewer integration**:
- Bone matrices uploaded as a DataTexture each frame.
- `windStrength=0` = exact identity matrices (zero displacement).

This is much more sophisticated than Gaia's simple vertex-displacement
wind. Branches sway from pivot points; leaves follow their branch plus
independent flutter.

the library.s wind system (bakeFlex + vertex shader)
is closer to Gaia's approach. The hierarchical bone wind would be a
significant upgrade for trees but is heavier to implement.

### 8. Root System

`roots.js` — three root types from one genome:

- **Taproot**: central downward root, depth from genome.
- **Lateral roots**: radial spread from trunk base.
- **Buttress roots**: surface flares at trunk base.

Key design: roots use an ISOLATED RNG sub-stream
(`mulberry32(structuralSeed ^ ROOT_SALT)`) so they never perturb canopy
or foliage determinism.

A ground-reveal toggle fades the ground plane to inspect roots.

### 9. Forest Scatter

`forest.js` + `poisson.js` — Poisson-disk tree placement for forest view.
Same Bridson algorithm as Gaia's fieldScatter but tuned for trees
(larger spacing, height/width variation per instance).

---

## Genome Differences from Gaia

Dryad uses `FLORA_SCHEMA` with ~50+ genes (vs Gaia's 39 `GRASS_SCHEMA`).
Additional gene categories:

| Category | Examples |
|----------|---------|
| Branching | branchiness, branchFactorN, branchAngle, lengthRatio, apicalBias |
| Stature | trunkHeight (drives allometry), stemGirth, taper |
| Leaf shape | leafWidth, leafLength, leafTip, leafSerration, leafLobing |
| Leaf distribution | appendageDensity, needleLeaf, frondLeaf, rosette |
| Bark | barkHue, barkLightness, barkScale, barkPlates |
| Posture | rigidity, droopBias, weep |
| Body plan | tillering, radialOrder, succulence, ribbing, spininess |

The genome schema is explicitly designed for eventual fauna extension:
`FAUNA_SCHEMA_STUB` in genomeSchema.js, and mutate.js is genome-agnostic.

---

## What Extracts Into the Library

### Immediately Useful

1. **Furrow-guided FBM bark material** — seamless cylindrical procedural
   bark with analytic normals. Direct upgrade for branchingPlant.

2. **Canopy sphere-normals** — volume-lit foliage from one normal bias.
   Zero geometry cost, big visual payoff for a foliage material.

3. **Allometric scaling** — size-driven coupling for coherent trees.
   One slider produces a tree that looks right at any stature.

4. **Gielis superformula leaf shapes** — procedural leaf outlines from
   five genes. Generates ovate, serrated, lobed, palmate shapes from
   continuous parameters.

5. **Space colonization veins** — Runions algorithm for realistic vein
   networks. Could generate veins for a foliage alpha texture.

### Future Extraction

6. **Hierarchical bone wind** — per-pivot rotation matrices composed
   top-down. Much more convincing tree sway than vertex displacement.

7. **Root system** — procedural roots with deterministic sub-streams.
   Visual enrichment for the base of trees.

8. **Pipe-model proportions** — Leonardo's rule for branch radii. More
   physically correct than a fixed-taper approach.

---

## Shared Code with Gaia

| Module | Shared? | Notes |
|--------|---------|-------|
| rng.js (mulberry32) | Identical | Same PRNG |
| mutate.js | Identical | Genome-agnostic |
| biosphere.js | Identical | Phylogeny generator |
| colorRamp.js | Similar | Same pigmentToColor, Gaia adds colorStackRGB |
| genomeSchema.js | Different | FLORA_SCHEMA (trees) vs GRASS_SCHEMA (grass) |
| genome.js | Different | Different genes, same patterns |
| skeleton.js | Different | Recursive vs linear |
| proportions.js | Different | Pipe model vs simple taper |
| presets.js | Different | Tree presets vs grass presets |

---

## Known Limitations

- **Weep bug**: accumulated per-level rotation spirals on deep canopies.
  Willow preset kept shallow.
- **onBeforeCompile invisible to CI**: same as Gaia. Shader breaks are
  silent until runtime.
- **No LOD**: structured-for but not wired. Leaf texture takes a resolution
  arg; forest view would need it.
- **Non-tree forms render as plain tubes**: grass/cactus/kelp surface
  features were SDF tricks not yet reimplemented for mesh.
- **WebGL2 only**: no WebGPU path.
