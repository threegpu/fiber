# Anchoring a canvas to HTML

A scene that belongs to a place on the page, such as a chart beside its caption or a
logo in a hero section, must scroll with that HTML. This guide shows how to keep it
aligned, how to let the scene draw past its box, how to stop drawing offscreen, and how
two canvases can share one GPU device. It covers the web. Native screens do not scroll
HTML, and none of this is measured there yet.

## The rule: put the canvas inside the scrolling content

Give the scene its own `<Canvas>` inside the element it belongs to, sized to that box:

```tsx
import { Canvas } from "@threegpu/fiber";

export function ChartSection() {
  return (
    <section>
      <h2>Revenue</h2>
      <div style={{ position: "relative", height: 400 }}>
        <Canvas>{/* the scene */}</Canvas>
      </div>
    </section>
  );
}
```

The browser scrolls the page on its compositor thread. A canvas inside the scrolling
content is a bitmap the compositor moves with the page, so it stays aligned at any
speed: 0.92 px or less in our measurements.

Do not draw anchored content in one `position: fixed`, full-window canvas and place it
each frame from `getBoundingClientRect()`. JavaScript reads the position after the
compositor has already moved the HTML, so the scene trails it. We measured 9, 31 and
73 px of lag at 300, 1200 and 3000 px/s of scrolling. Frame times stayed flat, so a
frame-time metric does not show the problem, and no web API removes it. A fixed canvas
is fine for a backdrop that can lag by a frame.

## Draw past the box: overhang

Sometimes the scene must draw outside its HTML box, for example a model that a user
pulls apart. Make the canvas larger than the box by a fixed margin, and move the camera
so the box's content stays centred:

```tsx
const OVERHANG = { top: 64, bottom: 144 }; // CSS pixels
const zoom = 40; // CSS pixels per world unit

<div style={{ position: "relative", height: 400 }}>
  <div style={{
    position: "absolute", left: 0, right: 0,
    top: -OVERHANG.top, bottom: -OVERHANG.bottom,
    pointerEvents: "none",
  }}>
    <Canvas orthographic camera={{
      zoom,
      position: [0, (OVERHANG.top - OVERHANG.bottom) / 2 / zoom, 10],
      rotation: [0, 0, 0], // without it, R3F aims the camera at the origin and undoes the offset
    }}>
      {/* the scene */}
    </Canvas>
  </div>
</div>
```

Use one constant for the CSS margin, the camera offset and anything else that depends
on it, such as a D3 `viewBox`. Separate copies drift apart. The overhang covers
neighbouring HTML, so the wrapper sets `pointer-events: none`. If the scene is
interactive, give R3F an `eventSource` element that has the box's real size.

## Stop drawing offscreen: `pauseOffscreen`

A page with several scenes should not render the ones the reader cannot see:

```tsx
<Canvas pauseOffscreen>{/* the scene */}</Canvas>
```

While the canvas is outside the viewport, its frameloop is `"never"`. When it comes
back into view, the frameloop returns to the one you set:

- `"always"` (the default) starts drawing again.
- `"demand"` draws once, so changes made while offscreen appear, then waits for
  `invalidate()` as usual.
- `"never"` stays `"never"`. `pauseOffscreen` never starts a loop you did not ask for,
  and it never blocks `advance()`.

The clock's elapsed time pauses while the canvas is offscreen, so an animation driven by
`clock.elapsedTime` continues from where it stopped. Watching starts once the renderer
is ready. The observer watches the whole canvas, so an overhang already counts as
visible. To watch a scroll container instead of the window, or to start drawing a little
before the canvas enters view, pass options:

```tsx
<Canvas pauseOffscreen={{ root: scrollContainer, rootMargin: "200px 0px" }} />
```

On native, the prop is accepted and ignored.

## Two canvases, one GPU device

An in-flow scene and a fixed backdrop are two canvases. They can share one `GPUDevice`
through the `gl` factory, because three's `WebGPURenderer` accepts a `device`:

```tsx
import { WebGPURenderer } from "three/webgpu";

let device: Promise<GPUDevice> | undefined;
function sharedDevice() {
  return (device ??= navigator.gpu.requestAdapter().then((adapter) => {
    if (!adapter) throw new Error("WebGPU adapter unavailable");
    return adapter.requestDevice({ requiredFeatures: [...adapter.features] as GPUFeatureName[] });
  }));
}

async function gl(props: any) {
  const renderer = new WebGPURenderer({ ...props, device: await sharedDevice() });
  await renderer.init();
  return renderer;
}

<Canvas gl={gl}>{/* backdrop */}</Canvas>
<Canvas gl={gl}>{/* anchored scene */}</Canvas>
```

Measured on an M5 MacBook Air in Chrome: the second canvas added 23 ms of main-thread
work per second and 0.2 ms to GPU completion, with one device for both. Disposing one
canvas leaves the other drawing. Judge this cost by main-thread time and GPU latency,
not frame intervals: on a 120 Hz display the interval jumps between 8.3 and 16.7 ms
whenever work nears the frame budget.

Two limits: if the shared device is lost, every canvas that uses it stops, and this
recipe does not recover. We have not yet measured shared against separate devices, so
share a device when you want one set of GPU resources, not for speed.
