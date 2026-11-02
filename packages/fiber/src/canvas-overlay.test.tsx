import { inputStub } from "../test/input-stub";
import { beforeAll, describe, expect, it, vi } from "vitest";
import React from "react";
import { act, create } from "react-test-renderer";
import * as THREE from "three/webgpu";
import { vec4 } from "three/tsl";
import { createCanvasOverlays } from "./canvas-overlay-owner";
import { useCanvasOverlay, type CanvasOverlay } from "./canvas-overlay";

// Only the renderer lookup is replaced; registration, failure containment and
// the React report path are the real ones.
const owner = createCanvasOverlays(vi.fn(), inputStub());
const output = { register: owner.register };
vi.mock("@react-three/fiber", () => ({
  useThree: (select: (state: object) => unknown) =>
    select({ gl: {}, invalidate: () => {} }),
}));
vi.mock("./canvas-output", () => ({ canvasOutputFor: () => output }));

beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});

const node = vec4(0, 0, 0, 1);
const frame = () =>
  owner.compose(
    Object.freeze({
      node,
      width: 10,
      height: 10,
      dpr: 1,
      colorSpace: THREE.NoColorSpace,
      alpha: "premultiplied" as const,
    }),
    THREE.UnsignedByteType,
  );

class Boundary extends React.Component<
  { onError(error: unknown): void; children: React.ReactNode },
  { failed: boolean }
> {
  state = { failed: false };
  static getDerivedStateFromError = () => ({ failed: true });
  componentDidCatch(error: unknown) {
    this.props.onError(error);
  }
  render() {
    return this.state.failed ? null : this.props.children;
  }
}

function Overlay({ overlay }: { overlay: CanvasOverlay }) {
  useCanvasOverlay(overlay);
  return null;
}

describe("useCanvasOverlay failures", () => {
  it("surfaces a compose error to the nearest error boundary once and recovers on remount", () => {
    let glyphs = "";
    const composed = vi.fn();
    const overlay: CanvasOverlay = {
      order: 0,
      create: () => ({
        compose(input) {
          if (glyphs) throw new Error(`D3 font lacks glyph "${glyphs}" (U+2192)`);
          composed();
          return input.node;
        },
      }),
    };
    const caught = vi.fn();
    vi.spyOn(console, "error").mockImplementation(() => {});
    let root!: ReturnType<typeof create>;
    act(() => {
      root = create(
        <Boundary key="a" onError={caught}>
          <Overlay overlay={overlay} />
        </Boundary>,
      );
    });
    glyphs = "→";
    act(() => {
      for (let i = 0; i < 5; i++) expect(frame()).toBe(node);
    });
    expect(caught).toHaveBeenCalledOnce();
    expect(caught.mock.calls[0][0]).toHaveProperty(
      "message",
      'D3 font lacks glyph "→" (U+2192)',
    );
    glyphs = "";
    act(() => {
      root.update(
        <Boundary key="b" onError={caught}>
          <Overlay overlay={overlay} />
        </Boundary>,
      );
    });
    act(() => {
      frame();
    });
    expect(composed).toHaveBeenCalledOnce();
    expect(caught).toHaveBeenCalledOnce();
    act(() => root.unmount());
    vi.restoreAllMocks();
  });
});
