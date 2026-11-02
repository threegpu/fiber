import { afterEach, describe, expect, it, vi } from "vitest";
import * as THREE from "three/webgpu";
import { ownCanvasOutput } from "./canvas-output";
import { createCanvasRenderer } from "./make-renderer";
import { rendererStub } from "../test/renderer-stub";

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera();
// The capture path runs only while an overlay is registered. This one passes
// the completed image through its own target unchanged.
const passthrough = {
  order: 0,
  create: () => ({ compose: (input: { node: THREE.Node }) => input.node }),
};

function settings(renderer: ReturnType<typeof rendererStub>) {
  return {
    target: renderer.getRenderTarget(),
    output: renderer.getOutputRenderTarget(),
    cube: renderer.getActiveCubeFace(),
    mip: renderer.getActiveMipmapLevel(),
    tone: renderer.toneMapping,
    exposure: renderer.toneMappingExposure,
    color: renderer.outputColorSpace,
    clear: renderer.autoClear,
    clearColorEnabled: renderer.autoClearColor,
    clearDepth: renderer.autoClearDepth,
    clearStencil: renderer.autoClearStencil,
    opaque: renderer.opaque,
    transparent: renderer.transparent,
    clearColor: renderer.getClearColor(new THREE.Color()).toArray(),
    clearAlpha: renderer.getClearAlpha(),
    xr: renderer.xr.enabled,
    viewport: renderer.getViewport(new THREE.Vector4()).toArray(),
    scissor: renderer.getScissor(new THREE.Vector4()).toArray(),
    scissorTest: renderer.getScissorTest(),
  };
}

describe("Canvas completed output owner", () => {
  it("passes renderer.domElement unchanged to the overlay input", () => {
    const renderer = rendererStub(), owner = ownCanvasOutput(renderer as never, vi.fn<() => void>());
    const created = vi.fn(); let input: unknown;
    owner.register({ order: 0, create(context) { created(); input = context.input; return { compose: (image) => image.node }; } });
    renderer.render(scene, camera);
    expect(created).toHaveBeenCalledOnce(); expect(input).toBeDefined(); expect(input).toBe(renderer.domElement);
    owner.dispose();
  });

  it.each(["rgba8unorm", "bgra8unorm", "rgba16float"])(
    "matches the %s surface precision on its first frame",
    (format) => {
      const renderer = rendererStub();
      renderer.getContext = () => ({ getCurrentTexture: () => ({ format }) });
      const owner = ownCanvasOutput(renderer as never, vi.fn<() => void>());
      owner.register(passthrough);
      renderer.render(scene, camera);
      expect(owner.image!.texture.type).toBe(
        format === "rgba16float" ? THREE.HalfFloatType : THREE.UnsignedByteType,
      );
      owner.dispose();
    },
  );

  it("captures before display, presents once, and restores all changed state", () => {
    const renderer = rendererStub();
    const original = renderer.render;
    const present = vi.fn();
    const owner = ownCanvasOutput(renderer as never, present);
    owner.register(passthrough);
    const before = settings(renderer);
    let capture: THREE.RenderTarget;
    original
      .mockImplementationOnce(() => {
        capture = renderer.getOutputRenderTarget()!;
        expect(capture).not.toBe(owner.image);
        expect(capture.samples).toBe(renderer.samples);
        expect(owner.image!.samples).toBe(0);
        // Three's color-output path may leave its output target bound.
        renderer.setRenderTarget(capture);
      })
      .mockImplementationOnce((quad) => {
        expect(((quad as THREE.QuadMesh).material as THREE.Material).name).toBe(
          "Canvas completed image copy",
        );
        expect(renderer.getRenderTarget()).toBe(owner.image);
        expect(renderer.getOutputRenderTarget()).toBe(null);
        expect(renderer.toneMapping).toBe(THREE.NoToneMapping);
        expect(renderer.outputColorSpace).toBe(THREE.LinearSRGBColorSpace);
        expect(owner.image!.viewport.toArray()).toEqual([0, 0, 200, 160]);
        expect(owner.image!.scissorTest).toBe(false);
      })
      .mockImplementationOnce((quad) => {
        expect(((quad as THREE.QuadMesh).material as THREE.Material).name).toBe(
          "Canvas overlay composition",
        );
      })
      .mockImplementationOnce((quad) => {
        expect((quad as THREE.QuadMesh).isQuadMesh).toBe(true);
        expect(renderer.getRenderTarget()).toBe(null);
        expect(renderer.getOutputRenderTarget()).toBe(null);
        expect(renderer.toneMapping).toBe(THREE.NoToneMapping);
        expect(renderer.outputColorSpace).toBe(THREE.LinearSRGBColorSpace);
        expect(renderer.autoClear).toBe(false);
        expect(renderer.opaque).toBe(true);
        expect(renderer.xr.enabled).toBe(false);
        expect(renderer.getViewport(new THREE.Vector4()).toArray()).toEqual([
          0, 0, 100, 80,
        ]);
        expect(renderer.getScissorTest()).toBe(false);
        expect(present).not.toHaveBeenCalled();
      });
    renderer.render(scene, camera);
    expect(original).toHaveBeenCalledTimes(4);
    expect(present).toHaveBeenCalledTimes(1);
    expect(settings(renderer)).toEqual(before);
    expect(capture!.viewport.toArray()).toEqual([6, 8, 100, 80]);
    expect(capture!.scissor.toArray()).toEqual([12, 14, 40, 60]);
    expect(capture!.scissorTest).toBe(true);
    owner.dispose();
  });

  it.each(["capture", "snapshot", "display", "present"])(
    "restores state and does not present after a failure in %s",
    (stage) => {
      const renderer = rendererStub();
      const original = renderer.render;
      const failure = new Error(stage);
      const present = vi.fn(() => {
        if (stage === "present") throw failure;
      });
      const owner = ownCanvasOutput(renderer as never, present);
      owner.register(passthrough);
      const before = settings(renderer);
      if (stage === "capture")
        original.mockImplementationOnce(() => {
          renderer.setRenderTarget(renderer.getOutputRenderTarget());
          throw failure;
        });
      if (stage === "snapshot")
        original
          .mockImplementationOnce(() => {})
          .mockImplementationOnce(() => {
            throw failure;
          });
      if (stage === "display")
        original
          .mockImplementationOnce(() => {})
          .mockImplementationOnce(() => {})
          .mockImplementationOnce(() => {})
          .mockImplementationOnce(() => {
            throw failure;
          });
      expect(() => renderer.render(scene, camera)).toThrow(failure);
      expect(settings(renderer)).toEqual(before);
      expect(present).toHaveBeenCalledTimes(stage === "present" ? 1 : 0);
      owner.dispose();
    },
  );

  it.each(["render", "output"])(
    "leaves an explicit %s target with its owner",
    (kind) => {
      const renderer = rendererStub();
      const target = new THREE.RenderTarget(10, 10);
      if (kind === "render") renderer.setRenderTarget(target, 2, 3);
      else renderer.setOutputRenderTarget(target);
      const original = renderer.render;
      const originalClear = renderer.clear;
      const present = vi.fn();
      const owner = ownCanvasOutput(renderer as never, present);
      owner.register(passthrough);
      const before = settings(renderer);
      renderer.render(scene, camera);
      renderer.clear(false, true, false);
      expect(original).toHaveBeenCalledTimes(1);
      expect(originalClear).toHaveBeenCalledTimes(1);
      expect(settings(renderer)).toEqual(before);
      expect(present).not.toHaveBeenCalled();
      owner.dispose();
      target.dispose();
    },
  );

  it.each([false, true])(
    "clears retained output with conversion=%s",
    (converted) => {
      const renderer = rendererStub();
      renderer.toneMapping = THREE.NoToneMapping;
      renderer.outputColorSpace = converted
        ? THREE.SRGBColorSpace
        : THREE.LinearSRGBColorSpace;
      const clear = renderer.clear;
      const originalRender = renderer.render;
      const owner = ownCanvasOutput(renderer as never, vi.fn<() => void>());
      owner.register(passthrough);
      const before = settings(renderer);
      let image: THREE.RenderTarget;
      clear.mockImplementationOnce((color, depth, stencil) => {
        expect([color, depth, stencil]).toEqual([true, false, false]);
        const capture = renderer.getOutputRenderTarget();
        image = owner.image!;
        expect(capture).not.toBe(image);
        expect(capture).not.toBe(null);
        expect(renderer.getRenderTarget()).toBe(converted ? null : capture);
      });
      originalRender
        .mockImplementationOnce(() => {
          expect(renderer.getRenderTarget()).toBe(image);
        })
        .mockImplementationOnce(() => {
          expect(renderer.opaque).toBe(true);
          expect(renderer.getRenderTarget()).toBe(null);
          expect(renderer.getScissorTest()).toBe(false);
          expect(renderer.getViewport(new THREE.Vector4()).toArray()).toEqual([
            0, 0, 100, 80,
          ]);
        });
      renderer.clear(true, false, false);
      expect(clear).toHaveBeenCalledTimes(1);
      expect(settings(renderer)).toEqual(before);
      owner.dispose();
      expect(renderer.clear).toBe(clear);
    },
  );

  it("restores all state if an explicit default-output clear throws", () => {
    const renderer = rendererStub();
    const clear = renderer.clear;
    const present = vi.fn();
    const owner = ownCanvasOutput(renderer as never, present);
    owner.register(passthrough);
    const before = settings(renderer);
    clear.mockImplementationOnce(() => {
      renderer.setRenderTarget(renderer.getOutputRenderTarget());
      throw new Error("clear failed");
    });
    expect(() => renderer.clear()).toThrow("clear failed");
    expect(settings(renderer)).toEqual(before);
    expect(present).not.toHaveBeenCalled();
    owner.dispose();
  });

  it.each([[false, true], [true, true], [false, false], [true, false]])(
    "keeps overlay drawing scoped and restores state after failure=%s, clear=%s",
    (fail, clear) => {
      const renderer = rendererStub();
      const original = renderer.render;
      const present = vi.fn();
      const owner = ownCanvasOutput(renderer as never, present);
      const resource = { dispose: vi.fn() };
      const onError = vi.fn();
      owner.register({
        order: 0,
        create(context) {
          const target = context.createTarget();
          context.own(resource);
          return {
            compose(input) {
              context.render(scene, camera, target, { clear });
              return input.node;
            },
          };
        },
      }, onError);
      const before = settings(renderer);
      original
        .mockImplementationOnce(() => {
          renderer.setRenderTarget(renderer.getOutputRenderTarget());
        })
        .mockImplementationOnce(() => {
          expect(renderer.getRenderTarget()).toBe(owner.image);
        })
        .mockImplementationOnce(() => {
          expect(renderer.getRenderTarget()).not.toBe(owner.image);
          expect(renderer.getRenderTarget()).not.toBe(null);
          expect(renderer.getOutputRenderTarget()).toBe(null);
          expect(renderer.toneMapping).toBe(THREE.NoToneMapping);
          expect(renderer.outputColorSpace).toBe(THREE.LinearSRGBColorSpace);
          expect(renderer.getClearAlpha()).toBe(0);
          expect(renderer.autoClear).toBe(clear);
          expect(renderer.autoClearColor).toBe(true);
          expect(renderer.autoClearDepth).toBe(true);
          expect(renderer.autoClearStencil).toBe(true);
          expect(renderer.getClearColor(new THREE.Color()).toArray()).toEqual([
            0, 0, 0,
          ]);
          if (fail) throw new Error("auxiliary draw");
        });
      if (fail) {
        // The failure stays inside the frame: the scene still presents,
        // and the overlay is released and reported once.
        expect(() => renderer.render(scene, camera)).not.toThrow();
        expect(resource.dispose).toHaveBeenCalledTimes(1);
        expect(present).toHaveBeenCalledTimes(1);
        expect(settings(renderer)).toEqual(before);
        for (let frame = 0; frame < 3; frame++) renderer.render(scene, camera);
        expect(onError).toHaveBeenCalledOnce();
        expect(onError.mock.calls[0][0]).toHaveProperty("message", "auxiliary draw");
      } else renderer.render(scene, camera);
      expect(settings(renderer)).toEqual(before);
      expect(present).toHaveBeenCalledTimes(fail ? 4 : 1);
      if (!fail) expect(onError).not.toHaveBeenCalled();
      owner.dispose();
      expect(resource.dispose).toHaveBeenCalledTimes(1);
    },
  );

  it("installs once and disposes its resources once before the renderer", () => {
    const renderer = rendererStub();
    const originalRender = renderer.render;
    const originalClear = renderer.clear;
    const originalDispose = renderer.dispose;
    const disposeMaterial = vi.spyOn(THREE.NodeMaterial.prototype, "dispose");
    const owner = ownCanvasOutput(renderer as never, vi.fn<() => void>());
    expect(ownCanvasOutput(renderer as never, vi.fn<() => void>())).toBe(owner);
    owner.register(passthrough);
    renderer.render(scene, camera);
    const disposeImage = vi.fn();
    owner.image!.addEventListener("dispose", disposeImage);
    // Display + snapshot materials, and the overlay's composition material.
    originalDispose.mockImplementation(() => {
      expect(disposeImage).toHaveBeenCalledTimes(1);
      expect(disposeMaterial).toHaveBeenCalledTimes(3);
    });
    renderer.dispose();
    owner.dispose();
    expect(renderer.render).toBe(originalRender);
    expect(renderer.clear).toBe(originalClear);
    expect(renderer.dispose).toBe(originalDispose);
    expect(originalDispose).toHaveBeenCalledTimes(1);
    expect(disposeImage).toHaveBeenCalledTimes(1);
    expect(disposeMaterial).toHaveBeenCalledTimes(3);
    disposeMaterial.mockRestore();
  });
});

/** Records render targets constructed and disposed, and counts materials
 * constructed, from now until restore(). */
function allocations() {
  const created = new Set<THREE.RenderTarget>();
  const disposed = new Set<THREE.RenderTarget>();
  const prototype = THREE.RenderTarget.prototype as unknown as {
    _setTextureOptions(this: THREE.RenderTarget, ...args: unknown[]): void;
  };
  // Every RenderTarget constructor calls this exactly once.
  const setTextureOptions = prototype._setTextureOptions;
  const construct = vi
    .spyOn(prototype, "_setTextureOptions")
    .mockImplementation(function (this: THREE.RenderTarget, ...args) {
      created.add(this);
      return setTextureOptions.apply(this, args);
    });
  const dispose = THREE.RenderTarget.prototype.dispose;
  const release = vi
    .spyOn(THREE.RenderTarget.prototype, "dispose")
    .mockImplementation(function (this: THREE.RenderTarget) {
      disposed.add(this);
      return dispose.call(this);
    });
  // Material ids are a global counter; subtract our own probes.
  let probes = 0;
  const materialId = () => (probes++, (new THREE.Material() as THREE.Material & { id: number }).id);
  const start = materialId();
  return {
    created,
    disposed,
    materials: () => materialId() - start - (probes - 1),
    restore() {
      construct.mockRestore();
      release.mockRestore();
    },
  };
}

describe("Canvas output with no overlay (V2)", () => {
  afterEach(() => vi.restoreAllMocks());
  function install() {
    const renderer = rendererStub();
    const getCurrentTexture = vi.fn(() => ({ format: "rgba16float" }));
    renderer.getContext = () => ({ getCurrentTexture });
    const original = renderer.render;
    const originalClear = renderer.clear;
    const present = vi.fn();
    const counts = allocations();
    const owner = ownCanvasOutput(renderer as never, present);
    return {
      renderer,
      getCurrentTexture,
      original,
      originalClear,
      present,
      counts,
      owner,
    };
  }

  it("renders exactly like plain Three: no storage, no quads, one present per frame", () => {
    const { renderer, getCurrentTexture, original, originalClear, present, counts, owner } =
      install();
    const before = settings(renderer);
    const frames = 5;
    for (let frame = 0; frame < frames; frame++) renderer.render(scene, camera);
    // Main's contract: one render call with the caller's arguments, then one
    // present, and nothing else touches the renderer.
    expect(original).toHaveBeenCalledTimes(frames);
    for (const call of original.mock.calls) expect(call).toEqual([scene, camera]);
    expect(present).toHaveBeenCalledTimes(frames);
    expect(getCurrentTexture).not.toHaveBeenCalled();
    expect(counts.created.size).toBe(0);
    expect(counts.materials()).toBe(0);
    expect(owner.image).toBeUndefined();
    expect(settings(renderer)).toEqual(before);
    // A screen clear passes straight through and does not present (main).
    renderer.clear(true, false, true);
    expect(originalClear).toHaveBeenCalledTimes(1);
    expect(originalClear).toHaveBeenCalledWith(true, false, true);
    expect(original).toHaveBeenCalledTimes(frames);
    expect(present).toHaveBeenCalledTimes(frames);
    // An offscreen render passes through without presenting.
    const target = new THREE.RenderTarget(4, 4);
    renderer.setRenderTarget(target);
    renderer.render(scene, camera);
    renderer.setRenderTarget(null);
    expect(present).toHaveBeenCalledTimes(frames);
    owner.dispose();
    target.dispose();
    expect(counts.created).toEqual(new Set([target]));
    counts.restore();
  });

  it("allocates on the first overlay frame and releases after the last overlay leaves", async () => {
    const { renderer, getCurrentTexture, original, present, counts, owner } =
      install();
    renderer.render(scene, camera);
    const unregister = owner.register(passthrough);
    // Registration alone allocates nothing; the next frame does.
    expect(counts.created.size).toBe(0);
    expect(owner.image).toBeUndefined();
    original.mockClear();
    renderer.render(scene, camera);
    const image = owner.image!;
    expect(image).toBeDefined();
    // Capture, display image, and the overlay's own target.
    expect(counts.created.size).toBe(3);
    expect(original).toHaveBeenCalledTimes(4);
    expect(present).toHaveBeenCalledTimes(2);
    expect(getCurrentTexture).toHaveBeenCalledTimes(1);

    unregister();
    // Released at the end of the current task, not synchronously.
    expect(owner.image).toBe(image);
    await Promise.resolve();
    expect(owner.image).toBeUndefined();
    expect(counts.disposed).toEqual(counts.created);

    original.mockClear();
    renderer.render(scene, camera);
    expect(original).toHaveBeenCalledTimes(1);
    expect(original).toHaveBeenCalledWith(scene, camera);
    expect(present).toHaveBeenCalledTimes(3);
    expect(counts.created.size).toBe(3);

    // A second overlay session reallocates; precision is not queried again.
    owner.register(passthrough);
    renderer.render(scene, camera);
    expect(owner.image).not.toBe(image);
    expect(owner.image!.texture.type).toBe(THREE.HalfFloatType);
    expect(counts.created.size).toBe(6);
    expect(getCurrentTexture).toHaveBeenCalledTimes(1);
    expect(present).toHaveBeenCalledTimes(4);

    owner.dispose();
    expect(counts.disposed).toEqual(counts.created);
    counts.restore();
  });

  it("keeps storage when a commit replaces the only overlay", async () => {
    const { renderer, original, counts, owner } = install();
    const unregister = owner.register(passthrough);
    let capture: THREE.RenderTarget | null = null;
    original.mockImplementationOnce(() => {
      capture = renderer.getOutputRenderTarget();
    });
    renderer.render(scene, camera);
    const image = owner.image!;
    const released = vi.fn();
    image.addEventListener("dispose", released);
    capture!.addEventListener("dispose", released);
    unregister();
    owner.register({ ...passthrough });
    await Promise.resolve();
    renderer.render(scene, camera);
    expect(owner.image).toBe(image);
    expect(released).not.toHaveBeenCalled();
    // Only the replacement overlay's own target is new.
    expect(counts.created.size).toBe(4);
    owner.dispose();
    expect(released).toHaveBeenCalledTimes(2);
    expect(counts.disposed).toEqual(counts.created);
    counts.restore();
  });

  it("releases after the last overlay fails and returns to plain rendering", async () => {
    const { renderer, original, present, counts, owner } = install();
    const onError = vi.fn();
    owner.register(
      {
        order: 0,
        create: () => ({
          compose() {
            throw new Error("overlay failed");
          },
        }),
      },
      onError,
    );
    renderer.render(scene, camera);
    expect(onError).toHaveBeenCalledOnce();
    expect(present).toHaveBeenCalledTimes(1);
    await Promise.resolve();
    expect(owner.image).toBeUndefined();
    expect(counts.disposed).toEqual(counts.created);
    original.mockClear();
    renderer.render(scene, camera);
    expect(original).toHaveBeenCalledTimes(1);
    expect(present).toHaveBeenCalledTimes(2);
    owner.dispose();
    counts.restore();
  });

  it("disposes without allocating when no overlay ever rendered", () => {
    const { renderer, counts, owner } = install();
    renderer.render(scene, camera);
    owner.register(passthrough);
    owner.dispose();
    expect(counts.created.size).toBe(0);
    counts.restore();
  });
});

describe("Canvas presents once per frame whatever the gl factory does (V3)", () => {
  afterEach(() => vi.restoreAllMocks());
  // Shaped like RNCanvasContext: present() lives on the prototype.
  class Surface {
    constructor(readonly log: string[]) {}
    present() {
      this.log.push("present");
    }
  }
  type Stub = ReturnType<typeof rendererStub>;
  // The pre-overlay recipe: wrap render() and present after a screen render.
  function wrapToPresent(renderer: Stub, present: () => void) {
    const inner = renderer.render;
    renderer.render = ((s: THREE.Object3D, c: THREE.Camera) => {
      const result = inner.call(renderer, s, c);
      if (renderer.getRenderTarget() === null) present();
      return result;
    }) as Stub["render"];
  }
  const factories = {
    // (a) makeWebGPURenderer: the output owner is installed inside.
    builtIn: async (context: Surface, renderer: Stub) => {
      ownCanvasOutput(renderer as never, context);
      return renderer;
    },
    // (b) hand-written, per the old recipe.
    wrapsRender: async (context: Surface, renderer: Stub) => {
      wrapToPresent(renderer, () => context.present());
      return renderer;
    },
    // (b) hand-written, present captured before the first frame.
    wrapsRenderBound: async (context: Surface, renderer: Stub) => {
      wrapToPresent(renderer, context.present.bind(context));
      return renderer;
    },
    // (b) the old recipe applied on top of makeWebGPURenderer.
    wrapsBuiltIn: async (context: Surface, renderer: Stub) => {
      ownCanvasOutput(renderer as never, context);
      wrapToPresent(renderer, () => context.present());
      return renderer;
    },
    // (c) no present anywhere in the factory.
    plain: async (_context: Surface, renderer: Stub) => renderer,
  };

  async function mount(style: keyof typeof factories, overlays: number) {
    const log: string[] = [];
    const surface = new Surface(log);
    const renderer = rendererStub();
    // Label every real draw by where it lands.
    renderer.render.mockImplementation(() => {
      log.push(
        renderer.getOutputRenderTarget() !== null
          ? "capture"
          : renderer.getRenderTarget() !== null
            ? "offscreen"
            : "screen",
      );
    });
    const { output } = await createCanvasRenderer(
      surface as never,
      {} as never,
      ((context: Surface) => factories[style](context, renderer)) as never,
    );
    for (let i = 0; i < overlays; i++) output.register(passthrough);
    return { log, surface, renderer, output };
  }

  const styles = Object.keys(factories) as (keyof typeof factories)[];
  it.each(styles.flatMap((style) => [[style, 0] as const, [style, 1] as const]))(
    "%s factory, %i overlays: one present per frame, after the display pass",
    async (style, overlays) => {
      const { log, renderer, output } = await mount(style, overlays);
      const frame =
        overlays === 0
          ? ["screen", "present"]
          : ["capture", "offscreen", "offscreen", "screen", "present"];
      for (let i = 0; i < 3; i++) {
        log.length = 0;
        renderer.render(scene, camera);
        expect(log).toEqual(frame);
      }
      output.dispose();
    },
  );

  it("keeps an offscreen render silent and presents its screen composite once", async () => {
    const { log, renderer, output } = await mount("wrapsBuiltIn", 0);
    const target = new THREE.RenderTarget(4, 4);
    renderer.setRenderTarget(target);
    renderer.render(scene, camera);
    renderer.setRenderTarget(null);
    renderer.render(scene, camera);
    expect(log).toEqual(["offscreen", "screen", "present"]);
    output.dispose();
    target.dispose();
  });

  it("returns present() to the surface on dispose", async () => {
    const { log, surface, output } = await mount("wrapsRender", 0);
    expect(Object.hasOwn(surface, "present")).toBe(true);
    output.dispose();
    expect(Object.hasOwn(surface, "present")).toBe(false);
    surface.present();
    expect(log).toEqual(["present"]);
  });
});

describe("Canvas output owner survives install/dispose cycles (V4)", () => {
  afterEach(() => vi.restoreAllMocks());
  class Surface {
    constructor(readonly log: string[]) {}
    present() {
      this.log.push("present");
    }
  }
  type Stub = ReturnType<typeof rendererStub>;
  function labelled(log: string[]) {
    const renderer = rendererStub();
    renderer.render.mockImplementation(() => {
      log.push(
        renderer.getOutputRenderTarget() !== null
          ? "capture"
          : renderer.getRenderTarget() !== null
            ? "offscreen"
            : "screen",
      );
    });
    return renderer;
  }
  function wrapToPresent(renderer: Stub, present: () => void) {
    const inner = renderer.render;
    renderer.render = ((s: THREE.Object3D, c: THREE.Camera) => {
      const result = inner.call(renderer, s, c);
      if (renderer.getRenderTarget() === null) present();
      return result;
    }) as Stub["render"];
  }
  const plainFrame = ["screen", "present"];
  const overlayFrame = ["capture", "offscreen", "offscreen", "screen", "present"];
  function frames(log: string[], renderer: Stub, expected: string[]) {
    for (let i = 0; i < 3; i++) {
      log.length = 0;
      renderer.render(scene, camera);
      expect(log).toEqual(expected);
    }
  }

  // Mutant: claimPresent without claim counting (release always restores and
  // forgets the gate) -> the captured present() reaches the surface a second
  // time each frame after the re-install.
  it("StrictMode install -> dispose -> install: one present per frame, nothing leaks", async () => {
    const log: string[] = [];
    const surface = new Surface(log);
    const renderer = labelled(log);
    const counts = allocations();
    // The factory captures present() before any frame, per the old recipe.
    const { output } = await createCanvasRenderer(
      surface as never,
      {} as never,
      (async (context: Surface) => {
        wrapToPresent(renderer, context.present.bind(context));
        return renderer;
      }) as never,
    );
    // StrictMode's simulated unmount, before the first frame.
    output.dispose();
    output.dispose();
    expect(Object.hasOwn(surface, "present")).toBe(false);
    // ...and mount again on the same renderer and surface.
    const again = ownCanvasOutput(renderer as never, surface);
    expect(again).not.toBe(output);
    expect(ownCanvasOutput(renderer as never, surface)).toBe(again);
    frames(log, renderer, plainFrame);
    const unregister = again.register(passthrough);
    frames(log, renderer, overlayFrame);
    unregister();
    await Promise.resolve();
    frames(log, renderer, plainFrame);
    again.register(passthrough);
    frames(log, renderer, overlayFrame);
    renderer.dispose();
    renderer.dispose();
    expect(Object.hasOwn(surface, "present")).toBe(false);
    expect(counts.created.size).toBeGreaterThan(0);
    expect(counts.disposed).toEqual(counts.created);
    counts.restore();
  });

  it("dispose twice is a no-op and restores the renderer exactly", () => {
    const renderer = rendererStub();
    const { render, clear, dispose } = renderer;
    const counts = allocations();
    for (let cycle = 0; cycle < 3; cycle++) {
      const present = vi.fn();
      const owner = ownCanvasOutput(renderer as never, present);
      owner.register(passthrough);
      renderer.render(scene, camera);
      expect(present).toHaveBeenCalledTimes(1);
      owner.dispose();
      owner.dispose();
      expect(renderer.render).toBe(render);
      expect(renderer.clear).toBe(clear);
      expect(renderer.dispose).toBe(dispose);
      expect(counts.disposed).toEqual(counts.created);
    }
    // Capture, display image, and the overlay's target, once per cycle.
    expect(counts.created.size).toBe(3 * 3);
    expect(dispose).not.toHaveBeenCalled();
    counts.restore();
  });

  // Mutant: dispose() restores renderer.render unconditionally -> the
  // factory's wrapper is dropped and the surface never presents again.
  it("keeps a wrapper installed after it and never double-wraps on re-install", async () => {
    const log: string[] = [];
    const surface = new Surface(log);
    const renderer = labelled(log);
    const { output } = await createCanvasRenderer(
      surface as never,
      {} as never,
      (async (context: Surface) => {
        ownCanvasOutput(renderer as never, context);
        wrapToPresent(renderer, () => context.present());
        return renderer;
      }) as never,
    );
    const factoryRender = renderer.render;
    output.dispose();
    // The factory's own wrapper stays; the disposed owner inside it passes
    // straight through, so plain Three plus the factory's present remains.
    expect(renderer.render).toBe(factoryRender);
    frames(log, renderer, plainFrame);
    const again = ownCanvasOutput(renderer as never, surface);
    frames(log, renderer, plainFrame);
    again.register(passthrough);
    frames(log, renderer, overlayFrame);
    again.dispose();
    expect(renderer.render).toBe(factoryRender);
  });

  // Mutant: same as the StrictMode case. The first renderer's teardown hands
  // present() back to the surface while the second renderer still owns it.
  it("overlapping renderers on one surface: tearing down the first keeps the second's gate", async () => {
    const log: string[] = [];
    const surface = new Surface(log);
    const wrapping = (renderer: Stub) =>
      (async (context: Surface) => {
        wrapToPresent(renderer, () => context.present());
        return renderer;
      }) as never;
    const first = labelled(log);
    await createCanvasRenderer(surface as never, {} as never, wrapping(first));
    const second = labelled(log);
    const { output } = await createCanvasRenderer(
      surface as never,
      {} as never,
      wrapping(second),
    );
    first.dispose();
    frames(log, second, plainFrame);
    output.register(passthrough);
    frames(log, second, overlayFrame);
    second.dispose();
    expect(Object.hasOwn(surface, "present")).toBe(false);
  });

  it("a factory that throws hands present() back to the surface", async () => {
    const surface = new Surface([]);
    await expect(
      createCanvasRenderer(surface as never, {} as never, (async () => {
        throw new Error("no adapter");
      }) as never),
    ).rejects.toThrow("no adapter");
    expect(Object.hasOwn(surface, "present")).toBe(false);
  });

  // Mutant: a module-local registry -> the reloaded module wraps render() a
  // second time and its hook cannot find the running Canvas's owner.
  it("a hot-reloaded module finds the running owner instead of wrapping again", async () => {
    const renderer = rendererStub();
    const owner = ownCanvasOutput(renderer as never, vi.fn<() => void>());
    const wrapped = renderer.render;
    vi.resetModules();
    const reloaded = await import("./canvas-output");
    expect(reloaded.canvasOutputFor(renderer as never)).toBe(owner);
    expect(reloaded.ownCanvasOutput(renderer as never, vi.fn<() => void>())).toBe(owner);
    expect(renderer.render).toBe(wrapped);
    owner.dispose();
    expect(reloaded.canvasOutputFor(renderer as never)).toBeUndefined();
  });
});
