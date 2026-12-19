# Changelog

All notable changes to ThreeGPU (`threegpu`, `@threegpu/fiber`, `@threegpu/d3`, `@threegpu/decoders`) are documented here.

## 0.1.1 (2026-12-19)

0.1.0 did not work in Vite if you followed the README. 0.1.1 does: install it, add one plugin, and it runs with working types. Expo and Metro web need no change.

### Upgrading

- **Web (Vite):** add `threeFiber()` from `@threegpu/fiber/vite` to your plugins, and keep `react-native-web` installed. Remove only the settings you added for ThreeGPU: the `.web.*` extensions, the `react-native` alias and the `@threegpu/fiber` entry in `optimizeDeps.exclude`. Delete any `declare module "@threegpu/fiber"` shim. You do not need `--legacy-peer-deps`, and StrictMode is fine.
- **Native:** add `react-native-webgpu@0.5.16` to your app if it is not there. It is no longer installed for you. If its build fails on `Promise.h`, apply [the one-line patch](https://github.com/threegpu/fiber/blob/main/patches/react-native-webgpu@0.5.16.patch).

### Added

- **`@threegpu/fiber/vite`:** the `threeFiber()` plugin, tested on Vite 6, 7 and 8.
- **Types:** `@threegpu/fiber` and `@threegpu/d3` ship built `.d.ts` files, tested with TypeScript 5.9, 6 and 7. `<Canvas>` accepts any CSS in `style`, and `className`, on the web.
- **`@threegpu/fiber/ocean-fft` and `@threegpu/fiber/ocean-material`:** for apps that draw their own water: `OceanFFT`, `FFT_DEFAULTS`, `isSupportedResolution`, `makeDetailTexture` and `makeWaterNormals`.

### Changed

- `react-native`, `react-native-webgpu` and `react-native-web` are optional peers of `@threegpu/fiber`. A web app no longer installs the native packages, and an app on React 19.2 can install.
- `react-native-webgpu` is limited to `0.5.x`, the line we test.

### Fixed

- The Vite config in the 0.1.0 README crashed `vite dev`.
- On Vite 6 and 7, `useGLTF` failed in production builds with `require is not defined`. So did physics worlds on `<Terrain>` and `<Water>`.
- `@threegpu/d3` charts with text, so nearly every chart with an axis, crashed in Vite with `Asset object has no uri`.
- A small app failed `tsc` with errors inside our source, and TypeScript 7 did not finish on `@threegpu/d3`.
- A disposed `OceanFFT` kept sending GPU work.
- A plant with a `leafSize` that is not a number got 0.9 m leaves, not the 0.16 m default.

`ScatterSpecies.density` is now documented as a maximum: thin species can fall a few percent short, because plants keep a minimum distance.

## 0.1.0 (2026-12-10)

### Highlights

- **Cross-platform WebGPU core (`@threegpu/fiber`, `threegpu`):** Single `<Canvas>` for web, iOS, and Android via `THREE.WebGPURenderer` and TSL. Includes `withThreeFiber` one-line Metro config, `useCanvasOverlay` composition contract, MSDF `<Text>`, `<Model>`/`useGLTF`/`useTexture`/`useEnvironment`, `<Effects>`, `<Sky>`, and `pauseOffscreen` HTML scroll anchoring.
- **Composable world capabilities (`@threegpu/fiber/*`):** Tree-shakeable subpath exports for `terrain`, `ocean` (3-cascade Tessendorf FFT + Jacobian foam + `HeightProbe`), `water`, `gpu-grass`, `grass`, `voxels`, `planet`, `planet-gpu`, `scatter` (Bridson blue-noise + `branchingPlant` + `buildLeaves`), `impostor`, `wind`, `lighting`, `focus`, `noise`, `detmath`, and `plugin` (`definePlugin`, `PluginScope`, `useChannel`).
- **GPU-native D3 + D3Z Slice 1 (`@threegpu/d3`):**
  - Drop-in D3 selections, axes, and transitions (`d3.select(svgRoot)` one-line change) pixel-matched to browser SVG at rest (`open = 0`).
  - First-class Z and depth on marks (`rect` with `z`/`depth` 3D boxes, `circle`, `line` `z1`/`z2`, `text`), CSS 3D `transform` functions, root camera (`rx`/`ry`/`rz` with `open` derived from view angle), `axisDepth`, and `orbit` camera gesture behaviour.
  - Experimental GPU-resident force simulation (`force-gpu`) keeping integration, repulsion, link forces, and node/edge rendering on the GPU.
- **Native decoders (`@threegpu/decoders`):** Nitro/JSI C++ `basis_universal` KTX2 transcoder for React Native without WASM on Hermes.

### Performance & Safety Repairs (GPU Audit)

- **`@threegpu/d3` hot-path and pass batching:**
  - Replaced `Object.keys` + `Set`/Timsort dirty tracking in `InstanceBuffer` with an O(N) dirty bitmap and direct channel loops.
  - Eliminated per-mark `Matrix4`/`Vector3` heap allocations in `ShapeRenderer` and closed-form depth-bounds computation.
  - Added in-place updates for mutated `<path>` and `<text>` marks (uniform-backed materials + targeted geometry replacement without whole-document rebuilds or shader recompilation).
  - Lazily allocated fill/stroke MSAA targets, skipped unused passes, eliminated stroke-tessellation heap allocations and `Array.from` float boxing in `path-geometry.ts`, and batched same-opaque-color stroke-only paths and disjoint texts (collapsing `d3z-bargrid` from 157 renders / 94 clears / `20.1 ms` to 13 renders / 6 clears / `5.0 ms` on Apple M5 WebGPU).
  - Recorded full desktop M5 WebGPU baselines, post-repair deltas, and open native/future `0.x` audit items in `docs/gpu-audit-verdict.md`.
- **`@threegpu/fiber` WebGPU-only guards:**
  - `<Canvas gl={{ ... }}>` option objects now merge into `WebGPURenderer` instead of silently falling back to R3F's WebGL path.
  - Missing `navigator.gpu`, non-WebGPU backend fallback, and non-WebGPU overlay contexts now fail loudly with actionable errors.

### Known Limits (Measured)

- Physical iOS and Android re-measurements of the post-audit optimizations and A5/A6 native captures remain pending device runs (desktop Apple M5 WebGPU baselines are recorded outside git under `threegpu-measurements/`).
- `@threegpu/decoders` currently transcodes all KTX2 mip levels to uncompressed RGBA8 on CPU while `@threegpu/fiber` uploads level 0 and generates mips on GPU; level-0-only transcoding and GPU-compressed ASTC/BC7 targets are tracked for a future `0.x` release.
- D3Z Slice 2 (per-mark GPU hit testing, document gesture arbiter, `d3.brush`/`d3.zoom` on tilted 3D walls) and GPU Crossfilter follow `0.1.0`.
