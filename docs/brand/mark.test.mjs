// The 3D mark (ThreeGPU_Mark.glb, built by build_mark.py) must draw the 2D mark
// (threegpu-mark.svg) exactly when seen from the front with an orthographic camera.
// Run: node --test docs/brand/mark.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const here = new URL("./", import.meta.url);
const N = 1024;            // raster size for both images, covering the SVG's 512 viewBox
const PX = N / 512;        // raster pixels per SVG unit
const S = 4 / 512;         // build_mark.py: SVG units to metres

// ---- the SVG: four facet polygons clipped by the rounded outline -------------------
function svgFacets() {
  const svg = readFileSync(new URL("threegpu-mark.svg", here), "utf8");
  const facets = {};
  for (const m of svg.matchAll(/<path d="M([^"]+?) Z" fill="url\(#(\w+)\)"\/>/g)) {
    facets[m[2]] = m[1].split(" L").map((p) => p.trim().split(/\s+/).map(Number));
  }
  const clip = svg.match(/<clipPath[^>]*><path d="([^"]+)"/)[1];
  return { facets, outline: flattenOutline(clip) };
}

// M x y, L x y and Q cx cy x y commands, as written in threegpu-mark.svg.
function flattenOutline(d) {
  const tokens = d.replace(/Z/g, "").trim().split(/\s+/);
  const pts = [];
  let i = 0, cur = null;
  while (i < tokens.length) {
    const cmd = tokens[i++];
    if (cmd === "M" || cmd === "L") {
      cur = [Number(tokens[i++]), Number(tokens[i++])];
      pts.push(cur);
    } else if (cmd === "Q") {
      const c = [Number(tokens[i++]), Number(tokens[i++])];
      const end = [Number(tokens[i++]), Number(tokens[i++])];
      for (let k = 1; k <= 16; k++) {
        const t = k / 16, u = 1 - t;
        pts.push([u * u * cur[0] + 2 * u * t * c[0] + t * t * end[0], u * u * cur[1] + 2 * u * t * c[1] + t * t * end[1]]);
      }
      cur = end;
    } else throw new Error(`unexpected path command ${cmd}`);
  }
  return pts;
}

function inside(poly, x, y) {
  let hit = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i], [xj, yj] = poly[j];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) hit = !hit;
  }
  return hit;
}

function rasterSvg({ facets, outline }) {
  const out = {};
  for (const [name, poly] of Object.entries(facets)) {
    const img = new Uint8Array(N * N);
    for (let py = 0; py < N; py++) for (let px = 0; px < N; px++) {
      const x = (px + 0.5) / PX, y = (py + 0.5) / PX;
      if (inside(poly, x, y) && inside(outline, x, y)) img[py * N + px] = 1;
    }
    out[name] = img;
  }
  return out;
}

// ---- the GLB: front orthographic projection of each facet node ---------------------
function readGlb(path) {
  const buf = readFileSync(path);
  const jsonLen = buf.readUInt32LE(12);
  const json = JSON.parse(buf.subarray(20, 20 + jsonLen).toString("utf8"));
  const binStart = 20 + jsonLen + 8;
  const accessor = (index) => {
    const acc = json.accessors[index], view = json.bufferViews[acc.bufferView];
    const offset = binStart + (view.byteOffset ?? 0) + (acc.byteOffset ?? 0);
    const width = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 }[acc.type];
    const Array_ = { 5126: Float32Array, 5125: Uint32Array, 5123: Uint16Array, 5121: Uint8Array }[acc.componentType];
    const bytes = buf.buffer.slice(buf.byteOffset + offset, buf.byteOffset + offset + acc.count * width * Array_.BYTES_PER_ELEMENT);
    return { data: new Array_(bytes), width, count: acc.count };
  };
  return { json, accessor };
}

// Facet_<Name> -> the SVG gradient id of that facet.
const FACET_TO_SVG = { Left: "left", Top: "top", Right: "right", Bottom: "bottom" };

// The projection below uses each facet node's translation only. Hold the GLB to that.
function assertPlainTransforms({ json }) {
  for (const node of json.nodes) {
    assert.ok(!node.matrix, `${node.name}: matrix transform`);
    assert.deepEqual(node.rotation ?? [0, 0, 0, 1], [0, 0, 0, 1], `${node.name}: rotated`);
    assert.deepEqual(node.scale ?? [1, 1, 1], [1, 1, 1], `${node.name}: scaled`);
    if (!node.name?.startsWith("Facet_")) assert.deepEqual(node.translation ?? [0, 0, 0], [0, 0, 0], `${node.name}: moved`);
  }
}

function rasterGlb({ json, accessor }, nudge = {}) {
  const out = {};
  for (const node of json.nodes) {
    const name = node.name?.replace(/^Facet_/, "");
    if (!(name in FACET_TO_SVG) || node.mesh === undefined) continue;
    const [tx, ty] = node.translation ?? [0, 0, 0];
    const [nx, ny] = nudge[name] ?? [0, 0];
    const img = new Uint8Array(N * N);
    for (const prim of json.meshes[node.mesh].primitives) {
      const pos = accessor(prim.attributes.POSITION);
      const idx = accessor(prim.indices);
      // glTF is Y-up; build_mark.py maps SVG (x, y) to (x*S - 2, ., 2 - y*S).
      const svgXY = (v) => [
        (pos.data[v * 3] + tx + nx) / S + 256,
        256 - (pos.data[v * 3 + 1] + ty + ny) / S,
      ];
      for (let t = 0; t < idx.count; t += 3) {
        fillTriangle(img, svgXY(idx.data[t]), svgXY(idx.data[t + 1]), svgXY(idx.data[t + 2]));
      }
    }
    out[name] = img;
  }
  return out;
}

function fillTriangle(img, a, b, c) {
  const area = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
  if (Math.abs(area) < 1e-9) return; // edge-on side wall
  const xs = [a[0], b[0], c[0]].map((v) => v * PX), ys = [a[1], b[1], c[1]].map((v) => v * PX);
  const x0 = Math.max(0, Math.floor(Math.min(...xs))), x1 = Math.min(N - 1, Math.ceil(Math.max(...xs)));
  const y0 = Math.max(0, Math.floor(Math.min(...ys))), y1 = Math.min(N - 1, Math.ceil(Math.max(...ys)));
  for (let py = y0; py <= y1; py++) for (let px = x0; px <= x1; px++) {
    const x = (px + 0.5) / PX, y = (py + 0.5) / PX;
    const w0 = (b[0] - x) * (c[1] - y) - (b[1] - y) * (c[0] - x);
    const w1 = (c[0] - x) * (a[1] - y) - (c[1] - y) * (a[0] - x);
    const w2 = (a[0] - x) * (b[1] - y) - (a[1] - y) * (b[0] - x);
    if ((w0 >= 0 && w1 >= 0 && w2 >= 0) || (w0 <= 0 && w1 <= 0 && w2 <= 0)) img[py * N + px] = 1;
  }
}

function iou(a, b) {
  let both = 0, either = 0;
  for (let i = 0; i < a.length; i++) { both += a[i] & b[i]; either += a[i] | b[i]; }
  return both / either;
}

const GLB = process.env.THREEGPU_MARK_GLB ?? new URL("ThreeGPU_Mark.glb", here); // override: mutant builds
const svg = rasterSvg(svgFacets());
const glb = readGlb(GLB);

test("seen from the front, every 3D facet covers its SVG facet", () => {
  assertPlainTransforms(glb);
  const front = rasterGlb(glb);
  assert.deepEqual(Object.keys(front).sort(), ["Bottom", "Left", "Right", "Top"]);
  for (const [name, id] of Object.entries(FACET_TO_SVG)) {
    const score = iou(front[name], svg[id]);
    console.log(`${name}: overlap ${score.toFixed(4)}`);
    assert.ok(score > 0.99, `${name}: overlap ${score.toFixed(4)} with the SVG facet`);
  }
});

test("the comparison catches a facet moved by 4 SVG units", () => {
  const moved = rasterGlb(glb, { Top: [4 * S, 0] });
  assert.ok(iou(moved.Top, svg.top) < 0.99, "a moved facet must fail the check");
});

// Depth of one facet's front surface (glTF +Z faces the viewer) at an SVG point: the
// largest z among its triangles that cover the point, interpolated across the triangle.
function frontDepth({ json, accessor }, facet, [sx, sy]) {
  const node = json.nodes.find((n) => n.name === `Facet_${facet}`);
  const [tx, ty, tz] = node.translation ?? [0, 0, 0];
  let best = -Infinity;
  for (const prim of json.meshes[node.mesh].primitives) {
    const pos = accessor(prim.attributes.POSITION), idx = accessor(prim.indices);
    const at = (v) => [(pos.data[v * 3] + tx) / S + 256, 256 - (pos.data[v * 3 + 1] + ty) / S, pos.data[v * 3 + 2] + tz];
    for (let t = 0; t < idx.count; t += 3) {
      const [a, b, c] = [at(idx.data[t]), at(idx.data[t + 1]), at(idx.data[t + 2])];
      const area = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
      if (Math.abs(area) < 1e-6) continue; // side wall, edge-on from the front
      const wa = ((b[0] - sx) * (c[1] - sy) - (b[1] - sy) * (c[0] - sx)) / area;
      const wb = ((c[0] - sx) * (a[1] - sy) - (c[1] - sy) * (a[0] - sx)) / area;
      const wc = 1 - wa - wb;
      if (wa < -1e-4 || wb < -1e-4 || wc < -1e-4) continue;
      best = Math.max(best, wa * a[2] + wb * b[2] + wc * c[2]);
    }
  }
  assert.ok(best > -Infinity, `${facet} does not cover (${sx}, ${sy}) from the front`);
  return best;
}

test("the illusion: three joints meet in depth, the bottom-left one hides a jump", () => {
  const mid = ([ax, ay], [bx, by]) => [(ax + bx) / 2, (ay + by) / 2];
  const joints = [
    ["Left", "Top", mid([120, 45], [265, 210]), "meets"],
    ["Top", "Right", mid([465, 180], [300, 305]), "meets"],
    ["Right", "Bottom", mid([410, 370], [300, 305]), "meets"],
    ["Bottom", "Left", mid([40, 475], [205, 255]), "jumps"],
  ];
  for (const [a, b, at, kind] of joints) {
    const gap = Math.abs(frontDepth(glb, a, at) - frontDepth(glb, b, at));
    if (kind === "meets") assert.ok(gap < 0.01, `${a}/${b} should meet; depth gap ${gap.toFixed(3)}`);
    else assert.ok(gap > 0.5, `${a}/${b} should hide a jump; depth gap ${gap.toFixed(3)}`);
  }
});

test("the GLB stays inside its budget", () => {
  let triangles = 0;
  for (const mesh of glb.json.meshes) for (const prim of mesh.primitives) triangles += glb.accessor(prim.indices).count / 3;
  const bytes = readFileSync(GLB).length;
  console.log(`ThreeGPU_Mark.glb: ${triangles} triangles, ${bytes} bytes`);
  // Provisional until plan:site X1.0 sets the real budget; built at 852 and 58 KB (16 KB brotli).
  assert.ok(triangles <= 1200, `${triangles} triangles`);
  assert.ok(bytes <= 80_000, `${bytes} bytes before compression`);
});
