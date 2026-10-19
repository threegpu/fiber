# MorphPoints

Draft public API, pending review and ratification. Used by the ThreeGPU landing experience.

`MorphPoints` renders camera-facing discs and interpolates their positions on the GPU.
It works inside the existing `Canvas`; it creates no renderer or GPU device.

```tsx
import { Canvas, MorphPoints } from "@threegpu/fiber";

const from = new Float32Array([-1, 0, 0, 1, 0, 0]);
const to = new Float32Array([0, -1, 0, 0, 1, 0]);

export function Example({ progress = 0 }) {
  return (
    <Canvas>
      <MorphPoints from={from} to={to} progress={progress} size={0.05} />
    </Canvas>
  );
}
```

`from` and `to` contain one XYZ triple per point, in matching order.
Optional `via` supplies one quadratic Bezier control position per point.
Without it, the points follow straight lines.

`colors` and `targetColors` contain linear RGB triples. Omitted colors default to white;
omitted target colors retain the source colors. All arrays must have the same nonzero
length and finite values. Keep their identities stable. Changing an array builds a new
mesh, rather than replacing geometry on a live WebGPU mesh.

`progress` runs from zero to one. Both `progress` and `opacity` can be numbers or
stable `{ value: number }` objects. An animation can update the value without
rerendering React. Only uniforms change each frame; position arrays stay on the GPU.
`size` is the billboard diameter in scene units.

The component copies caller arrays, owns its geometry and material, and disposes them
on replacement or unmount. It does not dispose the owning Canvas, shared materials,
or any caller resources. Points are transparent and do not write depth.

Local checks: `pnpm --filter @threegpu/fiber exec vitest run src/morph-points.test.ts`
and `pnpm --filter @threegpu/fiber check`. The production landing browser check
exercises forward and reverse transitions using a single GPU device.
