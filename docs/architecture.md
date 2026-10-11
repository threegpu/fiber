# Architecture — DRAFT

> Status: Draft. This document describes the current state and the target
> architecture. It will be updated as the plugin system lands.

## What this is

@react-native-three/fiber is a developer framework for building 3D
applications with React Native and Three.js on WebGPU. It provides
cross-platform rendering (iOS, Android, macOS, web) from one codebase,
with GPU-first capabilities for terrain, water, vegetation, and more.

The library is the product. The example app proves it works as one
integrated system. The vendor demos are the techniques it draws from.

## The goal

One holistic world simulation where every capability composes:
tectonic plates drive terrain, erosion carves valleys, climate drives
vegetation, wind drives weather, water fills basins. Eventually fed
by real NaturalEarth data — real coastlines, real elevation, real
climate zones — with real physics underneath.

The vendor demos each solve one piece. The library unifies them.
The example app is where they meet.

## Current state

### Package structure

```
@react-native-three/fiber     the core library
@react-native-three/decoders  native KTX2/Draco decoders (Nitro)
@react-native-three/d3        D3 document and WebGPU shape overlays
```

### Capability modules (subpath exports)

Each capability is a separate subpath export from the fiber package.
Components are React components that compose inside a `<Canvas>`.

```
@react-native-three/fiber              Canvas, loaders, model, sky, environment
@react-native-three/fiber/terrain      Terrain, NoiseProvider, heightfield
@react-native-three/fiber/voxels       VoxelWorld, voxel editing
@react-native-three/fiber/water        Water surface
@react-native-three/fiber/gpu-grass    GPU compute grass (cull + indirect draw)
@react-native-three/fiber/grass        CPU grass (WebGL compatible)
@react-native-three/fiber/planet       Cube-sphere globe, deterministic bake
@react-native-three/fiber/planet-gpu   GPU vertex displacement via cube-map
@react-native-three/fiber/wind         Wind system, TSL sway nodes
@react-native-three/fiber/scatter      Instanced sphere scatter
@react-native-three/fiber/lighting     Physical sky lighting
@react-native-three/fiber/focus        Depth of field
@react-native-three/fiber/effects      Post-processing graph
@react-native-three/fiber/noise        Workletized noise, NoiseProvider
@react-native-three/fiber/detmath      Deterministic math utilities
```

### How capabilities talk to each other today

Two patterns exist:

1. **Bus pattern** — `WindBus` and `FocusBus` are plain objects with
   typed fields that capabilities subscribe to. The wind system writes
   wind direction/strength; grass reads it for sway. Allocation-free,
   identity-stable (React refs).

2. **Provider pattern** — `NoiseProvider` wraps a context that terrain
   and voxels read. Height queries go through the provider.

Both work but are ad-hoc. Each new capability invents its own
communication path. The plugin contract (see `plugin-contract.md`)
replaces this with a standard registration and data-sharing protocol.

### Rendering

- `WebGPURenderer` only. No WebGL2 fallback for new work.
- Three.js TSL (node-based shading) for all shader authoring.
- Materials use `MeshStandardNodeMaterial` with TSL node overrides
  (`positionNode`, `normalNode`, `colorNode`, `fragmentNode`).
- GPU compute via TSL `computeNode` for grass culling, indirect draw.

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
