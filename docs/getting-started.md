# Get started

Build GPU-powered experiences with React. ThreeGPU brings Three.js and React Three Fiber to React Native through WebGPU.

## Choose your path

| Build | Start here | Package |
| --- | --- | --- |
| 3D scenes, interactive worlds and games | [Your first scene](/docs/first-scene) | `@threegpu/fiber` |
| Charts and data visualization | [D3 on the GPU](/docs/d3-guide) | `@threegpu/d3` |

You can use the 3D library without D3. You can build a two-dimensional chart without learning 3D scene design.

## Run the repository

The packages are being prepared for release. Start with the repository example rather than assuming published package versions:

```sh
git clone https://github.com/threegpu/fiber.git
cd fiber
pnpm install
pnpm --filter fiber-example start --web
```

Open the local address printed by Expo in a browser with WebGPU support. The [first scene](/examples/first-scene) lets you change a material and rotate a mesh. The [scatterplot](/examples/scatterplot) lets you change its data.

## Understand the foundation

Three.js supplies scene objects, cameras, materials and lights. React Three Fiber lets you describe and update those objects with React. ThreeGPU supplies the WebGPU Canvas and native integration, plus components for assets and worlds.

D3 describes charts using scales, selections and data joins. `@threegpu/d3` draws supported chart marks through that same GPU foundation. Charts can stay two-dimensional, or compose with a 3D scene.

## Continue on your platform

The example app shares scene components between web and native targets. Native apps also need native modules, platform tooling and device checks. See [Platform setup and support](/docs/platform) for the commands and verification boundary.

Explore [3D examples](/examples?path=3d), [chart examples](/examples?path=data), or the complete [Lab](/lab).
