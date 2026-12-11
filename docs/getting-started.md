# Get started

ThreeGPU is a cross-platform 3D GPU bus for React and React Native, built on WebGPU and Three.js.

> **v0.1.0 · WebGPU only · MIT · Provided as-is.** Published by Scalable Technology, Inc. with no support SLA. See [SUPPORT.md](../SUPPORT.md).

## Choose your path

| Build | Start here | Package |
| --- | --- | --- |
| 3D scenes, shaders, and worlds | [Your first scene](/docs/first-scene) | `threegpu` / `@threegpu/fiber` |
| Charts, data visualization, and D3Z 3D depth | [D3 on the GPU](/docs/d3-guide) | `@threegpu/d3` |

You can use the 3D bus without D3. You can build a two-dimensional chart without learning 3D scene design, or tilt it into 3D with D3Z.

## Run the repository

Start with the repository example app to try every scene and chart locally:

```sh
git clone https://github.com/threegpu/fiber.git
cd fiber
pnpm install
pnpm --filter fiber-example start --web
```

Open the local address printed by Expo in a browser with WebGPU support. The [first scene](/examples/first-scene) lets you change a material and rotate a mesh. The [scatterplot](/examples/scatterplot) lets you change its data.

## Understand the foundation

Three.js supplies scene objects, cameras, materials, lights, and TSL shaders. ThreeGPU supplies the shared WebGPU `<Canvas>`, single-device overlay and plugin bus, native integration, and composable world modules.

D3 describes charts using scales, selections, and data joins. `@threegpu/d3` draws supported chart marks through that same WebGPU bus — pixel-exact to SVG at rest, with optional 3D depth and orbit (D3Z), or composed directly over a 3D scene.

## Continue on your platform

The example app shares scene components between web and native targets. Native apps also need native modules, platform tooling and device checks. See [Platform setup and support](/docs/platform) for the commands and verification boundary.

Explore [3D examples](/examples?path=3d), [chart examples](/examples?path=data), or the complete [Lab](/lab).
