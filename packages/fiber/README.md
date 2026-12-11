# @threegpu/fiber

Core package of **ThreeGPU** — a cross-platform 3D GPU bus for React and React Native (web, iOS, Android) built on WebGPU and Three.js.

> **WebGPU only.** `@threegpu/fiber` uses `THREE.WebGPURenderer` and TSL node materials. There is no WebGL2 renderer fallback.

## Quick start

```tsx
import { Canvas } from "@threegpu/fiber";

export function Scene() {
  return (
    <Canvas camera={{ position: [0, 2, 5], fov: 50 }}>
      <ambientLight intensity={0.6} />
      <directionalLight position={[5, 8, 5]} intensity={2} />
      <mesh>
        <boxGeometry />
        <meshStandardMaterial color="steelblue" />
      </mesh>
    </Canvas>
  );
}
```

### Metro configuration (Expo / React Native)

```js
const { getDefaultConfig } = require("expo/metro-config");
const { withThreeFiber } = require("@threegpu/fiber/metro");

module.exports = withThreeFiber(getDefaultConfig(__dirname));
```

`withThreeFiber` configures `three` / `three/webgpu` / `three/tsl` / `three/addons/*` resolution and asset extensions (`glb`, `gltf`, `hdr`, `ktx2`, `png`, `bin`, etc.) in one line.

## Subpath exports

Each world capability is a separate subpath export for tree-shaking:

| Import | Capability |
| --- | --- |
| `@threegpu/fiber` | `<Canvas>`, `<Model>`, `<Sky>`, `<Environment>`, `<Text>`, `useGLTF`, `useTexture`, `useAnimations`, `useCanvasOverlay`, `MorphPoints` |
| `@threegpu/fiber/metro` | `withThreeFiber(config)` Metro wrapper |
| `@threegpu/fiber/terrain` | `<Terrain>`, `<ChunkedTerrain>`, `NoiseProvider`, `buildTerrainChunkGeometry` |
| `@threegpu/fiber/ocean` | `<Ocean>` spectral FFT ocean, presets (`TROPICAL`, `STORM`, `GOLDEN_HOUR`, `GLASS`), `HeightProbe` |
| `@threegpu/fiber/water` | `<Water>` reflective water surface |
| `@threegpu/fiber/gpu-grass` | `<GPUGrass>` compute-culled, indirect-drawn grass |
| `@threegpu/fiber/grass` | `<Grass>` unified grass wrapper |
| `@threegpu/fiber/voxels` | `<VoxelWorld>`, greedy mesher, chunk streaming |
| `@threegpu/fiber/planet` | `cubeSphereMesh`, `bakePlanetCubeField`, `seaLevelOnSphere` |
| `@threegpu/fiber/planet-gpu` | `createPlanetGpuResources` GPU vertex displacement |
| `@threegpu/fiber/scatter` | `<Scatter>`, `branchingPlant`, `buildLeaves`, `foliageMaterial` |
| `@threegpu/fiber/wind` | `WindBus`, `windGustNode`, `windSwayNode` |
| `@threegpu/fiber/effects` | `<Effects>` built-in post-processing pipeline |
| `@threegpu/fiber/lighting` | Physical sky/exposure helpers |
| `@threegpu/fiber/plugin` | `definePlugin`, `PluginScope`, `Plugin`, `useChannel` |
| `@threegpu/fiber/noise` | `NoiseProvider`, deterministic noise utilities |
| `@threegpu/fiber/detmath` | Deterministic math utilities |

## Platform notes

- **TypeScript source entrypoints:** `@threegpu/fiber`, `threegpu`, and `@threegpu/d3` publish TypeScript source directly (`src/index.ts`). Expo/Metro (`withThreeFiber`), including Expo web, works out of the box. Plain web bundlers do not pick the `.web.tsx` platform files and must resolve `react-native` to `react-native-web`. For Vite, install `react-native-web` and add:

  ```js
  // vite.config.js
  resolve: {
    extensions: [".web.tsx", ".web.ts", ".web.js", ".tsx", ".ts", ".mjs", ".js", ".jsx", ".json"],
    alias: { "react-native": "react-native-web" },
  },
  ```

  Next.js is untested; expect to need the same alias and extensions, plus `"@threegpu/fiber"`, `"threegpu"`, and `"@threegpu/d3"` in `transpilePackages`.
- **Web:** Requires a WebGPU-capable browser. If `navigator.gpu` is unavailable or `WebGPURenderer` falls back to a non-WebGPU backend, `<Canvas>` fails loudly rather than silently switching to WebGL.
- **iOS / Android:** Requires React Native New Architecture, `react-native-webgpu >= 0.5.0`, and a dev/release native build (not Expo Go). For KTX2 textures on native, install `@threegpu/decoders`.
  - **Known upstream note (`react-native-webgpu@0.5.16`):** `cpp/rnwgpu/async/AsyncTaskHandle.cpp` includes `"Promise.h"` instead of `"../../jsi/Promise.h"`, which breaks some native C++ builds. If you hit that error on `0.5.16`, apply the one-line patch from [`patches/react-native-webgpu@0.5.16.patch`](https://github.com/threegpu/fiber/blob/main/patches/react-native-webgpu@0.5.16.patch) via `pnpm patch` or `patch-package`.
- **HTML scroll anchoring:** Put anchored scenes inside scrolling HTML (`<Canvas pauseOffscreen>`), never inside a `position: fixed` full-screen canvas. See [`docs/anchoring-canvas.md`](https://github.com/threegpu/fiber/blob/main/docs/anchoring-canvas.md).

## License

MIT. Copyright Scalable Technology, Inc. Provided as-is with no support SLA. See [LICENSE](LICENSE) and [SUPPORT.md](https://github.com/threegpu/fiber/blob/main/SUPPORT.md).
