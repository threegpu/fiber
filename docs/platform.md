# Platform setup and support

Share scene components across web and native apps. The platform shell still supplies the window, input, assets and build tooling.

## Run the web example

From the repository root:

```sh
pnpm install
pnpm --filter fiber-example start --web
```

Use a browser and device with WebGPU available. The site examples show an explanation and source when WebGPU is unavailable; there is no WebGL renderer fallback.

## Run iOS or Android

The example app includes native modules. Build a native app rather than relying on Expo Go:

```sh
pnpm --filter fiber-example ios
pnpm --filter fiber-example android
```

The iOS build needs Apple's native development tools. Android needs the Android SDK and a configured device or emulator. Follow the repository app configuration for the native dependencies and build settings. These commands build locally; they do not publish an app.

The [first scene](/examples/first-scene) has a native screen using the same scene component and React Native controls. Its availability in source is not a claim that this new screen has passed a device run.

## Metro and assets

Use the library wrapper in an Expo Metro configuration:

```js
const { getDefaultConfig } = require("expo/metro-config");
const { withThreeFiber } = require("@threegpu/fiber/metro");
module.exports = withThreeFiber(getDefaultConfig(__dirname));
```

The wrapper configures Three.js resolution and asset extensions. The repository app also runs its own content and corpus generation; those extra steps serve this example app.

For Vite, use the `threeFiber()` plugin from `@threegpu/fiber/vite`; the [package README](https://github.com/threegpu/fiber/blob/main/packages/fiber/README.md#vite-configuration-web) has the setup.

Load supported assets as URLs, Metro `require` values, or `{ uri }` objects. Native KTX2 decoding uses `@threegpu/decoders`; native Draco decoding uses `@callstack/react-native-draco`. Check both the asset format and its actual device load.

> **Known upstream note (`react-native-webgpu@0.5.16`):** `cpp/rnwgpu/async/AsyncTaskHandle.cpp` includes `"Promise.h"` instead of `"../../jsi/Promise.h"`, which breaks some native C++ builds. Apply `patches/react-native-webgpu@0.5.16.patch` if you hit that include error on `0.5.16`.

## Check your target

| Target | What this documentation establishes |
| --- | --- |
| Web | Browser examples, targeted WebGPU pixel/mutation gates, and Apple Silicon desktop baselines ([GPU audit verdict](gpu-audit-verdict.md)). Browser, GPU and driver support still matter. |
| iOS and Android | Native example targets exist. Build and run each scene on your target device; web checks do not prove native behavior. |
| macOS | Runs via WebGPU browsers; no separately verified native macOS app build is established here. |
| Windows | No verified Windows build is established here. Treat support as unverified. |

For a native run, check initial render, controls, navigation away and back, resize/orientation and asset loads. Record device, OS and result. The [native Canvas verification notes](native-canvas-verification.md) give the existing device checklist.

## Performance and lifecycle

Keep the Canvas stable while it initializes. Use refs and frame updates for continuous motion. Avoid allocating new objects every frame. Start with a modest pixel ratio, then measure on your target.

For a scene rendered on demand, invalidate after a change. Revisit each screen after navigating away to check resource lifetimes. Never infer all-device performance from a browser screenshot.

## Next steps

Build [your first scene](/docs/first-scene), make a [D3 chart](/docs/d3-guide), or explore [examples](/examples). Device builds and QR links will be a later delivery step.
