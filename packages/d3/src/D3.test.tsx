import { inputStub } from "../../fiber/test/input-stub";
import * as React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { select } from "d3-selection";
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
      }, inputStub());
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
  vi.restoreAllMocks();
  vi.mocked(defaultFont).mockClear();
});

function scheduled(node: GpuElement): boolean {
  return "__transition" in node;
}

describe("D3 draw lifecycle", () => {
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
