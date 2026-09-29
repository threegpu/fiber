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
  it("releases targets once and rejects foreign, inactive, and repeated releases", () => {
    const owner = createCanvasOverlays(vi.fn());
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
    const owner = createCanvasOverlays(draw);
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
    const owner = createCanvasOverlays(draw);
    expect(owner.compose(image(), THREE.UnsignedByteType)).toBe(node);
    expect(draw).not.toHaveBeenCalled();
    owner.dispose();
  });

  it("composes ascending orders, ties by registration, and passes each completed output onward", () => {
    const draw = vi.fn();
    const owner = createCanvasOverlays(draw);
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

  it("runs setup once, resizes owned targets before callbacks, and disposes once", () => {
    const owner = createCanvasOverlays(vi.fn());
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
    "releases a failed %s registration and allows the next frame",
    (stage) => {
      const failure = new Error(stage);
      const draw = vi.fn(() => {
        if (stage === "draw") throw failure;
      });
      const owner = createCanvasOverlays(draw);
      const disposed = vi.fn();
      let target!: THREE.RenderTarget;
      const targetDisposed = vi.fn();
      owner.register({
        order: 0,
        create: (ctx) => {
          target = ctx.createTarget();
          target.addEventListener("dispose", targetDisposed);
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
      });
      expect(() => owner.compose(image(), THREE.UnsignedByteType)).toThrow(
        failure,
      );
      expect(disposed).toHaveBeenCalledTimes(1);
      expect(targetDisposed).toHaveBeenCalledTimes(1);
      expect(owner.compose(image(), THREE.UnsignedByteType)).toBe(node);
      owner.dispose();
      expect(disposed).toHaveBeenCalledTimes(1);
    },
  );

  it("permits only owned offscreen targets and rejects registration changes during composition", () => {
    const draw = vi.fn();
    const owner = createCanvasOverlays(draw);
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
    const owner = createCanvasOverlays(vi.fn());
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
    const live = createCanvasOverlays(vi.fn());
    expect(() =>
      live.register({ order: NaN, create: () => ({ compose: () => node }) }),
    ).toThrow("finite");
    live.dispose();
  });
});
