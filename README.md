<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/brand/threegpu-logo-dark.svg">
  <img alt="ThreeGPU" src="docs/brand/threegpu-logo.svg" width="460">
</picture>

# ThreeGPU

three.js + @react-three/fiber that just works in React Native via WebGPU, with a GPU-native D3 for data visualization.

Games are React components in TypeScript files. No editor, no binary scenes, no click-paths. One codebase runs on iOS, Android, macOS, and web.

## Packages

| Package | Description |
|---------|-------------|
| `threegpu` | The short name: re-exports `@threegpu/fiber`, so `import { Canvas } from "threegpu"` works |
| `@threegpu/fiber` | Cross-platform `<Canvas>`, loaders, terrain, voxels, noise, GPU grass, planet, water, wind |
| `@threegpu/decoders` | Native KTX2/Draco decoders via Nitro |
| [`@threegpu/d3`](packages/d3/README.md) | D3 selections and transitions for WebGPU circles, ellipses, and rectangles |

Canvas users need no overlay setup. Capability authors can use
[`useCanvasOverlay` and its five types](docs/api-principles.md#canvas-overlays)
to compose the completed image under Canvas ownership.

[`MorphPoints`](docs/morph-points.md) is a draft GPU point-morph API used by the landing experience.
`@threegpu/fiber/internal/text` is unstable, internal to
`@threegpu/d3`, and has no semver guarantee.

## Examples

The `apps/example/` app serves two purposes:

- **Spike routes** — isolated scenes for developing and testing individual capabilities (terrain, water, GPU grass, globe displacement, etc.)
- **Unified world** — an integration scene where every capability composes into one system: terrain, water, vegetation, wind, weather, and planet working together

The goal is a holistic world simulation — eventually driven by real NaturalEarth data with real physics, weather, and plate tectonics.

```sh
pnpm --filter example exec expo start --web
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

## License

MIT. Copyright Scalable Technology, Inc. and ThreeGPU contributors. Created by Ty Rauber. See [LICENSE](LICENSE).
