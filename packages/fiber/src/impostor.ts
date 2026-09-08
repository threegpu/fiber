// Hemi-octahedral tree impostor spike. Directions use world +Y as up.
// The square is the upper octahedron's diamond rotated 45 degrees, not the
// full-octahedron lower-face fold. Every point in the square has one inverse.
import * as THREE from "three/webgpu";
import {
  abs, billboarding, cameraPosition, cameraViewMatrix, materialColor,
  materialNormal, modelPosition, normalWorld, texture, uv, vec2, vec4,
} from "three/tsl";

export const IMPOSTOR_GRID = 8;
export const IMPOSTOR_ATLAS_SIZE = 2048;
const FIT_MARGIN = 1.05;
const DIRECTION_EPSILON = 1e-12;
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
  add(v: Chain | number): Chain;
  sub(v: Chain | number): Chain;
  mul(v: Chain | number): Chain;
  div(v: Chain | number): Chain;
  max(v: number): Chain;
  floor(): Chain;
  clamp(low: number, high: number): Chain;
  normalize(): Chain;
}
const chain = (node: unknown) => node as Chain;
const node = (value: Chain) => value as unknown as THREE.Node;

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
  grid: number;
  meta: { atlasSize: number; centre: THREE.Vector3; radius: number; halfExtent: number };
  /** Owns BOTH render targets, including their depth attachments. */
  dispose(): void;
}

export interface ImpostorBakeOptions { grid?: number; atlasSize?: number; margin?: number }

// Basic's default setupNormal ignores normalNode. Honor it in this capture
// material so the bark's TSL tangent-space perturbation survives the bake.
class CaptureMaterial extends THREE.MeshBasicNodeMaterial {
  setupNormal() { return this.normalNode ?? materialNormal; }
}

function captureMaterial(source: THREE.Material, normals: boolean): CaptureMaterial {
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
  result.colorNode = original.colorNode ?? null;
  if (normals) {
    // Keep precisely the same alpha test in both passes, including the leaf
    // map's cutout. An override normal material without this bakes solid leaves.
    const alpha = chain(vec4((original.colorNode ?? materialColor) as never)).a;
    result.colorNode = vec4(node(chain(normalWorld).mul(0.5).add(0.5)) as never, node(alpha) as never);
    // Vertex colours tint albedo, never the encoded normal.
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
 * never leaves its parent. Translate the resulting card freely, but do not
 * rotate it relative to this bake's world frame in this spike.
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
  const replacements: Array<{ mesh: THREE.Mesh; original: THREE.Material | THREE.Material[]; color: THREE.Material[]; normal: THREE.Material[] }> = [];
  const temporary: THREE.Material[] = [];
  const makeTarget = () => new THREE.RenderTarget(atlasSize, atlasSize, {
    depthBuffer: true, generateMipmaps: false, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter,
  });
  const colorRT = makeTarget();
  const normalRT = makeTarget();
  colorRT.texture.colorSpace = THREE.LinearSRGBColorSpace;
  normalRT.texture.colorSpace = THREE.NoColorSpace;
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
      const make = (normals: boolean) => materials.map((material) => {
        const replacement = captureMaterial(material, normals);
        temporary.push(replacement);
        return replacement;
      });
      replacements.push({ mesh, original, color: make(false), normal: make(true) });
    });
    // Orbit outside the sphere; identical near/far and projection for every cell.
    const distance = radius * 3;
    const camera = new THREE.OrthographicCamera(-halfExtent, halfExtent, halfExtent, -halfExtent, radius, radius * 5);
    renderer.autoClear = false;
    renderer.setClearColor(0x000000, 0);
    for (const [pass, target] of [["color", colorRT], ["normal", normalRT]] as const) {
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
        renderer.render(scene, camera);
      }
    }
    return {
      color: colorRT.texture, normal: normalRT.texture, grid,
      meta: { atlasSize, centre, radius, halfExtent },
      dispose() { colorRT.dispose(); normalRT.dispose(); },
    };
  } catch (error) {
    colorRT.dispose();
    normalRT.dispose();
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
 * Translation is supported; rotation and instancing are outside this spike.
 */
export function impostorMaterial({ color, normal, grid }: Pick<ImpostorAtlas, "color" | "normal" | "grid">): THREE.MeshStandardNodeMaterial {
  checkGrid(grid);
  // Physical is a Standard subclass. Standard itself has no specularIntensity
  // control; setting a made-up property there does NOT suppress its highlights.
  const material = new THREE.MeshPhysicalNodeMaterial({ roughness: 0.9, metalness: 0, specularIntensity: 0 });
  material.vertexNode = billboarding({ horizontal: true, vertical: true });
  const centre = chain(modelPosition);
  const direction = chain(cameraPosition).sub(centre).normalize();
  const cell = chain(octEncodeHemiNode(node(direction))).mul(grid).floor().clamp(0, grid - 1);
  // Clamp INSIDE this cell's edge texels. No mipmaps: mip generation across
  // neighbouring directions would leak unrelated silhouettes into the card.
  const size = (color.image as { width: number }).width;
  const inset = 0.5 * grid / size;
  const localUV = chain(uv()).clamp(inset, 1 - inset);
  const logicalUV = chain(cell.add(localUV).div(grid));
  // WGSLNodeBuilder.isFlipY() is false: unlike the WebGL backend, WebGPU
  // does NOT flip render-target samples for us. PlaneGeometry's top is v=1,
  // whereas a rendered attachment's top row is v=0. Convert once, explicitly.
  const atlasUV = vec2(node(logicalUV.x) as never, node(logicalUV.y.mul(-1).add(1)) as never);
  const sample = texture(color, atlasUV);
  material.colorNode = node(chain(sample).rgb) as THREE.MeshStandardNodeMaterial["colorNode"];
  material.opacityNode = node(chain(sample).a);
  material.alphaTest = 0.5;
  material.alphaToCoverage = true;
  const worldNormal = chain(texture(normal, atlasUV)).rgb.mul(2).sub(1).normalize();
  // normalNode consumes VIEW space. transformNormalToView would also apply the
  // card's model normal matrix (including its artificial scale). These texels
  // already contain world normals: apply the view rotation once, with w=0.
  material.normalNode = node(chain(cameraViewMatrix.mul(vec4(node(worldNormal) as never, 0))).rgb.normalize());
  // TODO: bilinear cell blending (four directions, before alpha/normal decode).
  // TODO: depth/parallax channel to align silhouettes between baked views.
  return material;
}
