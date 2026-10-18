# threegpu

The short name for [`@threegpu/fiber`](../fiber): three.js on WebGPU for React Native and the web.

```ts
import { Canvas } from "threegpu";
import { Terrain } from "threegpu/terrain";
```

Every entry re-exports the same `@threegpu/fiber` entry, so both names share one module,
as long as the app has one copy of `@threegpu/fiber`. Install either `threegpu` or
`@threegpu/fiber`, or both at the same version: two copies have separate React contexts,
and a plugin scope from one does not reach hooks from the other.
Setup, peers and Metro config are in the `@threegpu/fiber` README; `threegpu/metro` works the same.

MIT licensed.
