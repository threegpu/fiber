# threegpu

The short name for [`@threegpu/fiber`](https://www.npmjs.com/package/@threegpu/fiber): a cross-platform 3D GPU bus for React and React Native built on WebGPU and Three.js.

```ts
import { Canvas } from "threegpu";
import { Terrain } from "threegpu/terrain";
```

Every entry re-exports the same `@threegpu/fiber` entry, so both names share one module,
as long as the app has one copy of `@threegpu/fiber`. Install either `threegpu` or
`@threegpu/fiber`, or both at the same version: two copies have separate React contexts,
and a plugin scope from one does not reach hooks from the other.

Setup, peer dependencies, bundler notes, and Metro config (`threegpu/metro`) are documented in the [`@threegpu/fiber` README](https://github.com/threegpu/fiber/blob/main/packages/fiber/README.md).

MIT. Copyright Scalable Technology, Inc. Provided as-is with no support SLA. See [SUPPORT.md](https://github.com/threegpu/fiber/blob/main/SUPPORT.md).
