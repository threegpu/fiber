# @threegpu/d3

GPU-native D3 for ThreeGPU — render D3 selections, transitions, paths, MSDF text, and 3D depth/orbit (**D3Z**) on the shared WebGPU `<Canvas>` across web, iOS, and Android.
The renderer supports the shapes and properties below. This is a small SVG-shaped
in-memory document, not a browser DOM or a general SVG/CSS renderer.

```tsx
import { select } from "d3-selection";
import { Canvas } from "@threegpu/fiber";
import { D3 } from "@threegpu/d3";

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

## The one-line change

Take a published Observable d3 chart. Replace `d3.create("svg")` with
`d3.select(svgRoot)`, where `svgRoot` is the `svg` that `draw` receives. Nothing
else in the chart changes. The bar chart, line chart and scatterplot from
`@d3/bar-chart`, `@d3/line-chart` and `@d3/scatterplot` are ported this way, with
the original beside each adapted copy under `apps/example/src/lib`. The scatterplot
also passes an explicit `font` for its `→` label, outside the chart function.

The root `viewBox` maps into the canvas with SVG's default
`xMidYMid meet`, so a 928×500 chart fits a smaller canvas without stretching.
`preserveAspectRatio` accepts `none`, the nine `x…Y…` alignments, and `meet` or `slice`.

Against browser SVG at 400×300, these three charts differ by 0 pixels outside
text labels. Text is checked by ink bounding box (see [Text](#text)).
Deferred: features listed under [Unsupported inputs](#unsupported-inputs), and
a native (iOS/Android) pixel comparison against SVG, which does not exist yet.

## Marks and paint

| Element | Geometry attributes |
| --- | --- |
| `circle` | `cx`, `cy`, `r` |
| `ellipse` | `cx`, `cy`, `rx`, `ry` |
| `rect` | `x`, `y`, `width`, `height`, optional `rx`, `ry` for rounded corners |
| `path` | SVG `d` commands: `M`, `L`, `H`, `V`, `C`, `S`, `Q`, `T`, `A`, `Z`, including relative commands |
| `line` | `x1`, `y1`, `x2`, `y2` |
| `polyline` | `points` as coordinate pairs |
| `text` | Single-line text content, `x`, `y`, `dx`, `dy`; bundled Roboto or an optional MSDF font |
| `g` | Contains groups and marks; supports inherited paint, transforms, and local opacity |
| Root `svg` | Supplied to `draw`; supports inherited paint, transforms, and local opacity |

Shape geometry uses numeric user coordinates. Units such as `px` and `%` are unsupported for shapes.
Rectangles copy a missing corner radius from the other radius and limit each radius
to half its dimension. Marks cannot contain child elements. Nested `svg` is unsupported.
Marks paint in document order, including mixed mark types and nested groups.
Each mark paints its fill before its stroke.

Paths use Three's `ShapePath` and earcut triangulation for fills. Simple disjoint
or nested contours support inherited `fill-rule="nonzero"` (default) and
`fill-rule="evenodd"`, including holes. Filled self-intersecting, crossing, or
touching non-adjacent contours throw; Three's fill helper cannot triangulate
those contours reliably. Self-crossing strokes remain supported. Open paths and
polylines close implicitly for fill; a `line` has no fill.

Path strokes use one tessellator for all joins and caps. Defaults are
`stroke-linecap="butt"`, `stroke-linejoin="miter"`, and `stroke-miterlimit="4"`.
Round and square caps and round and bevel joins also work. These properties
inherit and accept attributes or inline styles. Miter limits must be at least 1.
Stroke width is in user coordinates (pixels when the D3 viewport matches the
canvas); transforms also transform its width. Curves and arcs are sampled into
line segments. Browser edge antialiasing can differ.

Fill and stroke each write a separate coverage mask. Overlapping stroke segments
and joins form one coverage region, so a translucent stroke does not darken at
its own crossings. D3 combines fill, then stroke, then local element opacity.
Group opacity applies afterward. Path operations retain their document position
between other shape runs. Unchanged frames reuse their geometry and targets;
changed paths replace geometry and reuse Canvas-owned targets.

Use `.attr(...)` or `.style(...)` for `fill`, `stroke`, `stroke-width`,
`fill-opacity`, `stroke-opacity`, and `opacity`. Inline style takes precedence over
an attribute. The first five properties inherit from ancestors. Defaults are black
fill, no stroke, stroke width 1, and opacity 1. Colors use `d3-color` syntax,
including named, hex, RGB, HSL, and transparent colors; `none` disables a paint.
`currentColor` uses inherited `color`, with black at the root by default.
Numeric paint properties require finite numbers without units. Opacity values clamp
to 0–1; stroke width clamps to zero or greater.

`opacity` is local, not inherited. Mark opacity applies after fill and stroke
combine. Group and root opacity apply to their combined contents in an offscreen
pass. Overlapping children therefore share one group opacity.

`display="none"` (attribute or `.style`) hides an element and its whole subtree.
`visibility="hidden"` or `"collapse"` hides an element and inherits to
descendants; a descendant with `visibility="visible"` still draws.

## Moving a chart

Experimental. To move or scale a chart every frame (following an HTML region
while the page scrolls, say), pass `placement`:

```tsx
const placement = useMemo(() => ({ current: { x: 0, y: 0, scale: 1 } }), []);
// each frame: placement.current.x = left; placement.current.y = top; ...
<D3 width={w} height={h} draw={draw} placement={placement} />
```

`x` and `y` translate in document pixels, y down. `scale` is uniform and about
the top-left corner, so it matches `translate(x y) scale(s)` on a root-level
group. `scale` must be finite and greater than zero, and `x` and `y` finite, or
the next frame throws. The object is read every frame; changing it does not
re-render React.

Placement moves the drawn marks and leaves the document and its draw resources
alone. Do not move a chart by rewriting its `transform` each frame: every change
to the document re-reads all marks.

## Text

D3 loads its bundled Roboto MSDF atlas and metrics when a text mark first
appears. Supply `<D3 font={fontSource}>` to override it using fiber's
`FontSource`: bitmap font JSON metrics, an MSDF atlas asset, and optional
`negate` polarity. The atlas selects the face; `font-family` does not select or
load browser/system fonts. Missing atlas glyphs throw with the character and
Unicode code point.

While the atlas loads, D3 draws every other mark and skips text; text appears
a frame or two after the atlas arrives. If the atlas request never resolves, the
shapes stay drawn and text stays absent. If it fails (404, decode error), the
error is thrown to the Canvas error boundary, as for any failed asset load.

The default has a finite repertoire of 203 characters: printable ASCII
(U+0020–U+007E), printable Latin-1 (U+00A0–U+00FF), `↑` and `↓`, Unicode minus,
en and em dashes, curly single and double quotes, ellipsis, euro, and per-mille.
The pinned Roboto source has no `←` or `→` glyph. Use an explicit `FontSource`
for those arrows or other characters outside this set. The package includes
only the prebuilt atlas and metrics, never the source TTF.

Text shares fiber `Text`'s glyph layout and MSDF coverage. SVG `font-size`
measures the em square, while fiber `Text`'s `fontSize` measures line height.
Text inherits `font-size` (initial 16), `fill`, `fill-opacity`, `color`, and
`text-anchor`. Inline styles take precedence. Font size accepts a number, `px`,
`em`, or `%`; relative sizes resolve against the declaring element's parent.
`text-anchor` accepts `start`, `middle`, or `end`. `x`, `y`, `dx`, and `dy`
accept one finite number, `px`, or `em`; em offsets use the resolved text size.
The y coordinate is the baseline. Stock `d3-axis` anchors and em baseline
offsets therefore work without rewriting the axis.

The supported subset is single-line left-to-right glyph layout with atlas
advances and kerning. Spaces collapse as in default SVG text. `tspan`, text
strokes, per-glyph position lists, multiline layout, right-to-left scripts,
combining marks and shaping are unsupported. This is not a general typography
engine. Text stays in document paint order and updates from retained mutations.

The text placement claim covers the ink bounding box within 2 CSS pixels of
browser SVG on each edge, not glyph shape. It was measured in Chrome with
WebGPU using the bundled Roboto. The worst measured difference is 1 CSS pixel
across the 32 gate checks. The text gate compares ink boxes at a frozen 50%
threshold at DPR 1 and 2. Its atlas, metrics, and embedded browser font all come
from the same licensed source file. Shape twin thresholds remain unchanged.

In a full chart, labels sit among ticks, titles and annotations, so the claim is looser:
each measured label edge is within 12 CSS pixels. The worst measured edge in the
three canonical charts is 9 pixels (line chart). The 2-pixel figure applies to isolated
text only. Labels are paired by axis and tick position, never by text content, and
labels with no ink above the frozen threshold are excluded and counted. Glyph
pixels inside label boxes still differ from the browser (bar 16, line 59, scatterplot 62
of 120,000 at 400×300); pixels outside label boxes do not.

## Canvas composition

Canvas completes the Three scene and its effects before drawing D3. D3 then
paints over that image. Scene tone mapping and effects do not process D3 marks.
Canvas owns overlay order, the final display image, and presentation. D3 has no
access to the renderer or presentation. D3 overlays use order `0`; multiple D3
components paint in registration order.

D3 uses display-encoded sRGB colors and premultiplied alpha: each stored RGB
channel is multiplied by alpha. Source-over means a new paint covers the
existing image according to its alpha. D3 applies this rule to each mark's fill
and stroke, then applies local element opacity once to their combined image.
Groups and the root likewise apply opacity once to their combined contents.
Nested passes keep the same top-left orientation.

This contract requires the default sRGB Canvas output or the built-in `Effects`
output. Custom display encodings and custom renderers that bypass Canvas output
ownership are outside this contract. Transparent output follows the same
premultiplied RGBA rule.

The target is SVG painting and compositing rules, checked with an independent
math model and browser SVG. It does not promise identical browser edge pixels.
GPU shape coverage and browser antialiasing can differ. Fully covered control
pixels must match exactly. Other covered interiors allow at most one byte per
channel, backed by a test that shows rounding between draws. Edge differences
are reported separately through an explicit mask. Transparent PNGs store RGB
without alpha multiplication; converting back can amplify rounding. The check
compares transparent images in premultiplied RGBA.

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
CSS transforms, `transform-origin`, and CSS layout are unsupported. The root `viewBox`
is supported (see above); nested `svg` and its `viewBox` are not.

## Camera and updates

Mount `<D3>` inside a WebGPU `<Canvas>`. Its `width` and `height` define the drawing
window: `(0, 0)` is the top-left corner and y increases downward. Size the canvas
with the same aspect ratio. These props do not measure or resize the canvas.

`D3` uses a private orthographic camera for its offscreen passes. The scene camera
and camera controls keep their existing behavior. A size change updates the D3
camera and root transform origin.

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

Rendering throws for any element outside the table, including `polygon`, `tspan`,
`image`, `use`, `defs`, and nested `svg`. The error
names the element and lists supported replacements. This check also runs when
unsupported elements enter an existing document.

Stock `d3-axis` renders tick labels with the bundled font. `GpuPathContext` remains a separate custom-geometry helper;
path marks consume SVG `d` strings produced by unmodified D3 generators.

Rendering also rejects non-default `filter`, `mask`, `clip-path`, `mix-blend-mode`,
and `blend-mode`, invalid paint colors, non-finite numeric properties, and mark
channels that cannot fit finite float32 values. Selectors and transform lists have
the explicit rejection rules above.

Other attributes and inline properties can be stored in `GpuDocument`; storage
is not rendering support. Stylesheets, gradients, patterns, dashed strokes,
HTML, DOM events, and general browser APIs are unsupported. Use only the documented
paint and geometry properties when rendering.

## Cost and known limits

Frames with no document change skip mark traversal and GPU uploads. Circles,
ellipses, and rects update in place and upload only their dirty instance range.
Changed `<path>` and `<text>` marks update in place without rebuilding the rest
of the document, and paint changes (`fill`, `stroke`, `opacity`) update shader
uniforms rather than recompiling composite materials. Fill-only and stroke-only
paths skip the unused MSAA coverage pass; adjacent opaque stroke-only paths
sharing a color and mutually disjoint same-style text marks batch into shared
render passes.

Remaining limits:
- Animated per-mark attribute writes and path tessellation still run on the CPU
  before uploading to WebGPU; mutating tens of thousands of marks every frame
  is CPU-bound.
- Translucent or filled paths and overlapping text marks still require
  offscreen coverage and composite passes to match SVG compositing semantics.
- See [docs/gpu-audit-verdict.md](https://github.com/threegpu/fiber/blob/main/docs/gpu-audit-verdict.md) for measured
  desktop WebGPU timings and open native audit items.

The `style` attribute string (for example `attr("style", "font: 10px sans-serif")`)
is stored but not parsed. Set properties with `.style("fill", ...)` or
`.attr("fill", ...)`. The first rendered element with a non-empty `style`
attribute logs one `console.warn` per document (skipped when `__DEV__` is false).

Rendering was pixel-compared with browser SVG in Chrome only. iOS and Android
render the same charts, but no native pixel comparison exists. On iOS, the
scatterplot y-axis title (`↑ Horsepower`) is visibly clipped at the left edge
and is not yet explained.

## Local checks

Run `pnpm --filter @threegpu/d3 check:text` for the text box baseline
and anchor, dx, dy, and inherited-size source mutations. Test font notices and
reproduction instructions are in [test/fonts/README.md](https://github.com/threegpu/fiber/blob/main/packages/d3/test/fonts/README.md).

Run unit tests and the lightweight core typecheck with:

```sh
pnpm --filter @threegpu/d3 test
pnpm --filter @threegpu/d3 check:core
```

Run the composition closing check separately:

```sh
pnpm --filter @threegpu/d3 check:compositing
pnpm --filter @threegpu/d3 test:overlay
pnpm --filter @threegpu/d3 check:paths
```

These browser checks need a locally installed Chrome with WebGPU. Set
`CHROME_PATH` if Chrome is not in a standard macOS or Linux location. They launch
headless Chrome and a loopback server, with no remote services or browser download.
They are separate from ordinary unit tests and CI.

`check:compositing` runs 60 scene/Effects cases, 12 exact controls, and three
transparent RGBA cases. It also checks that five source changes fail: wrong color
encoding, missing element opacity, missing group opacity, reversed paint order,
and flipped orientation. A browser or setup failure cannot count as a caught
source change. `test:overlay` checks retained updates, camera preservation,
orientation through three nested groups, and resource cleanup.

The composition check prints its artifact directory and writes measurements and
images there. Set it with `--artifacts=/path/to/results`. For one proof run without
the five source changes, use `test:compositing`; `--mutation=encoding|element|group|order|orientation`
selects one source change and must exit with failure.

`check:paths` compares unmodified `d3.line`, `d3.area`, and `d3.arc` output plus
caps, joins, fill rules, transforms, and translucent overlaps against browser
SVG. It keeps the frozen 128-byte channel tolerance and 32-pixel limit, and
checks 70 covered control probes within one byte at DPR 1 and 2. Retained edits
and unmount must release resources. Five applied source mutations must fail
covered probes: removed holes, butt-only caps, bevel-only joins, misplaced paint
order, and missing element opacity. `test:paths` runs only the baseline proof.

## License

MIT. Copyright Scalable Technology, Inc. Provided as-is with no support SLA. See [LICENSE](LICENSE) and [SUPPORT.md](https://github.com/threegpu/fiber/blob/main/SUPPORT.md).
