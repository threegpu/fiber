# D3Z API (approved 2026-11-01; slice 1 not yet built)

> ThreeGPU adds the Z to D3. A chart is a place, not a picture. Write the D3 you know;
> it draws flat at rest, and on any device you tilt it open, step inside, and filter
> millions of rows by touch, all on the GPU.

Principles: z is first-class from the bottom up, not bolted on. Touch and motion work
inside D3's vocabulary. Writing D3Z feels native to anyone who knows D3.

## Coordinate system

SVG stays: x right, y down, origin top-left, user units. z is the third user unit,
**positive toward the viewer** (the CSS 3D convention). Angles are degrees. `px` and
`deg` suffixes are accepted and ignored.

## Layer 1: the GPU document (no import change)

- `z` on every positioned mark, default 0.
  - `rect`: `z` and `depth` make a box from z to z + depth. The front face uses the exact
    `fill`; the sides use a fixed shade. `depth` 0 (the default) is the flat rect.
  - `circle`: `z` places a camera-facing disc. Cylinder `depth` comes later.
  - `line`: `z1`, `z2`.
  - `text`: `z`; text lies in its parent's plane, so labels stick to a wall.
  - `path`: points may carry z (`M x,y,z L x,y,z`); 2D paths are unchanged. `depth`
    on a path extrudes it into a ribbon (later).
  - `z` and `depth` are local units. They pass through the mark's transform as x and y
    do. `open` scales world z after every transform and never changes what a mark's z
    means.
- `transform` accepts the SVG functions plus CSS 3D: `translate3d`, `translateZ`,
  `rotateX`, `rotateY`, `rotateZ`, `rotate3d`, `scale3d`, `matrix3d`. All compose left
  to right as 4x4 matrices. `rotate(a)` is `rotateZ(a)`. The origin is the SVG
  user-space origin, as today. `perspective()` is rejected: perspective is the camera's.
  For the same reason, a mark whose composed transform has a perspective row (a
  `matrix3d` whose last column is not 0, 0, 0, 1) is rejected.
- **The flat camera at rest.** The root carries a camera. Head-on is the rest pose.
  `open` is not set by anyone: it is the angle between the view direction and head-on,
  clamped to 0..30° and divided by 30°. Tilt (`rx`) and turn (`ry`) both count; roll
  (`rz`) does not, so a twist at rest rolls the flat chart and stays flat.
  - `open = 0`: orthographic, head-on, every world z multiplied by 0, painting in
    document order. A chart that never sets z renders byte-identical to today. A chart
    that sets z under SVG transforms renders as SVG would. A chart that uses a CSS 3D
    transform renders as CSS does with no perspective: z is the mark's innermost
    `translateZ`, so `rotateY(90deg)` with z = 20 shifts the mark 20 units in x at rest,
    and a rotated box shows its side face. The SVG twin tests keep gating `open = 0` for
    SVG transforms.
  - `open > 0`: z unfolds (z × open), perspective blends in, and rect fills test depth.
    Turning the camera is the reveal; there is no separate "open" gesture.
  - Paint order at `open > 0`: operations still paint in document order, as at
    `open = 0`. The depth test applies only to rect fills in a rects-only run. Opaque
    fragments (alpha = 1) write depth and test against all opaque depth written earlier
    in the frame. Translucent fragments (0 < alpha < 1) test against that depth and
    write none; they blend in document order. Inside one run the opaque pass draws
    before the translucent pass; across runs nothing is reordered. Paths, text, opacity
    groups and mixed runs neither test nor write depth: each paints over everything
    before it in document order, whatever its z. A path or text between two rects
    splits them into two runs, so it decides whether depth or document order settles
    those two rects. A total z order across operations is out of scope for D3Z.

## Layer 2: shapes and axes

- `d3z.line().z(fn)`, `d3z.area().z(fn)`. With `.z()` unset they delegate to stock
  d3-shape and emit identical strings.
- `d3z.axisDepth(scale)`: a stock `axisBottom` in a `g` mapped onto z. It collapses to
  nothing at rest.

## Layer 3: layouts

force-3d ships today. `tree` and `pack` with z come later.

## Layer 4: stock behaviours in 3D

`d3.zoom`, `d3.brush*`, `d3.drag` are unchanged and remain content behaviours: the user
still writes `g.attr("transform", e.transform)`. They work on any surface, including a
tilted wall, because the document's events do (see Events).

## Layer 5: camera behaviours

`d3z.orbit()` and `d3z.motion()` change camera state, never content state. "Orbit",
not "rotate": in SVG, CSS and d3-geo, rotate turns the content or the globe; orbit moves
the viewer around data that stays put, so a brush on a wall keeps its data coordinates.

## Packaging: native without a fork

1. The document grows the vocabulary: z, depth, 3D transforms, 3D paths, events.
2. The existing package, `@threegpu/d3`, re-exports all of d3 plus the z-aware shapes and the new
   behaviours. Where it shadows a d3 export (`line`, `area`), the shadow delegates to
   stock d3 unless `.z()` is set.

```js
import * as d3 from "@threegpu/d3"; // everything, the taught form
// or keep d3 and add the extras:
import * as d3 from "d3";
import { orbit, axisDepth } from "@threegpu/d3";
```

Layer 1 needs no import: `rect.attr("z", ...)` works with plain d3. Below, `d3z.` names an export of `@threegpu/d3`; D3Z is the working name for the idea, and branding is decided later.

Rejected: forking d3-shape or d3-selection (drift, pixel-match risk); patching
`d3.line.prototype` or `d3.pointer` (breaks other d3 users on the page); a separate
`transform3d` attribute (two composing attributes is a trap); a React camera prop (the
camera belongs to the document, so `d3.transition()` can drive it).

## Events

The document dispatches DOM-shaped events from a GPU hit test: `pointerdown`,
`pointermove`, `pointerup`, `pointercancel`, `click`, `dblclick`, `wheel`,
`touchstart`, `touchmove`, `touchend` (with `touches`, `changedTouches`), and
`contextmenu`. They carry the fields the stock behaviours read (`clientX/Y`, `pointerId`,
`pointerType`, `button(s)`, `ctrlKey`, `deltaY/Mode`, `target`, `currentTarget`,
`preventDefault`, `stopPropagation`) and bubble through the document tree. `target` is
the nearest hit mark; `pointer-events` is honoured. `d3.select(event.target).datum()`
gives the datum. `clientX/Y` are canvas-local CSS pixels, measured from the canvas's
top-left corner on every platform.

Slice 1 is pointer-based: the root dispatches `pointer*`, `click`, `dblclick`, `wheel`
and `contextmenu`. The `touch*` events, with `touches` and `changedTouches` built from
the active pointers, come in slice 2 with the gesture arbiter.

**The document arbitrates gestures.** Stock `d3.zoom` pans on any two-finger move, and
its `filter` runs on `touchstart`, before a gesture can be classified. So the document
decides first: when a second finger lands, it holds dispatch until the fingers have moved
10 px, turned 5° or changed distance by 8%, classifies the gesture once (pinch, twist or
parallel drag), and keeps that until both fingers lift. A pinch is replayed to the tree
(the held `touchstart`, then the moves), so stock zoom sees a normal pinch. A twist or
parallel drag goes to `orbit` alone, and the tree sees no touch.

**Embedded charts.** A chart inside a scrolling page is passive until tapped: one finger
scrolls the page, and iOS keeps the page pinch. A tap engages it (`touch-action: none`,
non-passive listeners); tapping outside releases it. A full-screen scene starts engaged.

**`d3.pointer(event, node)` in 3D.** Stock `d3.pointer` uses `node.getScreenCTM()`.
During dispatch the document answers with the projection linearised where the pointer
ray hits `node`'s plane, so `d3.pointer` is exact at the pointer on any surface and stock
brush and zoom work on a tilted wall unchanged. Outside dispatch it is the rest matrix.
`d3z.pointer(event, node)` returns `[x, y, z]`.

**Motion.** `svg.call(d3z.motion())` requests iOS permission on the first `pointerdown`
(`.request("pointerdown")`, or `d3z.motion.request()` returns a promise for a button).
After a grant the root dispatches `motion` events `{alpha, beta, gamma, rate}`:
`svg.on("motion", e => …)`. No sensor, no events, nothing else changes. ("Tilt" is
kept as the plain name of the two-finger gesture, so the sensor event is `motion`.)

## Camera

`d3z.cameraTransform(node)` reads the root's camera, like `d3.zoomTransform`:
`{rx, ry, rz, fov: 50, pivot}`. `pivot` is `[x, y, z]`, or `null` for the root's
centre. `open` is not stored on the camera: it is derived, and orbit events carry it as
`e.camera.open`. `d3z.cameraIdentity` is the rest
pose. The view is perspective(open, fov) · rotate(rx, ry, rz about pivot). Content zoom
composes under it: zoom transform, then group transforms, then camera. Zoom never
rotates; orbit never translates content. `d3z.interpolateCamera(a, b)` lets
`svg.transition().call(orbit.transform, camera)` work like `zoom.transform`.

`d3z.orbit()` uses the gestures phone users know from map apps:

| Gesture | Owner | Effect |
| --- | --- | --- |
| Two fingers dragged up or down | `orbit` | tilt (`rx`): the flat chart turns into depth |
| Two fingers twisted | `orbit` | rotate about the view axis (`rz`) |
| Two fingers dragged sideways | `orbit` | turn around the chart (`ry`) |
| Pinch | `d3.zoom` | zoom, as today |
| One finger | the chart's own behaviours | brush, drag, pan, as today |
| Ctrl-drag or right-drag (mouse) | `orbit` | tilt and turn |

- `.on("start orbit end", e => e.camera)`; `e.camera.open` lets a chart re-lay itself out
  as it turns (the bar grid unstacks). `.filter()` and `.touchable()` work as on zoom.
- `.snap(true)` returns to the head-on rest pose on release (the hero); by default the
  camera stays where it is left, as in a map.
- Double-tap returns to rest only when `open > 0`; the document then withholds that
  `dblclick` from the tree. At rest, `d3.zoom` keeps double-tap.
- `orbit.transform` transitions emit `orbit` events with the interpolated camera, as
  `zoom.transform` does, so a snap back re-lays the chart smoothly.
- `.oneFinger(true)` also lets one finger on empty space orbit, for scenes with no
  one-finger behaviour (the force graph). It and `d3.zoom` on the same root both want
  one finger, so they are mutually exclusive; `orbit` warns once if both are installed.
- `.peek(0.3)` lets `motion` events tilt the camera up to `open` 0.3. Peek is ignored
  during a gesture and during a snap transition, so marks do not jitter.
- Keyboard, when the canvas has focus: arrow keys orbit, Escape returns to rest. This is
  the no-touch and accessible path.
- Desktop: right-drag orbits, so `orbit` prevents `contextmenu`. Zoom and brush already
  ignore Ctrl and non-left buttons. The wheel stays with zoom; `orbit` never listens to it.
- Pinch while open is still content zoom under the camera; in perspective it reads as
  moving closer, so no separate dolly is needed.
- `svg.transition().call(orbit.transform, camera)` animates to any pose.

## Examples in the final API

**Bar grid (the hero).** At rest, stacked totals by month. Tilted with two fingers,
each region drops to its own row in depth.

```js
import * as d3 from "@threegpu/d3";
const x = d3.scaleBand(months, [0, w]).padding(0.1);
const y = d3.scaleLinear([0, max], [h, 0]);
const z = d3.scaleBand(regions, [0, zExtent]).padding(0.2);
const series = d3.stack().keys(regions)(rows);
const rect = svg.append("g").selectAll("rect")
  .data(series.flatMap((s) => s.map((d) => ({ ...d, key: s.key })))).join("rect")
  .attr("x", (d) => x(d.data.month)).attr("width", x.bandwidth())
  .attr("z", (d) => z(d.key)).attr("depth", z.bandwidth())
  .attr("fill", (d) => color(d.key));
const layout = (open) => rect
  .attr("y", (d) => y(d[1] - open * d[0]))
  .attr("height", (d) => y(d[0] - open * d[0]) - y(d[1] - open * d[0]));
layout(0);
svg.append("g").attr("transform", `translate(0,${h})`).call(d3.axisBottom(x));
svg.append("g").call(d3.axisLeft(y));
svg.append("g").attr("transform", `translate(${w},${h})`).call(d3.axisDepth(z));
svg.call(d3.orbit().snap(true).on("orbit", (e) => layout(e.camera.open)));
```

**Crossfilter brush on a wall.** A stock 2D histogram on the right face of the space.

```js
const wall = scene.append("g").attr("transform", `translate(${w},0) rotateY(-90)`);
wall.selectAll("rect").data(bins).join("rect")
  .attr("x", (d) => hour(d.x0)).attr("width", (d) => hour(d.x1) - hour(d.x0))
  .attr("y", (d) => y(d.n)).attr("height", (d) => h - y(d.n));
wall.append("g").attr("transform", `translate(0,${h})`).call(d3.axisBottom(hour));
wall.call(d3.brushX().extent([[0, 0], [w, h]])
  .on("brush end", ({ selection }) => filter.hour(selection?.map(hour.invert))));
```

`filter.hour` is the GPU re-bin kernel (its own spec). The 2.3M-flight cloud is not 2.3M
circles; it is a bulk mark, `d3z.points(buffer).x(col, x).y(col, y).z(col, z)`, specified
later.

**Line ridge.** A multi-line chart at rest; a ridge when tilted.

```js
const line = d3.line().x((d) => x(d.date)).y((d) => y(d.v)).z((d) => z(d.series));
svg.append("g").selectAll("path").data(seriesList).join("path")
  .attr("d", (d) => line(d.values)).attr("fill", "none").attr("stroke", (d) => color(d.key));
svg.append("g").call(d3.axisDepth(z));
svg.call(d3.zoom().on("zoom", (e) => g.attr("transform", e.transform))).call(d3.orbit());
```

## Slices

**Slice 1, the hero, pixel-matched at rest:** `z` and `depth` on `rect`; `z` on `circle`,
`text`, `line`; the 3D transform functions; the root camera (`rx`, `ry`, `rz`, with `open`
derived from the tilt), the orthographic-to-perspective blend, z collapse and
document-order paint at `open = 0`; root-level `pointer*`, `click`, `dblclick`, `wheel`
and `contextmenu` (no `touch*` and no per-mark hit test yet); `@threegpu/d3` re-exporting d3 plus `axisDepth`, `orbit` (two-finger
tilt, twist and turn; Ctrl-drag; `snap`), `cameraTransform`, `cameraIdentity`,
`interpolateCamera`. Twin tests: every existing chart unchanged at rest, and the hero at
`open = 0` matches its SVG twin.

**Slice 2, the touch floor:** the gesture arbiter, per-mark GPU hit test, bubbling, `pointer-events`,
event-scoped `getScreenCTM`, `d3z.pointer`; brush, zoom and drag on walls.

**Later:** the 3D path syntax, `d3z.line`/`area` `.z()`, `depth` on circle and path,
`motion` and `peek`, `oneFinger`, `d3z.points`, tree and pack in 3D, a text billboard
option.

## Rejected

`.attr("transform3d")`; a camera React prop; a sphere as the default 3D circle (a
billboard disc keeps scatter points round and exact); z pointing into the screen (breaks
CSS habits); camera-side zoom (breaks the stock `e.transform` idiom); overlapping bars as
the hero's rest pose (stacking is the honest marginal).

## Decided (Ty, 2026-11-01)

- The package stays `@threegpu/d3`; branding (D3Z as a name or alias) is decided later.
- One camera behaviour, `orbit`, with map-app gestures. No separate "pry" or "open"
  gesture: `open` is derived from how far the camera has turned from head-on. Pinch
  stays with `d3.zoom`, so two fingers never have two owners.
- "Orbit", not "rotate"; the sensor event is `motion`, not `tilt`.
- The taught import is `import * as d3 from "@threegpu/d3"`: all of d3 plus the new parts.
- A mark's z extent is `depth`, alongside width and height.

## Ratified while building slice 1 (Ty, 2026-11-09)

- z and depth are local units through the mark's transform (see Layer 1).
- At `open > 0` only rect fills in a rects-only run test depth; everything else paints
  in document order (see Layer 1).
- `cameraTransform` returns the stored camera; `open` is on orbit events (see Camera).
- Slice 1 events are pointer-based, with canvas-local `clientX/Y`; `touch*` is slice 2
  (see Events).

Nothing remains open. This spec is approved; slice 1 is built from it.
