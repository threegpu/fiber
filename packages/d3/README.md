# @react-native-three/d3

Render D3 selections and transitions in a React Native Three WebGPU canvas.
The renderer supports the shapes and properties below. This is a small SVG-shaped
in-memory document, not a browser DOM or a general SVG/CSS renderer.

```tsx
import { select } from "d3-selection";
import { Canvas } from "@react-native-three/fiber";
import { D3 } from "@react-native-three/d3";

export function Chart() {
  return (
    <Canvas>
      <D3 width={320} height={180} draw={(svg) => {
        select(svg as unknown as Element)
          .selectAll("circle")
          .data([{ x: 80, y: 90 }, { x: 240, y: 90 }])
          .join("circle")
          .attr("cx", (d) => d.x)
          .attr("cy", (d) => d.y)
          .attr("r", 24)
          .attr("fill", "steelblue");
      }} />
    </Canvas>
  );
}
```

## Marks and paint

| Element | Geometry attributes |
| --- | --- |
| `circle` | `cx`, `cy`, `r` |
| `ellipse` | `cx`, `cy`, `rx`, `ry` |
| `rect` | `x`, `y`, `width`, `height`, optional `rx`, `ry` for rounded corners |
| `g` | Contains groups and marks; supports inherited paint, transforms, and local opacity |
| Root `svg` | Supplied to `draw`; supports inherited paint, transforms, and local opacity |

Geometry uses numeric user coordinates. Units such as `px` and `%` are unsupported.
Rectangles copy a missing corner radius from the other radius and limit each radius
to half its dimension. Marks cannot contain child elements. Nested `svg` is unsupported.
Marks paint in document order, including mixed mark types and nested groups.

Use `.attr(...)` or `.style(...)` for `fill`, `stroke`, `stroke-width`,
`fill-opacity`, `stroke-opacity`, and `opacity`. Inline style takes precedence over
an attribute. The first five properties inherit from ancestors. Defaults are black
fill, no stroke, stroke width 1, and opacity 1. Colors use `d3-color` syntax,
including named, hex, RGB, HSL, and transparent colors; `none` disables a paint.
Numeric paint properties require finite numbers without units. Opacity values clamp
to 0–1; stroke width clamps to zero or greater.

`opacity` is local, not inherited. Mark opacity applies after fill and stroke
combine. Group and root opacity apply to their combined contents in an offscreen
pass. Overlapping children therefore share one group opacity.

## Selectors and transforms

Selectors support a tag (`circle`), an ID (`#selected`), a class (`.point`),
a tag plus one class (`circle.point`), and descendant chains (`g .point`).
IDs and classes start with a letter or underscore; later characters can also be
numbers or hyphens. Selector lists, `*`, attributes, pseudo-classes, child/sibling
combinators, and other compound selectors throw. Keyed joins, selection ordering,
and class changes work within this surface.

Set the `transform` attribute on the root, groups, or marks. Supported functions
are `matrix(a,b,c,d,e,f)`, `translate(x[,y])`, `scale(x[,y])`,
`rotate(angle[,cx,cy])`, `skewX(angle)`, and `skewY(angle)`. Lists compose in SVG
order, and nested transforms combine with ancestor transforms. Angles use degrees.
Arguments accept finite numbers with comma or space separators and no units.
Malformed lists and unsupported functions throw.

The root transform uses the viewport center `(width / 2, height / 2)` as its origin.
Groups and marks use `(0, 0)` unless a rotation supplies its own center.
CSS transforms, `transform-origin`, `viewBox`, and CSS layout are unsupported.

## Camera and updates

Mount `<D3>` inside a WebGPU `<Canvas>`. Its `width` and `height` define the drawing
window: `(0, 0)` is the top-left corner and y increases downward. Size the canvas
with the same aspect ratio. These props do not measure or resize the canvas.

`D3` installs its own orthographic camera as the canvas camera and restores the
previous camera on unmount. A size change updates that camera and the root transform
origin. Use one `D3` per canvas; camera controls and other camera owners compete
with it. Other scene objects also see the installed camera.

`draw(svg)` runs after React commits the mount. It may return a cleanup function.
React calls cleanup on unmount and before development Strict Mode replays setup.
Each replay receives a fresh document. Stop all transitions, timers, and listeners
you start in `draw` in that cleanup.

Changing the `draw` callback or closing over new props does not run it again.
Change the component `key` to replace the document. For retained updates, keep a
selection or root reference and change that document through D3 methods. Import
`d3-transition` to enable transitions; for a named transition, cleanup can call
`marks.interrupt("move")` on the selection that started it.

The renderer synchronizes document mutations before each canvas frame. Unchanged
frames skip mark traversal and uploads. Attribute, inline style, group transform,
and tree changes update affected retained marks; reordering changes paint order.
Use a running canvas frame loop for transitions, or request frames yourself when
using a demand loop. Mutate with selection/element methods, not direct writes to
`children` or `parentNode`, so changes are tracked.

## Unsupported inputs

Rendering throws for any element outside the table, including `line`, `path`,
`polyline`, `polygon`, `text`, `image`, `use`, `defs`, and nested `svg`. The error
names the element and lists supported replacements. This check also runs when
unsupported elements enter an existing document.

For example, stock `d3-axis` can populate `GpuDocument`, but its lines, paths,
and text cannot render with `<D3>`. `GpuPathContext` records path points for custom
geometry; exporting it does not add path rendering to `<D3>`.

Rendering also rejects non-default `filter`, `mask`, `clip-path`, `mix-blend-mode`,
and `blend-mode`, invalid paint colors, non-finite numeric properties, and mark
channels that cannot fit finite float32 values. Selectors and transform lists have
the explicit rejection rules above.

Other attributes and inline properties can be stored in `GpuDocument`; storage
is not rendering support. Stylesheets, gradients, patterns, dashed strokes, text,
HTML, DOM events, and general browser APIs are unsupported. Use only the documented
paint and geometry properties when rendering.

## License

MIT. See [LICENSE](LICENSE).
