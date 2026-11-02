import { inputStub } from "../test/input-stub";
import { describe, expect, it, vi } from "vitest";
import * as THREE from "three/webgpu";
import { vec4 } from "three/tsl";
import { createCanvasOverlays } from "./canvas-overlay-owner";
import type {
  CanvasOverlayContext,
  CanvasOverlayImage,
} from "./canvas-overlay";

const node = vec4(0.2, 0.4, 0.6, 0.5);
function image(width = 100, height = 80, dpr = 2): CanvasOverlayImage {
  return Object.freeze({
    node,
    width,
    height,
    dpr,
    colorSpace: THREE.NoColorSpace,
    alpha: "premultiplied",
  });
}

describe("Canvas ordered overlays", () => {
  it("exposes the same input during create and from a later input listener", () => {
    const input = inputStub();
    const owner = createCanvasOverlays(vi.fn(), input);
    const errors = vi.fn(), received = vi.fn(); let context!: CanvasOverlayContext;
    owner.register({ order: 0, create(ctx) {
      context = ctx; expect(ctx.input).toBe(input);
      const listener = (event: Event) => { received(event, ctx.input, ctx.input.clientWidth); };
      ctx.input.addEventListener("pointerdown", listener);
      return { compose: (image) => image.node, dispose() { ctx.input.removeEventListener("pointerdown", listener); } };
    } }, errors);
    owner.compose(image(), THREE.UnsignedByteType);
    expect(errors).not.toHaveBeenCalled(); expect(context.input).toBe(input);
    input.clientWidth = 240; const event = new Event("pointerdown"); input.dispatchEvent(event);
    expect(received).toHaveBeenCalledExactlyOnceWith(event, input, 240);
    owner.dispose(); input.dispatchEvent(new Event("pointerdown")); expect(received).toHaveBeenCalledOnce();
  });

  it("releases targets once and rejects foreign, inactive, and repeated releases", () => {
    const owner = createCanvasOverlays(vi.fn(), inputStub());
    const disposed = vi.fn(), resized = vi.fn();
    const foreign = new THREE.RenderTarget(1, 1);
    let context!: CanvasOverlayContext, target!: THREE.RenderTarget;
    owner.register({ order: 0, create(ctx) {
      context = ctx; target = ctx.createTarget();
      target.addEventListener("dispose", disposed);
      target.setSize = resized;
      return { compose(input) {
        expect(() => ctx.releaseTarget(foreign)).toThrow("own live target");
        if (!disposed.mock.calls.length) ctx.releaseTarget(target);
        expect(() => ctx.releaseTarget(target)).toThrow("own live target");
        return input.node;
      } };
    } });
    owner.compose(image(), THREE.HalfFloatType);
    expect(disposed).toHaveBeenCalledOnce();
    expect(resized).toHaveBeenCalledOnce();
    expect(() => context.releaseTarget(target)).toThrow("outside its callback");
    owner.compose(image(120, 90), THREE.HalfFloatType);
    expect(resized).toHaveBeenCalledOnce();
    owner.dispose(); foreign.dispose();
    expect(disposed).toHaveBeenCalledOnce();
  });
  it("forwards clear:false for sequential paint and defaults to clearing", () => {
    const draw = vi.fn();
    const owner = createCanvasOverlays(draw, inputStub());
    const scene = new THREE.Scene(), camera = new THREE.Camera();
    let target!: THREE.RenderTarget;
    owner.register({ order: 0, create(context) {
      target = context.createTarget();
      return { compose(input) {
        context.render(scene, camera, target);
        context.render(scene, camera, target, { clear: false });
        return input.node;
      } };
    } });
    owner.compose(image(), THREE.UnsignedByteType);
    expect(draw.mock.calls[0]).toEqual([scene, camera, target, undefined]);
    expect(draw.mock.calls[1]).toEqual([scene, camera, target, { clear: false }]);
    owner.dispose();
  });
  it("returns the unchanged completed image without drawing when empty", () => {
    const draw = vi.fn();
    const owner = createCanvasOverlays(draw, inputStub());
    expect(owner.compose(image(), THREE.UnsignedByteType)).toBe(node);
    expect(draw).not.toHaveBeenCalled();
    owner.dispose();
  });

  it("composes ascending orders, ties by registration, and passes each completed output onward", () => {
    const draw = vi.fn();
    const owner = createCanvasOverlays(draw, inputStub());
    const calls: string[] = [];
    const inputs: THREE.Node[] = [];
    for (const [name, order] of [
      ["last", 5],
      ["first", -1],
      ["tie", -1],
    ] as const) {
      owner.register({
        order,
        create: () => ({
          compose: (input) => {
            calls.push(name);
            inputs.push(input.node);
            expect(input).toMatchObject({
              width: 100,
              height: 80,
              dpr: 2,
              colorSpace: THREE.NoColorSpace,
              alpha: "premultiplied",
            });
            expect(Object.isFrozen(input)).toBe(true);
            return input.node;
          },
        }),
      });
    }
    const result = owner.compose(image(), THREE.UnsignedByteType);
    expect(calls).toEqual(["first", "tie", "last"]);
    expect(inputs[0]).toBe(node);
    expect((inputs[1] as THREE.TextureNode).value).toBe(
      draw.mock.calls[0][2].texture,
    );
    expect((inputs[2] as THREE.TextureNode).value).toBe(
      draw.mock.calls[1][2].texture,
    );
    expect((result as THREE.TextureNode).value).toBe(
      draw.mock.calls[2][2].texture,
    );
    owner.dispose();
  });

  // Mutant: ignore `slot` (every registration appends) -> A re-registered
  // paints after B.
  it("keeps a slot's first position among equal orders across re-registration", () => {
    const owner = createCanvasOverlays(vi.fn(), inputStub());
    const calls: string[] = [];
    const overlay = (name: string, order = 0) => ({
      order,
      create: () => ({
        compose: (input: CanvasOverlayImage) => {
          calls.push(name);
          return input.node;
        },
      }),
    });
    const paint = () => {
      calls.length = 0;
      owner.compose(image(), THREE.UnsignedByteType);
      return calls.slice();
    };
    const a = {},
      b = {};
    let unregisterA = owner.register(overlay("A"), undefined, a);
    owner.register(overlay("B"), undefined, b);
    expect(paint()).toEqual(["A", "B"]);
    // The same component replaces its declaration: A keeps its place.
    unregisterA();
    unregisterA = owner.register(overlay("A2"), undefined, a);
    expect(paint()).toEqual(["A2", "B"]);
    // A new component and a slotless registration go last.
    owner.register(overlay("C"), undefined, {});
    owner.register(overlay("D"));
    expect(paint()).toEqual(["A2", "B", "C", "D"]);
    // Explicit order still dominates the slot.
    unregisterA();
    owner.register(overlay("A3", 1), undefined, a);
    owner.register(overlay("E", -1), undefined, {});
    expect(paint()).toEqual(["E", "B", "C", "D", "A3"]);
    owner.dispose();
  });

  it("runs setup once, resizes owned targets before callbacks, and disposes once", () => {
    const owner = createCanvasOverlays(vi.fn(), inputStub());
    let context!: CanvasOverlayContext;
    let target!: THREE.RenderTarget;
    const custom = { dispose: vi.fn() };
    const resized = vi.fn((size) =>
      expect([target.width, target.height]).toEqual([size.width, size.height]),
    );
    const dispose = vi.fn();
    const create = vi.fn((ctx: CanvasOverlayContext) => {
      context = ctx;
      expect(Object.keys(ctx).sort()).toEqual([
        "createTarget",
        "input",
        "own",
        "releaseTarget",
        "render",
      ]);
      target = ctx.createTarget({ depthBuffer: true });
      ctx.own(custom);
      ctx.own(custom); // Repeated ownership still disposes once.
      return {
        resize: resized,
        compose: (input: CanvasOverlayImage) => input.node,
        dispose,
      };
    });
    const unregister = owner.register({ order: 0, create });
    expect(create).not.toHaveBeenCalled();
    owner.compose(image(), THREE.HalfFloatType);
    const targetDisposed = vi.fn();
    target.addEventListener("dispose", targetDisposed);
    owner.compose(image(), THREE.HalfFloatType);
    owner.compose(image(120, 90, 1.5), THREE.HalfFloatType);
    owner.compose(image(120, 90, 2), THREE.HalfFloatType);
    expect(create).toHaveBeenCalledTimes(1);
    expect(resized).toHaveBeenCalledTimes(3);
    expect(target.texture.colorSpace).toBe(THREE.NoColorSpace);
    expect(target.texture.type).toBe(THREE.HalfFloatType);
    expect(() => context.own({ dispose() {} })).toThrow("outside its callback");
    expect(() => context.createTarget()).toThrow("outside its callback");
    unregister();
    unregister();
    owner.dispose();
    expect(dispose).toHaveBeenCalledTimes(1);
    expect(custom.dispose).toHaveBeenCalledTimes(1);
    // Resize itself disposes the target's old backing storage once.
    expect(targetDisposed).toHaveBeenCalledTimes(2);
    expect(() =>
      context.render(new THREE.Scene(), new THREE.Camera(), target),
    ).toThrow("outside its callback");
  });

  it.each(["setup", "resize", "compose", "draw"])(
    "contains a failed %s overlay: other overlays and later frames keep rendering",
    (stage) => {
      const failure = new Error(stage);
      let draws = 0;
      const draw = vi.fn((..._args: any[]) => {
        // The failing overlay has order 0, so it issues the first draw.
        if (stage === "draw" && draws++ === 0) throw failure;
      });
      const owner = createCanvasOverlays(draw, inputStub());
      const disposed = vi.fn();
      const targetDisposed = vi.fn();
      const onError = vi.fn();
      const goodInputs: THREE.Node[] = [];
      owner.register(
        {
          order: 0,
          create: (ctx) => {
            ctx.createTarget().addEventListener("dispose", targetDisposed);
            ctx.own({ dispose: disposed });
            if (stage === "setup") throw failure;
            return {
              resize() {
                if (stage === "resize") throw failure;
              },
              compose(input) {
                if (stage === "compose") throw failure;
                return input.node;
              },
            };
          },
        },
        onError,
      );
      owner.register({
        order: 1,
        create: () => ({
          compose: (input) => (goodInputs.push(input.node), input.node),
        }),
      });
      const frames = 5;
      for (let frame = 0; frame < frames; frame++) {
        const result = owner.compose(image(), THREE.UnsignedByteType);
        // The good overlay's output is displayed on every frame, including
        // the failing one; it receives the base image, not the dead stage.
        expect((result as THREE.TextureNode).value).toBe(
          draw.mock.calls.at(-1)![2].texture,
        );
      }
      expect(goodInputs).toEqual(Array(frames).fill(node));
      expect(onError).toHaveBeenCalledTimes(1);
      expect(onError).toHaveBeenCalledWith(failure);
      expect(disposed).toHaveBeenCalledTimes(1);
      expect(targetDisposed).toHaveBeenCalledTimes(1);
      owner.dispose();
      expect(disposed).toHaveBeenCalledTimes(1);
      expect(targetDisposed).toHaveBeenCalledTimes(1);
    },
  );

  it("reports after composition so a failed overlay can register again and render", () => {
    const draw = vi.fn();
    const owner = createCanvasOverlays(draw, inputStub());
    const recovered = vi.fn((input: CanvasOverlayImage) => input.node);
    const bad = {
      order: 0,
      create: () => ({
        compose(): THREE.Node {
          throw new Error('D3 font lacks glyph "→" (U+2192)');
        },
      }),
    };
    const onError = vi.fn(() => {
      owner.register({ order: 0, create: () => ({ compose: recovered }) });
    });
    owner.register(bad, onError);
    expect(owner.compose(image(), THREE.UnsignedByteType)).toBe(node);
    expect(onError).toHaveBeenCalledWith(
      expect.objectContaining({ message: 'D3 font lacks glyph "→" (U+2192)' }),
    );
    const result = owner.compose(image(), THREE.UnsignedByteType);
    expect(recovered).toHaveBeenCalledOnce();
    expect((result as THREE.TextureNode).value).toBe(
      draw.mock.calls.at(-1)![2].texture,
    );
    // The same declaration may also register again directly.
    const again = vi.fn();
    owner.register(bad, again);
    owner.compose(image(), THREE.UnsignedByteType);
    owner.compose(image(), THREE.UnsignedByteType);
    expect(again).toHaveBeenCalledOnce();
    expect(onError).toHaveBeenCalledOnce();
    expect(recovered).toHaveBeenCalledTimes(3);
    owner.dispose();
  });

  it("aggregates cleanup failure into the single report and defaults to console.error", () => {
    const owner = createCanvasOverlays(vi.fn(), inputStub());
    const failure = new Error("compose");
    const onError = vi.fn();
    const failing = (dispose: () => void) => ({
      order: 0,
      create: () => ({
        compose(): THREE.Node {
          throw failure;
        },
        dispose,
      }),
    });
    owner.register(failing(() => { throw new Error("cleanup"); }), onError);
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    owner.register(failing(() => {}));
    owner.compose(image(), THREE.UnsignedByteType);
    owner.compose(image(), THREE.UnsignedByteType);
    expect(onError).toHaveBeenCalledOnce();
    const [reported] = onError.mock.calls[0] as unknown as [AggregateError];
    expect(reported).toBeInstanceOf(AggregateError);
    expect(reported.errors[0]).toBe(failure);
    expect(logged).toHaveBeenCalledOnce();
    expect(logged.mock.calls[0]).toContain(failure);
    logged.mockRestore();
    owner.dispose();
  });

  it("permits only owned offscreen targets and rejects registration changes during composition", () => {
    const draw = vi.fn();
    const owner = createCanvasOverlays(draw, inputStub());
    const foreign = new THREE.RenderTarget();
    let unregister!: () => void;
    unregister = owner.register({
      order: 0,
      create: (context) => {
        const target = context.createTarget();
        return {
          compose(input) {
            expect(() =>
              context.render(new THREE.Scene(), new THREE.Camera(), foreign),
            ).toThrow("own target");
            expect(() =>
              owner.register({
                order: 0,
                create: () => ({ compose: () => node }),
              }),
            ).toThrow("frame boundary");
            expect(() => unregister()).toThrow("frame boundary");
            context.render(new THREE.Scene(), new THREE.Camera(), target);
            return input.node;
          },
        };
      },
    });
    owner.compose(image(), THREE.UnsignedByteType);
    expect(draw).toHaveBeenCalledTimes(2);
    unregister();
    owner.dispose();
    foreign.dispose();
  });

  it("finishes all cleanup after dispose errors and rejects dead or invalid registrations", () => {
    const owner = createCanvasOverlays(vi.fn(), inputStub());
    const disposed = vi.fn();
    owner.register({
      order: 0,
      create: (ctx) => {
        ctx.own({ dispose: disposed });
        ctx.own({
          dispose: () => {
            throw new Error("resource");
          },
        });
        return {
          compose: (input) => input.node,
          dispose: () => {
            throw new Error("pass");
          },
        };
      },
    });
    owner.compose(image(), THREE.UnsignedByteType);
    expect(() => owner.dispose()).toThrow(AggregateError);
    expect(disposed).toHaveBeenCalledTimes(1);
    owner.dispose();
    expect(() =>
      owner.register({ order: 0, create: () => ({ compose: () => node }) }),
    ).toThrow("live frame boundary");
    const live = createCanvasOverlays(vi.fn(), inputStub());
    expect(() =>
      live.register({ order: NaN, create: () => ({ compose: () => node }) }),
    ).toThrow("finite");
    live.dispose();
  });
});
