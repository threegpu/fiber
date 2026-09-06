# @react-native-three

> three.js + @react-three/fiber that just works in React Native via WebGPU.
> One codebase: iOS, Android, macOS, and web.

## Start Here

1. **THE LIBRARY IS THE PRODUCT.** `packages/fiber/` is the core.
   `apps/example/` has two jobs: spike routes for isolated capability
   testing, and a unified world scene where everything composes.
   A vendor demo is reference material, never the deliverable.
2. Read [docs/architecture.md](docs/architecture.md) for the big picture.
3. Read [docs/plugin-contract.md](docs/plugin-contract.md) for how capabilities compose (draft).
4. Read [docs/api-principles.md](docs/api-principles.md) for API design rules.
5. Read `docs/friction-catalog.md` before touching anything low-level.

## Structure

```
packages/fiber/          @react-native-three/fiber (the library)
  src/Canvas.tsx         cross-platform <Canvas>; async WebGPU init
  src/loaders.ts         useGLTF + Hermes loader fixes
  src/terrain.tsx        heightfield terrain (+ optional cannon physics)
  src/voxels.tsx         voxel worlds: providers, edits, VoxelWorld
  src/gpu-grass.tsx      GPU compute grass: cull + indirect draw
  src/planet.ts          cube-sphere globe + deterministic bake
  src/planet-gpu.ts      GPU vertex displacement via cube-map textures
  src/water.ts           water surface
  src/wind.ts            wind system + TSL sway nodes
  metro.js               withThreeFiber (three resolution, asset exts)
packages/decoders/       @react-native-three/decoders (native KTX2/Draco)
apps/example/            spike routes + unified world integration test
vendor/                  MIT-licensed demos (git submodules)
docs/                    API reference, friction catalog, lighting
docs/vendor/             vendor analysis notes — index + per-demo breakdowns
  index.md               categorized table of all vendor demos
  TEMPLATE.md            format for new vendor analysis notes
```

## Commands

```sh
# the example app (proves every capability):
pnpm --filter example exec expo start --web
# typecheck the library — CI ONLY. Full tsc loads three's whole TSL/WebGPU
# type graph (~10GB resident) — fine on the Linux runner, it wedges a laptop.
# Locally, trust the editor's TS server (incremental, in-process). Run the full
# check in CI: `gh workflow run ci.yml`, or on the runner: `pnpm check`.
# Flags live in packages/fiber/tsconfig.json (used by CI + editor).
```

## Key Principles

- **WebGPU only.** The renderer is `WebGPURenderer`. No WebGL2 fallback paths.
- **Every paper cut becomes a catalog entry** with a verified fix.
- **Never swap geometry on a live mesh under WebGPU** — remount with a keyed component.
- **Don't re-render the Canvas owner during gl init.**
- Vendor demos are reference-only. Extract techniques into the library with a clean API.
- Read [docs/vendor/index.md](docs/vendor/index.md) for the full vendor catalog and technique analysis.
- New vendor analysis follows [docs/vendor/TEMPLATE.md](docs/vendor/TEMPLATE.md).
- **MIT licensed.** This repo is intentionally MIT (not AGPL). The vendor demos are MIT, the library is MIT.
