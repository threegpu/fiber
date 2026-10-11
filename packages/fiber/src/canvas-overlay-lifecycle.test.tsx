import { RefreshRuntime } from "../test/refresh-hook";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import React, { Activity, StrictMode, useMemo } from "react";
import { act, create } from "react-test-renderer";
import * as THREE from "three/webgpu";
import { rendererStub } from "../test/renderer-stub";
import { fake } from "../test/fake-r3f";
import { canvasOutputFor } from "./canvas-output";
import { useCanvasOverlay } from "./canvas-overlay";
import { Canvas } from "./Canvas.web";

// The real web Canvas, hook, and output owner. Only R3F is replaced; see
// test/fake-r3f.tsx for the lifecycle it keeps.
vi.mock("@react-three/fiber", () => import("../test/fake-r3f"));

beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});
afterEach(() => vi.restoreAllMocks());

const camera = new THREE.PerspectiveCamera();

/** Two equal-order charts in our Canvas, recording paint order per frame. */
function charts() {
  const renderer = rendererStub();
  fake.renderer = renderer;
  const paints: string[] = [];
  const created = { A: 0, B: 0 };
  const disposed = { A: 0, B: 0 };
  function Chart({ name, revision }: { name: "A" | "B"; revision: number }) {
    useCanvasOverlay(
      useMemo(
        () => ({
          order: 0,
          create: () => {
            created[name]++;
            return {
              compose: (input: { node: THREE.Node }) => {
                paints.push(name);
                return input.node;
              },
              dispose: () => {
                disposed[name]++;
              },
            };
          },
        }),
        [name, revision],
      ),
    );
    return null;
  }
  const scene = (revision: number) => (
    <Canvas>
      <Chart name="A" revision={revision} />
      <Chart name="B" revision={0} />
    </Canvas>
  );
  const frame = () => {
    paints.length = 0;
    act(() => {
      renderer.render(scene3, camera);
    });
    return paints.slice();
  };
  const owned = () => canvasOutputFor(renderer as never) !== undefined;
  // Nothing leaks: unmounting Canvas disposes the owner, every pass created
  // was disposed, and the renderer is plain again.
  const unmounted = async () => {
    await Promise.resolve();
    expect(owned()).toBe(false);
    expect(created.A).toBeGreaterThan(1);
    expect(disposed).toEqual(created);
    expect(renderer.render).toBe(render);
  };
  const render = renderer.render;
  return { renderer, scene, frame, owned, unmounted, Chart, created };
}
const scene3 = new THREE.Scene();

describe("useCanvasOverlay inside our web Canvas (V4)", () => {
  // Mutant: the hook passes no slot -> the re-registered A paints after B.
  // (StrictMode and hide/show alone keep a working owner even on the pre-V4
  // Canvas: R3F remounts its root on show and onCreated installs again.)
  it("StrictMode, re-registration, and Activity hide/show: working owner, stable equal-order paint", async () => {
    const { scene, frame, owned, unmounted } = charts();
    const app = (mode: "visible" | "hidden", revision: number) => (
      <StrictMode>
        <Activity mode={mode}>{scene(revision)}</Activity>
      </StrictMode>
    );
    let root!: ReturnType<typeof create>;
    act(() => {
      root = create(app("visible", 0));
    });
    expect(frame()).toEqual(["A", "B"]);
    // A parent re-render replaces A's declaration: A unregisters and
    // registers again, and must keep painting before B.
    act(() => root.update(app("visible", 1)));
    expect(frame()).toEqual(["A", "B"]);
    act(() => root.update(app("hidden", 1)));
    await Promise.resolve();
    // Hidden: R3F's root is gone, and so is the owner.
    expect(owned()).toBe(false);
    expect(frame()).toEqual([]);
    act(() => root.update(app("visible", 1)));
    expect(frame()).toEqual(["A", "B"]);
    act(() => root.update(app("visible", 2)));
    expect(frame()).toEqual(["A", "B"]);
    act(() => root.unmount());
    await unmounted();
  });

  // Mutant: Canvas.web disposing the owner in its effect cleanup -> Fast
  // Refresh drops both charts (no paint), and the next declaration change
  // throws "Overlay requires our Canvas". Fast Refresh re-runs effects only
  // outside StrictMode (React skips it on the StrictMode double render).
  it("Fast Refresh of Canvas keeps the owner the live R3F root renders", async () => {
    const { scene, frame, owned, unmounted } = charts();
    RefreshRuntime.register(Canvas, "Canvas.web.tsx%Canvas");
    let root!: ReturnType<typeof create>;
    act(() => {
      root = create(scene(0));
    });
    expect(frame()).toEqual(["A", "B"]);
    // The edit: same hooks, so React keeps state, swaps the component in,
    // and re-runs its effects (dependencies are ignored across the swap).
    let edited = 0;
    function EditedCanvas(props: React.ComponentProps<typeof Canvas>) {
      edited++;
      return Canvas(props);
    }
    RefreshRuntime.register(EditedCanvas, "Canvas.web.tsx%Canvas");
    act(() => {
      RefreshRuntime.performReactRefresh();
    });
    expect(edited).toBeGreaterThan(0);
    await Promise.resolve();
    expect(owned()).toBe(true);
    expect(frame()).toEqual(["A", "B"]);
    act(() => root.update(scene(1)));
    expect(frame()).toEqual(["A", "B"]);
    act(() => root.unmount());
    await unmounted();
  });

  // Red-team probe D: Fast Refresh of an overlay component itself (not
  // Canvas). A is its own component family; the refresh re-runs only A's
  // memo and effects, so A unregisters and registers again after B. Its
  // slot must keep it painting first.
  // Mutant: the hook passes no slot -> ["B", "A"] after the refresh.
  it("probe-D: Fast Refresh of an overlay component re-registers in place", async () => {
    const { frame, unmounted, Chart, created } = charts();
    function ChartA(props: React.ComponentProps<typeof Chart>) {
      return Chart(props);
    }
    RefreshRuntime.register(ChartA, "chart-a.tsx%ChartA");
    const tree = (
      <Canvas>
        <ChartA name="A" revision={0} />
        <Chart name="B" revision={0} />
      </Canvas>
    );
    let root!: ReturnType<typeof create>;
    act(() => {
      root = create(tree);
    });
    expect(frame()).toEqual(["A", "B"]);
    const before = { ...created };
    let edited = 0;
    function EditedChartA(props: React.ComponentProps<typeof Chart>) {
      edited++;
      return Chart(props);
    }
    RefreshRuntime.register(EditedChartA, "chart-a.tsx%ChartA");
    act(() => {
      RefreshRuntime.performReactRefresh();
    });
    expect(edited).toBeGreaterThan(0);
    await Promise.resolve();
    expect(frame()).toEqual(["A", "B"]);
    // Only A re-registered: it has a fresh pass, B kept its own.
    expect(created.A).toBeGreaterThan(before.A);
    expect(created.B).toBe(before.B);
    act(() => root.unmount());
    await unmounted();
  });
});
