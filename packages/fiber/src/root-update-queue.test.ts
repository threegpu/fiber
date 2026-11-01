import { afterEach, describe, expect, it, vi } from "vitest";
import { _roots, createRoot } from "@react-three/fiber";
import { OrthographicCamera, PerspectiveCamera } from "three/webgpu";
import { createRootUpdateQueue } from "./root-update-queue";

const canvases: HTMLCanvasElement[] = [];
afterEach(() => { for (const canvas of canvases.splice(0)) _roots.delete(canvas); });
function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => { resolve = done; });
  return { promise, resolve };
}

describe("native root updates", () => {
  it.each([false, true])("overlapping startup keeps the %s camera sized to the current layout", async (orthographic) => {
    const canvas = {} as HTMLCanvasElement; canvases.push(canvas);
    const root = createRoot(canvas);
    const gate = deferred();
    const renderer = { render: vi.fn(), setPixelRatio: vi.fn(), setSize: vi.fn(), domElement: canvas };
    const factory = vi.fn(async () => { await gate.promise; return renderer as never; });
    // Share one renderer, as Canvas already does. That alone leaves R3F's
    // overlapping configure calls free to replace the camera after resizing.
    const shared = factory();
    const options = { gl: () => shared, orthographic, frameloop: "never" as const, dpr: 3,
      camera: { position: [0, 0, 4] as [number, number, number] },
      size: { width: 360, height: 690, top: 0, left: 0 } };
    const run = createRootUpdateQueue(() => root);
    const updates = [run(root, async () => { await root.configure(options); }),
      run(root, async () => { await root.configure(options); })];
    gate.resolve(); await Promise.all(updates);
    const state = _roots.get(canvas)!.store.getState();
    expect(factory).toHaveBeenCalledTimes(1);
    expect(state.gl).toBe(renderer);
    expect(state.size.width).toBe(360);
    expect(state.camera.projectionMatrix.elements.every(Number.isFinite)).toBe(true);
    if (orthographic) {
      const camera = state.camera as OrthographicCamera;
      expect([camera.left, camera.right, camera.top, camera.bottom]).toEqual([-180, 180, 345, -345]);
    } else expect((state.camera as PerspectiveCamera).aspect).toBeCloseTo(360 / 690);
    await run(root, async () => { await root.configure({ ...options, size: { ...options.size, width: 400 } }); });
    const resized = _roots.get(canvas)!.store.getState();
    expect(resized.camera).toBe(state.camera);
    expect(resized.size.width).toBe(400);
    if (orthographic) expect((resized.camera as OrthographicCamera).right).toBe(200);
    else expect((resized.camera as PerspectiveCamera).aspect).toBeCloseTo(400 / 690);
  });

  it("finishes the first update before the next starts", async () => {
    const root = {}, gate = deferred(), order: string[] = [];
    const run = createRootUpdateQueue(() => root);
    const first = run(root, async () => { order.push("first start"); await gate.promise; order.push("first end"); });
    const second = run(root, async () => { order.push("second"); });
    await Promise.resolve(); expect(order).toEqual(["first start"]);
    gate.resolve(); await Promise.all([first, second]);
    expect(order).toEqual(["first start", "first end", "second"]);
  });

  it("skips queued work for an unmounted root", async () => {
    const root = {}, gate = deferred(); let current: object | null = root;
    const run = createRootUpdateQueue(() => current), later = vi.fn(async () => {});
    const first = run(root, () => gate.promise), second = run(root, later);
    await Promise.resolve(); current = null; gate.resolve();
    await Promise.all([first, second]); expect(later).not.toHaveBeenCalled();
  });

  it("reports a failure without poisoning subsequent updates", async () => {
    const root = {}, error = new Error("configure failed"), later = vi.fn(async () => {});
    const run = createRootUpdateQueue(() => root);
    const first = run(root, async () => { throw error; }), second = run(root, later);
    await expect(first).rejects.toBe(error);
    await second; expect(later).toHaveBeenCalledOnce();
  });
});
