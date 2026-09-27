import * as React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { select } from "d3-selection";
import "d3-transition";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { D3 } from "./D3";
import type { GpuElement } from "./gpu-document";

const fiber = vi.hoisted(() => {
  const state = { camera: null, set: vi.fn(), get: () => state };
  return { state, frames: new Set<() => void>() };
});

// Exercise React's real commit/Strict Mode lifecycle without a GPU renderer.
vi.mock("@react-three/fiber", async () => {
  const { useEffect } = await import("react");
  return {
    useThree: (selector: (state: typeof fiber.state) => unknown) => selector(fiber.state),
    useFrame: (callback: (state: never) => void) => useEffect(() => {
      const frame = () => callback(fiber.state as never);
      fiber.frames.add(frame);
      return () => { fiber.frames.delete(frame); };
    }, [callback]),
  };
});

beforeAll(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
});

let renderer: ReactTestRenderer | undefined;
afterEach(() => {
  act(() => { renderer?.unmount(); });
  renderer = undefined;
  vi.restoreAllMocks();
});

function scheduled(node: GpuElement): boolean {
  return "__transition" in node;
}

describe("D3 draw lifecycle", () => {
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
    expect(renderer!.root.findAllByType("primitive").flatMap((node) => node.props.object.children.map((mesh: { count: number }) => mesh.count))).toEqual([1]);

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
    const mesh = renderer!.root.findAllByType("primitive")[0].props.object.children[0];
    expect(mesh.instanceMatrix.array[12]).toBe(-50);
    await finished;
    act(() => { for (const frame of fiber.frames) frame(); });
    expect(circle!.getAttribute("cx")).toBe("20");
    expect(mesh.instanceMatrix.array[12]).toBe(-30);
  });

  it.each(["line", "path", "text"])("rejects unsupported %s output and cleans up draw work", (tag) => {
    const cleanup = vi.fn();
    const draw = (svg: GpuElement) => {
      select(svg as unknown as Element).append("g").append(tag);
      return cleanup;
    };

    expect(() => act(() => { renderer = create(<D3 width={100} height={100} draw={draw} />); }))
      .toThrow(`SVG ${tag} is not supported in @react-native-three/d3. Use circle, ellipse, or rect marks inside g groups`);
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
});
