import { describe, expect, it } from "vitest";
import { Box3, Vector3 } from "three/webgpu";
import { vec3 } from "three/tsl";
import {
  cellRect, cellUV, dirToCell, fitOrtho, octDecodeHemi,
  octEncodeHemi, octEncodeHemiNode, orbitCamPos,
} from "./impostor";

describe("hemi-octahedral directions", () => {
  it("round-trips the entire square, including all four horizon edges", () => {
    for (let y = 0; y <= 32; y++) for (let x = 0; x <= 32; x++) {
      const u = x / 32, v = y / 32;
      const d = octDecodeHemi(u, v);
      expect(Math.hypot(d.x, d.y, d.z)).toBeCloseTo(1, 12);
      expect(d.y).toBeGreaterThanOrEqual(0);
      const encoded = octEncodeHemi(d);
      expect(encoded.u).toBeCloseTo(u, 6);
      expect(encoded.v).toBeCloseTo(v, 6);
    }
  });

  it("pins +Y, tilted cardinals, horizon corners and zero direction", () => {
    expect(octDecodeHemi(0.5, 0.5)).toEqual({ x: 0, y: 1, z: 0 });
    expect(dirToCell({ x: 0, y: 1, z: 0 }, 8)).toEqual({ cellX: 4, cellY: 4 });
    expect(dirToCell({ x: 1, y: 1, z: 0 }, 8)).toEqual({ cellX: 6, cellY: 6 });
    expect(dirToCell({ x: -1, y: 1, z: 0 }, 8)).toEqual({ cellX: 2, cellY: 2 });
    expect(dirToCell({ x: 0, y: 1, z: 1 }, 8)).toEqual({ cellX: 2, cellY: 6 });
    expect(dirToCell({ x: 0, y: 1, z: -1 }, 8)).toEqual({ cellX: 6, cellY: 2 });
    expect(dirToCell({ x: 1, y: 0, z: 0 }, 8)).toEqual({ cellX: 7, cellY: 7 });
    expect(dirToCell({ x: -1, y: 0, z: 0 }, 8)).toEqual({ cellX: 0, cellY: 0 });
    expect(octEncodeHemi({ x: 0, y: 0, z: 0 })).toEqual({ u: 0.5, v: 0.5 });
  });

  it("selects each bake cell from its own texel-centre direction", () => {
    for (const grid of [1, 3, 8, 16]) {
      for (let cy = 0; cy < grid; cy++) for (let cx = 0; cx < grid; cx++) {
        expect(dirToCell(octDecodeHemi((cx + 0.5) / grid, (cy + 0.5) / grid), grid))
          .toEqual({ cellX: cx, cellY: cy });
      }
    }
  });
});

describe("atlas packing and orthographic fit", () => {
  it("tiles the whole atlas exactly once and maps UVs to pixel centres", () => {
    const grid = 8, atlasSize = 2048;
    const rectangles = [];
    let area = 0;
    for (let y = 0; y < grid; y++) for (let x = 0; x < grid; x++) {
      const rect = cellRect(x, y, grid, atlasSize);
      expect(rect.w).toBe(256);
      expect(rect.h).toBe(256);
      expect(rect.x).toBeGreaterThanOrEqual(0);
      expect(rect.y).toBeGreaterThanOrEqual(0);
      expect(rect.x + rect.w).toBeLessThanOrEqual(atlasSize);
      expect(rect.y + rect.h).toBeLessThanOrEqual(atlasSize);
      for (const other of rectangles) {
        expect(rect.x >= other.x + other.w || other.x >= rect.x + rect.w ||
          rect.y >= other.y + other.h || other.y >= rect.y + rect.h).toBe(true);
      }
      rectangles.push(rect);
      area += rect.w * rect.h;
      for (const t of [0, 0.5, 1]) {
        const mapped = cellUV({ u: t, v: t }, x, y, grid);
        expect(mapped.u * atlasSize).toBe(rect.x + t * rect.w);
        expect(mapped.v * atlasSize).toBe(rect.y + t * rect.h);
      }
    }
    expect(area).toBe(atlasSize * atlasSize);
  });

  it("contains every translated box corner in every bake camera plane", () => {
    const bounds = new Box3(new Vector3(2, 3, -7), new Vector3(6, 11, -1));
    const centre = bounds.getCenter(new Vector3());
    const { radius, halfExtent } = fitOrtho(bounds);
    expect(radius).toBeCloseTo(Math.sqrt(29), 12);
    expect(halfExtent).toBeCloseTo(radius * 1.05, 12);
    for (let y = 0; y <= 8; y++) for (let x = 0; x <= 8; x++) {
      const d = octDecodeHemi(x / 8, y / 8);
      const forward = new Vector3(d.x, d.y, d.z);
      const up = new Vector3(0, d.y > 0.9999 ? 0 : 1, d.y > 0.9999 ? 1 : 0);
      const right = up.cross(forward).normalize();
      const cameraUp = forward.clone().cross(right).normalize();
      const camera = new Vector3().copy(orbitCamPos(d, radius * 3, centre));
      expect(camera.distanceTo(centre)).toBeCloseTo(radius * 3, 10);
      for (const cx of [bounds.min.x, bounds.max.x])
        for (const cy of [bounds.min.y, bounds.max.y])
          for (const cz of [bounds.min.z, bounds.max.z]) {
            const corner = new Vector3(cx, cy, cz).sub(centre);
            expect(Math.abs(corner.dot(right))).toBeLessThanOrEqual(halfExtent);
            expect(Math.abs(corner.dot(cameraUp))).toBeLessThanOrEqual(halfExtent);
            const depth = radius * 3 - corner.dot(forward);
            expect(depth).toBeGreaterThan(radius);
            expect(depth).toBeLessThan(radius * 5);
          }
    }
  });

  it("rejects invalid allocation sizes and degenerate bounds", () => {
    expect(() => cellRect(0, 0, 0, 2048)).toThrow();
    expect(() => cellRect(0, 0, 8, 2047)).toThrow();
    expect(() => fitOrtho(new Box3())).toThrow();
    expect(() => fitOrtho(new Box3(new Vector3(), new Vector3()))).toThrow();
  });
});

// Evaluate the ACTUAL arithmetic graph returned by octEncodeHemiNode, without
// a renderer or a GPU mock. Reject unfamiliar operations rather than claiming
// shader coverage for a second hand-copied JS formula. This only proves math;
// raster orientation, texture formats and lighting still need the device check.
interface MathGraph {
  isConstNode?: boolean; isJoinNode?: boolean; isSplitNode?: boolean;
  isOperatorNode?: boolean; isMathNode?: boolean; isVarNode?: boolean;
  value?: number | { toArray(): number[] };
  node?: MathGraph; nodes?: MathGraph[]; components?: string;
  aNode?: MathGraph; bNode?: MathGraph; op?: string; method?: string;
}
function evaluate(n: MathGraph): number[] {
  if (n.isConstNode) return typeof n.value === "number" ? [n.value] : n.value!.toArray();
  if (n.constructor.name === "JoinNode") return n.nodes!.flatMap(evaluate);
  if (n.constructor.name === "SplitNode") {
    const value = evaluate(n.node!);
    return [...n.components!].map((component) => value["xyzw".indexOf(component)]);
  }
  if (n.isVarNode) return evaluate(n.node!);
  if (n.isOperatorNode || n.isMathNode) {
    const a = evaluate(n.aNode!);
    const b = n.bNode ? evaluate(n.bNode) : [0];
    return Array.from({ length: Math.max(a.length, b.length) }, (_, i) => {
      const x = a[i % a.length], y = b[i % b.length];
      switch (n.op ?? n.method) {
        case "+": return x + y;
        case "-": return x - y;
        case "*": return x * y;
        case "/": return x / y;
        case "abs": return Math.abs(x);
        case "max": return Math.max(x, y);
        default: throw new Error(`Unrecognized TSL math: ${n.op ?? n.method}`);
      }
    });
  }
  throw new Error(`Unrecognized TSL node: ${n.constructor.name}`);
}

it("numerically matches the TSL encode graph to JS across hemisphere and horizon", () => {
  for (let y = 0; y <= 16; y++) for (let x = 0; x <= 16; x++) {
    const d = octDecodeHemi(x / 16, y / 16);
    for (const scale of [0, 0.25, 7]) {
      const direction = { x: d.x * scale, y: d.y * scale, z: d.z * scale };
      const expected = octEncodeHemi(direction);
      const graph = octEncodeHemiNode(vec3(direction.x, direction.y, direction.z));
      const actual = evaluate(graph as unknown as MathGraph);
      expect(actual[0]).toBeCloseTo(expected.u, 6);
      expect(actual[1]).toBeCloseTo(expected.v, 6);
    }
  }
});
