// Hemi-octahedral tree impostor spike. Directions use world +Y as up.
// The square is the upper octahedron's diamond rotated 45 degrees, not the
// full-octahedron lower-face fold. Every point in the square has one inverse.
import * as THREE from "three/webgpu";
import {
  abs, billboarding, cameraPosition, cameraViewMatrix, dFdx, dFdy, float, Fn, fwidth, materialColor,
  materialNormal, materialOpacity, modelPosition, modelWorldMatrix, modelWorldMatrixInverse, normalWorld,
  positionGeometry, positionView, smoothstep, texture, uniform, uv, varying, vec2, vec3, vec4, vertexColor,
} from "three/tsl";
import { currentInstanceMatrixNode } from "./grass-shading";

export const IMPOSTOR_GRID = 8;
export const IMPOSTOR_ATLAS_SIZE = 2048;
const FIT_MARGIN = 1.05;
const DIRECTION_EPSILON = 1e-12;
const IMPOSTOR_ALPHA_CUTOFF = 0.25;
const IMPOSTOR_ALPHA_FLOOR = 0.125;
export interface Direction { x: number; y: number; z: number }
export interface UV { u: number; v: number }

/** Reflect below-ground views into the supported hemisphere; zero means +Y. */
export function octEncodeHemi(dir: Direction): UV {
  const sum = Math.max(Math.abs(dir.x) + Math.abs(dir.y) + Math.abs(dir.z), DIRECTION_EPSILON);
  const x = dir.x / sum;
  const z = dir.z / sum;
  // PARITY: octEncodeHemiNode and its numerical graph test pin this expression.
  return { u: (x - z + 1) * 0.5, v: (x + z + 1) * 0.5 };
}

/** Inverse of the rotated upper-face diamond, including its horizon edges. */
export function octDecodeHemi(u: number, v: number): Direction {
  const x = u + v - 1;
  const z = v - u;
  const y = Math.max(0, 1 - Math.abs(x) - Math.abs(z));
  const length = Math.hypot(x, y, z);
  return { x: x / length, y: y / length, z: z / length };
}

function checkGrid(grid: number) {
  if (!Number.isInteger(grid) || grid < 1) throw new Error("Impostor grid must be a positive integer");
}

/** Pixel boundaries, with logical row zero at the atlas's bottom (UV v=0). */
export function cellRect(cellX: number, cellY: number, grid: number, atlasSize: number) {
  checkGrid(grid);
  if (!Number.isInteger(atlasSize) || atlasSize < grid || atlasSize % grid !== 0) {
    throw new Error("Impostor atlas size must be a positive multiple of grid");
  }
  const size = atlasSize / grid;
  return { x: cellX * size, y: cellY * size, w: size, h: size };
}

/** Cell boundaries map exactly; a local (0.5,0.5) samples the cell centre. */
export function cellUV(local: UV, cellX: number, cellY: number, grid: number): UV {
  return { u: (cellX + local.u) / grid, v: (cellY + local.v) / grid };
}

/** Nearest centre in the UV lattice; ties go to the higher cell. */
export function dirToCell(dir: Direction, grid: number) {
  checkGrid(grid);
  const { u, v } = octEncodeHemi(dir);
  return {
    cellX: Math.min(grid - 1, Math.max(0, Math.floor(u * grid))),
    cellY: Math.min(grid - 1, Math.max(0, Math.floor(v * grid))),
  };
}

export function orbitCamPos(dir: Direction, radius: number, target: Direction): Direction {
  return { x: target.x + dir.x * radius, y: target.y + dir.y * radius, z: target.z + dir.z * radius };
}

/** A bounding sphere fits every orthographic view, without changing cell scale. */
export function fitOrtho(bounds: { min: Direction; max: Direction }, margin = FIT_MARGIN) {
  const dx = bounds.max.x - bounds.min.x;
  const dy = bounds.max.y - bounds.min.y;
  const dz = bounds.max.z - bounds.min.z;
  const radius = Math.hypot(dx, dy, dz) * 0.5;
  if (![dx, dy, dz, radius, margin].every(Number.isFinite) || Math.min(dx, dy, dz) < 0 || radius <= 0 || margin < 1) {
    throw new Error("Impostor bounds must be finite and nonempty; margin must be >= 1");
  }
  return { radius, halfExtent: radius * margin };
}

// As in wind.ts, use a small arithmetic surface rather than expanding three's
// recursive TSL type graph. The runtime objects are still ordinary TSL nodes.
interface Chain {
  readonly x: Chain; readonly y: Chain; readonly z: Chain;
  readonly rgb: Chain; readonly a: Chain;
  readonly xy: Chain;
  add(v: Chain | number): Chain;
  sub(v: Chain | number): Chain;
  mul(v: Chain | number): Chain;
  div(v: Chain | number): Chain;
  max(v: Chain | number): Chain;
  floor(): Chain;
  ceil(): Chain;
  log2(): Chain;
  exp2(): Chain;
  clamp(low: Chain | number, high: Chain | number): Chain;
  normalize(): Chain;
  length(): Chain;
  equal(v: number): Chain;
  select(yes: Chain, no: Chain): Chain;
}
const chain = (node: unknown) => node as Chain;
const node = (value: Chain) => value as unknown as THREE.Node;

// Only levels that keep every cell boundary on an integer texel are isolated.
// E.g. 256px cells allow LOD 8; 6px cells allow only LOD 1, not floor(log2(6)).
function isolatedMipLevel(cellSize: number): number {
  let level = 0;
  while (Number.isInteger(cellSize) && cellSize > 1 && cellSize % 2 === 0) {
    level++;
    cellSize /= 2;
  }
  return level;
}

/** EXACT mirror of octEncodeHemi: L1 projection, then (x-z,x+z)*0.5+0.5. */
export function octEncodeHemiNode(direction: THREE.Node): THREE.Node {
  const d = chain(direction);
  const sum = chain(abs(node(d.x) as never)).add(chain(abs(node(d.y) as never)))
    .add(chain(abs(node(d.z) as never))).max(DIRECTION_EPSILON);
  const x = d.x.div(sum);
  const z = d.z.div(sum);
  return vec2(node(x.sub(z).add(1).mul(0.5)) as never, node(x.add(z).add(1).mul(0.5)) as never);
}

export interface ImpostorAtlas {
  color: THREE.Texture;
  normal: THREE.Texture;
  /** Linear view depth: front of the fit sphere = 0, back = 1; cutout alpha. */
  depth: THREE.Texture;
  grid: number;
  meta: { atlasSize: number; centre: THREE.Vector3; radius: number; halfExtent: number };
  /** Owns all three render targets, including their depth attachments. */
  dispose(): void;
}

export interface ImpostorBakeOptions { grid?: number; atlasSize?: number; margin?: number }

// Basic's default setupNormal ignores normalNode. Honor it in this capture
// material so the bark's TSL tangent-space perturbation survives the bake.
class CaptureMaterial extends THREE.MeshBasicNodeMaterial {
  setupNormal() { return this.normalNode ?? materialNormal; }
}

type CapturePass = "color" | "normal" | "depth";
function captureMaterial(source: THREE.Material, pass: CapturePass, distance: Chain, radius: Chain): CaptureMaterial {
  const original = source as THREE.MeshStandardNodeMaterial;
  const result = new CaptureMaterial();
  result.color.copy(original.color);
  result.map = original.map;
  result.alphaMap = original.alphaMap;
  result.opacity = original.opacity;
  result.alphaTest = original.alphaTest;
  result.side = original.side;
  result.visible = original.visible;
  result.vertexColors = original.vertexColors;
  result.normalNode = original.normalNode ?? null;
  result.positionNode = original.positionNode ?? null;
  result.opacityNode = original.opacityNode ?? null;
  result.alphaTestNode = original.alphaTestNode ?? null;
  result.toneMapped = false;
  result.fog = false;
  if (pass === "color") {
    const color = chain(vec4((original.colorNode ?? materialColor) as never));
    let alpha = color.a.mul(chain(float((original.opacityNode ?? materialOpacity) as never)));
    if (original.vertexColors) alpha = alpha.mul(chain(vertexColor()).a);
    // Filtering and sample-time recovery require premultiplied atlas RGB.
    // Three still applies vertex tint and opacity to the output once below.
    result.colorNode = vec4(node(color.rgb.mul(alpha)) as never, node(color.a) as never);
    // Keep fractional alpha without blending; the opaque shortcut forces it to 1.
    result.blending = THREE.NoBlending;
  } else {
    // Keep precisely the same alpha test in all passes, including the leaf
    // map's cutout. An override normal material without this bakes solid leaves.
    let alpha = chain(vec4((original.colorNode ?? materialColor) as never)).a;
    const d = chain(positionView).z.mul(-1).sub(distance.sub(radius)).div(radius.mul(2)).clamp(0, 1);
    const channels = pass === "normal" ? chain(normalWorld).mul(0.5).add(0.5) : chain(vec3(node(d) as never));
    if (pass === "normal") {
      // Keep vertex alpha for coverage without tinting the encoded normal.
      if (original.vertexColors) alpha = alpha.mul(chain(vertexColor()).a);
      const coverage = alpha.mul(chain(float((original.opacityNode ?? materialOpacity) as never)));
      // Match the color atlas's weights before filtering and normal recovery.
      result.colorNode = vec4(node(channels.mul(coverage)) as never, node(alpha) as never);
      result.blending = THREE.NoBlending;
    } else {
      result.colorNode = vec4(node(channels) as never, node(alpha) as never);
    }
    // Vertex colours tint albedo, never the encoded normal or depth.
    result.vertexColors = false;
  }
  return result;
}

let rendererBakeBarrier: Promise<void> = Promise.resolve();

/**
 * Capture a static mesh/group with standard or standard-node materials.
 * Colour is linear, UNLIT albedo: baking scene lighting would light it twice.
 * World normals include the source normalNode. Clone the hierarchy, share its
 * geometry/textures, and replace only the clone's materials; the caller's tree
 * never leaves its parent. The default card supports translation; the
 * instanced material option also supports yaw relative to this bake's frame.
 *
 * No await occurs while renderer state is changed: the animation loop cannot
 * render into an atlas halfway through a bake. The promise chain serializes
 * callers and recovers after failure. There is no readback or GPU persistence.
 */
export function bakeImpostorAtlas(
  renderer: THREE.WebGPURenderer,
  object3D: THREE.Object3D,
  opts: ImpostorBakeOptions = {},
): Promise<ImpostorAtlas> {
  const pending = rendererBakeBarrier.then(async () => {
    if (!renderer.initialized) await renderer.init();
    return bake(renderer, object3D, opts);
  });
  rendererBakeBarrier = pending.then(() => undefined, () => undefined);
  return pending;
}

function bake(renderer: THREE.WebGPURenderer, object3D: THREE.Object3D, opts: ImpostorBakeOptions): ImpostorAtlas {
  const grid = opts.grid ?? IMPOSTOR_GRID;
  const atlasSize = opts.atlasSize ?? IMPOSTOR_ATLAS_SIZE;
  cellRect(0, 0, grid, atlasSize); // Validate before allocating GPU resources.
  object3D.updateWorldMatrix(true, true);
  const bounds = new THREE.Box3().setFromObject(object3D);
  const centre = bounds.getCenter(new THREE.Vector3());
  const { radius, halfExtent } = fitOrtho(bounds, opts.margin);
  const capture = object3D.clone(true);
  capture.matrix.copy(object3D.matrixWorld);
  capture.matrixAutoUpdate = false;
  const scene = new THREE.Scene();
  scene.add(capture);
  const replacements: Array<{ mesh: THREE.Mesh; original: THREE.Material | THREE.Material[] } & Record<CapturePass, THREE.Material[]>> = [];
  const temporary: THREE.Material[] = [];
  const makeTarget = (filtered: boolean) => new THREE.RenderTarget(atlasSize, atlasSize, {
    depthBuffer: true, magFilter: THREE.LinearFilter,
    // Mip levels store very small premultiplied values. RGBA8 loses their hue.
    type: filtered ? THREE.HalfFloatType : THREE.UnsignedByteType,
    generateMipmaps: filtered,
    minFilter: filtered ? THREE.LinearMipmapLinearFilter : THREE.LinearFilter,
  });
  const colorRT = makeTarget(true);
  const normalRT = makeTarget(true);
  const depthRT = makeTarget(false);
  colorRT.texture.colorSpace = THREE.LinearSRGBColorSpace;
  normalRT.texture.colorSpace = THREE.NoColorSpace;
  depthRT.texture.colorSpace = THREE.NoColorSpace;
  const distance = radius * 3;
  const depthDistance = chain(uniform(distance));
  const depthRadius = chain(uniform(radius));
  const previous = {
    target: renderer.getRenderTarget(), face: renderer.getActiveCubeFace(), mip: renderer.getActiveMipmapLevel(),
    scissorTest: renderer.getScissorTest(), clear: renderer.getClearColor(new THREE.Color()),
    alpha: renderer.getClearAlpha(), autoClear: renderer.autoClear,
  };
  try {
    capture.traverse((child) => {
      if (!(child as THREE.Mesh).isMesh) return;
      const mesh = child as THREE.Mesh;
      const original = mesh.material;
      const materials = Array.isArray(original) ? original : [original];
      const make = (pass: CapturePass) => materials.map((material) => {
        const replacement = captureMaterial(material, pass, depthDistance, depthRadius);
        temporary.push(replacement);
        return replacement;
      });
      replacements.push({ mesh, original, color: make("color"), normal: make("normal"), depth: make("depth") });
    });
    // Orbit outside the sphere; identical near/far and projection for every cell.
    const camera = new THREE.OrthographicCamera(-halfExtent, halfExtent, halfExtent, -halfExtent, radius, radius * 5);
    renderer.autoClear = false;
    renderer.setClearColor(0x000000, 0);
    for (const [pass, target] of [["color", colorRT], ["normal", normalRT], ["depth", depthRT]] as const) {
      for (const entry of replacements) {
        entry.mesh.material = Array.isArray(entry.original) ? entry[pass] : entry[pass][0];
      }
      renderer.setRenderTarget(target);
      renderer.setScissorTest(false);
      // WebGPU attachment clears are not scissored. Clear ONCE per atlas or
      // each cell erases all preceding cells (a WebGL translation trap).
      renderer.clear(true, true, false);
      renderer.setScissorTest(true);
      target.scissorTest = true;
      for (let cy = 0; cy < grid; cy++) for (let cx = 0; cx < grid; cx++) {
        const dir = octDecodeHemi((cx + 0.5) / grid, (cy + 0.5) / grid);
        camera.position.copy(orbitCamPos(dir, distance, centre));
        camera.up.set(0, dir.y > 0.9999 ? 0 : 1, dir.y > 0.9999 ? 1 : 0);
        camera.lookAt(centre);
        const rect = cellRect(cx, cy, grid, atlasSize);
        // WebGPU viewport origin is top-left. Packing math is bottom-up;
        // the sampling node below also converts its logical V to native V.
        const top = atlasSize - rect.y - rect.h;
        // RT rectangles are independent of the canvas's viewport/scissor.
        // Leave the canvas rectangles (and their depth range) untouched.
        target.viewport.set(rect.x, top, rect.w, rect.h);
        target.scissor.copy(target.viewport);
        // clear() allocated the full mip chain. Three regenerates it after
        // render(), so defer that work until the final cell of each atlas.
        target.texture.generateMipmaps = pass !== "depth" && cx === grid - 1 && cy === grid - 1;
        renderer.render(scene, camera);
      }
    }
    return {
      color: colorRT.texture, normal: normalRT.texture, depth: depthRT.texture, grid,
      meta: { atlasSize, centre, radius, halfExtent },
      dispose() { colorRT.dispose(); normalRT.dispose(); depthRT.dispose(); },
    };
  } catch (error) {
    colorRT.dispose();
    normalRT.dispose();
    depthRT.dispose();
    throw error;
  } finally {
    for (const entry of replacements) entry.mesh.material = entry.original;
    for (const material of temporary) material.dispose();
    renderer.setRenderTarget(previous.target, previous.face, previous.mip);
    renderer.setScissorTest(previous.scissorTest);
    renderer.setClearColor(previous.clear, previous.alpha);
    renderer.autoClear = previous.autoClear;
  }
}

/**
 * One 1x1 PlaneGeometry, centred at meta.centre and scaled on BOTH axes by
 * 2*meta.halfExtent. The padding is part of the orthographic projection; using
 * just the AABB's width/height would shrink and stretch the reconstructed tree.
 * The default path supports translation and keeps camera-right/up billboarding.
 * With `{ instanced: true }`, each instance matrix places the card's CENTRE
 * (not the tree's root), with yaw about +Y and positive UNIFORM scale equal to
 * 2*meta.halfExtent times the desired tree scale. The mesh and its parents must
 * also use only translation, yaw and positive uniform scale. Cards face each
 * instance's camera direction about world +Y. Disable frustum culling or supply
 * bounds that enclose every rotated card. A plain Mesh also works in this mode.
 * Keep both parked research uniforms at zero for instanced cards.
 *
 * At 1:1, use the existing derivative-smoothed 0.25 alpha cutoff (floor 0.125).
 * Over the first mip level, transition to the mip's actual average coverage;
 * thresholding that average would erase sparse trees at forest distances.
 * Alpha-to-coverage maps that opacity to the renderer's MSAA samples.
 * Without MSAA, retain cutoffs: opaque draws cannot represent fractional alpha.
 * Filtered RGB/encoded normals are divided by their coverage before shading,
 * removing the transparent-black atlas background from partially covered taps.
 * Lambert lighting uses the baked normals with scene lights, without specular
 * highlights or scene-environment lighting. Environment-only scenes need a light.
 * Runtime fog stays enabled, matching near-mesh foliage.
 *
 * DEFAULT is nearest-cell (parallaxScale 0, blendMode 0).
 * uniforms.parallaxScale (0..1) and uniforms.blendMode (0 nearest, 1 bilinear)
 * drive PARKED RESEARCH — depth-parallax + 4-cell blending meant to remove the
 * orbit pop. Verified on device 2026-09-08: they do NOT yet align the taps.
 * Parallax > 0 shears the trunk into a double image; blend at any parallax
 * averages thin leaves below the alpha cutout and erodes the foliage. So both
 * stay OFF by default until the depth-corrected-billboard math is right; the
 * depth channel is baked and ready for that work. See the impostor memory.
 * Both zero selects the nearest view without reading the depth atlas.
 */
export function impostorMaterial(
  { color, normal, depth, grid, meta }: ImpostorAtlas,
  { instanced = false }: { instanced?: boolean } = {},
) {
  checkGrid(grid);
  // Physical was chosen because Standard has no specularIntensity control;
  // setting a made-up property there does NOT suppress its highlights. But r185's
  // PhysicalLightingModel.direct hardcodes f90=1, even with specularIntensity=0
  // and black specularColor. envMapIntensity also cannot disable a SCENE
  // environment (MaterialProperties uses scene.environmentIntensity instead).
  // Lambert expresses the intended diffuse-only response without those paths.
  const uniforms = { parallaxScale: uniform(0), blendMode: uniform(0) };
  const material = Object.assign(
    new THREE.MeshLambertNodeMaterial(),
    { uniforms },
  );
  let centre = chain(modelPosition);
  let yaw: Chain | undefined;
  if (instanced) {
    // Read instance attributes in the VERTEX stage only. The varyings are
    // constant across each card, including on the large-batch attribute path.
    const world = chain(Fn((builder) => {
      const object = builder.object as THREE.InstancedMesh;
      return object.isInstancedMesh
        ? modelWorldMatrix.mul(currentInstanceMatrixNode(object, builder))
        : modelWorldMatrix;
    })());
    centre = chain(varying(node(world.mul(chain(vec4(0, 0, 0, 1))).rgb) as never));
    const axisX = world.mul(chain(vec4(1, 0, 0, 0))).rgb;
    const scale = axisX.length();
    // The first column of R_y is (cos(yaw), 0, -sin(yaw)). Strip scale.
    yaw = chain(varying(vec2(node(axisX.x) as never, node(axisX.z) as never).normalize()));
    const toCamera = chain(cameraPosition).sub(centre);
    const right = chain(vec3(node(toCamera.z) as never, 0, node(toCamera.x.mul(-1)) as never));
    const horizontalLength = right.length();
    // Directly overhead the azimuth is undefined; choose +X without NaNs.
    const safeRight = horizontalLength.equal(0).select(chain(vec3(1, 0, 0)), right.div(horizontalLength.max(DIRECTION_EPSILON)));
    const offset = safeRight.mul(chain(positionGeometry).x)
      .add(chain(vec3(0, 1, 0)).mul(chain(positionGeometry).y)).mul(scale);
    const worldPosition = centre.add(offset);
    // positionNode runs AFTER Three's instance transform. Replace that result
    // in mesh-local space, so projection AND PBR positions use the actual card.
    material.positionNode = node(chain(modelWorldMatrixInverse).mul(chain(vec4(node(worldPosition) as never, 1))).rgb);
  } else {
    material.vertexNode = billboarding({ horizontal: true, vertical: true });
  }
  const worldDirection = chain(cameraPosition).sub(centre).normalize();
  const direction = yaw ? chain(vec3(
    node(yaw.x.mul(worldDirection.x).add(yaw.y.mul(worldDirection.z))) as never,
    node(worldDirection.y) as never,
    node(yaw.x.mul(worldDirection.z).sub(yaw.y.mul(worldDirection.x))) as never,
  )) : worldDirection;
  const encoded = chain(octEncodeHemiNode(node(direction)));
  const cell = encoded.mul(grid).floor().clamp(0, grid - 1);
  const size = (color.image as { width: number }).width;
  const cellSize = size / grid;
  const maxMip = color.generateMipmaps && normal.generateMipmaps ? isolatedMipLevel(cellSize) : 0;
  // Derive the footprint from the continuous card UV, BEFORE view selection,
  // clamping or parked parallax. Atlas-cell jumps must not affect the LOD.
  const footprint = chain(dFdx(uv())).length().max(chain(dFdy(uv())).length()).mul(cellSize);
  const lod = maxMip ? footprint.max(1).log2().clamp(0, maxMip) : chain(float(0));
  // Trilinear filtering also reads ceil(LOD). Keep BOTH levels inside the cell.
  const mipInset = lod.ceil().exp2().mul(0.5 / cellSize);
  const inset = 0.5 * grid / size;
  const localUV = chain(uv()).clamp(inset, 1 - inset);
  // WGSLNodeBuilder.isFlipY() is false: unlike the WebGL backend, WebGPU
  // does NOT flip render-target samples for us. PlaneGeometry's top is v=1,
  // whereas a rendered attachment's top row is v=0. Convert once, explicitly.
  const atlasUV = (cell: Chain, local: Chain) => {
    const logicalUV = cell.add(local).div(grid);
    return vec2(node(logicalUV.x) as never, node(logicalUV.y.mul(-1).add(1)) as never);
  };
  const tap = (cell: Chain) => {
    const baseUV = atlasUV(cell, localUV);
    const centreUV = cell.add(0.5).div(grid);
    // EXACT inverse of octEncodeHemiNode, including the horizon edges.
    const x = centreUV.x.add(centreUV.y).sub(1);
    const z = centreUV.y.sub(centreUV.x);
    const y = chain(abs(node(x) as never)).add(chain(abs(node(z) as never))).mul(-1).add(1).max(0);
    const cdir = chain(vec3(node(x) as never, node(y) as never, node(z) as never)).normalize();
    // Billboarding maps the plane's axes to camera-right/up. Applying the view
    // rotation with w=0 projects the direction difference into that same basis;
    // camera translation must never enter this vector calculation.
    const delta = chain(cameraViewMatrix.mul(vec4(node(direction.sub(cdir)) as never, 0))).xy;
    const h = chain(texture(depth, baseUV)).x.sub(0.5).mul(2 * meta.radius);
    // h is in world units. One local UV spans the padded card's full width.
    // Offset BEFORE the native-V flip and re-clamp INSIDE this cell's texels.
    const offset = delta.mul(h).mul(chain(uniforms.parallaxScale)).div(2 * meta.halfExtent);
    const correctedUV = atlasUV(cell, localUV.add(offset).clamp(inset, 1 - inset));
    // Select the old UV expression directly at zero, rather than adding zero
    // through depth arithmetic. This also skips the depth lookup when disabled.
    const sampleUV = node(chain(uniforms.parallaxScale).equal(0).select(chain(baseUV), chain(correctedUV)));
    const filteredUV = maxMip ? atlasUV(cell, chain(uniforms.parallaxScale).equal(0)
      .select(localUV, localUV.add(offset)).clamp(mipInset, mipInset.mul(-1).add(1))) : sampleUV;
    return {
      color: chain(texture(color, filteredUV as never).level(node(lod) as never)),
      normal: chain(texture(normal, filteredUV as never).level(node(lod) as never)),
    };
  };
  const nearest = tap(cell);
  const g = encoded.mul(grid).sub(0.5);
  const base = g.floor();
  const frac = g.sub(base);
  const oneMinus = frac.mul(-1).add(1);
  // Clamp EACH neighbour, not the lattice coordinate: weights still sum to
  // one at the hemisphere boundary, with repeated edge cells as needed.
  const neighbours = [
    { offset: vec2(0, 0), weight: oneMinus.x.mul(oneMinus.y) },
    { offset: vec2(1, 0), weight: frac.x.mul(oneMinus.y) },
    { offset: vec2(0, 1), weight: oneMinus.x.mul(frac.y) },
    { offset: vec2(1, 1), weight: frac.x.mul(frac.y) },
  ].map(({ offset, weight }) => ({ ...tap(base.add(chain(offset)).clamp(0, grid - 1)), weight }));
  const blended = (channel: "color" | "normal") => neighbours
    .map((tap) => tap[channel].mul(tap.weight)).reduce((sum, value) => sum.add(value));
  const choose = (channel: "color" | "normal") => chain(uniforms.blendMode).equal(0)
    .select(nearest[channel], blended(channel));
  // Color and normal captures write premultiplied texels over a (0,0,0,0) clear.
  // Linear filtering keeps RGB associated with coverage. Unassociate AFTER
  // any tap blend, or lowering the cutout exposes dark fringes and bent normals.
  const sample = choose("color");
  material.colorNode = node(sample.rgb.div(sample.a.max(1e-6))) as THREE.MeshStandardNodeMaterial["colorNode"];
  material.opacityNode = node(sample.a);
  material.alphaTest = IMPOSTOR_ALPHA_CUTOFF;
  // Three's coverage ramp starts at the cutoff, rather than centring on it.
  // Shift it back half a pixel, but keep a positive floor: transparent padding
  // must always discard, even when distant leaf samples have large derivatives.
  material.alphaTestNode = node(chain(fwidth(node(sample.a) as never)).mul(-0.5)
    .add(IMPOSTOR_ALPHA_CUTOFF).max(IMPOSTOR_ALPHA_FLOOR));
  material.alphaToCoverage = true;
  if (maxMip) {
    const width = chain(fwidth(node(sample.a) as never)).max(1e-6);
    const cutoff = chain(material.alphaTestNode);
    const sharp = chain(smoothstep(node(cutoff) as never, node(cutoff.add(width)) as never, node(sample.a) as never));
    const blend = lod.clamp(0, 1);
    const filteredCoverage = sharp.mul(blend.mul(-1).add(1)).add(sample.a.mul(blend));
    const coverage = chain(Fn((builder) => node(builder.renderer.currentSamples > 1 ? filteredCoverage : sharp))());
    // This graph supplies the one edge ramp. Disable Three's second ramp;
    // it would turn prefiltered coverage back into thresholded sparkle.
    material.alphaTest = 0;
    material.alphaTestNode = null;
    material.opacityNode = float(node(coverage) as never).bypass(Fn(() => {
      // Also discard empty pixels when MSAA is absent, preserving depth holes.
      float(node(coverage) as never).lessThanEqual(0).discard();
    })());
  }
  const normalSample = choose("normal");
  const decodedNormal = normalSample.rgb.div(normalSample.a.max(1e-6)).mul(2).sub(1);
  // Opposite leaf normals can cancel exactly in a mip texel. normalize(0)
  // is undefined; use +Y only for that degenerate average.
  const normalLength = decodedNormal.length();
  const bakedNormal = normalLength.equal(0).select(chain(vec3(0, 1, 0)), decodedNormal.div(normalLength.max(1e-6)));
  // Inverse yaw selected the cell; forward yaw restores its baked world normal.
  const worldNormal = yaw ? chain(vec3(
    node(yaw.x.mul(bakedNormal.x).sub(yaw.y.mul(bakedNormal.z))) as never,
    node(bakedNormal.y) as never,
    node(yaw.y.mul(bakedNormal.x).add(yaw.x.mul(bakedNormal.z))) as never,
  )) : bakedNormal;
  // normalNode consumes VIEW space. transformNormalToView would also apply the
  // card's model normal matrix (including its artificial scale). These texels
  // already contain world normals: apply the view rotation once, with w=0.
  material.normalNode = node(chain(cameraViewMatrix.mul(vec4(node(worldNormal) as never, 0))).rgb.normalize());
  return material;
}
