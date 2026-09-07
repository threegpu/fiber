# Plugin Contract

> Status: Design resolved, core implemented, first composition live.
> `definePlugin`, `PluginRegistry`, `PluginScope`, `Plugin`, and
> `useChannel` are exported. Ocean provides `waterHeight`; terrain now
> provides `height` + `normal`; scatter consumes `height` (drop its
> `provider` prop inside a `<PluginScope>` and it stands plants on the
> terrain channel). Frame-boundary commits and render pass ordering are
> not yet implemented. The current subpath exports continue to work.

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

## The throughline

CPU channels may re-resolve freely. GPU channels are identity-stable
handles whose replacement is a rebuild event. This single rule governs
every design decision below.

## The design

A plugin is a capability that registers with the core and declares what
it provides, what it consumes, and how it renders.

### Definition vs instance

A plugin has two parts:

- **Definition** — the static shape: channel names, types, render pass.
  Created once at module scope with `definePlugin()`. Importable,
  testable, no React dependency.
- **Instance** — the live values: functions, TSL nodes, state closed
  over mount-time data. Bound when the plugin mounts.

This split supports multi-instance use (tiled terrain behind one
`height` provider) and headless testing (no React needed to exercise
the definition or a mock instance).

### Registration

```typescript
import { definePlugin } from "@react-native-three/fiber";

// Definition: static shape, module scope
export const TerrainPlugin = definePlugin({
  name: "terrain",

  provides: {
    height: {
      cpu: "(x: number, z: number) => number",
      node: "Node",          // TSL node for vertex displacement
      required: true,
    },
    normal: {
      cpu: "(x: number, z: number) => Vector3",
    },
  },

  consumes: {
    wind: { optional: true },
  },

  renderPass: "opaque",
  renderOrder: 0,
});
```

```typescript
// Instance: live values, bound at mount time
function useTerrainPlugin(provider: HeightProvider) {
  const heightNode = useMemo(() => buildHeightNode(provider), [provider]);

  return TerrainPlugin.bind({
    height: {
      cpu: (x, z) => provider.heightAt(x, z),
      node: heightNode,
    },
    normal: {
      cpu: (x, z) => provider.normalAt(x, z),
    },
  });
}
```

### Capability tokens

Channels are capability tokens (`height`, `wind`), not plugin-namespaced
addresses. A consumer asks for the capability, not the plugin:

```typescript
// Water consumes height — doesn't care if terrain or planet provides it
const height = plugin.consume("height");
const shoreDepth = waterLevel - height.cpu(x, z);
```

Swapping the provider means mounting a different plugin. Mount
`PlanetPlugin` instead of `TerrainPlugin` and every consumer of
`height` re-wires automatically.

**Conflict rule:** two providers of one token in the same registry
throws at registration. One escape hatch — a consumer pins a source
when disambiguation is needed:

```typescript
consumes: {
  height: { from: "planet" },  // pin to a specific provider
}
```

### Channel views: CPU and GPU

A channel can carry two views of the same data:

- `cpu` — a plain function or value. Re-resolves freely on provider
  swap.
- `node` — a TSL node object. Identity-stable for the registration's
  lifetime. Values flow through uniforms *inside* the node
  (`uniform.value = ...` per frame). Replacing the node object is a
  re-registration and triggers consumer material rebuilds.

Pairing CPU and GPU as one channel with two views makes consistency the
provider's stated obligation. Scatter places instances on CPU `height`
while terrain displaces vertices on GPU `height.node` — if they
diverge, foliage floats.

Precedent: `WindBus` keeps `windGust` (CPU) and `windGustNode` (TSL) in
lockstep today. The plugin contract formalizes this pattern.

### Required vs optional channels

Channels declare whether they are required or optional:

- **Required** — dev-mode error when no provider is mounted. Scatter
  without a height provider is a bug, not a feature.
- **Optional** — documented default when missing. Zero wind is
  genuinely optional; still air is a valid scene.

Default nodes (for optional GPU channels) are created once per registry
with stable identity, never per-resolve.

### Hot-swap

Plugins add and remove at runtime through React's mount/unmount
lifecycle. Mounting a `<Plugin>` component registers it; unmounting
deregisters it.

Registry mutations commit at frame boundaries — no mid-frame
deregistration while a render pass reads a channel. Each channel
resolution carries a version key; consumers key their materials on it
so a provider swap triggers the correct rebuild.

No special hot-swap API. React's lifecycle is the API.

### TSL data sharing

For GPU-side data, plugins share TSL nodes through the `node` view of
a channel:

```typescript
provides: {
  height: {
    cpu: "(x: number, z: number) => number",
    node: "Node",   // vertex-stage displacement
  },
  gust: {
    node: "Node",   // gust modulation for sway
  },
}
```

**The identity invariant:** a GPU channel's node handle is immutable
for the lifetime of the registration. The node is a graph of uniform
references; the provider updates values through those uniforms each
frame. Consumers wire the node into their material graphs by identity.

Replacing the node object (not its uniform values) is a
re-registration. The registry bumps the channel version, and consumers
keyed on that version rebuild their materials.

Precedent: `windGustNode(bus, worldPos)` returns a TSL node wired to
`bus.time`, `bus.strength`, etc. GPU grass and scatter both consume it
by identity. The plugin contract standardizes this.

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

A scene with terrain + water + grass + wind:

```
Wind plugin registers:
  provides: { wind { cpu: direction+strength, node: gustNode } }
  consumes: nothing

Terrain plugin registers:
  provides: { height { cpu: heightAt, node: heightNode },
              normal { cpu: normalAt } }
  consumes: { wind (optional, for aeolian effects) }

Water plugin registers:
  provides: { waterLevel { cpu }, depth { node: depthNode } }
  consumes: { height (required, for shore detection) }

Grass plugin registers:
  provides: nothing
  consumes: { height (required), normal (required), wind (optional) }
```

The core resolves: wind → terrain → water + grass (parallel).
Each plugin gets exactly the data it asked for. No glue code.

Swap terrain for planet: mount `<Plugin def={PlanetPlugin}>` instead
of `<Plugin def={TerrainPlugin}>`. Water and grass re-wire to the
planet's `height` channel. No consumer code changes.

### What a plugin is NOT

- Not a separate npm package (unless it wants to be). A plugin can
  live in the same package as the core.
- Not a runtime performance cost. Registration happens once at mount.
  The data channels are plain function calls or TSL node references.
- Not mandatory. The existing React component API continues to work.
  Plugins are the composition layer underneath.

## Decisions

These were the four open questions from the draft. Resolved with Fable
adjudication (2026-08-17).

1. **React components or plain objects?** Both. A plugin is a plain
   object (definition + instance). A `<Plugin>` React component wraps
   it for JSX lifecycle. The definition/instance split supports
   multi-instance use and headless testing. Precedent: WindBus (plain
   object) + `<Scatter>` (React wrapper).

2. **Hot-swap?** Yes, via React lifecycle. Mount registers, unmount
   deregisters. Registry mutations commit at frame boundaries. Channels
   are required (dev-mode error) or optional (documented default).
   Default nodes have stable identity. No special API needed.

3. **Conflict resolution?** Capability tokens, not plugin-name
   namespacing. Consumer asks for `height`, not `terrain.heightAt`.
   Two providers of one token throws. One escape hatch: consumer pins
   a source (`from: "planet"`). Swap provider by mounting a different
   plugin — consumers re-wire automatically.

4. **TSL data sharing?** TSL nodes are first-class channel values,
   paired with CPU functions as two views of one channel. The identity
   invariant: a GPU node handle is immutable for the registration's
   lifetime. Values flow through uniforms inside the node. Replacing
   the node is a re-registration that triggers consumer rebuilds.
   Precedent: WindBus's `windGustNode`/`windSwayNode`.

## Open questions

1. **Singleton channel token blocks two providers of the same capability
   in one scope.** Conflict resolution (point 3 above) throws when two
   plugins provide one token. That is correct for two *different*
   providers, but it also blocks two *instances* of the same capability:
   two `<Ocean>` in one `<PluginScope>` both provide `waterHeight` and the
   registry throws. So a scene cannot hold two independent water bodies
   that both publish a height channel. The fail-loud throw stays — silent
   last-writer-wins would be worse. The real fix is instance-scoped tokens
   (a `waterHeight` per named body, consumers pin `from:`), which the
   capability-token design already allows but no plugin uses yet. Tracked
   debt; revisit when a scene needs more than one ocean.
