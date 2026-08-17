# Plugin Contract — DRAFT

> Status: Draft. This is the target design for how capabilities register
> and compose. Not yet implemented. The current subpath exports continue
> to work — this is the next layer on top.

## The problem

Today each capability (terrain, water, grass, wind) invents its own way
to share data with other capabilities. Grass reads wind through a
`WindBus`. Terrain height comes through a `NoiseProvider` context. GPU
grass placement samples the terrain through a callback. There is no
standard contract.

This means:
- Adding a new capability requires knowing how every existing one works.
- Two capabilities can't compose unless someone wrote the glue.
- The vendor demos each solve the same problem differently.

## The design

A plugin is a capability that registers with the core and declares what
it provides, what it consumes, and how it renders.

### Registration

```typescript
import { definePlugin } from "@react-native-three/fiber";

export const TerrainPlugin = definePlugin({
  name: "terrain",

  provides: {
    heightAt: (x: number, z: number) => number,
    normalAt: (x: number, z: number) => Vector3,
    heightTexture: () => Texture | null,
  },

  consumes: {
    wind: { direction: "vec3", strength: "float" },  // optional
  },

  renderPass: "opaque",
  renderOrder: 0,
});
```

### Data sharing

Plugins share data through typed channels. A channel is a named,
typed value that one plugin writes and others read.

```typescript
// Terrain provides a height field
plugin.provide("heightAt", (x, z) => sampleHeight(x, z));

// Water consumes the height field for shore detection
const height = plugin.consume("terrain.heightAt");
const shoreDepth = waterLevel - height(x, z);
```

The core resolves the dependency graph at registration time. If a
consumed channel is missing, the plugin gets a documented default
(zero height, zero wind, etc.) — not an error.

### TSL data sharing

For GPU-side data, plugins share TSL nodes:

```typescript
provides: {
  heightNode: () => ShaderNodeObject,  // TSL node for vertex shader
  normalNode: () => ShaderNodeObject,  // TSL node for fragment shader
}
```

This lets the water shader sample terrain height in its vertex stage
without a CPU round-trip. The snowflow clipmap and three-stylized-water
both do this — the plugin contract standardizes it.

### Render pass ordering

Plugins declare which pass they participate in:

| Pass | Order | Examples |
|------|-------|----------|
| `compute` | 0 | Wind field update, grass culling |
| `shadow` | 1 | Terrain, vegetation shadow casters |
| `opaque` | 2 | Terrain, rocks, structures |
| `transparent` | 3 | Water, glass, particles |
| `post` | 4 | DoF, bloom, fog |

Within a pass, `renderOrder` controls sequencing. The core calls each
plugin's render contribution in the resolved order.

### Composition example

A game document says: terrain + water + grass + wind.

```
Wind plugin registers:
  provides: { direction, strength, gustNode }
  consumes: nothing

Terrain plugin registers:
  provides: { heightAt, normalAt, heightNode }
  consumes: { wind.direction }  (for aeolian effects)

Water plugin registers:
  provides: { waterLevel, depthNode }
  consumes: { terrain.heightAt }  (for shore detection)

Grass plugin registers:
  provides: nothing
  consumes: { terrain.heightAt, terrain.normalAt, wind.gustNode }
```

The core resolves: wind → terrain → water + grass (parallel).
Each plugin gets exactly the data it asked for. No glue code.

### What a plugin is NOT

- Not a separate npm package (unless it wants to be). A plugin can
  live in the same package as the core.
- Not a runtime performance cost. Registration happens once at mount.
  The data channels are plain function calls or TSL node references.
- Not mandatory. The existing React component API continues to work.
  Plugins are the composition layer underneath.

## Open questions

1. **Should plugins be React components or plain objects?** React
   components compose naturally in JSX. Plain objects are easier to
   test and use outside React. Maybe both — a plugin is a plain
   object, and a React component wraps it for the JSX API.

2. **Hot-swapping.** Can you add/remove a plugin at runtime (e.g.
   toggle grass on/off)? The bus pattern supports this today.
   The plugin contract should too.

3. **Conflict resolution.** Two plugins both provide `heightAt`.
   First-registered wins? Error? Namespaced (`terrain.heightAt`
   vs `planet.heightAt`)?

4. **Serialization.** A game document is JSON. Should it declare
   which plugins to load? That's the bridge between data-driven
   games and the plugin system.
