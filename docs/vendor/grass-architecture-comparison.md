# Grass Architecture Comparison: Gaia vs false-earth

## Gaia (Owen) — Genome-Driven Clumps

### Placement
- **CPU Poisson-disk** (Bridson) on XZ disc, ~1500 clumps in an 8m radius
- Per-clump rotation, width/height scale, color jitter
- Deterministic from seed

### Geometry
- **Tapered ribbon** per blade: parallel-transport frame, midrib crease,
  cross-section curl, twist, stem roundness
- 5-8 segments per blade (from `bladeSegments` gene)
- 1-12 blades per clump (from `tillerCount` gene)
- Per-blade variation: height, width, taper, arch, droop sampled from
  gene ranges — each blade in a clump is slightly different
- **Blade silhouette**: bladeShape gene (lanceolate belly), widestPos,
  tip taper only in upper 40%

### Rendering
- ONE `InstancedMesh` per field — clump geometry x instance count
- `MeshStandardMaterial` + `onBeforeCompile` for wind/color/texture
- No LOD, no frustum culling, no indirect draw
- **Billboard mode** available: cross-quad alpha-tested cards as a
  cheaper alternative to geometry blades

### Color
- **7-layer condition-driven pigment stack**: chlorophyll vigour,
  senescence (gold→straw), anthocyanin (red/purple), glaucous wax,
  species hue, star spectrum, per-blade variation
- Environment shifts color LIVE (not baked into genome)
- Per-blade `colorSeed` hash for variation within a clump

### Wind
- Simple per-vertex displacement in GLSL
- `windOffset(worldPos, swayFactor)`: primary gust (sin wave traveling
  along wind dir) + turbulence (irrational-ratio frequency) + cross-sway
- `swayFactor` = 0 at base, 1 at tip (from skeleton)
- Flex exponent 1.0 (uniform bend, unlike trees at 1.5)

### Texture
- **Procedural per-fragment**: veins, midrib, fibre mottle, tip/edge
  dryness — all from UV, no image maps
- Gated by `uVeining` uniform (0 = no-op)

### Strengths
- Continuous morphospace: one system produces lawn, meadow, cereal,
  wetland, ornamental grass from continuous gene interpolation
- Biosphere mutation: family of related species from one ancestor
- Rich blade geometry: real 3D ribbon with curl, twist, taper
- Condition-driven color: environment drives appearance

### Weaknesses
- No LOD — every blade has the same segment count regardless of distance
- No GPU culling — all instances submitted every frame
- CPU placement — clump positions computed on main thread
- Clump instancing — 14 identical blades per clump, variation only
  between clumps, not within

---

## false-earth — GPU Compute Individual Blades

### Placement
- **GPU compute shader** places 1024x1024 = 1M blades on a grid
- Per-blade jitter from GPU hash functions
- Grid follows camera (`uGridIndex` snaps to blade spacing steps)
- Circular area (80m diameter)

### Geometry
- **Single PlaneGeometry** (1×1, 1×segments) per LOD level
- Vertex shader shapes the plane into a blade via bezier spine
- No ribbon, no midrib, no curl — it's a flat card shaped by math
- LOD: 15 segments near (0-5m), 5 mid (5-20m), 2 far (20m+)
- Noisy LOD transitions (per-blade hash offsets the distance threshold)

### Rendering
- **GPU frustum culling** in compute: clip-space test per blade,
  `atomicAdd` to visible-instance counter
- **Indirect draw**: `drawIndirect` with instance count set by compute
- ONE draw call per LOD level (3 draws total)
- Visible-indices buffer: compute writes which blades are visible,
  vertex shader reads `grassData[visibleIndices[instanceIndex]]`

### Color
- Per-clump seed → hash-driven color variation
- Tip color presets (6 choices)
- Hue shift uniform
- No condition-driven stack, no environment response

### Wind
- **Bezier control point modification**: wind pushes the cubic bezier's
  P1/P2/P3 control points, so the whole blade shape changes
- Per-blade sway via sin wave on the vertex shader, keyed on world
  position + per-blade hash
- **Character push vector**: compute writes a flatten direction per blade
  near the character — grass bends away from feet

### Clumping
- **GPU Voronoi clumping**: each blade queries a 3x3 Voronoi
  neighbourhood to find its clump center. Blades in the same Voronoi
  cell share height/width/bend parameters (with smooth blending at
  cell boundaries via `centerFactor`)
- Clump-center yaw: blades near a clump center lean toward it

### Strengths
- 1M blades at 60fps — the GPU compute + cull + indirect draw pipeline
- Distance LOD with noisy transitions (no visible LOD boundary)
- Character interaction (grass flattens under feet)
- Camera-following grid (grass covers wherever you are)
- Voronoi clumping gives natural variation without pre-built clumps

### Weaknesses
- Flat card blades (no 3D ribbon, no cross-section, no midrib)
- No continuous morphospace — blade shape is hard-coded bezier types
- No environment-driven color (preset-based, not condition-driven)
- WebGPU only (compute shaders required)
- No procedural texture on blades

---

## What to take from each

### From Gaia (the vocabulary)
1. **Continuous gene vector** — blade shape is parameters, not types.
   Height, width, taper, curl, twist, roundness on continuous axes.
2. **Condition-driven color stack** — environment drives appearance.
   Chlorophyll, senescence, anthocyanin, glaucous layers.
3. **Procedural blade texture** — veins, midrib, fibre from math.
   A strong technique for grass materials.
4. **Biosphere mutation** — related species from one ancestor.
5. **Blade silhouette genes** — lanceolate belly, widestPos, tip taper.

### From false-earth (the engine)
1. **GPU compute placement** — 1M blades on a camera-following grid.
2. **GPU frustum culling** — only visible blades get drawn.
3. **Indirect draw** — instance count set by compute, one draw per LOD.
4. **Distance LOD** — many segments near, few far, noisy transitions.
5. **Bezier spine** — wind modifies control points, not just displaces.
6. **Character interaction** — push vector flattens grass at feet.
7. **Voronoi clumping** — natural clustering without pre-built meshes.

### Additional considerations
1. **Terrain integration** — blades placed on a voxel/heightfield
   terrain, not a flat plane. `heightAt` already exists.
2. **Biome-aware density** — the scatter system already varies species
   by biome. The GPU grass needs to read the biome field.
3. **WebGL fallback** — false-earth is WebGPU-only. We need the
   existing InstancedMesh clump path for WebGL2 browsers.

---

## Proposed hybrid: GPU grass with Gaia's vocabulary

### Architecture
- **WebGPU path**: GPU compute placement + cull + indirect draw
  (false-earth's engine). Blade shaping via bezier spine in the vertex
  shader. Gaia's color stack + procedural texture in the fragment shader.
- **WebGL2 fallback**: the existing `bladeClump` InstancedMesh path
  (already works, already has the Phase 1/1b shader techniques).

### Placement (compute shader)
- Camera-following grid, Poisson or jittered regular grid
- `heightAt` terrain query for Y placement (sample from a baked
  height texture uploaded per frame, or a storage buffer)
- Biome field query for species selection / density gate
- Voronoi clumping for natural variation
- GPU frustum cull with atomic counters → indirect draw

### Geometry (vertex shader)
- Single PlaneGeometry per LOD level (like false-earth)
- Bezier spine shaped by per-blade data from compute
- Blade width profile from Gaia's `widthAt` function (lanceolate
  belly, tip taper) — applied as a width multiplier on the plane
- LOD: 12+ segments near, 4 mid, 2 far

### Shading (fragment shader)
- The Phase 1/1b `GrassLightingModel` (already landed):
  normal up-bias, wrap diffuse, translucency, glaucous sheen
- The procedural blade texture (already landed):
  veins, midrib, fibre, tip dryness
- Gaia's condition-driven color stack (next milestone):
  environment-responsive coloring

### Wind (vertex shader)
- Bezier control point modification from false-earth (wind pushes
  the spine shape, not just displaces vertices)
- Character push vector for foot interaction

### Data flow
```
Per frame:
  1. CPU: upload camera pos, view-proj matrix, terrain height texture
  2. GPU compute: place blades on grid, sample terrain, cull,
     write per-blade data (pos, height, width, bend, rotation,
     clump seed, terrain normal) to storage buffer,
     write visible indices per LOD level
  3. GPU draw (indirect): vertex shader reads per-blade data,
     shapes the bezier spine, applies wind.
     Fragment shader: Phase 1/1b lighting + procedural texture
```
