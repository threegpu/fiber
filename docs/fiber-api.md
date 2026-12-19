# Core API

Use `@threegpu/fiber` for the Canvas and shared scene components. Capability modules have separate imports.

## Canvas

```tsx
import { Canvas } from "@threegpu/fiber";
```

`Canvas` starts a Three.js `WebGPURenderer` and renders its React children. It has no WebGL fallback.

| Prop | Use |
| --- | --- |
| `children` | React Three Fiber scene objects and ThreeGPU components |
| `camera` | Camera options, such as `position` and `fov` |
| `style` | Size the surface within its parent |
| `dpr` | Pixel ratio or a minimum/maximum pair |
| `frameloop` | `always` for continuous frames; `demand` when you explicitly invalidate changes |
| `onCreated` | Access the initialized React Three Fiber state |
| `flat` | Disable tone mapping for flat output, such as charts |
| `physical` | Opt into the library's physical-lighting exposure model; omit for the unit-scale first scene |

Native Canvas also supports `transparent` and React Native pointer behavior through `pointerEvents`. The advanced `gl` factory contract differs between web and native; use the default renderer for a shared scene.

Keep the Canvas owner stable while asynchronous GPU initialization runs. Change scene children or retained scene objects after initialization. When changing geometry that would otherwise replace a live mesh's geometry, remount that mesh with a React key.

## Models and textures

```tsx
import { Model, useGLTF, useTexture, resolveAsset } from "@threegpu/fiber";
```

| API | Use |
| --- | --- |
| `Model` | Load and place a glTF model with `src`, `size`, `grounded` and `animation` |
| `useGLTF(source)` | Load a glTF scene and its animations inside React Suspense |
| `useTexture(source, configure?)` | Load a texture and optionally configure it |
| `resolveAsset(source)` | Resolve a URL string, Metro asset number, or `{ uri }` to a loadable location |

`Model` defaults to grounding its lowest point at local `y=0`. `size` sets the largest dimension in scene units; omit it to retain authored scale. Set `animation` to a clip name or `true` for the first clip. See [Models, assets and animation](/docs/models-animation).

## Lighting and environment

```tsx
import { Sky, Environment, useEnvironment } from "@threegpu/fiber";
```

`Sky` accepts `sunPosition`, atmospheric settings and cloud settings. Enable its `environment` prop to use it for image-based lighting. `Environment` takes `files`, a Radiance HDR source, and optional `background`. `useEnvironment(source)` returns the loaded HDR texture.

Lights such as `ambientLight` and `directionalLight` remain ordinary React Three Fiber elements. Start with those before configuring atmosphere or physical exposure.

## Animation and effects

`useAnimations(clips, root?)` returns `ref`, `clips`, `mixer`, `actions` and `names`. Use it for explicit animation control; `Model` offers a simpler `animation` prop.

`Effects` composes the built-in post-processing graph inside Canvas. Read its [source and props](../packages/fiber/src/effects.tsx) before choosing effects and quality settings.

## World capabilities

| Import | Capability |
| --- | --- |
| `@threegpu/fiber/terrain` | Terrain meshes and chunked terrain |
| `@threegpu/fiber/ocean` | Ocean surface, spectral waves and quality settings |
| `@threegpu/fiber/ocean-fft` | `OceanFFT`: the wave simulation alone. Await `initSpectrum()`, call `evolve(time, delta)` each frame, read `cascadeOutputs`, then `dispose()` |
| `@threegpu/fiber/ocean-material` | `makeDetailTexture` and `makeWaterNormals`, tiling water textures made in code |
| `@threegpu/fiber/water` | Water surface |
| `@threegpu/fiber/gpu-grass` | GPU grass, compute culling and indirect drawing |
| `@threegpu/fiber/wind` | Shared wind state and shader motion |
| `@threegpu/fiber/planet` | Cube-sphere planet generation |
| `@threegpu/fiber/voxels` | Voxel worlds and editing |

Start with the [world capability guide](/docs/worlds). Each module has its own configuration; this overview does not replace those type definitions.

## Where the contract lives

This page describes the core APIs used by the examples. The exported [root API](../packages/fiber/src/index.ts), [web Canvas props](../packages/fiber/src/Canvas.web.tsx), [native Canvas props](../packages/fiber/src/Canvas.tsx) and individual module types provide the precise signatures. Draft APIs are not presented as stable here.

## Continue

Open [Your first scene](/examples/first-scene), or read [Platform setup and support](/docs/platform).
