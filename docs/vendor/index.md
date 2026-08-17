# Vendor Examples

Analysis notes for each vendor demo in the collection. These document the architecture, key techniques, and performance characteristics of each project.

To add a new vendor example, please [open an issue](https://github.com/react-native-three/fiber/issues/new).

## Terrain & World

| Demo | Author | Techniques | Notes |
|------|--------|------------|-------|
| [demiurge](demiurge.md) | owenyuwono | Procedural planet, tectonic sim, erosion, climate, quadtree LOD | [repo](https://github.com/owenyuwono/demiurge) |
| [snowflow](snowflow-demo.md) | Noniv | Clipmap terrain, deformation buffer, swept-mesh wakes | [repo](https://github.com/Noniv/snowflow_demo) |
| [ProceduralTerrains](https://github.com/ZyFou/ProceduralTerrains) | ZyFou | Heightfield terrain generation | — |
| [minos](minos.md) | owenyuwono | Rust/Vulkan procedural planet (sibling of demiurge) | [repo](https://github.com/owenyuwono/minos) |

## Water & Fluids

| Demo | Author | Techniques | Notes |
|------|--------|------------|-------|
| [three-stylized-water](three-stylized-water.md) | norio / MatrixRex | Gerstner waves, refraction, caustics, foam, 8 presets (TSL) | [repo](https://github.com/norio/three-stylized-water) |
| [poseidon](poseidon.md) | owenyuwono | FFT ocean, Jonswap spectrum, foam, subsurface scatter | [repo](https://github.com/owenyuwono/poseidon) |
| [tiamat](tiamat.md) | owenyuwono | SPH fluid dynamics, WebGPU compute, volumetric raymarch | [repo](https://github.com/owenyuwono/tiamat) |

## Vegetation

| Demo | Author | Techniques | Notes |
|------|--------|------------|-------|
| [gaia](gaia.md) | owenyuwono | Genome-driven procedural grass, 39-gene vector, Poisson scatter | [repo](https://github.com/owenyuwono/gaia) |
| [dryad](dryad.md) | owenyuwono | Procedural trees, L-system branching, canopy normals, bark | [repo](https://github.com/owenyuwono/dryad) |
| [canalisation](canalisation.md) | AJ Smith | Auxin-driven plant sim, leaf venation, wind physics | [repo](https://github.com/aj-dev-smith/canalisation) |
| [jungle-trail](https://github.com/StarKnightt/jungle-trail) | Prasenjit | 100k procedural plants, 16 species, terrain trail | [repo](https://github.com/StarKnightt/jungle-trail) |
| [false-earth](https://github.com/momentchan/false-earth) | momentchan | GPU grass, interactive terrain deformation | [repo](https://github.com/momentchan/false-earth) |
| [grass-architecture-comparison](grass-architecture-comparison.md) | — | Comparative analysis of false-earth vs gaia grass approaches | — |

## Roads & Infrastructure

| Demo | Author | Techniques | Notes |
|------|--------|------------|-------|
| [spline-based-procedural-dirt-road-system](https://github.com/SeloSlav/spline-based-procedural-dirt-road-system) | Martin Erlic | Spline roads, river layout, terrain integration | [repo](https://github.com/SeloSlav/spline-based-procedural-dirt-road-system) |

## Environments

| Demo | Author | Techniques | Notes |
|------|--------|------------|-------|
| [ashmaw-realm](https://github.com/shxwat/ashmaw-realm) | Shashwat | Stylized fantasy environment | [repo](https://github.com/shxwat/ashmaw-realm) |

All vendor demos are MIT-licensed. See the [credits table](../../README.md#credits) in the README.
