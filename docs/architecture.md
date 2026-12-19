# Architecture

## What this is

ThreeGPU is a **cross-platform 3D GPU bus** for React and React Native, built on WebGPU and Three.js. It owns one `<Canvas>`, one WebGPU device, and one composition loop across web, iOS, and Android — so 3D world capabilities, custom TSL shaders, and GPU-native D3 (`@threegpu/d3` / D3Z) compose in the same scene without fighting over the renderer or presentation.

The library is the product. The example app proves its capabilities compose inside one `<Canvas>`. The vendor demos are reference material.

## Current state

### Package structure

```
threegpu            short alias re-exporting @threegpu/fiber
@threegpu/fiber     core WebGPU <Canvas>, overlay & plugin bus, loaders, world capabilities
@threegpu/d3        GPU-native D3 selections, transitions, paths, MSDF text, and D3Z depth/orbit
@threegpu/decoders  native C++ KTX2 (basis_universal) decoder via Nitro/JSI
```

### Capability modules (subpath exports)

Each capability is a separate subpath export from `@threegpu/fiber` (and mirrored under `threegpu/*`). Components compose inside a shared `<Canvas>`.

```
@threegpu/fiber              Canvas, useCanvasOverlay, loaders, Model, Sky, Environment, Text, MorphPoints
@threegpu/fiber/metro        withThreeFiber Metro configuration wrapper
@threegpu/fiber/vite         threeFiber Vite plugin
@threegpu/fiber/plugin       definePlugin, PluginScope, Plugin, useChannel
@threegpu/fiber/terrain      Terrain, ChunkedTerrain, NoiseProvider, heightfield
@threegpu/fiber/ocean        3-cascade spectral FFT ocean, presets, HeightProbe
@threegpu/fiber/ocean-fft    OceanFFT simulation alone, for a custom surface
@threegpu/fiber/ocean-material  makeDetailTexture, makeWaterNormals
@threegpu/fiber/water        Water surface
@threegpu/fiber/voxels       VoxelWorld, greedy mesher, voxel editing
@threegpu/fiber/gpu-grass    GPU compute grass (cull + indirect draw)
@threegpu/fiber/grass        Unified grass wrapper
@threegpu/fiber/planet       Cube-sphere globe, deterministic bake
@threegpu/fiber/planet-gpu   GPU vertex displacement via cube-map textures
@threegpu/fiber/wind         WindBus, TSL sway and gust nodes
@threegpu/fiber/scatter      Bridson blue-noise scatter, branchingPlant, foliage
@threegpu/fiber/impostor     Octahedral impostors
@threegpu/fiber/lighting     Physical sky lighting
@threegpu/fiber/focus        Depth of field
@threegpu/fiber/effects      Post-processing graph
@threegpu/fiber/noise        Workletized noise, NoiseProvider
@threegpu/fiber/detmath      Deterministic math utilities
```

### How capabilities talk to each other

Three patterns compose capabilities without tight cross-module imports:

1. **Plugin & channel bus (`@threegpu/fiber/plugin`)** — `definePlugin`, `PluginScope`, and `useChannel` provide typed registration and data sharing across capabilities (see `plugin-contract.md`).
2. **Identity-stable refs (`WindBus`, `FocusBus`)** — plain objects with typed fields written and read per frame with zero allocations.
3. **Providers (`NoiseProvider`)** — shared height/field queries consumed by terrain, voxels, and scatter.

### Rendering

- **`WebGPURenderer` only.** No WebGL2 fallback paths.
- Three.js TSL (node-based shading) for shader authoring.
- Materials use `MeshStandardNodeMaterial` / `MeshBasicNodeMaterial` with TSL node overrides (`positionNode`, `normalNode`, `colorNode`, `fragmentNode`).
- GPU compute via TSL `computeNode` for ocean FFT, grass culling/indirect draw, and `force-gpu` graph layout.

Canvas owns the completed scene image, overlay ordering, final display, and
native presentation. The scene and built-in `Effects` finish before overlays run.
`useCanvasOverlay` registers synchronous passes in ascending order; equal orders
use registration order. Canvas owns their targets and registered resources.
Passes can draw only into their own targets. They receive no renderer or
presentation authority.

Overlay input contains completed display values with premultiplied alpha. Its
`NoColorSpace` storage prevents automatic decoding; default Canvas and built-in
`Effects` use sRGB display values. Canvas copies the returned values without
color conversion or blending. Each overlay defines its own composition rule.
D3 supplies SVG source-over painting in that encoding, using a private camera.
See [the D3 contract and local checks](../packages/d3/README.md#canvas-composition).

Ordinary Canvas users need no overlay setup or changes to their scenes or
`Effects`. The overlay hook is for capabilities that compose a completed image.
See [the public overlay API](api-principles.md#canvas-overlays) for its five types.

### Metro integration

`withThreeFiber(config)` is a one-liner Metro config wrapper that
resolves `three` correctly and adds asset extensions. Every app
using the library calls it.

## Target architecture

### Three layers

```
┌─────────────────────────────────────────┐
│  Application                            │
│  React components composing capabilities│
│  <Canvas> <Terrain> <Water> <Grass>     │
├─────────────────────────────────────────┤
│  Plugin layer                           │
│  Standard registration, data sharing,   │
│  render pass ordering                   │
├─────────────────────────────────────────┤
│  Core                                   │
│  Canvas, renderer, loaders, Metro,      │
│  bus infrastructure, TSL utilities       │
└─────────────────────────────────────────┘
```

### Plugin system (see plugin-contract.md)

Each capability (terrain, water, grass, wind, planet) becomes a plugin
that registers with the core. Plugins declare:

- What data they **provide** (height field, normal map, wind vector)
- What data they **consume** from other plugins
- What **render pass** they participate in

The core resolves dependencies and orchestrates execution order.
Two plugins that don't know about each other can still compose if
one provides what the other consumes.

### The example app

The example app serves two purposes:

1. **Spike routes** — isolated scenes for developing and testing a
   single capability (one route per technique).
2. **Integration** — a unified world scene where every capability
   composes into one system. This is the real test. Terrain, water,
   vegetation, wind, weather, and planet working together.

The integration scene is the north star. If two capabilities can't
compose in that scene, the plugin contract has a gap.

### Vendor technique extraction

Each vendor demo contains techniques worth extracting. The path:

1. Study the vendor (analysis in `docs/vendor/`)
2. Extract the technique into a plugin with a clean API
3. Spike it in `apps/example/` with a dedicated route
4. Integrate it into the unified world scene
5. Document the API in `docs/api/`

The vendor code is reference — it stays as a submodule and is never
imported directly. The extraction produces new, library-owned code.
