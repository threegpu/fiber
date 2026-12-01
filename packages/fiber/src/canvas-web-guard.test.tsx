import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import React from "react";
import { act, create } from "react-test-renderer";
import * as THREE from "three/webgpu";
import { ownCanvasOutput } from "./canvas-output";
import { rendererStub } from "../test/renderer-stub";
import { Canvas } from "./Canvas.web";

const mocks = vi.hoisted(() => ({
  capturedGl: undefined as unknown,
  onConstruct: null as null | ((opts?: Record<string, unknown>) => unknown),
}));

vi.mock("@react-three/fiber", () => ({
  Canvas: ({ gl, children }: { gl?: unknown; children?: React.ReactNode }) => {
    mocks.capturedGl = gl;
    return children ?? null;
  },
}));

vi.mock("three/webgpu", async (importOriginal) => {
  const actual = await importOriginal<typeof import("three/webgpu")>();
  return {
    ...actual,
    WebGPURenderer: function MockWebGPURenderer(opts?: Record<string, unknown>) {
      if (mocks.onConstruct) return mocks.onConstruct(opts);
      return new actual.WebGPURenderer(opts as never);
    },
  };
});

beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});

afterEach(() => {
  mocks.capturedGl = undefined;
  mocks.onConstruct = null;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("Canvas.web WebGPU-only guards", () => {
  it("keeps gl option objects on the WebGPURenderer factory instead of passing them to R3F's WebGL path", async () => {
    const received: Record<string, unknown>[] = [];
    const fakeRenderer = {
      init: vi.fn(async () => {}),
      dispose: vi.fn(),
      backend: { isWebGPUBackend: true },
    };
    vi.stubGlobal("navigator", { gpu: {} });
    mocks.onConstruct = (opts) => {
      received.push(opts ?? {});
      return fakeRenderer;
    };

    await act(async () => {
      create(<Canvas gl={{ antialias: false, alpha: true }} />);
    });

    expect(typeof mocks.capturedGl).toBe("function");
    const canvas = {} as HTMLCanvasElement;
    const renderer = await (mocks.capturedGl as (p: { canvas: HTMLCanvasElement }) => Promise<unknown>)({ canvas });
    expect(renderer).toBe(fakeRenderer);
    expect(received).toHaveLength(1);
    expect(received[0]).toMatchObject({ canvas, antialias: false, alpha: true, forceWebGL: false });
  });

  it("throws a clear WebGPU-unavailable error when navigator.gpu is absent", async () => {
    vi.stubGlobal("navigator", {});
    await act(async () => {
      create(<Canvas />);
    });

    expect(typeof mocks.capturedGl).toBe("function");
    await expect(
      (mocks.capturedGl as (p: { canvas: HTMLCanvasElement }) => Promise<unknown>)({ canvas: {} as HTMLCanvasElement }),
    ).rejects.toThrow(/WebGPU is unavailable/i);
  });

  it("disposes and throws when WebGPURenderer falls back to a non-WebGPU backend", async () => {
    const fakeRenderer = {
      init: vi.fn(async () => {}),
      dispose: vi.fn(),
      backend: { isWebGPUBackend: false },
    };
    vi.stubGlobal("navigator", { gpu: {} });
    mocks.onConstruct = () => fakeRenderer;

    await act(async () => {
      create(<Canvas />);
    });

    await expect(
      (mocks.capturedGl as (p: { canvas: HTMLCanvasElement }) => Promise<unknown>)({ canvas: {} as HTMLCanvasElement }),
    ).rejects.toThrow(/non-WebGPU backend/i);
    expect(fakeRenderer.dispose).toHaveBeenCalledTimes(1);
  });

  it("passes an explicit renderer instance straight through", async () => {
    const instance = { render: vi.fn() };
    await act(async () => {
      create(<Canvas gl={instance as never} />);
    });
    expect(mocks.capturedGl).toBe(instance);
  });

  it("throws a clear error from ownCanvasOutput when getCurrentTexture is unavailable (WebGL context)", () => {
    const stub = rendererStub();
    stub.getContext = (() => ({})) as never;
    const owner = ownCanvasOutput(stub as never, () => {});
    owner.register({
      order: 0,
      create: () => ({ compose: (input) => input.node }),
    });
    expect(() => stub.render(new THREE.Scene(), new THREE.PerspectiveCamera())).toThrow(
      /WebGPU renderer context/i,
    );
    owner.dispose();
  });
});
