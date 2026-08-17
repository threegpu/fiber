# API Design Principles — DRAFT

> Status: Draft. These principles govern the public API surface of
> @react-native-three/fiber. They apply to every new component, hook,
> and plugin.

## 1. React components are the API

The developer writes JSX. A terrain is `<Terrain>`, not
`new TerrainSystem()`. Components compose in a `<Canvas>` the same
way divs compose in a page.

```tsx
<Canvas>
  <Terrain seed={42} amplitude={14} water={0.35} />
  <Water />
  <Grass density={0.8} />
</Canvas>
```

This is the entire API for a world with terrain, water, and grass.
No initialization sequence, no lifecycle management, no dispose calls.
React owns the lifecycle.

## 2. Props are the only input

Every parameter is a prop. No imperative setup, no configuration
objects passed to constructors, no global state. If you can't express
it as a prop, the API is wrong.

Props should be:
- **Continuous** — sliders, not dropdowns. A number between 0 and 1,
  not an enum of presets. Presets are convenience wrappers on top.
- **Independent** — changing one prop doesn't require changing another.
- **Defaulted** — every prop has a sensible default. `<Terrain />`
  with zero props renders a usable terrain.

## 3. Composition over configuration

Features compose by nesting components, not by passing feature flags.

```tsx
// Yes: composition
<Terrain>
  <Grass />
  <Water />
</Terrain>

// No: configuration
<Terrain grass={true} water={true} grassDensity={0.8} waterLevel={0.3} />
```

Each component owns its own concerns. Terrain doesn't know about grass.
Grass reads terrain height through the plugin contract.

## 4. GPU-first, CPU-fallback

New capabilities target WebGPU and TSL. A CPU fallback exists when the
platform requires it (e.g. WebGL2 on older devices), but the GPU path
is the primary design target.

TSL nodes are the shader authoring system. No raw GLSL/WGSL in the
library source. Vendor demos may use raw shaders — extraction into
the library always produces TSL.

## 5. One example route per capability

Every public component or hook has a route in `apps/example/` that
proves it works. The example app is the integration test suite.

A capability that can't be demonstrated in the example app is not
ready to ship.

## 6. Deterministic where it matters

Procedural generation (terrain, planet, noise, vegetation placement)
is deterministic given a seed. Same seed, same output, every time,
on every platform.

Determinism is a contract, tested by hash pins in the fixture suites.
Breaking determinism is a breaking change.

## 7. Zero-config Metro

`withThreeFiber(getDefaultConfig(__dirname))` is the entire Metro
setup. One line. The library handles three.js resolution, asset
extensions, and platform-specific module resolution internally.

Adding a new capability to the library must not require the developer
to change their Metro config.

## 8. Subpath exports for tree-shaking

Each capability is a separate subpath export:

```typescript
import { Canvas } from "@react-native-three/fiber";
import { Terrain } from "@react-native-three/fiber/terrain";
import { GPUGrass } from "@react-native-three/fiber/gpu-grass";
```

An app that uses terrain but not voxels doesn't bundle voxel code.
The subpath boundary is the tree-shaking boundary.

## 9. No binary assets in the library

The library ships zero textures, meshes, HDRIs, or fonts. Everything
is generated procedurally or loaded by the application. The only
binary dependencies are native modules (decoders).

## 10. Vendor code is reference, never imported

Vendor demos in `vendor/` are git submodules. They are studied,
analyzed (in `docs/vendor/`), and their techniques are extracted into
library-owned code with a clean API. The library never imports from
`vendor/` directly.
