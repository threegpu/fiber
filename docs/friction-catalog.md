# Friction Catalog — three.js/R3F on React Native via WebGPU

Every entry is a paper cut a developer hits between `create-expo-app` and a running
cross-platform 3D scene. This catalog is the product spec: the library exists to make
this document empty.

Status legend: **[V]** verified in this repo · **[D]** documented
upstream, not yet reproduced here.

## Toolchain

1. **[V] Xcode/Swift version wall.** Expo SDK 57's `expo-modules-jsi` uses `weak let`
   (new Swift syntax). Xcode 26.0.1 (Swift 6.2.0) rejects it: 16 identical compile
   errors. Requires Xcode 26.1+. Workaround:
   `patches/expo-modules-jsi@57.0.1.patch` rewrites `weak let` →
   `nonisolated(unsafe) weak var` (plain `weak var` trips the Sendable
   immutability check — that's why upstream uses `weak let`).
   **Temporary — remove after Xcode update.**
2. **[V] Stale template pins.** `with-webgpu` template ships `react-native-wgpu@^0.4.1`
   (installed 0.4.2, Dec 2025) — but the package was renamed `react-native-webgpu`
   (0.5.16, June 2026). Also pins `three@0.172` (current 0.185.1) and R3F 9.4 (current
   9.6.1, v10 alphas out).
3. **[D] New Architecture only.** react-native-webgpu does not support legacy arch.
4. **[D] Not Expo Go.** Native module → dev build (`expo run:*`) required.

## Metro / bundling

5. **[V] three must resolve to its WebGPU build.** Metro `resolveRequest` hack required
   to map `three` / `three/webgpu` → `build/three.webgpu.js` and `three/addons/*` →
   `examples/jsm/*`.
6. **[V] Template's alias is overbroad.** `moduleName.startsWith("three")` rewrites
   `three/addons/*` AND any package named `three-*` (e.g. `three-stdlib`, heavily used
   by @react-three/drei) to `three/webgpu`. Silent wrong-module resolution.
7. **[V] R3F's `react-native` entry points at the legacy OpenGL bundle.** Template
   works around it with `unstable_conditionNames: ["module"]` in Metro (docs suggest
   patch-package instead). Real fix belongs upstream in R3F's package exports.

## Runtime glue (the copy-paste tax)

8. **[V] Hand-rolled `FiberCanvas`.** Every app copies ~60 lines: `createRoot`,
   manual size plumbing, `dpr: 1` + `PixelRatio` dance, async `gl.init()` gate, and
   wrapping `gl.render` to inject `context.present()` (RN-only concept R3F knows
   nothing about). No resize handling; `useEffect` without deps re-runs setup every
   render. **Now:** `<Canvas>` owns present. It calls `context.present()` once per
   screen frame, after its final display pass. Do not wrap render to present. A
   factory that still does is safe: Canvas drops its extra calls.
9. **[V] `ReactNativeCanvas` DOM shim is stubbed.** `addEventListener` /
   `dispatchEvent` / `setPointerCapture` are TODO no-ops → R3F's pointer events
   (onClick/onPointerOver on meshes) silently do nothing on native.
10. **[V] Controls are hand-rolled.** Orbit controls reimplemented with RN gesture
    responders on a wrapping `View`; `three/addons` OrbitControls can't attach to the
    canvas (see 9).
11. **[V→SOLVED] TextEncoder/TextDecoder missing on Hermes** — conditional
    `fast-text-encoding` polyfill ships in the library (`src/polyfills.ts`).
12. **[V] three r180+ throws `render() called before the backend is initialized`.**
    The template (and upstream docs) await `renderer.init()` inside R3F's
    `onCreated` — too late, the frameloop already started. Correct pattern: R3F v9's
    **async `gl` factory** (`gl: async (ctx, canvas) => { const r = new
    WebGPURenderer({ canvas, context: ctx }); await r.init(); return r; }`). Fixed
    in this library; this is the canonical glue the library ships. The factory
    does not present: `<Canvas>` presents once per frame (see 8). Earlier versions
    of this entry said to wrap render to inject present(). A factory written that
    way presented mid-frame once overlays existed; Canvas now drops those calls.

## Assets / loaders

13. **[V→SOLVED] GLTF loading** — library ships `useGLTF(require("./model.glb"))`
    (resolveAssetSource + R3F useLoader) and `withThreeFiber` Metro helper adds
    assetExts. Verified on iOS sim with Khronos Avocado.glb (embedded textures).
14. **[V→SOLVED] Hermes has no WASM** (facebook/hermes#429) → compressed GLTFs
    were unusable on native. Solved without WASM: DRACO via
    @callstack/react-native-draco (JSI) + NativeDRACOLoader; KTX2/Basis
    via @threegpu/decoders Nitro module (vendored
    basis_universal C++, ETC1S+UASTC+zstd).
20. **[V→SOLVED] three r185 FileLoader breaks on RN's fetch.** It wraps
    `response.body` in a new ReadableStream for progress and rebuilds via
    `new Response(stream)` — RN's Response stringifies the stream, so binary
    loads return the bytes of "[object ReadableStream]" (surfaces as
    `JSON Parse error: Unexpected character: o`). Library overrides
    FileLoader.load on native (same flow, no stream wrap). Also: Hermes lacks
    `ProgressEvent` (polyfilled) — three constructs one per stream chunk.
21. **[V→SOLVED] RN Blob can't be built from ArrayBuffer parts** — GLTFLoader
    does `new Blob([bufferView])` per embedded texture. Ported R3F's
    BlobManager/createObjectURL patch (MIT). Texture bytes then go straight to
    react-native-webgpu's native `createImageBitmap` via an ImageBitmapLoader
    override — no DOM Image, no expo-file-system.
25. **[V] three's WebGPU backend rejects CompressedTexture with non-block
    formats** (block-info table lookup → undefined → crash). RGBA8 KTX2
    fallback must ship as DataTexture (level 0 + GPU mip generation), unlike
    WebGL which uploads non-block mipmaps fine. Native GPU-compressed target
    formats (ASTC) are the future fix.

## Version-skew failures

15. **[V] `react-native-wgpu@0.4.2` + RN 0.86 = silent native-module death.**
    Pod links fine (present in Podfile.lock), app builds, then JS throws
    `Property 'RNWebGPU' doesn't exist` at import time — the JSI install fails
    silently against RN 0.86's runtime. Fix: the renamed `react-native-webgpu@0.5.x`.
    The library must pin/peer-check RN ↔ webgpu versions loudly.
16. **[V] Dev-client hard-crashes (SIGABRT) instead of showing an error** when
    launched with no Metro reachable on an iOS 17.4 simulator runtime under the
    iOS 26 SDK — uncaught UIKit exception presenting the error screen. Old sim
    runtimes + new SDK is a trap; prefer current-runtime devices.

## Platform quirks

17. **[D] iOS Simulator: Metal API Validation** must be disabled in the Xcode scheme
    (false-positive crashes with Dawn). Physical device unaffected.
18. **[D] Android emulator falls back to a software adapter** — slow, some features
    missing; `warnIfNotHardwareAccelerated()` exists to detect it.
19. **[V — masked-failure meta-lesson]** `expo run:ios` piped through `tail` reported
    exit 0 on a failed build; xcodebuild's error 65 was swallowed. Any CLI the library
    ships must surface native build failures loudly.
22. **[V→SOLVED] Suspense unmounts the WebGPU surface → native SIGSEGV.**
    Propagating child suspension out of the Canvas (upstream's Block pattern)
    hides/unmounts the native view mid renderer.init(); Dawn then configures a
    swapchain on a freed CAMetalLayer and segfaults the process. The library
    contains Suspense inside the R3F root instead.
23. **[V→SOLVED] react-native-webgpu's Canvas churns its ref every render**
    (useImperativeHandle without deps). Any setState in the ref callback =
    infinite update loop. Library treats ref churn as no-op, memoizes the
    surface element, and tears down only on real unmount.
24. **[V→SOLVED] three r185 addon loaders crash Metro web at import.**
    DRACOLoader (and KTX2Loader) compute default decoder URLs at module scope
    via `new URL('../libs/draco/...', import.meta.url)`. Expo's Metro
    transforms import.meta to `globalThis.__ExpoImportMetaRegistry` whose
    `url` is null on web → importing the module throws "cannot be parsed as
    a URL against 'null'". Library requires the loader lazily and lends the
    registry a real base URL during module init.
26. **[V] @callstack/react-native-draco has no Android implementation.**
    The Kotlin module is the create-react-native-library template stub (its
    one method is the example `multiply`) and codegenConfig pre-generates
    specs for iOS only, so RN 0.86 codegen dies on `NativeDracoSpec`.
    Workaround: exclude it from Android autolinking via react-native.config.js.
27. **[V] Android needs minSdk 26** (react-native-webgpu uses AHardwareBuffer).
    Set via expo-build-properties.
28. **[V] Android SurfaceView punch-through: RN can't composite UI over the
    default canvas.** Pass `transparent` (switches to TextureView) for any
    game HUD. Even then, top-anchored absolute children failed to draw over
    the canvas on a Galaxy S25 while bottom-anchored ones worked — root cause
    unidentified, workaround is bottom anchoring. Needs a minimal repro.
29. **[V — iOS SIMULATOR ONLY] WebGPU shadow maps blank the render on the iOS
    Simulator, but work on device and web.** Enabling `renderer.shadowMap` (R3F
    `<Canvas shadows>`) + a `castShadow` directional light + `receiveShadow`
    ground blanks the whole WebGPU surface on the iOS Simulator. Physics +
    useFrame keep running, nothing draws, silent. On a physical iPhone shadows
    render correctly. iOS Simulator Metal limitation (software Metal can't run
    the WebGPU shadow depth pass), NOT a real blocker.
30. **[V] THREE.Points renders as ONE DEVICE PIXEL on WebGPU** — there is no
    `gl_PointSize` in WGSL, so `PointsMaterial.size` is ignored. Fix: InstancedMesh of
    tiny unlit spheres.
31. **[V] `measureInWindow` inside `onLayout` reports zeros** for
    absolute-positioned views that haven't settled. Window-coordinate hit
    testing built on it silently never matches. Fix: measure on the next
    `requestAnimationFrame` AND once more after ~300ms.
32. **[V] Rotation invalidates window-coordinate rects without re-firing
    `onLayout`** — local layout is unchanged. Fix: re-measure whenever
    `useWindowDimensions` changes.
33. **[V] React Native grants ONE global gesture responder** — per-button
    `Pressable`s cannot compose multi-touch game controls (throttle + steer at
    once is impossible). THE pattern: one responder owns the whole control
    strip, reads `e.nativeEvent.touches[]` itself, hit-tests by measured
    region, and keeps a capture map (`touch.identifier` → control it STARTED
    on).
34. **[V] TSL compute + Fast Refresh: transient "Uncaught" exceptions**
    mid-frame when compute nodes are replaced under a running frameloop.
    Benign — a full reload clears it; don't debug the ghost.
35. **[V] fbm noise over a small window is NOT centered on its theoretical
    mean** — a 220m tile of ±6 noise sat entirely in [-4.3, -0.8], so a
    hardcoded water level drowned the world ("all ocean"). Derive levels from
    the actual field: `quantileHeight(provider, size, q)` (library terrain.ts).

## three.js / R3F compatibility

36. **[V→SOLVED] three-stdlib crashes at IMPORT against the WebGPU build:**
    `objects/Sky.js` runs `THREE.UniformsUtils.clone(...)` at module scope and
    `three.webgpu.js` doesn't export `UniformsUtils` — so importing the
    @react-three/drei barrel throws before anything renders.
37. **[V→FIXED in Canvas] R3F's async `configure()` is re-entrant:**
    re-rendering the component that owns `<Canvas>` while an async `gl` factory
    is pending invokes the factory again — two renderers on one canvas. R3F
    keeps the last one but resizes only the first, so the one that draws keeps
    pixel ratio 1 and its constructor size; its depth buffer no longer matches
    the surface and the screen stays blank with no JS error (iOS: every second
    visit to a D3 chart). The old pnpm patch for R3F 9.6.1 is gone. Fix: both
    Canvas entries route the factory through `createRendererSlot`
    (`src/renderer-per-root.ts`), one renderer per root; native disposes a
    renderer that lands after unmount. Sharing the renderer alone does not
    serialize native `configure()`: each call snapshots the old store before
    awaiting the factory. A later call can replace the resized camera without
    another layout change, leaving perspective aspect 0 or orthographic bounds
    0 and a nonfinite projection. Verified on Samsung Release with the
    `/reentrant` cube and real R3F regression tests for both camera types.
    Native Canvas also queues configure/render updates in commit order and
    skips queued work after unmount (`src/root-update-queue.ts`).
38. **[V] GLSL `ShaderMaterial` renders BLANK on WebGPU, non-fatally:**
    `THREE.NodeBuilder: Material "ShaderMaterial" is not compatible` and three
    substitutes an empty NodeMaterial — drei `<Sky>` becomes a black box,
    `<ContactShadows>` a dark slab. Anything shader-based needs a TSL port.
39. **[V→LIBRARY PATH SHIPPED] troika-three-text is FATAL on WebGPU (web):**
    it leaves `drawRange.count = Infinity` on glyph geometry; WebGPU's
    `drawIndexed` throws and takes the whole renderer down. Our answer:
    library `<Text>` — MSDF bitmap fonts, pure-JS layout, pure-TSL shading.
40. **[V→MOSTLY FIXED by #37] Static web export: WebGPU routes died on
    client-side navigation, silently.** Root cause: the #37 configure race
    under production React transition semantics.
41. **[V] three r185 WebGPU: swapping `mesh.geometry` on a live mesh corrupts
    vertex-buffer bindings.** Replace a mesh's geometry with another of the
    SAME attribute layout and every subsequent frame errors — the mesh renders
    nothing, forever. Found building chunked-terrain LOD. **Workaround: never
    swap — remount** (React key includes the LOD tier so tier changes
    unmount/mount a fresh mesh). Upstream three issue candidate.
    Scope: this is about GEOMETRY. A tier change that keeps the geometry
    (scatter thinning a plain species, one impostor tier to another) updates the
    live InstancedMesh in place (fixed capacity, `count` and matrices change;
    three reads `object.count` every draw), because remounting it on every tier
    change made ~100 meshes a second while flying, each keeping its buffers.

## Build system

42. **[V] macOS via "Designed for iPad": builds and runs, with sharp edges.**
    The iOS app compiles for Apple Silicon Macs. The SUPPORTED launcher is
    Xcode's Run button. The REAL macOS road is react-native-macos:
    react-native-webgpu already ships macOS support (podspec :osx, Dawn
    macos-arm64_x86_64 slice, NSView shims).
43. **[V] pnpm patchedDependencies has two homes and package.json wins
    silently.** Adding a `pnpm.patchedDependencies` section to package.json
    SHADOWS pnpm-workspace.yaml's. One home only (workspace yaml).
44. **[V] Babel 8 packages nested in an app poison the worklets plugin with
    mixed-major ASTs.** Keep every @babel/* pin on the workspace core's major.
48. **[V] Optional peers must be type-only imports + a require() inside
    try/catch — Metro resolves top-level imports AND bare require() calls
    at build time, reachable or not.** The contract that works: (1) `import type`
    for the types (erased at compile), (2) the value `require()` wrapped in
    try/catch, (3) `transformer.allowOptionalDependencies: true`.
49. **[V] three's TSL types collapse under strict tsc — keep public node
    boundaries at `THREE.Node` and do graph arithmetic through a small
    structural slice.** On three 0.185, `positionWorld.x.mul(...)` chains die
    with "reduced to `never`". The contract that works (src/wind.ts): (1) pin
    uniform types by INFERENCE, never by name; (2) declare a minimal structural
    `Chain` interface (mul/add/sub/div/max/x/z) and cast nodes into it; (3)
    public signatures stay `THREE.Node`; (4) a value destined for a material
    slot is typed as that material's OWN property type.

## Worklet runtime

45. **[V] Worklet args are shareable-backed: hot loops must materialize
    plain locals first.** Objects passed into `runOnRuntimeAsync` arrive as
    lazily-backed shareables; every property read crosses a JSI host-object
    boundary. A voxel chunk fill that costs ~3ms on plain objects measured
    ~1,400ms reading fields through shareables (450x). Deep-copy inputs into
    worklet-local plain data at function entry.
46. **[V] Per-call worklet serialization is the real off-thread tax — keep
    session state on the worklet runtime.** Even with materialized locals,
    serializing a full build config per `runOnRuntimeAsync` call measured ~1s
    per chunk. Fix: ship the config across ONCE (`initVoxelWorkletSession` →
    a `globalThis` store on the worklet runtime), then four scalars + the
    edits snapshot per build.

## Rendering

50. **[V] Paint-on-model under WebGPU: live CanvasTexture mutation IS safe.**
    Swapping `material.map` to a `CanvasTexture` over a 2D backing canvas and
    flipping `needsUpdate` per stroke re-uploads with NO remount and no
    validation errors — the #41 prohibition is geometry-specific; textures
    mutate fine. Traps: (1) bind lazily — meshes resolve inside Suspense after
    mount; (2) GLTFLoader textures are flipY=false, CanvasTexture under
    WebGPURenderer needs `flipY = true` and mirrored paint rows; (3) use
    NearestFilter for pixel art; (4) wrap `setPointerCapture` in try/catch.
52. **[V] `renderer.info.render` read from a `useFrame` callback is ALWAYS
    ZERO under three/webgpu** — three resets the per-frame counters at the top
    of its own animation loop, before R3F's callbacks run. Fix: publish a
    FUNCTION and call it from `requestAnimationFrame` (lands after the draw).
54. **[V] A planet is erased by the flat world's hard-coded distances.** A
    renderer tuned for a walkable world carries fixed metres in three places:
    camera far plane, fog range, and fallback ground plane. A radius-400 globe
    framed at 2.6 radii hits all three. Fix: derive distances from the world.
55. **[V] A camera standing on a sphere needs the local up and a look aimed at
    the horizon POINT.** (a) `camera.lookAt` rolls to `camera.up` (default
    world Y) — set `camera.up` to the radial direction before every lookAt.
    (b) The horizon sits below the tangent plane by `acos(R/D)` — aim at the
    tangent point, not level along the tangent.
58. **[V] A renderer-wide lux exposure pin turns every unit-scale scene black.**
    Pinning `toneMappingExposure` to PI/1000 for every non-flat scene rendered
    every non-lux scene black. Fix: exposure belongs to the scene's lighting
    model (`<Canvas physical>` opt-in), not the renderer default.
60. **[V] Physical light units without exposure adaptation blow out.** Real
    solar illuminance is ~89,000 lux; at the fixed PI/1000 reference an 18%
    card sits 5.9 stops above mid-grey. Fix: the lighting model derives its
    own exposure — `PI / max(E_key, 1)`.
61. **[V] A live-updated DataTexture CAN displace a mesh in the VERTEX stage
    under WebGPU, in R32F, R16F and RGBA8 alike.** Per-frame `needsUpdate` on
    a DataTexture is fine. At patch resolution ≈ texture resolution the filter
    mode is visually immaterial. `.level(0)` is not required — three's TSL
    builder emits the explicit-LOD form by itself.

62. **[V] Sampling a full-viewport WebGPU target with plane UVs flips each
    D3 opacity group vertically.** Nested groups alternate orientation.
    Fix: sample every group and root target with TSL `screenUV`. The D3
    overlay check covers zero through three groups at DPR 1 and 2.
    Restoring plane UVs fails the depth-one circle probe: black instead of
    `[128, 128, 128]`.

63. **[V] D3 root `viewBox` was ignored, stretching chart axes to the Canvas.**
    SVG defaults to `preserveAspectRatio="xMidYMid meet"`: a 928×500 chart
    in 400×300 has uniform scale 400/928 and a 42.241px vertical offset.
    Fix: map the viewBox into the Canvas CSS viewport before root and child
    transforms. Divide target dimensions by DPR. Removing uniform scale in
    the real bundle restores bar/line failures of 18,264/1,171 pixels.
    Remaining bar/line/scatter differences (16/59/62 px of 120,000) all fall
    inside text label boxes; 0 fall outside. Glyph rasterization is governed
    by entry 65. See `packages/d3/test/d13-root-evidence.json` and
    `d13-root.browser.mjs`, which reports `outsideTextPixels`.

64. **[V] d3 needs a small DOM, and each method has a named caller.**
    `GpuDocument`/`GpuElement` implement only what d3-selection, d3-axis and
    d3-transition call, checked against their source:
    - `createElementNS`: `selection.append/insert` (creator).
    - `appendChild`, `insertBefore`, `removeChild`, `nextSibling`, `parentNode`:
      enter/append, `order`, `raise`, `lower`, `clone`, `remove`.
    - `querySelector(All)`, `matches`: `select`, `selectAll`, `filter`, and
      `.domain`/`.tick` lookups in d3-axis (`selectAll`, `select`).
    - `cloneNode`: `selection.clone`, used by the line chart to copy each tick
      line into a gridline (`.tick line` `.clone()`).
    - `compareDocumentPosition`: `selection.order`, which sets paint order.
    - `classList`: `selection.classed`.
    - `setAttribute`/`getAttribute`/`removeAttribute` and their `NS` forms:
      `selection.attr`, `transition.attr/attrTween`.
    - `textContent`: `selection.text`, `transition.text`.
    - `style.setProperty/getPropertyValue/removeProperty`, `getComputedStyle`,
      `ownerDocument.defaultView`: `selection.style`, `transition.style`.
    Anything else throws or is stored without rendering. Missing a method
    fails at the first chart that calls it, not at import.

65. **[V] Raw pixel counts include glyph rasterization; count outside text.**
    Browser text and MSDF text differ at glyph edges even with byte-identical
    font sources. A raw twin count of 59 or 62 pixels on a 400×300 chart looks
    like a layout bug and is not: every differing pixel sits inside a label
    box. Two tolerances exist, on purpose. Isolated single-glyph text: ink box
    within 2 px per edge. Text inside a full chart: 12 px per edge (worst
    measured 9). Classify by the label masks (paired by axis and tick position,
    never by text) and assert 0 pixels outside them. A bar at 0.5 opacity over a
    dark line differs by under the 128 channel threshold, so pick contrasting
    colors when a fixture must kill an ordering mutation.

66. **[V→FIXED in fiber] iOS showed every colour sRGB-encoded twice.**
    Steelblue (70,130,180) showed as (143,189,219): each channel is exactly
    one extra sRGB encode. Three wrote correct display values into an
    rgba16float surface. Dawn's Metal surface ignores SurfaceColorManagement,
    so the CAMetalLayer keeps a nil colorspace, and Core Animation reads a
    float16 layer as linear light. Lit scenes were washed out the same way
    (a /model ground of 133,164,133 showed as 191,210,191). Android's Vulkan
    surface and web were exact. Fix: makeWebGPURenderer asks for an 8-bit
    surface on iOS (`src/surface-output.ios.ts`, bgra8unorm), which shows
    values as written; Android keeps half-float.

67. **[V] three r185 WebGPU Physical lighting retains direct specular at
    `specularIntensity: 0`.** `PhysicalLightingModel.direct` passes `f90: 1`
    to GGX; black `specularColor` does not remove that grazing reflection.
    `envMapIntensity: 0` also leaves scene environments active because
    `MaterialProperties` selects `scene.environmentIntensity` without a
    material `envMap`. For diffuse-only impostors, use `MeshLambertNodeMaterial`:
    scene lights still illuminate the baked normals, but automatic scene
    environment lighting is excluded. The compiled WGSL regression in
    `packages/fiber/src/impostor.test.ts` checks zero specular and no environment
    contribution.

68. **[V→FIXED in fiber] three r185 WebGPU never frees an InstancedMesh's matrix
    buffer when the mesh leaves the scene.** Above the uniform buffer limit the
    matrices upload as four `InterleavedBufferAttribute` wrappers over one
    `InstancedInterleavedBuffer` that lives in a module-private `WeakMap` in
    `nodes/accessors/Instance.js`. The renderer's `Attributes` map is keyed by the
    wrappers, which only `RenderObject.getAttributes()` reaches, and only a
    geometry dispose deletes them. `mesh.dispose()` frees nothing, and
    `attributes.delete(mesh.instanceMatrix)` is a silent no-op. /world uploaded 815
    of these (64 KB each) in 30 s of flying and freed none: +594 MB of Chrome
    footprint in 115 s. Fix: scatter batches borrow meshes from a pool
    (`src/instance-mesh-pool.ts`) and hand them back on unmount, so a mesh is
    uploaded once and reused: 408 uploads, flat after 45 s, +9 MB in 115 s.
    `npm run world-shaders` bounds the total and the second half of the run.
69. **[V→FIXED in example] A worklet's default parameter cannot read an outer
    name.** The worklets plugin (0.10.0) compiles `function f(cap = DEFAULT_CAP)`
    to `f(cap=DEFAULT_CAP){const{DEFAULT_CAP}=this.__closure; ...}`: the default
    runs before the body unpacks the closure. On the JS thread it is an ordinary
    function and works; on the UI runtime it throws "Property 'DEFAULT_CAP'
    doesn't exist" (iPhone, release build, 2026-10-19). Fix: default inside the
    body (`cap ?? DEFAULT_CAP`). Tests that call worklets as plain JS cannot see
    this; `apps/example/scripts/thread-stall-worklets.fixture.mjs` compiles with
    the real plugin and calls each worklet from its code string with only its
    closure, as the UI runtime does.
70. **[V→FIXED in @threegpu/d3] Moving a `<D3>` chart by editing its document
    re-syncs every mark.** Writing the root `transform` each scroll frame (to
    follow an HTML region) changes the document revision, so `ShapeBatch.sync`
    re-reads every mark and the renderer rebuilds draw resources, and three.js
    rebuilds render objects and shaders. Chrome trace, hero scroll, 2026-10-23:
    animation-frame JS 0.6 ms idle, 4-7.5 ms mean and ~22 ms max while scrolling,
    all 43 slow frames within 40 ms of a scroll event, for a chart at opacity 0.
    Fix: `<D3 placement={ref}>` (`{ current: { x, y, scale } }`, read each frame)
    moves the marks with a second camera and leaves the document and its
    resources alone. Pixel-exact against a baked transform for rect/circle,
    path, text and isolated-opacity passes (`pnpm test:overlay`, `test:paths`,
    `test:text`, `test:compositing`). Do not move a chart by editing its document.

71. **[V→FIXED in decoders] Android library codegen can include React Native's
    own specs from development dependencies.** Leaving `jsRootDir` at the
    package root generated RN-core classes inside the Nitro decoder module.
    Release packaging failed at `mergeDexRelease` because
    `ActivityIndicatorViewManagerDelegate` also came from `react-android`.
    Set `react.jsRootDir = file("../src/")` in
    `packages/decoders/android/build.gradle`, as NitroModules does. The decoder
    uses Nitro bindings, so its React codegen schema is empty. Verified with
    the regenerated schema, absent duplicate delegate, decoder typecheck and
    successful ARM64 release APK packaging on React Native 0.86.

72. **[V→FIXED by pinned dependency patch] WebGPU's unqualified `Promise.h`
    can resolve React's bridging header on iOS.** With prebuilt React Native
    0.86 headers, `AsyncTaskHandle.cpp` includes React's `Promise.h` and leaves
    `rnwgpu::Promise` incomplete. Clang reports five member-access errors.
    `patches/react-native-webgpu@0.5.16.patch` selects the WebGPU definition with
    `../../jsi/Promise.h`; pnpm applies the patch through the workspace and
    lockfile. The exact failed translation unit passes a syntax check after
    the patch. Clang's include trace confirms the selected header before and
    after the fix. No Promise runtime behavior changes.

73. **[V→FIXED by regenerating Pods] Stale iOS Release settings can compile
    React debug headers against production binaries.** After recompiling native
    dependencies, the app failed to link `Sealable` and `ShadowNode` debug
    methods. Generated Release compiler arguments lacked `-DNDEBUG`.
    React Native 0.86's `react_native_post_install` adds that flag, so run
    `pod install --no-repo-update` after updating native dependencies. The
    regenerated arguments include `-DNDEBUG`; a complete physical iPhone
    Release build then links and installs. Do not treat cached object files as
    proof that the current generated settings can rebuild successfully.

74. **[V→FIXED in example] A fixed full-viewport canvas cannot stay aligned with
    scrolling HTML.** The landing mark was drawn by one `position: fixed` canvas
    and placed each frame from `getBoundingClientRect()` read in a scroll
    listener. The page scrolls on the compositor, so the HTML is always ahead of
    a main-thread read and the mark trails it, proportional to speed: 9, 31 and
    73 px at 300, 1200 and 3000 px/s, measured in one compositor screencast frame
    against an HTML reference (`site-anchor.browser.mjs`). Frame times were flat
    (p95 17.6 ms), so no frame-time metric sees it. No web API synchronises a
    fixed canvas's content with compositor scroll; prediction and workers do not
    remove it. Fix: anything anchored to HTML lives in a canvas inside the
    scrolling content, sized to its box, so the compositor moves its bitmap with
    the page (0.92 px or less at every speed). Backdrops that tolerate a frame
    of delay stay in the fixed canvas. Both canvases share one `GPUDevice`
    (three's `WebGPURenderer` takes a `device` parameter). Measure with
    `packages/fiber/test/anchor-lag.browser.mjs`: the overlay variant fails,
    the in-flow variant passes. Judge the cost of a second canvas by main-thread
    ms per second and GPU completion latency, not frame intervals: on a
    ProMotion display the interval snaps between 8.3 and 16.7 ms as work nears
    the budget.

75. **[V→FIXED by @threegpu/fiber/vite] Vite's two halves read different
    settings.** `resolve.extensions` reaches `vite build` but not the
    dependency optimizer behind `vite dev`, which picked `Canvas.tsx` over
    `Canvas.web.tsx` and crashed on react-native-webgpu. Excluding the package
    from the optimizer stops the crash but loads two copies of three. Before
    Vite 8 the build also leaves our try-wrapped `require()` calls in the
    bundle, so every useGLTF threw `require is not defined`. Test both modes,
    from the packed tarball: `node scripts/consumer-web.mjs`.

## What "done" looks like

`npx create` → one `<Canvas>` from our package → same JSX renders on iOS, Android, web
with pointer events, GLTF loading, and sane defaults — zero Metro edits, zero patches,
zero copy-paste glue.
