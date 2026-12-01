import { inputStub } from "../../fiber/test/input-stub";
import * as React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { pointer, select } from "d3-selection";
import "d3-transition";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { D3 } from "./D3";
import { defaultFont } from "./default-font";
import { drawTextFixture } from "../test/text-fixtures";
import robotoMetrics from "../test/fonts/Roboto-Regular.json";
import type { GpuElement } from "./gpu-document";
import * as THREE from "three/webgpu";
import { vec4 } from "three/tsl";
import { createCanvasOverlays } from "../../fiber/src/canvas-overlay-owner";
import type { CanvasOverlay } from "../../fiber/src/canvas-overlay";
import { ShapeRenderer } from "./shape-renderer";

const fiber = vi.hoisted(() => {
  const state = { camera: null, set: vi.fn(), get: () => state };
  return {
    state, frames: new Set<() => void>(), scenes: [] as THREE.Scene[],
    input: undefined as TrackedInput | undefined,
    registered: [] as CanvasOverlay[], unregistered: 0,
    // The registration's error channel, as Canvas's useCanvasOverlay supplies it.
    errors: [] as unknown[], invalidate: vi.fn(),
    // While pending, useTexture suspends like the real Suspense loader.
    atlas: undefined as { pending: Promise<void> | null; texture: THREE.Texture } | undefined,
  };
});

vi.mock("@react-three/fiber", () => ({
  useThree: (selector: (state: { invalidate: () => void }) => unknown) => selector({ invalidate: fiber.invalidate }),
}));

vi.mock("./default-font", async () => {
  const { default: data } = await import("../test/fonts/Roboto-Regular.json");
  return { defaultFont: vi.fn(() => ({ data, atlas: "unused", negate: false })) };
});

// Exercise React's real commit/Strict Mode lifecycle without a GPU renderer.
vi.mock("@threegpu/fiber", async () => {
  const { useEffect } = await import("react");
  return {
    useTexture: () => {
      if (!fiber.atlas) return new THREE.Texture();
      if (fiber.atlas.pending) throw fiber.atlas.pending;
      return fiber.atlas.texture;
    },
    useCanvasOverlay: (overlay: CanvasOverlay) => useEffect(() => {
      fiber.registered.push(overlay);
      const owner = createCanvasOverlays((scene) => {
        if (scene instanceof THREE.Scene) fiber.scenes.push(scene);
      }, fiber.input ?? inputStub());
      const unregister = owner.register(overlay, (error) => fiber.errors.push(error));
      const input = { node: vec4(0, 0, 0, 1), width: 100, height: 100, dpr: 1, colorSpace: THREE.NoColorSpace, alpha: "premultiplied" as const };
      const frame = () => owner.compose(input, THREE.HalfFloatType);
      fiber.frames.add(frame);
      return () => { fiber.unregistered++; fiber.frames.delete(frame); unregister(); owner.dispose(); };
    }, [overlay]),
  };
});

beforeAll(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
});

let renderer: ReactTestRenderer | undefined;
afterEach(() => {
  act(() => { renderer?.unmount(); });
  renderer = undefined;
  fiber.scenes.length = 0;
  fiber.registered.length = 0;
  fiber.unregistered = 0;
  fiber.errors.length = 0;
  fiber.invalidate.mockClear();
  fiber.atlas = undefined;
  fiber.input = undefined;
  vi.restoreAllMocks();
  vi.mocked(defaultFont).mockClear();
});

class TrackedInput extends EventTarget {
  clientWidth = 100; clientHeight = 80; style = {};
  readonly listeners = new Map<string, Set<EventListener>>();
  readonly additions: { type: string; options?: boolean | AddEventListenerOptions }[] = [];
  addEventListener(type: string, listener: EventListener, options?: boolean | AddEventListenerOptions) {
    super.addEventListener(type, listener, options); this.additions.push({ type, options });
    let set = this.listeners.get(type); if (!set) this.listeners.set(type, set = new Set()); set.add(listener);
  }
  removeEventListener(type: string, listener: EventListener, options?: boolean | EventListenerOptions) {
    super.removeEventListener(type, listener, options); this.listeners.get(type)?.delete(listener);
  }
  get listenerCount() { return [...this.listeners.values()].reduce((n, set) => n + set.size, 0); }
}
function inputEvent(type: string, fields: Record<string, unknown> = {}) {
  const event = new Event(type, { cancelable: true });
  for (const [name, value] of Object.entries(fields)) Object.defineProperty(event, name, { configurable: true, value });
  return event;
}
function rootFrame() { act(() => { for (const frame of fiber.frames) frame(); }); expect(fiber.errors).toEqual([]); }

function scheduled(node: GpuElement): boolean {
  return "__transition" in node;
}

describe("D3 draw lifecycle", () => {
  it("forwards canvas-local pointer data to root listeners and prevents the source default", () => {
    const input = fiber.input = new TrackedInput(), received: Event[] = []; let root!: GpuElement;
    act(() => { renderer = create(<D3 width={100} height={80} draw={(svg) => {
      root = svg; select(svg as unknown as Element).on("pointerdown", (e: Event) => { received.push(e); e.preventDefault(); });
    }} />); });
    rootFrame(); expect(root.ownerDocument.__input).toBe(input); expect(input.listenerCount).toBe(8);
    const source = inputEvent("pointerdown", { offsetX: 32, offsetY: 24, clientX: 900, clientY: 700, pointerId: 8, pointerType: "touch", button: 2, buttons: 3, ctrlKey: true, shiftKey: true, altKey: true, metaKey: true, timeStamp: 123 });
    const prevent = vi.spyOn(source, "preventDefault"); expect(input.dispatchEvent(source)).toBe(false);
    expect(received).toHaveLength(1); expect(received[0]).toMatchObject({ type: "pointerdown", target: root, clientX: 32, clientY: 24, pointerId: 8, pointerType: "touch", button: 2, buttons: 3, ctrlKey: true, shiftKey: true, altKey: true, metaKey: true, timeStamp: 123, defaultPrevented: true });
    expect(received[0]).not.toBe(source); expect(received[0]).not.toHaveProperty("sourceEvent"); expect(prevent).toHaveBeenCalledOnce();
  });
  it("accepts native-shaped input without preventDefault and preserves its pointer identifier", () => {
    const input = fiber.input = new TrackedInput(), received: Event[] = [];
    act(() => { renderer = create(<D3 width={100} height={80} draw={(root) => { select(root as unknown as Element).on("pointerdown", (e: Event) => { e.preventDefault(); received.push(e); }); }} />); }); rootFrame();
    const listeners = input.listeners.get("pointerdown")!; expect(listeners.size).toBe(1);
    for (const listener of listeners) listener({ type: "pointerdown", offsetX: 3, offsetY: 4, clientX: 300, clientY: 400, pointerId: "native-7", pointerType: "touch" } as unknown as Event);
    expect(received).toHaveLength(1); expect(received[0]).toMatchObject({ clientX: 3, clientY: 4, pointerId: "native-7", pointerType: "touch", defaultPrevented: true });
  });
  it("binds only pointer/mouse/wheel events with non-passive wheel and DOM defaults", () => {
    const input = fiber.input = new TrackedInput(), received: Event[] = [];
    const types = ["pointerdown", "pointermove", "pointerup", "pointercancel", "click", "dblclick", "wheel", "contextmenu"];
    act(() => { renderer = create(<D3 width={100} height={80} draw={(root) => { select(root as unknown as Element).on(types.join(" "), (e: Event) => received.push(e)); }} />); }); rootFrame();
    expect(input.additions.map((v) => v.type).sort()).toEqual([...types].sort()); expect(input.additions.find((v) => v.type === "wheel")?.options).toEqual({ passive: false });
    for (const type of types) input.dispatchEvent(inputEvent(type));
    expect(received.map((e) => e.type)).toEqual(types);
    for (const e of received) expect(e).toMatchObject({ clientX: 0, clientY: 0, button: 0, buttons: 0, ctrlKey: false, shiftKey: false, altKey: false, metaKey: false, deltaX: 0, deltaY: 0, deltaMode: 0 });
    input.dispatchEvent(inputEvent("wheel", { deltaX: 4, deltaY: 120, deltaMode: 1 })); expect(received.at(-1)).toMatchObject({ deltaX: 4, deltaY: 120, deltaMode: 1 });
    input.dispatchEvent(inputEvent("touchstart")); expect(received).toHaveLength(9);
  });
  it("supports stock d3.pointer with live translated and scaled CSS-pixel bounds", () => {
    fiber.input = new TrackedInput(); const points: [number, number][] = []; let root!: GpuElement;
    const draw = (svg: GpuElement) => { root = svg; select(svg as unknown as Element).on("pointermove", (e: Event) => points.push(pointer(e))); };
    const placement = { current: { x: 10, y: 20, scale: 1 } };
    act(() => { renderer = create(<D3 width={100} height={80} draw={draw} placement={placement} />); }); rootFrame();
    expect(root.getBoundingClientRect()).toEqual({ x: 10, y: 20, left: 10, top: 20, width: 100, height: 80, right: 110, bottom: 100 });
    const move = () => fiber.input!.dispatchEvent(inputEvent("pointermove", { offsetX: 40, offsetY: 50, clientX: 900, clientY: 700 }));
    move(); expect(points.at(-1)).toEqual([30, 30]);
    placement.current = { x: -5, y: 4, scale: 2 }; move(); expect(points.at(-1)).toEqual([45, 46]);
    expect(root.getBoundingClientRect()).toEqual({ x: -5, y: 4, left: -5, top: 4, width: 200, height: 160, right: 195, bottom: 164 });
    const next = { current: { x: 2, y: 3, scale: 0.5 } };
    act(() => { renderer!.update(<D3 width={100} height={80} draw={draw} placement={next} />); }); move();
    expect(points.at(-1)).toEqual([38, 47]); expect(root.getBoundingClientRect().width).toBe(50); expect(fiber.registered).toHaveLength(1);
    expect(root.clientLeft).toBe(0); expect(root.clientTop).toBe(0);
  });
  it("removes input listeners on dispose and binds a remount to its new input", () => {
    const old = fiber.input = new TrackedInput(), roots: GpuElement[] = [], called = vi.fn();
    const draw = (root: GpuElement) => { roots.push(root); select(root as unknown as Element).on("pointerdown", called); };
    act(() => { renderer = create(<D3 width={100} height={80} draw={draw} />); }); rootFrame();
    expect(roots[0].getBoundingClientRect()).toEqual({ x: 0, y: 0, left: 0, top: 0, width: 100, height: 80, right: 100, bottom: 80 });
    expect(old.listenerCount).toBe(8); act(() => renderer!.unmount()); renderer = undefined;
    expect(old.listenerCount).toBe(0); expect(roots[0].ownerDocument.__input).toBeUndefined();
    const fresh = fiber.input = new TrackedInput(); act(() => { renderer = create(<D3 width={100} height={80} draw={draw} />); }); rootFrame();
    expect(roots).toHaveLength(2); expect(roots[1].ownerDocument.__input).toBe(fresh); expect(fresh.listenerCount).toBe(8);
    old.dispatchEvent(inputEvent("pointerdown")); expect(called).not.toHaveBeenCalled(); fresh.dispatchEvent(inputEvent("pointerdown")); expect(called).toHaveBeenCalledOnce();
    act(() => renderer!.unmount()); renderer = undefined; expect(fresh.listenerCount).toBe(0); expect(roots[1].ownerDocument.__input).toBeUndefined();
  });

  it("rolls back listeners when input binding fails partway through", () => {
    const input = fiber.input = new TrackedInput(), add = input.addEventListener.bind(input); let root!: GpuElement;
    vi.spyOn(input, "addEventListener").mockImplementation((type, listener, options) => { if (type === "wheel") throw new Error("input unavailable"); add(type, listener, options); });
    const dispose = vi.spyOn(ShapeRenderer.prototype, "dispose");
    act(() => { renderer = create(<D3 width={100} height={80} draw={(svg) => { root = svg; }} />); });
    act(() => { for (const frame of fiber.frames) frame(); });
    expect(input.additions.map((v) => v.type)).toEqual(["pointerdown", "pointermove", "pointerup", "pointercancel", "click", "dblclick"]);
    expect(fiber.errors).toHaveLength(1); expect(String(fiber.errors[0])).toContain("input unavailable");
    expect(input.listenerCount).toBe(0); expect(root.ownerDocument.__input).toBeUndefined(); expect(dispose).toHaveBeenCalledOnce();
  });
  it("unbinds an input when the running overlay fails", () => {
    const input = fiber.input = new TrackedInput(); let root!: GpuElement;
    vi.spyOn(ShapeRenderer.prototype, "compose").mockImplementation(() => { throw new Error("render failed"); });
    act(() => { renderer = create(<D3 width={100} height={80} draw={(svg) => { root = svg; }} />); });
    act(() => { for (const frame of fiber.frames) frame(); });
    expect(input.additions).toHaveLength(8); expect(fiber.errors).toHaveLength(1); expect(String(fiber.errors[0])).toContain("render failed");
    expect(input.listenerCount).toBe(0); expect(root.ownerDocument.__input).toBeUndefined();
  });
  it("passes live placement through without redrawing or replacing the overlay", () => {
    const compose = vi.spyOn(ShapeRenderer.prototype, "compose");
    const draw = vi.fn((svg: GpuElement) => { select(svg as unknown as Element).append("rect").attr("width", 20).attr("height", 10); });
    const placement = { current: { x: 4, y: 8, scale: 1 } };
    act(() => { renderer = create(<D3 width={100} height={100} draw={draw} placement={placement} />); });
    act(() => { for (const frame of fiber.frames) frame(); });
    const resource = compose.mock.instances[0] as unknown as { placement: typeof placement };
    expect(resource.placement.current).toEqual(placement.current);
    const registered = fiber.registered.length;
    placement.current = { x: 12, y: 16, scale: 1.5 };
    act(() => { for (const frame of fiber.frames) frame(); });
    expect(resource.placement.current).toEqual(placement.current);
    const replacement = { current: { x: -3, y: 7, scale: 0.75 } };
    act(() => { renderer!.update(<D3 width={100} height={100} draw={draw} placement={replacement} />); });
    act(() => { for (const frame of fiber.frames) frame(); });
    expect(resource.placement.current).toEqual(replacement.current);
    expect(fiber.registered).toHaveLength(registered);
    expect(draw).toHaveBeenCalledOnce();
  });

  it("ignores a returned SVG node during Strict Mode replay and unmount", () => {
    const draw = vi.fn((svg: GpuElement) => {
      select(svg as unknown as Element).append("circle").attr("r", 5);
      return svg;
    });

    expect(() => act(() => {
      renderer = create(<React.StrictMode><D3 width={100} height={100} draw={draw} /></React.StrictMode>);
    })).not.toThrow();
    expect(draw).toHaveBeenCalledTimes(2);
    act(() => { for (const frame of fiber.frames) frame(); });
    expect(fiber.scenes.at(-1)!.getObjectsByProperty("isMesh", true).filter((mesh) => mesh instanceof THREE.InstancedMesh).map((mesh) => (mesh as THREE.InstancedMesh).count)).toEqual([1]);

    expect(() => act(() => { renderer!.unmount(); })).not.toThrow();
    renderer = undefined;
  });

  it("preserves the batch error when draw returns an SVG node", () => {
    const draw = (svg: GpuElement) => {
      select(svg as unknown as Element).append("circle").attr("fill", "invalid-color");
      return svg;
    };

    expect(() => act(() => { renderer = create(<D3 width={100} height={100} draw={draw} />); }))
      .toThrow("fill invalid-color is not a CSS color");
  });

  it("cleans up Strict Mode replay and leaves only the committed document active", () => {
    const documents: GpuElement[] = [];
    const active = new Set<GpuElement>();
    const cleanup = vi.fn();
    const draw = vi.fn((svg: GpuElement) => {
      documents.push(svg);
      active.add(svg);
      const marks = select(svg as unknown as Element).append("circle").attr("r", 5);
      marks.transition("move").delay(60_000).attr("cx", 20);
      return () => {
        marks.interrupt("move");
        active.delete(svg);
        cleanup(svg);
      };
    });

    act(() => {
      renderer = create(<React.StrictMode><D3 width={100} height={100} draw={draw} /></React.StrictMode>);
    });

    expect(draw).toHaveBeenCalledTimes(2);
    expect(documents[0]).not.toBe(documents[1]);
    expect(cleanup).toHaveBeenCalledExactlyOnceWith(documents[0]);
    expect(active).toEqual(new Set([documents[1]]));
    expect(scheduled(documents[0].children[0])).toBe(false);
    expect(scheduled(documents[1].children[0])).toBe(true);
    act(() => { for (const frame of fiber.frames) frame(); });
    expect(fiber.scenes.at(-1)!.getObjectsByProperty("isMesh", true).filter((mesh) => mesh instanceof THREE.InstancedMesh).map((mesh) => (mesh as THREE.InstancedMesh).count)).toEqual([1]);
    expect(fiber.state.set).not.toHaveBeenCalled();

    act(() => { renderer!.unmount(); });
    renderer = undefined;
    expect(cleanup).toHaveBeenCalledTimes(2);
    expect(active.size).toBe(0);
    expect(scheduled(documents[1].children[0])).toBe(false);
  });

  it("does not start draw work in a discarded Suspense render", () => {
    const draw = vi.fn();
    const attempts = vi.fn();
    const pending = new Promise<void>(() => {});
    function Suspend(): never {
      attempts();
      throw pending;
    }

    act(() => {
      renderer = create(
        <React.StrictMode>
          <React.Suspense fallback={null}>
            <D3 width={100} height={100} draw={draw} />
            <Suspend />
          </React.Suspense>
        </React.StrictMode>,
      );
    });

    expect(attempts).toHaveBeenCalled();
    expect(draw).not.toHaveBeenCalled();
    act(() => { renderer!.unmount(); });
    renderer = undefined;
    expect(draw).not.toHaveBeenCalled();
  });

  it("keeps mount-only drawing and cleans up when the component key changes", () => {
    const cleanup = vi.fn();
    const draw = vi.fn(() => cleanup);
    const replacement = vi.fn();
    act(() => { renderer = create(<D3 key="first" width={100} height={100} draw={draw} />); });
    act(() => { renderer!.update(<D3 key="first" width={200} height={100} draw={replacement} />); });
    expect(draw).toHaveBeenCalledTimes(1);
    expect(replacement).not.toHaveBeenCalled();
    expect(cleanup).not.toHaveBeenCalled();

    act(() => { renderer!.update(<D3 key="second" width={200} height={100} draw={replacement} />); });
    expect(cleanup).toHaveBeenCalledTimes(1);
    expect(replacement).toHaveBeenCalledTimes(1);
  });

  it("lets committed transitions keep updating the rendered batch", async () => {
    let circle: GpuElement | undefined;
    let finished: Promise<void> | undefined;
    const draw = (svg: GpuElement) => {
      const marks = select(svg as unknown as Element).append("circle").attr("r", 5).attr("cx", 0);
      circle = marks.node() as unknown as GpuElement;
      finished = marks.transition("move").duration(80).attr("cx", 20).end();
      return () => { marks.interrupt("move"); };
    };

    act(() => { renderer = create(<D3 width={100} height={100} draw={draw} />); });
    act(() => { for (const frame of fiber.frames) frame(); });
    const mesh = fiber.scenes.at(-1)!.getObjectsByProperty("isMesh", true).find((mesh) => mesh instanceof THREE.InstancedMesh) as THREE.InstancedMesh;
    expect(mesh.instanceMatrix.array[12]).toBe(-50);
    await finished;
    act(() => { for (const frame of fiber.frames) frame(); });
    expect(circle!.getAttribute("cx")).toBe("20");
    expect(mesh.instanceMatrix.array[12]).toBe(-30);
  });

  it.each(["polygon", "image", "tspan"])("rejects unsupported %s output and cleans up draw work", (tag) => {
    const cleanup = vi.fn();
    const draw = (svg: GpuElement) => {
      select(svg as unknown as Element).append("g").append(tag);
      return cleanup;
    };

    expect(() => act(() => { renderer = create(<D3 width={100} height={100} draw={draw} />); }))
      .toThrow(`SVG ${tag} is not supported in @threegpu/d3. Use circle, ellipse, rect, path, line, or polyline marks inside g groups`);
    expect(cleanup).toHaveBeenCalledTimes(1);
  });

  it("cleans up draw work if initial batch synchronization fails", () => {
    const cleanup = vi.fn();
    const draw = (svg: GpuElement) => {
      select(svg as unknown as Element).append("circle").attr("fill", "invalid-color");
      return cleanup;
    };

    expect(() => act(() => { renderer = create(<D3 width={100} height={100} draw={draw} />); }))
      .toThrow("fill invalid-color is not a CSS color");
    expect(cleanup).toHaveBeenCalledTimes(1);
  });

  it("loads the default font for stock d3-axis labels without a font prop", () => {
    const cleanup = vi.fn();
    const draw = (svg: GpuElement) => {
      drawTextFixture("axis-bottom", svg);
      return cleanup;
    };
    act(() => { renderer = create(<D3 width={400} height={300} draw={draw} />); });
    expect(defaultFont).toHaveBeenCalledTimes(1);
    act(() => { for (const frame of fiber.frames) frame(); });
    expect(fiber.scenes.at(-1)!.getObjectsByProperty("isMesh", true).some((mesh) => mesh instanceof THREE.Mesh)).toBe(true);
    expect(cleanup).not.toHaveBeenCalled();
  });

  it("loads the default font when text first appears after mount", () => {
    let svg: GpuElement;
    act(() => { renderer = create(<D3 width={100} height={100} draw={(root) => { svg = root; }} />); });
    expect(defaultFont).not.toHaveBeenCalled();
    act(() => {
      select(svg as unknown as Element).append("text").text("10");
      for (const frame of fiber.frames) frame();
    });
    expect(defaultFont).toHaveBeenCalledTimes(1);
    act(() => { for (const frame of fiber.frames) frame(); });
  });

  it("uses an explicit font without loading the default", () => {
    act(() => { renderer = create(<D3 width={400} height={300} font={{ data: robotoMetrics, atlas: "unused", negate: false }} draw={(svg) => { drawTextFixture("axis-bottom", svg); }} />); });
    act(() => { for (const frame of fiber.frames) frame(); });
    expect(defaultFont).not.toHaveBeenCalled();
  });

  it("keeps one overlay and its GPU resources across parent re-renders", () => {
    // Mutant: an inline onTextAppeared in D3's overlay memo re-registers on every parent render.
    const dispose = vi.spyOn(ShapeRenderer.prototype, "dispose");
    function Parent({ width }: { tick: number; width: number }) {
      return <D3 width={width} height={100} draw={(svg) => { select(svg as unknown as Element).append("circle").attr("r", 5); }} />;
    }
    act(() => { renderer = create(<Parent tick={0} width={100} />); });
    act(() => { for (const frame of fiber.frames) frame(); });
    expect(fiber.registered).toHaveLength(1);
    const overlay = fiber.registered[0];
    for (let tick = 1; tick <= 5; tick++) {
      act(() => { renderer!.update(<Parent tick={tick} width={100} />); });
      act(() => { for (const frame of fiber.frames) frame(); });
    }
    expect(fiber.registered).toEqual([overlay]);
    expect(fiber.unregistered).toBe(0);
    expect(dispose).not.toHaveBeenCalled();

    act(() => { renderer!.update(<Parent tick={6} width={200} />); });
    act(() => { for (const frame of fiber.frames) frame(); });
    expect(fiber.registered).toHaveLength(2);
    expect(fiber.registered[1]).not.toBe(overlay);
    expect(fiber.unregistered).toBe(1);
    expect(dispose).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["at mount", (svg: GpuElement) => { drawTextFixture("axis-bottom", svg); }, false],
    ["after mount", () => {}, true],
  ] as const)("suspends only D3, not the Canvas scene, while the atlas for text %s loads", async (_when, draw, appendText) => {
    // Mutant: removing D3's own Suspense boundary lets the atlas suspend the outer (Canvas root) boundary.
    let resolve!: () => void;
    fiber.atlas = { pending: new Promise<void>((done) => { resolve = done; }), texture: new THREE.Texture() };
    let svg: GpuElement | undefined;
    const scene = () => (
      <React.Suspense fallback={<outer-fallback />}>
        <sibling-mesh />
        <D3 width={400} height={300} draw={(root) => { svg = root; draw(root); }} />
      </React.Suspense>
    );
    act(() => { renderer = create(scene()); });
    if (appendText) {
      act(() => {
        select(svg as unknown as Element).append("text").text("10");
        for (const frame of fiber.frames) frame();
      });
    }
    const shown = () => JSON.stringify(renderer!.toJSON());
    expect(fiber.atlas.pending).not.toBeNull();
    expect(shown()).toContain("sibling-mesh");
    expect(shown()).not.toContain("outer-fallback");
    // The overlay itself does not wait for the atlas (see "registers at mount").
    expect(fiber.frames.size).toBe(1);

    await act(async () => { fiber.atlas!.pending = null; resolve(); });
    expect(shown()).toContain("sibling-mesh");
    act(() => { for (const frame of fiber.frames) frame(); });
    expect(fiber.frames.size).toBe(1);
    expect(fiber.scenes.at(-1)!.getObjectsByProperty("isMesh", true).some((mesh) => mesh instanceof THREE.Mesh && !(mesh instanceof THREE.InstancedMesh))).toBe(true);
  });
});

describe("D3 overlay registers at mount, before the font atlas", () => {
  // Mutant: registering the overlay only after the atlas resolves (the V8 shape)
  // fails (a), (c) and (d). Canvas then runs plain Three frames first and keeps
  // Three's own canvas frame buffer next to the capture target for good.
  let resolveAtlas!: () => void;
  const holdAtlas = () => {
    fiber.atlas = { pending: new Promise<void>((done) => { resolveAtlas = done; }), texture: new THREE.Texture() };
  };
  const releaseAtlas = async () => { await act(async () => { fiber.atlas!.pending = null; resolveAtlas(); }); };
  /** One Canvas frame: instanced shapes and MSDF glyph masks drawn by D3. */
  const frame = () => {
    fiber.scenes.length = 0;
    act(() => { for (const run of fiber.frames) run(); });
    const meshes = fiber.scenes.flatMap((scene) => scene.getObjectsByProperty("isMesh", true));
    return {
      shapes: meshes.filter((mesh) => mesh instanceof THREE.InstancedMesh).reduce((sum, mesh) => sum + (mesh as THREE.InstancedMesh).count, 0),
      glyphs: meshes.filter((mesh) => mesh instanceof THREE.Mesh && ((mesh as THREE.Mesh).material as THREE.Material).blendEquation === THREE.MaxEquation).length,
    };
  };
  const chart = (svg: GpuElement) => {
    const root = select(svg as unknown as Element);
    root.append("circle").attr("cx", 20).attr("cy", 20).attr("r", 5);
    root.append("text").attr("x", 40).attr("y", 40).text("10");
  };

  it("(a) registers on the first render and draws shapes while the atlas is pending", () => {
    holdAtlas();
    act(() => { renderer = create(<D3 width={100} height={100} draw={chart} />); });
    expect(fiber.atlas!.pending).not.toBeNull();
    expect(fiber.registered).toHaveLength(1);
    expect(frame()).toEqual({ shapes: 1, glyphs: 0 });
    expect(fiber.errors).toEqual([]);
  });

  it("(b) adds text when the atlas resolves without re-registering or disposing", async () => {
    const dispose = vi.spyOn(ShapeRenderer.prototype, "dispose");
    holdAtlas();
    act(() => { renderer = create(<D3 width={100} height={100} draw={chart} />); });
    expect(frame()).toEqual({ shapes: 1, glyphs: 0 });
    const overlay = fiber.registered[0];
    fiber.invalidate.mockClear();
    await releaseAtlas();
    // A demand frame loop has no other reason to draw the arriving text.
    expect(fiber.invalidate).toHaveBeenCalled();
    expect(frame()).toEqual({ shapes: 1, glyphs: 1 });
    expect(fiber.registered).toEqual([overlay]);
    expect(fiber.unregistered).toBe(0);
    expect(dispose).not.toHaveBeenCalled();
    expect(fiber.errors).toEqual([]);
  });

  it("(c) keeps drawing shapes when the atlas never resolves", () => {
    fiber.atlas = { pending: new Promise<void>(() => {}), texture: new THREE.Texture() };
    act(() => { renderer = create(<D3 width={100} height={100} draw={chart} />); });
    for (let i = 0; i < 5; i++) expect(frame()).toEqual({ shapes: 1, glyphs: 0 });
    expect(fiber.registered).toHaveLength(1);
    expect(fiber.errors).toEqual([]);
  });

  it("(d) keeps the running overlay when text is appended after mount", async () => {
    holdAtlas();
    let svg: GpuElement | undefined;
    act(() => { renderer = create(<D3 width={100} height={100} draw={(root) => { svg = root; select(root as unknown as Element).append("circle").attr("r", 5); }} />); });
    expect(frame()).toEqual({ shapes: 1, glyphs: 0 });
    const overlay = fiber.registered[0];
    act(() => { select(svg as unknown as Element).append("text").text("10"); });
    expect(frame()).toEqual({ shapes: 1, glyphs: 0 });
    expect(frame()).toEqual({ shapes: 1, glyphs: 0 });
    expect(defaultFont).toHaveBeenCalled();
    await releaseAtlas();
    expect(frame()).toEqual({ shapes: 1, glyphs: 1 });
    expect(fiber.registered).toEqual([overlay]);
    expect(fiber.unregistered).toBe(0);
    expect(fiber.errors).toEqual([]);
  });

  it("(e) reports a glyph missing from the resolved atlas once, with its code point", async () => {
    holdAtlas();
    act(() => { renderer = create(<D3 width={100} height={100} draw={(svg) => { select(svg as unknown as Element).append("text").text("→"); }} />); });
    frame(); frame();
    expect(fiber.errors).toEqual([]);
    await releaseAtlas();
    frame(); frame();
    expect(fiber.errors).toHaveLength(1);
    expect(String(fiber.errors[0])).toContain('D3 font lacks glyph "→" (U+2192)');
  });
});

declare module "react" {
  namespace JSX {
    interface IntrinsicElements {
      "outer-fallback": object;
      "sibling-mesh": object;
    }
  }
}
