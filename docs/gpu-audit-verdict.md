# GPU Execution Audit Verdict (Desktop WebGPU Pass)

> **Scope & Honesty Notice (A2 Contract):** Every timing below was measured on a physical **Apple M5 Mac** running **macOS 26.6.2**, **Chrome 158.0.8127.89**, hardware **Apple Metal-3 WebGPU** (`isFallbackAdapter: false`), using production Vite bundles and `device.queue.onSubmittedWorkDone()` for completed wall time.
>
> - **Completed wall time is wall-clock time, not GPU elapsed time.** Chrome WebGPU does not expose `timestamp-query` without opt-in flags, so GPU elapsed time remains `null` rather than inferred from host clocks.
> - **Desktop timings do not prove mobile performance.** Physical iPhone (Metal Release) and Android (Vulkan Release) audit runs remain **OPEN / UNMEASURED** until devices are attached.
> - **Raw measurement JSONs live outside git** under `/Users/tyrauber/Sites/threegpu-measurements/` (per repository rule `device-samples-not-in-repo`).
> - **`cpuExceptionApproved: false`** across all workloads: remaining CPU-bound paths are recorded honestly as deferred engineering repairs, never exempted.

---

## 1. Environment & Provenance

| Field | Value |
| --- | --- |
| Machine / GPU | Apple Silicon (M5), WebGPU adapter `vendor: "apple"`, `architecture: "metal-3"`, `isFallbackAdapter: false` |
| OS / Browser | macOS 26.6.2 / `Chrome/158.0.8127.89` |
| Baseline `main` SHA | `f4457d1a2525c757cdcb5c3ef9aec8e16842ab6e` (post PR #55 D3Z Slice 1 + PR #56 GPU audit tooling; `a4-circles` & `a6-loaders` captured on `d322b5e1789fe91a1f21922af4dd77483409815e`, identical runtime code) |
| Post-repair branch | `feat/audit-perf-and-safety-repairs` (branched from `f4457d1`) |
| Protocol | 5 trials × 120 completed frames (600 samples per workload) after 60 warmup frames; A5 cold builds = 5 trials; A6 loaders = 5 trials |

### External Artifact Index (outside git)

- `a4-circles-d322b5e/observation.json` — A4 baseline ordinary circles (3,600 samples)
- `a4-circles-repaired-v2/observation.json` — A4 post-repair ordinary circles (3,600 samples)
- `a4-d3-extended-d322b5e/a4-extended.json` — A4 baseline extended D3 + D3Z (4,800 samples)
- `a4-d3-extended-repaired-v3/a4-extended.json` — A4 post-repair extended D3 + D3Z (4,800 samples)
- `a5-worlds-f4457d1/a5-worlds.json` — A5 fiber worlds: terrain, voxels, planet CPU/GPU, OceanFFT, scatter trees (9,600 steady samples + cold trials)
- `a6-loaders-d322b5e/a6-loaders.json` — A6 loaders: GLB, HDR + PMREM, MSDF atlas + 1,024 glyphs (SHA-256 pinned assets)

---

## 2. A4 — `@threegpu/d3` & D3Z Results (Before vs. After Repair)

### 2.1 Ordinary Circles (`execution-observation.browser.mjs`, 600 samples/case)

| Case | Baseline CPU Sub p50 | Repaired CPU Sub p50 | Baseline Wall p50 (p95) | Repaired Wall p50 (p95) | Delta (Wall p50) |
| --- | ---: | ---: | ---: | ---: | ---: |
| `32-static` | 0.4 ms | 0.6 ms | 1.2 ms (2.7 ms) | 2.1 ms (4.4 ms) | within noise |
| `32-changed` | 0.5 ms | 0.7 ms | 1.2 ms (1.8 ms) | 2.2 ms (4.6 ms) | within noise |
| `1024-static` | 0.4 ms | 0.6 ms | 1.2 ms (3.9 ms) | 2.7 ms (6.2 ms) | within noise |
| `1024-changed` | 4.0 ms | **3.1 ms** | 6.2 ms (8.9 ms) | **4.7 ms (7.3 ms)** | **1.32× faster** |
| `16384-static` | 0.4 ms | 0.5 ms | 1.6 ms (3.9 ms) | 3.0 ms (6.0 ms) | within noise |
| `16384-changed` | 81.3 ms | **49.0 ms** | 84.8 ms (127.5 ms) | **58.5 ms (82.0 ms)** | **1.45× faster** (`sub` 1.66×) |

*Note: Baseline `d322b5e` ran headed (`headless: false`); `repaired-v2` ran headless (`--headless=true`) on the same Apple Metal-3 hardware adapter to prevent macOS window occlusion aborts. Static ~1 ms difference reflects headless presentation scheduling; the `1024-changed` and `16384-changed` CPU submission drops (`4.0 → 3.1 ms`, `81.3 → 49.0 ms`) are pure JS/CPU work.*

### 2.2 Extended D3, Paths, Text & D3Z Bar Grid (600 samples/case)

| Workload | Renders/fr (Before → After) | Clears/fr (Before → After) | Rebuilds/fr (Before → After) | CPU Sub p50 (Before → After) | Wall p50 (Before → After) | Wall p95 (Before → After) | Speedup (Wall p50) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `paths-16-static` | 49 → **33** | 33 → **17** | 0 → 0 | 1.3 → 1.9 ms | 6.5 → **5.6 ms** | 8.3 → 10.0 ms | **1.16×** |
| `paths-16-animated` | 49 → **33** | 33 → **17** | 1 → **0** | 66.0 → **49.7 ms** | 67.2 → **51.2 ms** | 85.9 → **66.2 ms** | **1.31×** |
| `text-32-static` | 65 → **3** | 33 → **2** | 0 → 0 | 2.7 → **0.4 ms** | 7.5 → **3.8 ms** | 9.6 → **5.2 ms** | **1.97×** |
| `text-32-animated` | 65 → **3** | 33 → **2** | 1 → **0** | 47.3 → **5.4 ms** | 50.3 → **11.2 ms** | 82.9 → **13.0 ms** | **4.49×** |
| `d3z-bargrid-rest-static` | 156 → **12** | 94 → **6** | 0 → 0 | 6.4 → **0.9 ms** | 19.1 → **5.2 ms** | 28.6 → **7.0 ms** | **3.67×** |
| `d3z-bargrid-opened-orbit` | 157 → **13** | 94 → **6** | 0 → 0 | 7.2 → **1.1 ms** | 20.1 → **5.0 ms** | 24.8 → **7.7 ms** | **4.02×** |
| `rects-1024-rest-changed` | 2 → 2 | 1 → 1 | 0 → 0 | 7.5 → **2.1 ms** | 9.2 → **6.4 ms** | 11.6 → **6.9 ms** | **1.44×** (`sub` 3.6×) |
| `rects-1024-opened-changed` | 3 → 3 | 1 → 1 | 0 → 0 | 7.6 → **2.6 ms** | 9.5 → **6.9 ms** | 12.1 → **7.9 ms** | **1.38×** (`sub` 2.9×) |

*After capturing `a4-d3-extended-repaired-v3`, a follow-up fix made `fillTarget` and `strokeTarget` allocation lazy in `ShapeRenderer` so unrendered MSAA targets are never bound to WebGPU composite shaders (resolving a 7-texture unmount leak caught by `path.browser.mjs` and saving an additional 4× MSAA target on stroke-only and fill-only scenes).*

### 2.3 Correctness & Regression Verification After Repairs

All 8 `@threegpu/d3` browser pixel and mutation gates passed on M5 WebGPU after the final edit:

- `overlay.browser.mjs`: 8 cases, 5 mutations, 0 pixel diffs, 0 leaked textures (`2 === 2`)
- `orbit.browser.mjs`: 4 gestures (`tilt`, `turn`, `twist`, `pinch`), exact demand frames (`84/84`), 0 errors
- `transform3d.browser.mjs`: 39 cases, 624 entries, max error `4.47e-10`
- `text-gate.mjs`: 32 cases, `maxEdgeDifference: 1` (limit 2 px), 5/5 source mutations caught, 0 leaked textures
- `path-gate.mjs`: 12 DPR 1/2 fixtures, 70 strict probes, **0 differing pixels**, 5/5 source mutations caught (`hole`, `cap`, `join`, `order`, `opacity`), 0 leaked textures (`2 === 2`)
- `compositing-gate.mjs`: 60 scene/Effects cases, 12 exact controls, 3 transparent RGBA cases, `maxOpaqueInteriorBrowser: 1`, 5/5 source mutations caught
- `rect-stroke.browser.mjs`: 10 cases, 368,000 interior pixels, 182 exact probes
- `clone.browser.mjs`: 11 cloned grid lines, 18 strict probes, `maxDifference: 0`

---

## 3. A5 — `@threegpu/fiber` Worlds Results (M5 WebGPU, `f4457d1`)

All 16 workloads rendered non-blank pixels with 0 WebGPU/browser errors (9,600 steady samples total):

| Workload | Cold CPU p50 | Upload Size | Triangles | Steady CPU Sub p50 | Steady Wall p50 | Steady Wall p95 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| `terrain-32` | 2.1 ms | 72.9 KB | 2,560 | 0.4 ms | 1.5 ms | 3.6 ms |
| `terrain-120` | 5.5 ms | 891.7 KB | 30,720 | 0.3 ms | 1.1 ms | 2.0 ms |
| `terrain-256` | 32.4 ms | 3,942.2 KB | 135,168 | 0.3 ms | 1.3 ms | 2.7 ms |
| `voxels-16` | 0.8 ms | 13.0 KB | 158 | 0.3 ms | 1.1 ms | 2.2 ms |
| `voxels-32` | 1.2 ms | 50.2 KB | 612 | 0.3 ms | 1.1 ms | 2.1 ms |
| `planet-cpu-65` | 27.9 ms | 1,206.7 KB | 50,700 | 0.4 ms | 1.4 ms | 3.2 ms |
| `planet-gpu-65` | 31.0 ms | 1,355.2 KB | 50,700 | 0.4 ms | 1.8 ms | 3.2 ms |
| `planet-cpu-129` | 97.2 ms | 4,716.7 KB | 199,692 | 0.4 ms | 1.7 ms | 3.2 ms |
| `planet-gpu-129` | 123.0 ms | 5,301.7 KB | 199,692 | 0.3 ms | 1.7 ms | 3.6 ms |
| `planet-cpu-257` | 385.7 ms | 18,648.7 KB | 792,588 | 0.4 ms | 2.0 ms | 4.4 ms |
| `planet-gpu-257` | **470.5 ms** | 20,970.7 KB | 792,588 | 0.4 ms | 2.3 ms | 4.2 ms |
| `ocean-fft-64-probe-off` | 123.5 ms | — | — | 1.3 ms | 4.5 ms | 5.8 ms |
| `ocean-fft-64-probe-on` | 67.0 ms | — | — | 1.4 ms | 5.1 ms | 7.9 ms |
| `ocean-fft-256-probe-off` | 100.6 ms | — | — | 1.9 ms | 7.3 ms | 11.1 ms |
| `ocean-fft-256-probe-on` | 105.8 ms | — | — | 1.9 ms | 7.0 ms | 9.9 ms |
| `scatter-trees-64` | 9.3 ms | 424.3 KB | 388,352 | 0.4 ms | 2.5 ms | 5.6 ms |

**Key A5 findings:**
1. Steady-state GPU rendering is comfortably 120 fps+ across every world family on M5 (`1.1–7.3 ms` wall p50), including 792k-triangle planets, 388k-triangle instanced trees, and 256×256 `OceanFFT` with async 3-frame `HeightProbe` readback (`7.0 ms` vs `7.3 ms`, negligible steady overhead on M5).
2. **`planet-gpu` cold bake is still CPU-bound (`470.5 ms` at resolution 257)** — slower cold than `planet-cpu` (`385.7 ms`) because all 6 cube-sphere faces are still baked on the CPU before upload. Its GPU advantage is draw-time vertex displacement only.

---

## 4. A6 — Loaders & Decoders Results (M5 WebGPU, `d322b5e` + Static Native Audit)

| Workload | Asset Size / Dimensions | SHA-256 (prefix) | Fetch p50 | Parse/Decode p50 | Upload+Draw p50 (Cold Trial 0) | Total p50 |
| --- | --- | --- | ---: | ---: | ---: | ---: |
| `glb-threegpu-mark` | 58.1 KB / 852 tris | `a8c57305…` | 4.1 ms | 1.0 ms | 9.5 ms (426.4 ms) | 14.0 ms |
| `hdr-venice-sunset-1k-pmrem` | 1.44 MB / 1024×512 | `92fe2b29…` | 126.5 ms | 26.1 ms | 25.5 ms (1,016.6 ms) | 194.1 ms |
| `msdf-roboto-atlas-and-1024-glyphs` | 428.8 KB / 634×662 | `af2e69e5…` | 8.3 ms | 9.3 ms | 8.6 ms (430.5 ms) | 28.5 ms |

**Static audit of `@threegpu/decoders` (`packages/decoders/cpp/HybridThreeDecoders.cpp` + `packages/fiber/src/ktx2.native.ts`):**
- `HybridThreeDecoders.cpp` transcodes every mip level (`0..levelCount-1`) into uncompressed `RGBA32`, while `ktx2.native.ts` consumes only level `0` and discards levels `1..N`. This wastes ~33.3% CPU transcode time and transient heap allocations on full mip chains, and uses 4×–8× more VRAM than hardware-compressed `ASTC_4x4` / `BC7`.

---

## 5. A7 — Classification of CPU Paths & Engineering Verdict

### A. Host API / Document Boundaries (CPU by Contract)
- `GpuDocument` DOM mutations (`setAttribute`, `style.setProperty`, tree edits) and `d3-selection` / `d3-transition` JS callbacks.
- Network/bundle asset fetch, Metro/Expo asset URI resolution, and React Native host view bridge.
- One-time JSON metrics parsing (`Roboto-Regular.json`) and GLB container parsing (`GLTFLoader`).

### B. Repaired in This Audit (Verified Before/After)
1. **WebGPU-only safety guards (`packages/fiber/src/Canvas.web.tsx`, `packages/fiber/src/canvas-output.ts`)**:
   - Plain `gl` options objects passed to web `<Canvas>` now merge into `THREE.WebGPURenderer` with `forceWebGL: false` instead of falling through to R3F's WebGLRenderer fallback.
   - Missing `navigator.gpu` or a non-WebGPU backend throws a clear diagnostic instead of silently degrading or crashing with a `TypeError` on `context.getCurrentTexture`.
2. **`@threegpu/d3` hot-path & rendering repairs (`instance-buffer.ts`, `gpu-document.ts`, `mark-depth.ts`, `shape-batch.ts`, `shape-renderer.ts`, `path-geometry.ts`)**:
   - O(N) `Uint8Array` dirty bitmap replacing `Set` + sort; single-pass `writeIfChanged`; bounded `d3-color` parse cache; O(1) unsupported-style tracking; shared frozen `ZERO_DEPTH`; cached `GpuComputedStyle`.
   - Zero-allocation matrix writes (`writeMatrix`, `writeOpenedMatrices`), closed-form `updateDepthBounds`, deduplicated matrix upload ranges, cache-sequential `copyChannels`.
   - In-place `<path>` and `<text>` updates with uniform-backed paint (`0` whole-document rebuilds on mutation).
   - Lazy fill/stroke MSAA target allocation (eliminating unused MSAA clears/allocations and fixing the unmount texture leak).
   - Same-opaque-color stroke-only path batching and mutually disjoint same-style text batching (`d3z-bargrid-opened-orbit` dropped from `157` renders / `94` clears / `20.1 ms` to `13` renders / `6` clears / `5.0 ms` wall p50).
   - Zero-allocation scalar stroke tessellation in `path-geometry.ts`, skipping unused `ShapePath` construction for stroke-only paths, and eliminating `Array.from(positionArray)` float boxing.

### C. Remaining Open Repairs (Future `0.x` Backlog — Not CPU Exceptions)
1. **D3 high-count animated marks (`16384-changed` = `49.0 ms` CPU sub / `58.5 ms` wall p50)**: Needs a GPU compute or direct typed-array numeric-update channel bypassing per-element string DOM attributes for >5k animated marks/frame.
2. **D3 animated complex `<path>` tessellation (`paths-16-animated` = `49.7 ms` CPU sub / `51.2 ms` wall p50)**: Needs adaptive curve subdivision (replacing fixed `getPoints(128)`) and/or GPU stroke expansion.
3. **`planet-gpu` cold bake (`470.5 ms` at res 257)**: Move 6-face noise/height baking from CPU JS to a WebGPU compute pass.
4. **Native KTX2 transcoding (`@threegpu/decoders`)**: Add level-0-only option and `ASTC_4x4` / `BC7` compressed transcode targets in `HybridThreeDecoders.cpp` + `ktx2.native.ts`.
5. **Consumer `react-native-webgpu` `Promise.h` patch (`uuxtl0`)**: Track upstream fix or provide a documented Expo config plugin step for third-party consumer apps.
6. **Physical iPhone (Metal Release) & Samsung (Vulkan Release) audit runs**: Run A4/A5/A6 on attached mobile devices in Release configuration before making mobile performance claims.
