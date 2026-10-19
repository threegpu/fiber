# Get started

ThreeGPU brings Three.js and React Three Fiber to React Native through WebGPU. Start with a live example, then open the code that draws it.

## Try a chart

Open the [Scatterplot example](/examples/scatterplot). Change the point count or switch the relationship between the axes. The chart uses D3 selections and scales, drawn through `@threegpu/d3` in a ThreeGPU canvas.

The data is synthetic. It demonstrates rendering and interaction, not measured vehicle performance.

## Run the repository

The packages are being prepared for release. You can run the repository example today:

```sh
git clone https://github.com/threegpu/fiber.git
cd fiber
pnpm install
pnpm --filter fiber-example start --web
```

Open the local address printed by Expo in a browser with WebGPU support. The example checks `navigator.gpu` and shows its data table when a live canvas is unavailable.

## Understand the parts

| Package | Purpose |
| --- | --- |
| `@threegpu/fiber` | A cross-platform Canvas and ThreeGPU components. |
| `@threegpu/d3` | Draw D3 selections in that canvas. |
| `@threegpu/decoders` | Native Draco and KTX2 decoding. |

The live scenes use WebGPU. Text, source code and documentation remain ordinary page content.

## Choose your next step

- Follow [D3 on the GPU](/docs/d3-guide) to understand the chart.
- Read the [D3 API reference](/docs/d3-api) for supported features and limits.
- Explore [Examples](/examples) for worlds, rendering and motion.
- Open the [Lab](/lab) for the individual capability tests.

## Working on native

The repository also contains iOS and Android example targets. They use native modules and require native development tooling. Browser checks do not establish that a technique works on a physical phone.

Use the repository's [native verification notes](native-canvas-verification.md) when testing a native build.
