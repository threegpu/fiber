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

Load supported assets as URLs, Metro `require` values, or `{ uri }` objects. Draco and KTX2 native decoding use `@threegpu/decoders`. Check both the asset format and its actual device load.

## Check your target

| Target | What this documentation establishes |
| --- | --- |
| Web | This site provides browser examples and targeted WebGPU checks. Browser, GPU and driver support still matter. |
| iOS and Android | Native example targets exist. Build and run each scene on your target device; web checks do not prove native behavior. |
| macOS | Named in the project architecture. This guide does not provide a separately verified macOS app build. |
| Windows | No verified Windows build is established by this site work. Treat support as unverified here. |

For a native run, check initial render, controls, navigation away and back, resize/orientation and asset loads. Record device, OS and result. The [native Canvas verification notes](native-canvas-verification.md) give the existing device checklist.

## Performance and lifecycle

Keep the Canvas stable while it initializes. Use refs and frame updates for continuous motion. Avoid allocating new objects every frame. Start with a modest pixel ratio, then measure on your target.

For a scene rendered on demand, invalidate after a change. Revisit each screen after navigating away to check resource lifetimes. Never infer all-device performance from a browser screenshot.

## Next steps

Build [your first scene](/docs/first-scene), make a [D3 chart](/docs/d3-guide), or explore [examples](/examples). Device builds and QR links will be a later delivery step.
