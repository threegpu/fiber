# Canalisation — Auxin-Driven Plant Simulation

> Author: AJ Smith (aj-dev-smith) + Claude Opus 5. License: MIT.
> Stack: Vanilla JS (no framework), WebGL2, zero runtime dependencies. Node 18+ build.
> Source: ~10,300 lines across 14 numbered modules in `src/`.

## What It Is

A procedural plant engine where nothing about the plant's shape is drawn. Every
form — leaf positions, vein networks, leaf silhouettes, petal counts, fruit
lobing — falls out of one auxin transport equation running on cellular geometry.
Two PIN polarisation modes (up-the-gradient for phyllotaxis, with-the-flux for
vasculature) switch by local auxin concentration. Nine species, full life cycle
(germinate through senescence), a conifer with second-order branching. Runs
real-time in a browser.

This is a genuinely novel piece of work. The simulation fidelity is unusual: a
real wind field (Kolmogorov spectrum, log-law profile, divergence-free), stems as
coupled damped cantilevers, leaf fall as quasi-steady plate aerodynamics, petiole
droop from the pipe model. The documentation is exceptional — negative results
are preserved and falsified hypotheses are kept runnable.

---

## Architecture

```
src/00_math.js       vec3/mat4, mulberry32 seeded PRNG, smoothstep
src/10_auxin.js      THE ENGINE: CellField (CSR graph) + stepAuxin() solver
src/15_pathogen.js   infection agent — local, spreads through tissue
src/20_meristem.js   growing tip: cell division on a dome, organ initiation
src/25_margin.js     leaf outline from margin convergence points
src/30_leaf.js       blade lattice, vein canalisation, bake
src/35_fruit.js      ovary as icosphere shell, swelling, ripening wave
src/37_wind.js       Kolmogorov wind field, JS + GLSL from ONE baked table
src/38_shoot.js      FALSIFIED: whole-plant auxin transport (ships disabled)
src/39_fall.js       blade aerodynamics: quasi-steady plate, flutter/tumble/glide
src/39a_stem.js      stem as coupled damped cantilevers off Murray's law radii
src/40_plant.js      organism: axes, branching, gravitropic set point, senescence
src/50_geom.js       sim -> triangles/ribbons/points, vein LOD, cell table
src/60_render.js     WebGL2 forward renderer: bloom, DoF, colour grade
src/70_app.js        species presets, camera director, scene, four render views
src/80_main.js       UI wiring
```

Build: `node build.js` concatenates `src/` into a single `canalisation.html`.
No server needed. Build script validates the bundle parses before writing.

## Key Techniques

### 1. The Auxin Solver — One Equation, Every Organ

`stepAuxin()` is topology-agnostic. It runs on a 2D sheet (meristem), a 1D chain
(leaf margin), a triangular lattice (leaf blade), an icosphere (fruit). Geometry
decides what emerges; the solver is always the same. CellField stores cells in
flat typed arrays with CSR neighbour graph. Each directed edge carries its own
PIN state.

### 2. Wind Field — Physically Grounded, One Source of Truth

`37_wind.js` builds a mode table (Kolmogorov amplitudes, Taylor frequencies),
evaluates it in JS (`windAt()`), and emits GLSL from the same table. The two
cannot diverge. Exactly divergence-free (each mode's velocity is perpendicular
to its wavevector). Log-law boundary layer from measured roughness length. No
hand-tuned sway frequencies anywhere.

### 3. Stem Mechanics — Not Animation

`39a_stem.js`: axes as coupled damped cantilevers. EI computed from radii that
Murray's law grew. First bending mode lands within 0.90-1.21x of analytic
prediction. The old vertex-shader sway (`SWAY`) is deleted — geometry moves for
real. Wind loads through the same plate model used for leaf fall.

### 4. Falling Leaves — Emergent Aerodynamics

`39_fall.js`: quasi-steady plate dynamics. Whether a blade flutters, tumbles, or
glides depends on its dimensionless moment of inertia, set by the width its own
margin grew. Blades on one plant don't fall alike. Four stated constants were
replaced by physics. Every number is physical, biological, or published — no
tuning section.

### 5. GLB Export to Three.js

`tools/blender_export.mjs` grows a specimen headlessly and writes `.json` + `.bin`
for Blender/Cycles. `demo/` puts grown plants into a stock Three.js scene (no
fork) with terrain, grass, water, rocks. Plants are static geometry (growth
happened offline). The bridge reuses the shipped `makeSpecimen`/`drawSpecimen`
pipeline — adds no geometry code.

### 6. Seeded Determinism

`mulberry32` PRNG throughout. A species seed reproduces a specimen exactly.
Same discipline as Dryad/Gaia.

---

## What Matters for Everygame

**The simulation engine itself is not directly portable** (vanilla JS, WebGL2,
single-file bundle). But several ideas and techniques are:

- **Wind field architecture.** One mode table, JS and shader evaluate the same
  numbers. Divergence-free by construction. This is the right pattern for
  A strong candidate for porting to TSL compute.
- **Emergent vegetation.** The auxin solver could run headlessly to generate
  plant models for the catalog. Grow offline, export GLB, load as assets.
- **The demo scene pattern.** `demo/` shows grown plants in stock Three.js —
  terrain, 42k instanced grass, fresnel water, procedural sky. All environment,
  no simulation at runtime. Relevant reference for how to frame catalog models.
- **Negative-result discipline.** Falsified experiments ship disabled with
  measurements. An exceptional standard for simulation fidelity.
- **The wind-stem coupling.** A canopy that bends for real instead of vertex-
  shader sway. Worth studying before building a vegetation wind system.

**Not directly useful:** the WebGL2 renderer (we're WebGPU-only), the build
system (concatenation into one HTML), the UI layer.

---

## Quality Assessment

**Exceptional.** One of the highest-quality codebases in the collection.

- Dense, well-reasoned documentation. CLAUDE.md alone is ~1000 lines of honest
  state — limitations named, measurements cited, falsifications preserved.
- 25+ test harnesses, 13 with assertions. Two gate CI. Tests check against
  analytic predictions, not just "does it crash."
- Blender export bridge with Cycles path tracing.
- Nine species across two body plans (herb + conifer), full life cycle.
- The one-rule discipline ("nothing about the shape is drawn") is maintained
  throughout. Every spatial prior is documented in SCIENCE.md.

**Known limitations (their own honest accounting):**
- Phyllotaxis wanders 90-160 degrees instead of locking to golden angle 137.5 degrees.
- Attached blade rock ships disabled (statically unstable in twist).
- A stand of seven with two conifers runs at 7.8 fps (simulation-bound).
- Senescence order is imposed (oldest-first), not derived.
- WebGL2 only. No WebGPU path.

---

## License

MIT. Copyright 2026 AJ Smith. Full text in `vendor/canalisation/LICENSE`.
