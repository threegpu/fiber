<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/brand/threegpu-logo-dark.svg">
  <img alt="ThreeGPU" src="docs/brand/threegpu-logo.svg" width="460">
</picture>

# ThreeGPU

**A cross-platform 3D GPU bus for React and React Native — built on WebGPU and Three.js.**

One `<Canvas>`, one WebGPU device, and one composition loop across web, iOS, and Android — so 3D worlds, custom TSL shaders, and GPU-native D3 (`@threegpu/d3` / D3Z) compose cleanly in the same scene without fighting over the renderer.

> **v0.1.0 · WebGPU only · MIT · Provided as-is.** Runs exclusively on `THREE.WebGPURenderer` and TSL node materials (no WebGL2 fallback; native requires React Native New Architecture + `react-native-webgpu`, not Expo Go). Desktop WebGPU benchmarks and open `0.x` items are recorded in [docs/gpu-audit-verdict.md](docs/gpu-audit-verdict.md). See [SUPPORT.md](SUPPORT.md).

| 3D Shaders & Post-Processing (`@threegpu/fiber/effects`) | Spectral FFT Ocean (`@threegpu/fiber/ocean`) |
| --- | --- |
| ![ThreeGPU 3D mark with WebGPU bloom](docs/images/hero.png) | ![WebGPU spectral FFT ocean](docs/images/ocean.png) |

| Composable Worlds (`@threegpu/fiber/terrain` · `scatter`) | Greedy-Meshed Voxels (`@threegpu/fiber/voxels`) |
| --- | --- |
| ![Unified WebGPU world with terrain, water, and trees](docs/images/world.png) | ![WebGPU greedy-meshed voxel terrain](docs/images/voxel.png) |

| GPU-Native D3Z Bar Grid (`@threegpu/d3`) | GPU-Resident 3D Force Graph (`@threegpu/d3`) |
| --- | --- |
| ![GPU-native D3Z 3D bar grid](docs/images/d3z-bargrid.png) | ![GPU-resident 3D force-directed graph](docs/images/d3-force-gpu.png) |

## Packages

| Package | Description |
|---------|-------------|
| [`@threegpu/fiber`](packages/fiber/README.md) | Cross-platform WebGPU `<Canvas>`, loaders, MSDF `<Text>`, terrain, spectral FFT ocean, voxels, GPU grass, planets, scatter, wind, effects |
| [`@threegpu/d3`](packages/d3/README.md) | GPU-native D3 selections, transitions, paths, MSDF text, one-line Observable chart ports (`d3.select(svgRoot)`), and D3Z 3D depth/orbit |
| [`@threegpu/decoders`](packages/decoders/README.md) | Native C++ KTX2 (`basis_universal`) decoder via Nitro/JSI for React Native |

## Quick start

### 3D scene (`@threegpu/fiber`)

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

### GPU-native D3 (`@threegpu/d3`)

Drop unmodified D3 code into the same WebGPU `<Canvas>` (one-line change from `d3.create("svg")` to `select(svgRoot)`):

```tsx
import { Canvas } from "@threegpu/fiber";
import { D3, select } from "@threegpu/d3";

export function Chart() {
  return (
    <Canvas>
      <D3 width={400} height={240} draw={(svg) => {
        select(svg as unknown as Element)
          .selectAll("circle")
          .data([80, 200, 320])
          .join("circle")
          .attr("cx", (d) => d)
          .attr("cy", 120)
          .attr("r", 28)
          .attr("fill", "steelblue");
      }} />
    </Canvas>
  );
}
```

See [`@threegpu/fiber`](packages/fiber/README.md) for Metro (`withThreeFiber`), bundler notes, and native iOS/Android setup, and [`@threegpu/d3`](packages/d3/README.md) for the supported D3 surface.

Canvas users need no overlay setup. Capability authors can use
[`useCanvasOverlay` and its five types](docs/api-principles.md#canvas-overlays)
to compose the completed image under Canvas ownership.

[`MorphPoints`](docs/morph-points.md) is a draft GPU point-morph API used by the landing experience.
`@threegpu/fiber/internal/text` is unstable, internal to
`@threegpu/d3`, and has no semver guarantee.

See [CHANGELOG.md](CHANGELOG.md) for release notes and [docs/gpu-audit-verdict.md](docs/gpu-audit-verdict.md) for measured WebGPU benchmarks and known limits.

Every merge to `main` that changes a package also publishes a canary build. A canary passes CI
but is not a reviewed release: install it to try unreleased work, and pin the exact version.

```sh
npm install @threegpu/fiber@canary @threegpu/d3@canary
```

See [docs/releasing.md](docs/releasing.md) for how releases work.

## Examples

The `apps/example/` app serves two purposes:

- **Spike routes** — isolated scenes for testing individual capabilities (terrain, ocean, water, GPU grass, globe displacement, D3/D3Z charts, etc.)
- **Unified world** — an integration scene where terrain, water, vegetation, wind, and sky compose in one `<Canvas>`

```sh
pnpm install
pnpm --filter fiber-example exec expo start --web
```

## Vendor Examples

The `vendor/` directory contains MIT-licensed demos and prototypes that inform the library's development. Each is a git submodule pointing at its upstream repo.

To add a new vendor example, please [open an issue](https://github.com/threegpu/fiber/issues/new).

## Thanks

ThreeGPU stands on the work of these people and projects. They did the hard part.

- **[D3](https://d3js.org)** by Mike Bostock and the D3 contributors.
- **[three.js](https://threejs.org)** by mrdoob and the three.js authors.
- **[react-three-fiber](https://github.com/pmndrs/react-three-fiber)** by Paul Henschel and Poimandres.
- **[react-native-webgpu](https://github.com/wcandillon/react-native-webgpu)** by William Candillon, which brings WebGPU to React Native.

### Credits

Thank you to these authors whose work inspires and informs this project:

| Example | Author | Repository | License |
|---------|--------|------------|---------|
| ashmaw-realm | Shashwat | [shxwat/ashmaw-realm](https://github.com/shxwat/ashmaw-realm) | MIT |
| canalisation | AJ Smith | [aj-dev-smith/canalisation](https://github.com/aj-dev-smith/canalisation) | MIT |
| demiurge | owenyuwono | [owenyuwono/demiurge](https://github.com/owenyuwono/demiurge) | MIT |
| dryad | owenyuwono | [owenyuwono/dryad](https://github.com/owenyuwono/dryad) | MIT |
| false-earth | momentchan | [momentchan/false-earth](https://github.com/momentchan/false-earth) | MIT |
| gaia | owenyuwono | [owenyuwono/gaia](https://github.com/owenyuwono/gaia) | MIT |
| jungle-trail | Prasenjit | [StarKnightt/jungle-trail](https://github.com/StarKnightt/jungle-trail) | MIT |
| minos | owenyuwono | [owenyuwono/minos](https://github.com/owenyuwono/minos) | MIT |
| poseidon | owenyuwono | [owenyuwono/poseidon](https://github.com/owenyuwono/poseidon) | MIT |
| ProceduralTerrains | ZyFou | [ZyFou/ProceduralTerrains](https://github.com/ZyFou/ProceduralTerrains) | MIT |
| snowflow | Maksymilian Dendura | [Noniv/snowflow_demo](https://github.com/Noniv/snowflow_demo) | MIT |
| spline-based-procedural-dirt-road-system | Martin Erlic | [SeloSlav/spline-based-procedural-dirt-road-system](https://github.com/SeloSlav/spline-based-procedural-dirt-road-system) | MIT |
| three-stylized-water | norio (port), MatrixRex (original) | [norio/three-stylized-water](https://github.com/norio/three-stylized-water) | MIT |
| tiamat | owenyuwono | [owenyuwono/tiamat](https://github.com/owenyuwono/tiamat) | MIT |

## Support

Published by **Scalable Technology, Inc.** under the MIT License, provided as-is — no support SLA, guaranteed response time, roadmap, or backwards-compatibility commitment. Fork freely. See [SUPPORT.md](SUPPORT.md). Commercial inquiries: `licensing@scalable.technology`.

## License

MIT. Copyright Scalable Technology, Inc. See [LICENSE](LICENSE).
