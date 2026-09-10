import { describe, expect, it } from "vitest";
import { AmbientLight, Box3, BoxGeometry, Color, DirectionalLight, Float32BufferAttribute, InstancedMesh, Matrix4, Mesh, MeshStandardMaterial, MeshStandardNodeMaterial, NoBlending, PerspectiveCamera, PlaneGeometry, Scene, Texture, Vector3, WebGPURenderer, WGSLNodeBuilder, type RenderTarget } from "three/webgpu";
import { cameraPosition, cameraViewMatrix, instanceIndex, lights, materialColor, materialOpacity, modelPosition, modelWorldMatrix, modelWorldMatrixInverse, normalWorld, positionGeometry, positionView, uniform, vec3, vec4 } from "three/tsl";
import { DataUtils, HalfFloatType, LinearFilter, LinearMipmapLinearFilter, UnsignedByteType } from "three/webgpu";
import {
  cellRect, cellUV, dirToCell, fitOrtho, octDecodeHemi,
  octEncodeHemi, octEncodeHemiNode, orbitCamPos, bakeImpostorAtlas, impostorMaterial,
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
  isUniformNode?: boolean; isTextureNode?: boolean;
  isVaryingNode?: boolean; isSubBuildNode?: boolean; isArrayElementNode?: boolean;
  isShaderCallNodeInternal?: boolean;
  isMaterialReferenceNode?: boolean; isVertexColorNode?: boolean;
  isBypassNode?: boolean; outputNode?: MathGraph; levelNode?: MathGraph;
  property?: string; setup?(builder: unknown): MathGraph;
  shaderNode?: { jsFunc(builder: unknown): MathGraph }; indexNode?: MathGraph;
  value?: number | { toArray(): number[] } | Texture;
  node?: MathGraph; nodes?: MathGraph[]; components?: string;
  aNode?: MathGraph; bNode?: MathGraph; cNode?: MathGraph; op?: string; method?: string;
  condNode?: MathGraph; ifNode?: MathGraph; elseNode?: MathGraph;
  uvNode?: MathGraph; _attributeName?: string; convertTo?: string;
}
interface GraphInputs {
  nodes?: Map<unknown, number[]>;
  uv?: number[];
  sample?: (texture: Texture, uv: number[], level?: number) => number[];
  object?: Mesh;
  material?: MeshStandardNodeMaterial;
  vertexColor?: number[];
  /** Supplied screen-space alpha derivative for fragment-only coverage math. */
  alphaWidth?: number;
  uvDx?: number[]; uvDy?: number[];
  samples?: number;
}
function evaluate(n: MathGraph, inputs: GraphInputs = {}, cache = new Map<MathGraph, number[]>()): number[] {
  const cached = cache.get(n);
  if (cached) return cached;
  const result = evaluateMathGraph(n, inputs, cache);
  cache.set(n, result);
  return result;
}
function evaluateMathGraph(n: MathGraph, inputs: GraphInputs, cache: Map<MathGraph, number[]>): number[] {
  const ev = (n: MathGraph) => evaluate(n, inputs, cache);
  const input = inputs.nodes?.get(n);
  if (input) return input;
  if (n.constructor.name === "MaterialNode") return ev(n.setup!({ context: { material: inputs.material } }));
  if (n.isMaterialReferenceNode) {
    const value = (inputs.material as unknown as Record<string, number | Color | Texture>)[n.property!];
    if (value instanceof Texture) return inputs.sample!(value, inputs.uv!);
    return typeof value === "number" ? [value] : value.toArray();
  }
  if (n.isVertexColorNode) return inputs.vertexColor ?? [1, 1, 1, 1];
  if (n.isShaderCallNodeInternal) return ev(n.shaderNode!.jsFunc({
    object: inputs.object, getUniformBufferLimit: () => 65536,
    renderer: { currentSamples: inputs.samples ?? 4 },
  }));
  if (n.isVaryingNode || n.isSubBuildNode) return ev(n.node!);
  if (n.isArrayElementNode) {
    const index = ev(n.indexNode!)[0];
    return ev(n.node!).slice(index * 16, (index + 1) * 16);
  }
  if (n.isTextureNode) return inputs.sample!(n.value as Texture, ev(n.uvNode!), n.levelNode ? ev(n.levelNode)[0] : undefined);
  // The bypass only discards zero coverage; verify that side effect in WGSL.
  if (n.isBypassNode) return ev(n.outputNode!);
  if (n.isUniformNode && ArrayBuffer.isView(n.value)) return Array.from(n.value as unknown as Float32Array);
  if (n.isConstNode || n.isUniformNode) return typeof n.value === "number" ? [n.value] : (n.value as Vector3).toArray();
  if (n._attributeName === "uv") return inputs.uv!;
  if (n.constructor.name === "ConditionalNode") return ev(ev(n.condNode!)[0] ? n.ifNode! : n.elseNode!);
  if (n.constructor.name === "ConvertNode") {
    const value = ev(n.node!);
    const size = Number(n.convertTo?.match(/vec(\d)/)?.[1] ?? 1);
    return Array.from({ length: size }, (_, i) => value.length === 1 ? value[0] : (value[i] ?? (i === 3 ? 1 : 0)));
  }
  if (n.constructor.name === "JoinNode") return n.nodes!.flatMap(ev);
  if (n.constructor.name === "SplitNode") {
    const value = ev(n.node!);
    return [...n.components!].map((component) => value["xyzw".indexOf(component)]);
  }
  if (n.isVarNode) return ev(n.node!);
  if (n.isOperatorNode || n.isMathNode) {
    if (n.method === "fwidth") {
      if (inputs.alphaWidth === undefined) throw new Error("An alpha derivative is required");
      return [inputs.alphaWidth];
    }
    if (n.method === "dFdx" || n.method === "dFdy") {
      const derivative = n.method === "dFdx" ? inputs.uvDx : inputs.uvDy;
      if (!derivative) throw new Error("A UV derivative is required");
      return derivative;
    }
    const a = ev(n.aNode!);
    const b = n.bNode ? ev(n.bNode) : [0];
    const c = n.cNode ? ev(n.cNode) : [0];
    if (n.method === "normalize") return a.map((v) => v / Math.hypot(...a));
    if (n.method === "length") return [Math.hypot(...a)];
    if (n.op === "*" && a.length === 16 && b.length === 16) {
      return b.map((_, i) => [0, 1, 2, 3].reduce((sum, k) => sum + a[k * 4 + i % 4] * b[Math.floor(i / 4) * 4 + k], 0));
    }
    if (n.op === "*" && a.length === 16 && b.length === 4) {
      return b.map((_, row) => b.reduce((sum, v, col) => sum + a[col * 4 + row] * v, 0));
    }
    return Array.from({ length: Math.max(a.length, b.length) }, (_, i) => {
      const x = a.length === 3 && i === 3 ? 1 : a[i % a.length];
      const y = b.length === 3 && i === 3 ? 1 : b[i % b.length];
      switch (n.op ?? n.method) {
        case "+": return x + y;
        case "-": return x - y;
        case "*": return x * y;
        case "/": return x / y;
        case "abs": return Math.abs(x);
        case "max": return Math.max(x, y);
        case "floor": return Math.floor(x);
        case "ceil": return Math.ceil(x);
        case "log2": return Math.log2(x);
        case "exp2": return 2 ** x;
        case "smoothstep": return alphaCoverage(c[i % c.length], x, y - x);
        case "clamp": return Math.max(y, Math.min(x, c[i % c.length]));
        case "==": return Number(x === y);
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

function atlasFixture(grid = 8, mipmaps = false) {
  const color = new Texture({ width: 2048, height: 2048 });
  color.generateMipmaps = mipmaps;
  return { color, normal: new Texture(), depth: new Texture(), grid,
    meta: { atlasSize: 2048, centre: new Vector3(), radius: 2, halfExtent: 2.1 }, dispose() {} };
}
function viewInputs(direction: Vector3, localUV: number[], sample: GraphInputs["sample"], view = new Matrix4()): GraphInputs {
  return { uv: localUV, uvDx: [0, 0], uvDy: [0, 0], sample, nodes: new Map<unknown, number[]>([
    [cameraPosition, direction.toArray()], [modelPosition, [0, 0, 0]], [cameraViewMatrix, view.toArray()],
  ]) };
}

// Three's NodeMaterial.setupDiffuseColor applies this smoothstep when
// alphaToCoverage is true. Shader-build coverage below checks that path too.
function alphaCoverage(alpha: number, cutoff: number, width: number): number {
  if (width === 0) return alpha > cutoff ? 1 : 0;
  const t = Math.max(0, Math.min(1, (alpha - cutoff) / width));
  return t * t * (3 - 2 * t);
}

const unorm8 = (v: number) => Math.round(v * 255) / 255;
const half = (v: number) => DataUtils.fromHalfFloat(DataUtils.toHalfFloat(v));

it("separates stored low-alpha quantization from post-storage bilinear coverage", () => {
  const green = [0.04, 0.16, 0.015], alpha = 0.02;
  const premultiplied = [...green.map((v) => v * alpha), alpha];
  const byte = premultiplied.map(unorm8), fp16 = premultiplied.map(half);
  expect(byte.slice(0, 3).map((v) => v / byte[3])).toEqual([0, 0.2, 0]);
  fp16.slice(0, 3).forEach((v, i) => expect(Math.abs(v / fp16[3] - green[i])).toBeLessThan(0.0001));
  // Bilinear weights apply AFTER storage. They neither re-quantize the tap
  // nor amplify its existing ratio error as the sample moves into padding.
  for (const weight of [1, 0.1, 0.001]) {
    byte.slice(0, 3).forEach((v, i) => expect(v * weight / (byte[3] * weight))
      .toBeCloseTo(byte[i] / byte[3], 12));
  }
  // UNORM rounding is monotone: valid premultiplied RGB cannot exceed alpha.
  for (let a = 1; a <= 255; a++) for (const channel of green) {
    expect(unorm8(channel * a / 255)).toBeLessThanOrEqual(unorm8(a / 255));
  }
});

it("reproduces sparse minification aliasing and loss of green in an 8-bit mip chain", () => {
  const green = [0.04, 0.16, 0.015];
  // One opaque leaf texel per 16x16 tile: 0.39% coverage. A 16x16 footprint
  // translated within this periodic field always contains exactly one leaf.
  // Base-level bilinear reads at texel centres instead see 255 holes and a spike.
  const pointCoverage = Array.from({ length: 256 }, (_, i) => Number(i === 0));
  expect(pointCoverage.filter((v) => v === 0)).toHaveLength(255);
  expect(Math.max(...pointCoverage) - Math.min(...pointCoverage)).toBe(1);
  const mip = (store: (v: number) => number) => {
    let pixel = [...green, 1].map(store);
    for (let level = 1; level <= 4; level++) pixel = pixel.map((v) => store(v / 4));
    return pixel;
  };
  const byte = mip(unorm8), fp16 = mip(half);
  expect(byte).toEqual([0, 0, 0, 1 / 255]);
  expect(fp16[3]).toBe(1 / 256);
  fp16.slice(0, 3).forEach((v, i) => expect(Math.abs(v / fp16[3] - green[i])).toBeLessThan(0.0001));
  // Merely turning on mipmaps still kills the averaged leaf at the old floor.
  expect(alphaCoverage(fp16[3], 0.125, 0)).toBe(0);
});

it("selects isolated mip levels from card derivatives and clamps both trilinear footprints inside each view", () => {
  for (const [grid, cellSize, limit] of [[8, 256, 8], [3, 8, 3], [3, 6, 1], [3, 5, 0]]) {
    const atlas = atlasFixture(grid, true);
    atlas.color.image.width = atlas.meta.atlasSize = grid * cellSize;
    const material = impostorMaterial(atlas);
    for (const desired of [0, 0.5, 1, 1.5, 4, 7.5, 12]) {
      const level = Math.min(limit, desired), upperSize = cellSize / 2 ** Math.ceil(level);
      for (const blendMode of [0, 1]) for (const localUV of [[0, 0], [0.5, 0.5], [1, 1]]) {
        material.uniforms.blendMode.value = blendMode;
        const inputs = viewInputs(new Vector3(0, 1, 1), localUV, (_texture, uv, lod) => {
          expect(lod).toBeCloseTo(level, 12);
          const local = [uv[0] * grid % 1, (1 - uv[1]) * grid % 1];
          for (const coordinate of local) {
            expect(coordinate * upperSize).toBeGreaterThanOrEqual(0.5 - 1e-10);
            expect(coordinate * upperSize).toBeLessThanOrEqual(upperSize - 0.5 + 1e-10);
          }
          return [0.02, 0.08, 0.01, 0.5];
        });
        // Rotate the footprint axes; scalar component maxima would underfilter.
        const d = 2 ** desired / cellSize / Math.sqrt(2);
        inputs.uvDx = [d, d]; inputs.uvDy = [-d, d];
        evaluate(material.colorNode as MathGraph, inputs).forEach((v, i) => expect(v).toBeCloseTo([0.04, 0.16, 0.02][i], 12));
        evaluate(material.normalNode as MathGraph, inputs).forEach((v) => expect(Number.isFinite(v)).toBe(true));
      }
    }
    material.dispose();
  }
});

it("keeps mip-averaged coverage instead of erasing sparse foliage or sharpening it back to spikes", () => {
  const atlas = atlasFixture(8, true), material = impostorMaterial(atlas);
  expect(material.alphaToCoverage).toBe(true);
  expect(material.alphaTest).toBe(0);
  expect(material.alphaTestNode).toBeNull(); // No second Three smoothstep.
  for (const alpha of [0, 1 / 256, 0.02, 0.3, 1]) for (const width of [0, 0.1, 0.5]) {
    for (const lod of [0, 0.5, 1, 4, 8]) {
      const inputs = viewInputs(new Vector3(0, 1, 1), [0.5, 0.5], () => [0.04 * alpha, 0.16 * alpha, 0.015 * alpha, alpha]);
      inputs.uvDx = [2 ** lod / 256, 0]; inputs.uvDy = [0, 2 ** lod / 256];
      inputs.alphaWidth = width;
      const actual = evaluate(material.opacityNode as MathGraph, inputs)[0];
      const near = alphaCoverage(alpha, Math.max(0.125, 0.25 - width / 2), Math.max(width, 1e-6));
      expect(actual).toBeCloseTo(near * (1 - Math.min(lod, 1)) + alpha * Math.min(lod, 1), 12);
      if (lod >= 1) expect(actual).toBe(alpha);
      if (alpha === 0) expect(actual).toBe(0);
      // Without MSAA the opaque pipeline ignores fractional alpha. Keep the
      // old cutoff, or a mostly empty mip texel would draw a solid rectangle.
      inputs.samples = 1;
      expect(evaluate(material.opacityNode as MathGraph, inputs)[0]).toBeCloseTo(near, 12);
    }
  }
  material.dispose();
});

it("keeps a finite normal when equally covered opposite leaf normals cancel in a mip", () => {
  const atlas = atlasFixture(8, true), material = impostorMaterial(atlas);
  const alpha = 1 / 256;
  const inputs = viewInputs(new Vector3(0, 1, 1), [0.5, 0.5], () => [alpha / 2, alpha / 2, alpha / 2, alpha]);
  inputs.uvDx = [1 / 16, 0]; inputs.uvDy = [0, 1 / 16];
  expect(evaluate(material.normalNode as MathGraph, inputs)).toEqual([0, 1, 0]);
  material.dispose();
});

it("samples a CPU-prefiltered sparse atlas without adjacent-view color bleed or phase-dependent spikes", () => {
  const atlas = atlasFixture(2, true);
  atlas.color.image.width = atlas.meta.atlasSize = 32;
  const material = impostorMaterial(atlas);
  // Four 16px views, one leaf texel per view. Neighbours are deliberately
  // different colors. Generate a real box-filtered half-float pyramid.
  const green = [0.04, 0.16, 0.015];
  let pixels = Array.from({ length: 32 * 32 }, () => [0, 0, 0, 0]);
  for (let cy = 0; cy < 2; cy++) for (let cx = 0; cx < 2; cx++) {
    pixels[(cy * 16 + 7) * 32 + cx * 16 + 7] = [...(cx === 1 && cy === 0 ? green : [1, 0, 1]), 1].map(half);
  }
  const levels = [pixels];
  for (let size = 32; size > 1; size /= 2) {
    const nextSize = size / 2;
    pixels = Array.from({ length: nextSize ** 2 }, (_, index) => {
      const x = index % nextSize * 2, y = Math.floor(index / nextSize) * 2;
      return [0, 1, 2, 3].map((c) => half((pixels[y * size + x][c] + pixels[y * size + x + 1][c]
        + pixels[(y + 1) * size + x][c] + pixels[(y + 1) * size + x + 1][c]) / 4));
    });
    levels.push(pixels);
  }
  const sample = (_texture: Texture, uv: number[], lod = 0) => {
    const bilinear = (level: number) => {
      const size = 32 / 2 ** level;
      const [x, y] = uv.map((v) => v * size - 0.5), ix = Math.floor(x), iy = Math.floor(y);
      const read = (x: number, y: number, c: number) => levels[level][Math.max(0, Math.min(size - 1, y)) * size + Math.max(0, Math.min(size - 1, x))][c];
      return [0, 1, 2, 3].map((c) => (read(ix, iy, c) * (1 - (x - ix)) + read(ix + 1, iy, c) * (x - ix)) * (1 - (y - iy))
        + (read(ix, iy + 1, c) * (1 - (x - ix)) + read(ix + 1, iy + 1, c) * (x - ix)) * (y - iy));
    };
    const low = Math.floor(lod), weight = lod - low, a = bilinear(low), b = bilinear(Math.ceil(lod));
    return a.map((v, i) => v * (1 - weight) + b[i] * weight);
  };
  // +Y selects logical cell (1,1), native top-right: the green view.
  // At and beyond one whole-cell footprint, every subpixel phase reads its
  // average, never the neighbouring magenta views or the atlas-wide mip.
  for (const footprint of [16, 32, 256]) for (let phase = 0; phase <= 16; phase++) {
    const inputs = viewInputs(new Vector3(0, 1, 0), [phase / 16, 1 - phase / 16], sample);
    inputs.uvDx = [footprint / 16, 0]; inputs.uvDy = [0, footprint / 16]; inputs.alphaWidth = 0;
    evaluate(material.colorNode as MathGraph, inputs).forEach((v, i) => expect(Math.abs(v - green[i])).toBeLessThan(0.0001));
    expect(evaluate(material.opacityNode as MathGraph, inputs)).toEqual([1 / 256]);
  }
  material.dispose();
});

it("retains a minified leaf through the actual alpha-cutoff graph without admitting transparent padding", () => {
  const atlas = atlasFixture();
  const material = impostorMaterial(atlas);
  const inputs = viewInputs(new Vector3(0, 1, 1), [0.5, 0.5], () => [0, 0, 0, 0]);
  expect(material.alphaTest).toBe(0.25);
  expect(material.alphaToCoverage).toBe(true);
  for (const [width, expected] of [[0, 0.25], [0.1, 0.2], [0.25, 0.125], [0.5, 0.125], [2, 0.125]]) {
    inputs.alphaWidth = width;
    const cutoff = evaluate(material.alphaTestNode as MathGraph, inputs)[0];
    expect(cutoff).toBeCloseTo(expected, 12);
    expect(alphaCoverage(0, cutoff, width)).toBe(0);
    expect(alphaCoverage(0.12, cutoff, width)).toBe(0); // Tiny fringes still discard.
    // No formerly surviving branch/leaf loses coverage under the new cutoff.
    for (let i = 0; i <= 100; i++) {
      expect(alphaCoverage(i / 100, cutoff, width)).toBeGreaterThanOrEqual(alphaCoverage(i / 100, 0.5, width));
    }
    if (width <= 0.5) expect(alphaCoverage(1, cutoff, width)).toBe(1);
  }
  // A filtered leaf covering 30% of the tap, with strong screen-space change:
  // the old path discards it. Lowering only the constant still gives near-zero
  // MSAA coverage; recentering the ramp gives more than one of four samples.
  inputs.alphaWidth = 0.5;
  const cutoff = evaluate(material.alphaTestNode as MathGraph, inputs)[0];
  expect(alphaCoverage(0.3, 0.5, 0.5)).toBe(0);
  expect(alphaCoverage(0.3, 0.25, 0.5)).toBeLessThan(0.03);
  expect(alphaCoverage(0.3, cutoff, 0.5)).toBeCloseTo(0.28175, 12);
  material.dispose();
});

it("removes filtered black borders from leaf green and normals, while opaque bark stays unchanged", () => {
  const atlas = atlasFixture();
  const material = impostorMaterial(atlas);
  const green = new Color("#3a6b22").toArray();
  const bark = new Color("#5d4037").toArray();
  const normal = new Vector3(0.3, 0.4, 0.5).normalize();
  for (const albedo of [green, bark]) for (const alpha of [0, 0.15, 0.3, 0.6, 1]) {
    // A bilinear tap between a covered texel and the atlas's (0,0,0,0) clear.
    const inputs = viewInputs(new Vector3(0, 1, 1), [0.5, 0.5], (texture) => {
      expect(texture).not.toBe(atlas.depth);
      const rgb = texture === atlas.color ? albedo : normal.toArray().map((n) => n * 0.5 + 0.5);
      return [...rgb.map((v) => v * alpha), alpha];
    });
    const actualColor = evaluate(material.colorNode as MathGraph, inputs);
    expect(evaluate(material.opacityNode as MathGraph, inputs)).toEqual([alpha]);
    actualColor.forEach((v, i) => expect(v).toBeCloseTo(alpha ? albedo[i] : 0, 12));
    const actualNormal = evaluate(material.normalNode as MathGraph, inputs);
    expect(actualNormal.every(Number.isFinite)).toBe(true);
    if (alpha) actualNormal.forEach((v, i) => expect(v).toBeCloseTo(normal.getComponent(i), 12));
    if (alpha === 1) expect(actualColor).toEqual(albedo); // Solid branches are bit-for-bit unchanged.
  }
  material.dispose();
});

it("billboards each instance at its own centre and scale, with yaw-correct atlas cells and normals", () => {
  const atlas = atlasFixture();
  const material = impostorMaterial(atlas, { instanced: true });
  const geometry = new PlaneGeometry();
  const object = new InstancedMesh(geometry, material, 100);
  // Include a parent transform; neither translation nor scale belongs in normals.
  const model = new Matrix4().makeRotationY(0.37).scale(new Vector3(1.5, 1.5, 1.5)).setPosition(8, 2, -5);
  const view = new Matrix4().makeRotationX(-0.3).setPosition(9, 2, 4);
  const camera = new Vector3(13, 17, 25);
  const bakedNormal = new Vector3(0.3, 0.4, 0.5).normalize();
  const cells = new Set<string>();
  expect(material.uniforms.parallaxScale.value).toBe(0);
  expect(material.uniforms.blendMode.value).toBe(0);
  for (let index = 0; index < 100; index++) {
    const scale = 2 + index / 40;
    const instance = new Matrix4().makeRotationY(index * 0.61).scale(new Vector3(scale, scale, scale))
      .setPosition(index % 10 * 5 - 25, 3, Math.floor(index / 10) * 6 - 30);
    object.setMatrixAt(index, instance);
    // Use the actual Float32 instance values for both graph and reference.
    object.getMatrixAt(index, instance);
    const world = model.clone().multiply(instance);
    const centre = new Vector3().setFromMatrixPosition(world);
    const direction = camera.clone().sub(centre).normalize();
    const rotation = new Matrix4().extractRotation(world);
    const localDirection = direction.clone().transformDirection(rotation.clone().invert());
    const cell = dirToCell(localDirection, atlas.grid);
    cells.add(`${cell.cellX},${cell.cellY}`);
    const expectedUV = [(cell.cellX + 0.5) / 8, 1 - (cell.cellY + 0.5) / 8];
    const inputs: GraphInputs = {
      object, uv: [0.5, 0.5], nodes: new Map<unknown, number[]>([
        [modelWorldMatrix, model.toArray()], [modelWorldMatrixInverse, model.clone().invert().toArray()],
        [cameraViewMatrix, view.toArray()], [cameraPosition, camera.toArray()], [instanceIndex, [index]],
      ]),
      sample: (texture, uv) => {
        expect(texture).not.toBe(atlas.depth);
        uv.forEach((value, i) => expect(value).toBeCloseTo(expectedUV[i], 10));
        return texture === atlas.color ? [0.16, 0.4, 0.08, 0.8] : [...bakedNormal.toArray().map((v) => v * 0.5 + 0.5), 1];
      },
    };
    evaluate(material.colorNode as MathGraph, inputs).forEach((v, i) => expect(v).toBeCloseTo([0.2, 0.5, 0.1][i], 12));
    expect(evaluate(material.opacityNode as MathGraph, inputs)).toEqual([0.8]);
    const expectedNormal = bakedNormal.clone().transformDirection(rotation).transformDirection(view);
    evaluate(material.normalNode as MathGraph, inputs).forEach((v, i) => expect(v).toBeCloseTo(expectedNormal.getComponent(i), 7));
    const right = new Vector3(direction.z, 0, -direction.x).normalize();
    const worldScale = new Vector3().setFromMatrixColumn(world, 0).length();
    for (const corner of [[0, 0, 0], [-0.5, -0.5, 0], [0.5, 0.5, 0]]) {
      inputs.nodes!.set(positionGeometry, corner);
      const actual = new Vector3().fromArray(evaluate(material.positionNode as MathGraph, inputs)).applyMatrix4(model);
      const expected = centre.clone().addScaledVector(right, corner[0] * worldScale)
        .add(new Vector3(0, corner[1] * worldScale, 0));
      expect(actual.distanceTo(expected)).toBeLessThan(1e-8);
    }
  }
  expect(cells.size).toBeGreaterThan(8);
  object.dispose(); geometry.dispose(); material.dispose();
});

it("keeps instanced-mode plain meshes finite for directly overhead views", () => {
  const material = impostorMaterial(atlasFixture(), { instanced: true });
  const geometry = new PlaneGeometry();
  const object = new Mesh(geometry, material);
  const model = new Matrix4().makeTranslation(4, 3, 2);
  const inputs: GraphInputs = { object, nodes: new Map<unknown, number[]>([
    [modelWorldMatrix, model.toArray()], [modelWorldMatrixInverse, model.clone().invert().toArray()],
    [cameraPosition, [4, 20, 2]], [positionGeometry, [0.5, 0.5, 0]],
  ]) };
  expect(evaluate(material.positionNode as MathGraph, inputs)).toEqual([0.5, 0.5, 0]);
  geometry.dispose(); material.dispose();
});

it("builds WebGPU shaders for single cards and both instance matrix storage paths", () => {
  // Real Three node builder, no GPU/device or rendered-pixel claim. Supply only
  // the device limit and an empty set of optional GPU features.
  const renderer = new WebGPURenderer({ canvas: { width: 1, height: 1 } as HTMLCanvasElement });
  (renderer.backend as unknown as { capabilities: { getUniformBufferLimit(): number } })
    .capabilities.getUniformBufferLimit = () => 65536;
  renderer.hasFeature = () => false;
  for (const samples of [1, 4]) for (const mipmaps of [false, true]) for (const count of [0, 100, 2048]) {
    Object.defineProperty(renderer, "currentSamples", { configurable: true, value: samples });
    const material = impostorMaterial(atlasFixture(8, mipmaps), { instanced: count > 0 });
    const geometry = new PlaneGeometry();
    const object = count ? new InstancedMesh(geometry, material, count) : new Mesh(geometry, material);
    // @types/three exposes only a small part of NodeBuilder's runtime API.
    const builder = new WGSLNodeBuilder(object, renderer) as unknown as {
      camera: PerspectiveCamera; scene: Scene; lightsNode: ReturnType<typeof lights>;
      environmentNode: ReturnType<typeof uniform>;
      build(): void; vertexShader: string; fragmentShader: string;
    };
    builder.camera = new PerspectiveCamera();
    builder.scene = new Scene();
    builder.lightsNode = lights([new DirectionalLight(), new AmbientLight()]);
    // A fixed bright scene environment exercises the same inherited-environment
    // path as Sky without needing a GPU to bake a PMREM texture.
    builder.environmentNode = uniform(new Color(10, 10, 10)).setName("impostorTestEnvironment");
    builder.build();
    expect(builder.vertexShader).toContain("@vertex");
    expect(builder.fragmentShader).toContain("@fragment");
    // Check the actual lighting graph, not properties that Physical can bypass.
    const specularWrites = builder.fragmentShader.match(/^\s*(?:directSpecular|indirectSpecular)\s*[^;\n]*;/gm);
    expect(specularWrites?.map((line) => line.trim())).toEqual([
      "directSpecular = vec3<f32>( 0.0, 0.0, 0.0 );",
      "indirectSpecular = vec3<f32>( 0.0, 0.0, 0.0 );",
    ]);
    expect(builder.fragmentShader).not.toContain("impostorTestEnvironment");
    expect(builder.fragmentShader).toContain("directDiffuse =");
    expect(builder.fragmentShader).toContain("indirectDiffuse =");
    // ONE derivative-based smoothstep, supplied by us for mipmapped atlases.
    expect(builder.fragmentShader).toContain("smoothstep(");
    expect(builder.fragmentShader).toContain("fwidth(");
    expect(builder.fragmentShader).toContain("textureSampleLevel(");
    if (mipmaps) {
      expect(builder.fragmentShader).toContain("dpdx(");
      expect(builder.fragmentShader).toContain("dpdy(");
      expect(builder.fragmentShader).toContain("log2(");
      expect(builder.fragmentShader).toContain("discard;");
      expect(builder.fragmentShader).not.toMatch(/DiffuseColor\.w = smoothstep/);
      expect(builder.fragmentShader).not.toMatch(/DiffuseColor\.w\s*=\s*1\.0/);
    }
    // instance_index and instance attributes must never leak into fragments.
    expect(builder.fragmentShader).not.toContain("instance_index");
    if (object instanceof InstancedMesh) object.dispose();
    geometry.dispose(); material.dispose();
  }
});

it("keeps runtime fog enabled like both near-foliage material classes", () => {
  const materials = [impostorMaterial(atlasFixture()), new MeshStandardMaterial(), new MeshStandardNodeMaterial()];
  for (const material of materials) {
    expect(material.fog).toBe(true);
    material.dispose();
  }
});

it("zero controls preserve nearest UVs and recover albedo/normal without reading depth", () => {
  for (const grid of [1, 3, 8]) {
    const atlas = atlasFixture(grid);
    const material = impostorMaterial(atlas);
    // Default is nearest-cell (parallax 0, blend 0): the known-good look, with
    // depth-parallax and blending parked OFF behind the sliders.
    expect(material.uniforms.parallaxScale.value).toBe(0);
    expect(material.uniforms.blendMode.value).toBe(0);
    expect(material.alphaTest).toBe(0.25);
    expect(material.alphaToCoverage).toBe(true);
    for (let y = 0; y <= 8; y++) for (let x = 0; x <= 8; x++) {
      const direction = new Vector3().copy(octDecodeHemi(x / 8, y / 8));
      // The committed shader normalizes cameraPosition - modelPosition again
      // before encoding. Preserve that rounding at exact cell boundaries too.
      const length = Math.hypot(direction.x, direction.y, direction.z);
      const { cellX, cellY } = dirToCell({ x: direction.x / length, y: direction.y / length, z: direction.z / length }, grid);
      for (const localUV of [[0, 1], [0.2, 0.7], [0.5, 0.5], [1, 0]]) {
        const inset = 0.5 * grid / 2048;
        const clamped = localUV.map((v) => Math.max(inset, Math.min(1 - inset, v)));
        const expected = [(cellX + clamped[0]) / grid, 1 - (cellY + clamped[1]) / grid];
        const inputs = viewInputs(direction, localUV, (texture, uv) => {
          expect(texture).not.toBe(atlas.depth);
          expect(uv).toEqual(expected);
          return texture === atlas.color ? [uv[0] * 0.75, uv[1] * 0.75, 0.25 * 0.75, 0.75] : [0.5, 0.5, 1, 1];
        });
        evaluate(material.colorNode as MathGraph, inputs).forEach((v, i) => expect(v).toBeCloseTo([...expected, 0.25][i], 12));
        expect(evaluate(material.opacityNode as MathGraph, inputs)).toEqual([0.75]);
        expect(evaluate(material.normalNode as MathGraph, inputs)).toEqual([0, 0, 1]);
      }
    }
    material.dispose();
  }
});

it("aligns each bilinear tap using its own depth and direction, in camera UV axes", () => {
  const atlas = atlasFixture();
  const material = impostorMaterial(atlas);
  material.uniforms.parallaxScale.value = 0.7;
  material.uniforms.blendMode.value = 1;
  // A rolled view makes world XY an incorrect substitute for camera-right/up.
  const view = new Matrix4().makeRotationZ(0.6);
  for (const encoded of [[0.43, 0.61], [0, 0], [1, 1]]) {
    const direction = new Vector3().copy(octDecodeHemi(...encoded as [number, number]));
    const encodedAgain = octEncodeHemi(direction);
    const g = [encodedAgain.u * 8 - 0.5, encodedAgain.v * 8 - 0.5];
    const base = g.map(Math.floor), frac = g.map((v, i) => v - base[i]);
    const expected = [0, 0, 0, 0];
    for (const localUV of [[0.5, 0.5], [0, 1]]) {
      expected.fill(0);
      const reads: number[][] = [];
      const inputs = viewInputs(direction, localUV, (texture, uv) => {
        const cx = Math.floor(uv[0] * 8), cy = Math.floor((1 - uv[1]) * 8);
        if (texture === atlas.depth) return [(cx + 1) / 9, 0, 0, 1];
        reads.push(uv);
        return [uv[0] * 0.8, uv[1] * 0.8, 0.25 * 0.8, 0.8];
      }, view);
      for (const [dx, dy] of [[0, 0], [1, 0], [0, 1], [1, 1]]) {
        const cx = Math.max(0, Math.min(7, base[0] + dx));
        const cy = Math.max(0, Math.min(7, base[1] + dy));
        const cdir = new Vector3().copy(octDecodeHemi((cx + 0.5) / 8, (cy + 0.5) / 8));
        const delta = direction.clone().sub(cdir).applyMatrix4(view);
        const h = ((cx + 1) / 9 - 0.5) * 4;
        const inset = 4 / 2048;
        const clamp = (v: number) => Math.max(inset, Math.min(1 - inset, v));
        const u = (cx + clamp(clamp(localUV[0]) + delta.x * h * 0.7 / 4.2)) / 8;
        const v = 1 - (cy + clamp(clamp(localUV[1]) + delta.y * h * 0.7 / 4.2)) / 8;
        const weight = (dx ? frac[0] : 1 - frac[0]) * (dy ? frac[1] : 1 - frac[1]);
        [u, v, 0.25, 0.8].forEach((value, i) => { expected[i] += value * weight; });
      }
      const actual = [...evaluate(material.colorNode as MathGraph, inputs), ...evaluate(material.opacityNode as MathGraph, inputs)];
      actual.forEach((v, i) => expect(v).toBeCloseTo(expected[i], 12));
      expect(reads).toHaveLength(8); // Four taps for each independently evaluated output.
    }
  }
  material.dispose();
});

it.each((["color", "normal"] as const).flatMap((pass) =>
  ["feathered map", "opacity", "alpha map", "vertex tint", "vertex alpha", "node overrides", "opaque bark"]
    .map((kind) => ({ pass, kind }))))(
  "bakes premultiplied $pass with unchanged cutouts: $kind", async ({ pass, kind }) => {
    const source = new MeshStandardNodeMaterial({ alphaTest: 0.1 });
    source.color.setRGB(0.5, 0.75, 0.5);
    const texel = [0.4, 0.8, 0.2, 0.5];
    const tint = [0.5, 0.8, 0.75, kind === "vertex alpha" ? 0.8 : 1];
    const geometry = new PlaneGeometry();
    if (kind !== "opaque bark") source.map = new Texture();
    if (kind === "opacity" || kind === "alpha map") source.opacity = 0.8;
    if (kind === "alpha map") source.alphaMap = new Texture();
    if (kind.startsWith("vertex")) {
      source.vertexColors = true;
      const size = kind === "vertex alpha" ? 4 : 3;
      geometry.setAttribute("color", new Float32BufferAttribute(Array(4).fill(tint.slice(0, size)).flat(), size));
    }
    if (kind === "node overrides") {
      source.colorNode = vec4(0.2, 0.6, 0.1, 0.5);
      source.opacityNode = vec4(0.8, 0, 0, 0).x;
      source.alphaTestNode = vec4(0.1, 0, 0, 0).x;
    }
    const object = new Mesh(geometry, source);
    const captures: MeshStandardNodeMaterial[] = [];
    const renderer = {
      initialized: true, autoClear: true,
      getRenderTarget: () => null, getActiveCubeFace: () => 0, getActiveMipmapLevel: () => 0,
      getScissorTest: () => false, getClearColor: () => new Color(), getClearAlpha: () => 1,
      setClearColor() {}, setScissorTest() {}, setRenderTarget() {}, clear() {},
      render(scene: Scene) { captures.push((scene.children[0] as Mesh).material as MeshStandardNodeMaterial); },
    };
    const atlas = await bakeImpostorAtlas(renderer as unknown as WebGPURenderer, object, { grid: 1, atlasSize: 4 });
    const capture = captures[pass === "color" ? 0 : 1];
    const worldNormal = [-0.6, 0, 0.8];
    const encodedNormal = worldNormal.map((v) => v * 0.5 + 0.5);
    const inputs: GraphInputs = { material: capture, uv: [0.5, 0.5], vertexColor: tint,
      nodes: new Map([[normalWorld, worldNormal]]),
      sample: (texture) => texture === source.alphaMap ? [0.75, 0.75, 0.75, 1] : texel };
    // Evaluate the actual capture graph and Three's later vertex/opacity factors.
    // This proves pre-storage arithmetic; attachment writes still need a GPU check.
    const color = evaluate((capture.colorNode ?? materialColor) as MathGraph, inputs);
    const opacity = evaluate((capture.opacityNode ?? materialOpacity) as MathGraph, inputs)[0];
    const stored = Array.from({ length: 4 }, (_, i) =>
      (color[i] ?? 1) * (capture.vertexColors ? tint[i] : 1) * (i === 3 ? opacity : 1));
    const albedo = kind === "opaque bark" ? source.color.toArray() : [0.2, 0.6, 0.1];
    if (source.vertexColors) albedo.forEach((v, i) => { albedo[i] = v * tint[i]; });
    const channels = pass === "color" ? albedo : encodedNormal;
    const alpha = (kind === "opaque bark" ? 1 : 0.5)
      * (kind === "node overrides" ? 0.8 : source.opacity)
      * (source.alphaMap ? 0.75 : 1) * (source.vertexColors ? tint[3] : 1);
    expect(stored[3]).toBeCloseTo(alpha, 12);
    stored.slice(0, 3).forEach((v, i) => {
      expect(v).toBeCloseTo(channels[i] * alpha, 12);
      expect(v).toBeLessThanOrEqual(alpha);
    });
    if (alpha === 1) expect(stored.slice(0, 3)).toEqual(channels);
    expect(capture.alphaTest).toBe(source.alphaTest);
    expect(capture.alphaTestNode).toBe(source.alphaTestNode);
    expect(capture.vertexColors).toBe(pass === "color" && source.vertexColors);
    expect(captures.slice(1).every((m) => !m.vertexColors)).toBe(true);
    expect(capture.transparent).toBe(false);
    expect(capture.blending).toBe(NoBlending);
    // Compile the real fragment path: cutouts remain hard discards, and Three
    // must not overwrite surviving fractional alpha with its opaque shortcut.
    const gpu = new WebGPURenderer({ canvas: { width: 1, height: 1 } as HTMLCanvasElement });
    gpu.hasFeature = () => false;
    const builder = new WGSLNodeBuilder(new Mesh(geometry, capture), gpu) as unknown as {
      camera: PerspectiveCamera; scene: Scene; build(): void; fragmentShader: string;
    };
    builder.camera = new PerspectiveCamera(); builder.scene = new Scene(); builder.build();
    expect(builder.fragmentShader).toContain("discard;");
    expect(builder.fragmentShader).not.toContain("smoothstep(");
    expect(builder.fragmentShader).toMatch(/DiffuseColor\.w <=/);
    expect(builder.fragmentShader).not.toMatch(/DiffuseColor\.w\s*=\s*1\.0/);
    if (capture.vertexColors) expect(builder.fragmentShader).toMatch(/DiffuseColor = .* \* nodeVarying\d+ \);/);
    const billboard = impostorMaterial(atlas);
    for (const coverage of [0.6, 1]) {
      const recovered = evaluate((pass === "color" ? billboard.colorNode : billboard.normalNode) as MathGraph,
        viewInputs(new Vector3(0, 1, 1), [0.5, 0.5], () => stored.map((v) => v * coverage)));
      recovered.forEach((v, i) => expect(v).toBeCloseTo(pass === "color" ? albedo[i] : worldNormal[i], 12));
      if (pass === "normal" && alpha === 1 && coverage === 1) {
        // Exact old opaque decode, including its two normalization steps.
        const decoded = encodedNormal.map((v) => v * 2 - 1);
        const unit = decoded.map((v) => v / Math.hypot(...decoded));
        expect(recovered).toEqual(unit.map((v) => v / Math.hypot(...unit)));
      }
    }
    if (pass === "normal") {
      // Filtering across two leaves must weight their different normals by
      // their own coverage, just as the albedo atlas weights their colors.
      const neighbour = [0, 1, 0];
      inputs.nodes!.set(normalWorld, neighbour);
      inputs.nodes!.set(source.colorNode ?? materialColor, [1, 1, 1, 1]);
      const neighbourColor = evaluate(capture.colorNode as MathGraph, inputs);
      const neighbourStored = [...neighbourColor.slice(0, 3), neighbourColor[3] * opacity];
      const neighbourAlpha = alpha / (kind === "opaque bark" ? 1 : 0.5);
      expect(neighbourStored[3]).toBeCloseTo(neighbourAlpha, 12);
      // The neighbour has full map alpha. Include transparent padding so
      // recovery must handle both differing intrinsic alpha and filter weights.
      const filtered = stored.map((v, i) => v * 0.25 + neighbourStored[i] * 0.5);
      const recovered = evaluate(billboard.normalNode as MathGraph,
        viewInputs(new Vector3(0, 1, 1), [0.5, 0.5], () => filtered));
      const expected = worldNormal.map((v, i) => v * 0.25 * alpha + neighbour[i] * 0.5 * neighbourAlpha);
      recovered.forEach((v, i) => expect(v).toBeCloseTo(expected[i] / Math.hypot(...expected), 12));
    }
    billboard.dispose();
    atlas.dispose(); geometry.dispose(); source.map?.dispose(); source.alphaMap?.dispose(); source.dispose();
  },
);

it("records three clear-once passes, cutout depth remapping, and disposal of every target", async () => {
  const source = new MeshStandardNodeMaterial({ alphaTest: 0.4 });
  source.color.set("#3a6b22");
  source.colorNode = vec4(0.2, 0.3, 0.4, 0.7);
  source.map = new Texture();
  source.alphaMap = new Texture();
  source.opacity = 0.6;
  const geometry = new BoxGeometry(2, 2, 2);
  const object = new Mesh(geometry, source);
  const targets: RenderTarget[] = [], clears: RenderTarget[] = [];
  const mipAllocations: boolean[] = [], mipRenders: boolean[] = [];
  const captures: Array<{ target: RenderTarget; material: MeshStandardNodeMaterial; viewport: number[] }> = [];
  let current: RenderTarget | null = null;
  const renderer = {
    initialized: true, autoClear: true,
    getRenderTarget: () => current, getActiveCubeFace: () => 0, getActiveMipmapLevel: () => 0,
    getScissorTest: () => false, getClearColor: () => new Color(), getClearAlpha: () => 1,
    setClearColor() {}, setScissorTest() {},
    setRenderTarget(target: RenderTarget | null) { current = target; if (target) targets.push(target); },
    clear() { clears.push(current!); mipAllocations.push(current!.texture.generateMipmaps); },
    render(scene: Scene) {
      mipRenders.push(current!.texture.generateMipmaps);
      captures.push({ target: current!, material: (scene.children[0] as Mesh).material as MeshStandardNodeMaterial, viewport: current!.viewport.toArray() });
    },
  };
  const atlas = await bakeImpostorAtlas(renderer as unknown as WebGPURenderer, object, { grid: 2, atlasSize: 16 });
  expect(clears).toEqual(targets);
  expect(targets).toHaveLength(3);
  expect(mipAllocations).toEqual([true, true, false]);
  expect(mipRenders).toEqual([false, false, false, true, false, false, false, true, false, false, false, false]);
  for (const target of targets.slice(0, 2)) {
    expect(target.texture.type).toBe(HalfFloatType);
    expect(target.texture.generateMipmaps).toBe(true);
    expect(target.texture.minFilter).toBe(LinearMipmapLinearFilter);
    expect(target.texture.magFilter).toBe(LinearFilter);
  }
  expect(targets[2].texture.type).toBe(UnsignedByteType);
  expect(targets[2].texture.generateMipmaps).toBe(false);
  expect(targets[2].texture.minFilter).toBe(LinearFilter);
  expect(captures).toHaveLength(12);
  expect(captures[0].material.color.equals(source.color)).toBe(true);
  const bakedColor = evaluate(captures[0].material.colorNode as MathGraph, {
    material: captures[0].material, uv: [0.5, 0.5], sample: () => [1, 1, 1, 1],
  });
  bakedColor.forEach((v, i) => expect(v).toBeCloseTo([0.084, 0.126, 0.168, 0.7][i], 12));
  expect(captures[0].material.toneMapped).toBe(false);
  expect(captures[0].material.fog).toBe(false);
  for (let pass = 0; pass < 3; pass++) {
    expect(captures.slice(pass * 4, pass * 4 + 4).map((c) => c.viewport)).toEqual([
      [0, 8, 8, 8], [8, 8, 8, 8], [0, 0, 8, 8], [8, 0, 8, 8],
    ]);
    expect(captures[pass * 4].material.alphaTest).toBe(0.4);
    expect(captures[pass * 4].material.map).toBe(source.map);
    expect(captures[pass * 4].material.alphaMap).toBe(source.alphaMap);
    expect(captures[pass * 4].material.opacity).toBe(0.6);
  }
  const depth = captures[8].material;
  for (const [distanceInRadii, expected] of [[1, 0], [2, 0], [3, 0.5], [4, 1], [5, 1]]) {
    const value = evaluate(depth.colorNode as MathGraph, { nodes: new Map([[positionView, [0, 0, -distanceInRadii * atlas.meta.radius]]]) });
    value.slice(0, 3).forEach((d) => expect(d).toBeCloseTo(expected, 12));
    expect(value[3]).toBe(0.7);
  }
  expect(atlas.depth).toBe(targets[2].texture);
  expect(object.material).toBe(source);
  expect(current).toBeNull();
  expect(renderer.autoClear).toBe(true);
  const disposed: RenderTarget[] = [];
  targets.forEach((target) => target.addEventListener("dispose", () => disposed.push(target)));
  atlas.dispose();
  expect(disposed).toEqual(targets);
  geometry.dispose(); source.map.dispose(); source.alphaMap.dispose(); source.dispose();
});
