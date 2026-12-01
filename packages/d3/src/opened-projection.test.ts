import { select as selectNode } from "d3-selection";
import { orbit } from "./orbit";
import { inputStub } from "../../fiber/test/input-stub";
import * as THREE from "three/webgpu";
import { cameraProjectionMatrix, modelViewMatrix, positionGeometry, vec4 } from "three/tsl";
import { describe, expect, it, vi } from "vitest";
import { createCanvasOverlays } from "../../fiber/src/canvas-overlay-owner";
import { cameraIdentity, cameraOpen, type Camera } from "./camera";
import { GpuDocument } from "./gpu-document";
import { ShapeBatch } from "./shape-batch";
import { ShapeRenderer, type TextFont } from "./shape-renderer";

const font: TextFont = { atlas: new THREE.Texture(), font: { atlas: "unused", data: {
  info: { size: 20 }, common: { lineHeight: 24, base: 16, scaleW: 100, scaleH: 100 },
  chars: [{ id: 65, x: 0, y: 0, width: 10, height: 14, xoffset: 0, yoffset: 2, xadvance: 12 }],
} } };
function fixture(viewBox = false, placement?: { x: number; y: number; scale: number }) {
  const root = new GpuDocument().documentElement;
  if (viewBox) root.setAttribute("viewBox", "0 0 200 150");
  const append = (tag: string, attrs: Record<string, string | number>, parent = root) => {
    const mark = root.ownerDocument.createElement(tag);
    for (const [key, value] of Object.entries(attrs)) mark.setAttribute(key, value);
    parent.appendChild(mark); return mark;
  };
  const rect = append("rect", { x: 40, y: 30, width: 20, height: 16, z: 40, depth: 25 });
  append("circle", { cx: 130, cy: 90, r: 12, z: -20 });
  const group = append("g", { transform: "translate3d(8 4 12) rotateX(20) rotateY(15)" });
  append("path", { d: "M20 40H40V60H20Z" }, group);
  const text = append("text", { x: 80, y: 60, z: 15 }, group); text.textContent = "A";
  const batch = new ShapeBatch(root);
  const draws: { scene: THREE.Object3D; camera: THREE.Camera; target: THREE.RenderTarget; clear: boolean }[] = [];
  const owner = createCanvasOverlays((scene, camera, target, options) => {
    scene.updateMatrixWorld(true); camera.updateMatrixWorld(true); draws.push({ scene, camera, target, clear: options?.clear !== false });
  }, inputStub());
  let renderer!: ShapeRenderer;
  const errors: unknown[] = [];
  owner.register({ order: 0, create(context) {
    renderer = context.own(new ShapeRenderer(batch, 400, 300, context, { current: font }, placement && { current: placement }));
    return { compose: (input) => renderer.compose(input) };
  } }, (error) => errors.push(error));
  const input = { node: vec4(1), width: 800, height: 600, dpr: 2, colorSpace: THREE.NoColorSpace, alpha: "premultiplied" as const };
  const frame = () => {
    draws.length = 0;
    owner.compose(input, THREE.HalfFloatType);
    if (errors.length) throw errors.shift();
  };
  return { root, rect, batch, draws, input, frame, resource: () => renderer, cleanup: () => owner.dispose() };
}
function meshes(scene: THREE.Object3D): THREE.Mesh[] {
  const found: THREE.Mesh[] = []; scene.traverse((object) => { if (object instanceof THREE.Mesh) found.push(object); }); return found;
}
// Independent scalar CSS rotations: rightmost Z first, in y-down user space.
function rotate(point: number[], camera: Camera): number[] {
  let [x, y, z] = point;
  for (const axis of ["rz", "ry", "rx"] as const) {
    const angle = camera[axis] * Math.PI / 180, c = Math.cos(angle), s = Math.sin(angle);
    if (axis === "rz") [x, y] = [c * x - s * y, s * x + c * y];
    if (axis === "ry") [x, z] = [c * x + s * z, -s * x + c * z];
    if (axis === "rx") [y, z] = [c * y - s * z, s * y + c * z];
  }
  return [x, y, z];
}
function expected(point: number[], camera: Camera, placement?: { x: number; y: number; scale: number }, width = 400, height = 300, bounds: readonly [number,number] = [-20,65]) {
  const open = cameraOpen(camera), pivot = camera.pivot ?? [width / 2, height / 2, 0];
  const rotated = rotate([point[0] - pivot[0], point[1] - pivot[1], point[2] * open - pivot[2]], camera);
  const [x, y, z] = rotated.map((value, i) => value + pivot[i]);
  const d = height / (2 * Math.tan(camera.fov * Math.PI / 360));
  const w = 1 - open * z / d, scale = placement?.scale ?? 1;
  // Default bounds belong to the shared Z4a fixture; box-only tests supply their own.
  const [px, py, pz] = pivot;
  const radius = Math.hypot(Math.max(Math.abs(px), Math.abs(width - px)), Math.max(Math.abs(py), Math.abs(height - py)), Math.max(Math.abs(bounds[0] - pz), Math.abs(bounds[1] - pz)));
  const near = Math.min(pz + radius + 1, 0.99 * d / open), far = pz - radius - 1;
  const alpha = (1 - open * far / d) / (far - near), beta = -alpha * near;
  return [(2 * (x * scale + (placement?.x ?? 0)) / width - 1) / w,
    (1 - 2 * (y * scale + (placement?.y ?? 0)) / height) / w, (alpha * z + beta) / w];
}
function userPoint(kind: string, vertex: THREE.Vector3, viewBox: boolean, instance = 0) {
  let point: number[];
  if (kind === "run") point = instance === 0 ? [50 + vertex.x * 10, 38 + vertex.y * 8, 40] : [130 + vertex.x * 12, 90 + vertex.y * 12, -20];
  else {
    point = kind === "text" ? [80 + vertex.x, 60 - vertex.y, 15] : [vertex.x, vertex.y, 0];
    point = rotate(point, { ...cameraIdentity, rx: 20, ry: 15 });
    point = point.map((value, i) => value + [8, 4, 12][i]);
  }
  return viewBox ? [point[0] * 2, point[1] * 2, point[2]] : point;
}
const cameras = [{ rx: 15 }, { rx: 30 }, { ry: 30 }, { rx: 20, ry: 20, rz: 45 }, { rx: 30, pivot: [100, 50, 20] as [number, number, number] }];
describe("flat camera roll", () => {
  it.each([{ pivot: null }, { pivot: [160, 120, 0] as [number, number, number] }])("rolls every mark orthographically around pivot $pivot", ({ pivot }) => {
    const f = fixture(), camera = { ...cameraIdentity, rz: 90, pivot };
    f.root.__camera = camera; f.frame();
    expect(cameraOpen(camera)).toBe(0);
    let tested = 0;
    for (const draw of f.draws) for (const mesh of meshes(draw.scene)) {
      const material = mesh.material as THREE.Material;
      const kind = mesh instanceof THREE.InstancedMesh ? "run" : material.blendEquation === THREE.MaxEquation ? "text" : material.blending === THREE.NoBlending ? "path" : "copy";
      if (kind === "copy") continue;
      expect(mesh.parent!.scale.z).toBe(0);
      for (let instance = 0; instance < (mesh instanceof THREE.InstancedMesh ? mesh.count : 1); instance++) {
        const matrix = new THREE.Matrix4();
        if (mesh instanceof THREE.InstancedMesh) mesh.getMatrixAt(instance, matrix);
        const vertex = kind === "run" ? new THREE.Vector3() : new THREE.Vector3().fromBufferAttribute(mesh.geometry.getAttribute("position"), 0);
        const actual = gpuProject(vertex, matrix, mesh, draw.camera);
        const predicted = expected(userPoint(kind, vertex, false, instance), camera);
        actual.forEach((value, i) => expect(value).toBeCloseTo(predicted[i], 9));
        expect(draw.camera.projectionMatrix.elements.every(Number.isFinite)).toBe(true);
        for (const i of [3, 7, 11, 15]) expect(draw.camera.projectionMatrix.elements[i] === (i === 15 ? 1 : 0)).toBe(true);
        tested++;
      }
    }
    expect(tested).toBe(4); f.cleanup();
  });
  it("collapses rect z to zero during a pure roll", () => {
    const f = fixture(); f.root.__camera = { ...cameraIdentity, rz: 90 };
    const projectRect = (z: number) => {
      f.rect.setAttribute("z", z); f.frame();
      const draw = f.draws.find(({ scene }) => meshes(scene).some((mesh) => mesh instanceof THREE.InstancedMesh))!;
      const mesh = meshes(draw.scene)[0] as THREE.InstancedMesh, matrix = new THREE.Matrix4(); mesh.getMatrixAt(0, matrix);
      expect(mesh.parent!.scale.z).toBe(0);
      return gpuProject(new THREE.Vector3(), matrix, mesh, draw.camera);
    };
    const flat = projectRect(0), deep = projectRect(40);
    deep.forEach((value, i) => expect(value).toBeCloseTo(flat[i], 9)); f.cleanup();
  });
  it("restores the identical rest cameras and draw list after a roll", () => {
    const f = fixture(); f.frame();
    const rest = f.draws.map(({ scene, camera, target, clear }) => ({ scene, camera, target, clear, projection: camera.projectionMatrix.elements.slice() }));
    f.root.__camera = { ...cameraIdentity, rz: 90 }; f.frame();
    f.root.__camera = cameraIdentity; f.frame();
    expect(f.draws).toHaveLength(rest.length);
    f.draws.forEach((draw, i) => {
      expect(Object.is(draw.scene, rest[i].scene)).toBe(true);
      expect(Object.is(draw.camera, rest[i].camera)).toBe(true);
      expect(Object.is(draw.target, rest[i].target)).toBe(true);
      expect(draw.clear).toBe(rest[i].clear);
      draw.camera.projectionMatrix.elements.forEach((value, j) => expect(Object.is(value, rest[i].projection[j])).toBe(true));
    });
    const state = f.resource() as unknown as { camera: THREE.Camera; viewCamera: THREE.Camera };
    const geometry = f.draws.filter(({ scene }) => !(scene instanceof THREE.QuadMesh) && meshes(scene).some((mesh) => mesh.parent !== scene));
    expect(geometry).toHaveLength(3);
    expect(geometry.every((draw) => draw.camera === state.camera)).toBe(true); f.cleanup();
  });
  it("keeps a rolled box on the ordinary painter path without facing or depth passes", () => {
    const f = boxFixture(); f.frame(); const rest = [...f.draws];
    f.root.__camera = { ...cameraIdentity, rz: 90 }; f.frame();
    expect(f.draws).toHaveLength(rest.length);
    f.draws.forEach((draw, i) => expect(draw.scene).toBe(rest[i].scene));
    const drawn = boxMeshes(f); expect(drawn).toHaveLength(1);
    const material = drawn[0].material as THREE.MeshBasicNodeMaterial;
    expect(material.vertexNode).toBeNull(); expect(material.depthTest).toBe(false); expect(material.depthWrite).toBe(false);
    const state = f.resource() as unknown as { viewCamera: THREE.Camera };
    expect(f.draws.find(({ scene }) => meshes(scene).includes(drawn[0]))!.camera).toBe(state.viewCamera);
    expect(f.draws[0].camera).toBe(rest[0].camera); f.cleanup();
  });
});

describe("opened mark projection", () => {
  it.each(cameras)("projects every mark with CSS rotation and blended perspective: %j", (angles) => {
    for (const fov of [50, 70]) for (const viewBox of [false, true]) for (const placement of [undefined, { x: 12, y: -8, scale: 0.75 }]) {
      const f = fixture(viewBox, placement), camera = { ...cameraIdentity, ...angles, fov };
      f.root.__camera = camera; f.frame();
      let tested = 0;
      for (const draw of f.draws) for (const mesh of meshes(draw.scene)) {
        const material = mesh.material as THREE.Material;
        const kind = mesh instanceof THREE.InstancedMesh ? "run" : material.blendEquation === THREE.MaxEquation ? "text" : material.blending === THREE.NoBlending ? "path" : "copy";
        if (kind === "copy") continue;
        expect(mesh.parent === draw.scene).toBe(false);
        expect(mesh.parent!.scale.z).toBe(cameraOpen(camera));
        expect(mesh.parent!.scale.x).toBe(1); expect(mesh.parent!.scale.y).toBe(1);
        for (let instance = 0; instance < (mesh instanceof THREE.InstancedMesh ? mesh.count : 1); instance++) {
          const localMatrix = new THREE.Matrix4();
          if (mesh instanceof THREE.InstancedMesh) mesh.getMatrixAt(instance, localMatrix);
          const vertices = kind === "run" ? instance === 0 ? [new THREE.Vector3(0, 0, 0), new THREE.Vector3(1, -1, 0)] : [new THREE.Vector3()] : [new THREE.Vector3().fromBufferAttribute(mesh.geometry.getAttribute("position"), 0)];
          for (const vertex of vertices) {
            const actual = vertex.clone().applyMatrix4(localMatrix).applyMatrix4(mesh.matrixWorld).applyMatrix4(draw.camera.matrixWorldInverse).applyMatrix4(draw.camera.projectionMatrix);
            const predicted = expected(userPoint(kind, vertex, viewBox, instance), camera, placement);
            expect(actual.x).toBeCloseTo(predicted[0], 9); expect(actual.y).toBeCloseTo(predicted[1], 9); expect(actual.z).toBeCloseTo(predicted[2], 9);
            expect(actual.z).toBeGreaterThanOrEqual(0); expect(actual.z).toBeLessThanOrEqual(1); tested++;
          }
        }
      }
      expect(tested).toBe(5);
      const state = f.resource() as unknown as { zMin: number; zMax: number; viewCamera: THREE.Camera };
      expect(state.zMin).toBe(-20); expect(state.zMax).toBe(65);
      const identity = state.viewCamera.projectionMatrix.clone().multiply(state.viewCamera.projectionMatrixInverse).elements;
      identity.forEach((value, i) => expect(value).toBeCloseTo(i % 5 === 0 ? 1 : 0, 9));
      f.cleanup();
    }
  });
  it.each(["rect", "path", "text"])("rejects a perspective row on a composed %s transform", (tag) => {
    const root = new GpuDocument().documentElement;
    const group = root.ownerDocument.createElement("g"); root.appendChild(group);
    const mark = root.ownerDocument.createElement(tag); group.appendChild(mark);
    if (tag === "path") mark.setAttribute("d", "M0 0H10V10Z");
    if (tag === "text") mark.textContent = "A";
    const batch = new ShapeBatch(root);
    const error = "SVG transform with a perspective row is not supported in @threegpu/d3: perspective is the camera's";
    for (const [entry, value] of [[3, 1/1024], [7, 1/1024], [11, 1/1024], [15, 2]] as const) {
      const matrix = [1,0,0,0, 0,1,0,0, 0,0,1,0, 0,0,0,1]; matrix[entry] = value;
      group.setAttribute("transform", `matrix3d(${matrix.join(",")})`);
      expect(() => batch.sync([200,150])).toThrow(error);
    }
    group.setAttribute("transform", "matrix3d(1,0,0,0,0,1,0,0,0,0,1,0,0,0,8,1)");
    expect(() => batch.sync([200,150])).not.toThrow();
  });
  it("uses affine matrix3d on every mark with an exact (0,0,0,1) fourth row", () => {
    const f = fixture(), camera = { ...cameraIdentity, rx: 15 };
    // An exactly representable affine 3D matrix keeps the instance float32 check exact.
    const transform = "matrix3d(1,0.25,0.5,0,0.5,1,-0.25,0,0.25,-0.5,2,0,8,4,12,1)";
    for (const element of f.root.children) element.setAttribute("transform", transform);
    f.root.__camera = camera; f.frame(); let tested = 0;
    for (const draw of f.draws) for (const mesh of meshes(draw.scene)) {
      const material = mesh.material as THREE.Material;
      const kind = mesh instanceof THREE.InstancedMesh ? "run" : material.blendEquation === THREE.MaxEquation ? "text" : material.blending === THREE.NoBlending ? "path" : "copy";
      if (kind === "copy") continue;
      expect([3,7,11,15].map((i) => mesh.matrix.elements[i])).toEqual([0,0,0,1]);
      const vertices = kind === "run" ? [new THREE.Vector3(), new THREE.Vector3(1,-1,0)] : [new THREE.Vector3().fromBufferAttribute(mesh.geometry.getAttribute("position"), 0)];
      for (let index = 0; index < (mesh instanceof THREE.InstancedMesh ? mesh.count : 1); index++) for (const local of kind === "run" && index > 0 ? [new THREE.Vector3()] : vertices) {
        const point = kind === "run" ? index === 0 ? [50+local.x*10,38+local.y*8,40] : [130+local.x*12,90+local.y*12,-20] : kind === "text" ? [80+local.x,60-local.y,15] : [local.x,local.y,0];
        const [x,y,z] = point;
        const user = [x+0.5*y+0.25*z+8, 0.25*x+y-0.5*z+4, 0.5*x-0.25*y+2*z+12];
        const instance = new THREE.Matrix4(); if (mesh instanceof THREE.InstancedMesh) mesh.getMatrixAt(index, instance);
        expect([3,7,11,15].map((i) => instance.elements[i])).toEqual([0,0,0,1]);
        const actual = local.clone().applyMatrix4(instance).applyMatrix4(mesh.matrixWorld).applyMatrix4(draw.camera.matrixWorldInverse).applyMatrix4(draw.camera.projectionMatrix);
        const predicted = expected(user,camera);
        expect(actual.x).toBeCloseTo(predicted[0],9); expect(actual.y).toBeCloseTo(predicted[1],9); tested++;
      }
    }
    expect(tested).toBeGreaterThanOrEqual(3); f.cleanup();
  });
  it("computes each shared geometry bound once and reuses it on later content syncs", () => {
    const f = fixture(); f.frame();
    const geometries = new Set(f.draws.flatMap(({scene}) => meshes(scene))
      .filter((mesh) => mesh instanceof THREE.InstancedMesh || ! (mesh.geometry instanceof THREE.PlaneGeometry) && !(mesh instanceof THREE.QuadMesh))
      .map((mesh) => mesh.geometry));
    expect(geometries.size).toBeGreaterThanOrEqual(3);
    const spies = [...geometries].map((geometry) => {
      geometry.boundingBox = null; return vi.spyOn(geometry, "computeBoundingBox");
    });
    f.rect.setAttribute("depth",30); f.frame();
    for (const spy of spies) expect(spy).toHaveBeenCalledOnce();
    f.rect.setAttribute("depth",35); f.frame();
    for (const spy of spies) expect(spy).toHaveBeenCalledOnce();
    expect((f.resource() as unknown as {zMax:number}).zMax).toBe(75); f.cleanup();
  });
  it("uses the CSS viewport after a viewBox resize", () => {
    const f = fixture(true), camera = { ...cameraIdentity, rx: 15 };
    f.root.__camera = camera; f.input.width = 1200; f.input.height = 900; f.frame();
    const draw = f.draws.find(({ scene }) => meshes(scene).some((mesh) => mesh instanceof THREE.InstancedMesh))!;
    const mesh = meshes(draw.scene)[0] as THREE.InstancedMesh, matrix = new THREE.Matrix4(); mesh.getMatrixAt(0, matrix);
    const actual = new THREE.Vector3().applyMatrix4(matrix).applyMatrix4(mesh.matrixWorld).applyMatrix4(draw.camera.matrixWorldInverse).applyMatrix4(draw.camera.projectionMatrix);
    const predicted = expected([150, 114, 40], camera, undefined, 600, 450);
    actual.toArray().forEach((value, i) => expect(value).toBeCloseTo(predicted[i], 9)); f.cleanup();
  });
  it.each(["translate(12 -8)", "rotate(25) scale(0.7 1.3)", "matrix(-1,0,0,1,17,19)"])("keeps legacy x/y matrix rows Object.is-equal at rest: %s", (transform) => {
    const f = fixture();
    const instanceGroup = f.root.children[0]; instanceGroup.setAttribute("z", 0); instanceGroup.setAttribute("transform", transform);
    const textGroup = f.root.children[2]; textGroup.setAttribute("transform", transform);
    textGroup.children[1].setAttribute("z", 0); f.frame();
    const operations = f.batch.pass.operations;
    const rows = [0, 4, 8, 12, 1, 5, 9, 13]; let tested = 0;
    for (const draw of f.draws) for (const mesh of meshes(draw.scene)) {
      const material = mesh.material as THREE.Material;
      let actual = mesh.matrix, legacy: THREE.Matrix4 | undefined;
      if (mesh instanceof THREE.InstancedMesh) {
        actual = new THREE.Matrix4(); mesh.getMatrixAt(0, actual); const v = f.batch.buffer.channels;
        legacy = new THREE.Matrix4().set(v.a[0]*v.halfX[0], v.c[0]*v.halfY[0], 0, v.e[0]-200, -v.b[0]*v.halfX[0], -v.d[0]*v.halfY[0], 0, 150-v.f[0], 0,0,1,0, 0,0,0,1);
        for (let i = 0; i < 16; i++) legacy.elements[i] = Math.fround(legacy.elements[i]);
      } else if (material.blendEquation === THREE.MaxEquation) {
        const operation = operations.find((op) => op.kind === "text");
        if (operation?.kind !== "text") throw new Error("text missing");
        const mark = operation.mark, {a,b,c,d,e,f} = mark.transform;
        legacy = new THREE.Matrix4().set(a,-c,0,a*mark.x+c*mark.y+e-200, -b,d,0,150-(b*mark.x+d*mark.y+f), 0,0,1,0, 0,0,0,1);
      } else if (material.blending === THREE.NoBlending) {
        const operation = operations.find((op) => op.kind === "path");
        if (operation?.kind !== "path") throw new Error("path missing");
        const {a,b,c,d,e,f} = operation.mark.transform;
        legacy = new THREE.Matrix4().set(a,c,0,e-200, -b,-d,0,150-f, 0,0,1,0, 0,0,0,1);
      }
      if (!legacy) continue;
      for (const i of rows) expect(Object.is(actual.elements[i], legacy.elements[i])).toBe(true);
      const world = mesh.matrixWorld.elements;
      for (const i of [2,6,10,14]) expect(world[i] === 0).toBe(true);
      tested++;
    }
    expect(tested).toBeGreaterThanOrEqual(3); f.cleanup();
  });
  it("approaches rest continuously at open 1e-6", () => {
    const f = fixture(); f.root.__camera = { ...cameraIdentity, rx: 0.00003 }; f.frame();
    const draw = f.draws.find(({ scene }) => meshes(scene).some((mesh) => mesh instanceof THREE.InstancedMesh))!;
    const mesh = meshes(draw.scene)[0] as THREE.InstancedMesh, matrix = new THREE.Matrix4(); mesh.getMatrixAt(0, matrix);
    const actual = new THREE.Vector3().applyMatrix4(matrix).applyMatrix4(mesh.matrixWorld).applyMatrix4(draw.camera.matrixWorldInverse).applyMatrix4(draw.camera.projectionMatrix);
    expect(cameraOpen(f.root.__camera)).toBeCloseTo(1e-6, 7);
    expect(Math.abs(actual.x - (50 / 200 - 1))).toBeLessThan(1e-4);
    expect(Math.abs(actual.y - (1 - 38 / 150))).toBeLessThan(1e-4); f.cleanup();
  });
  it.each([{ rx: 30 }, { rz: 90 }])("keeps copy quads at rest while mark masks use the view camera: %j", (angles) => {
    const f = fixture(); f.root.__camera = { ...cameraIdentity, ...angles }; f.frame();
    const cameras = f.resource() as unknown as { camera: THREE.Camera; viewCamera: THREE.Camera };
    let copies = 0, masks = 0;
    for (const { scene, camera } of f.draws) for (const mesh of scene instanceof THREE.QuadMesh ? [] : meshes(scene)) {
      if (mesh.geometry instanceof THREE.PlaneGeometry && !(mesh instanceof THREE.InstancedMesh)) {
        expect(camera).toBe(cameras.camera); copies++;
      } else { expect(camera).toBe(cameras.viewCamera); masks++; }
    }
    expect(copies).toBeGreaterThanOrEqual(3); expect(masks).toBeGreaterThanOrEqual(3); f.cleanup();
  });
  it("reads open camera changes without sync, update, rebuild, or replaced marks", () => {
    const f = fixture(); f.root.__camera = { ...cameraIdentity, rx: 20 }; f.frame();
    const pass = f.batch.pass, revision = f.root.subtreeRevision;
    const sync = vi.spyOn(f.batch, "sync"), update = vi.spyOn(f.resource(), "update");
    const rebuild = vi.spyOn(f.resource() as unknown as { rebuild(): void }, "rebuild");
    const draw = f.draws.find(({ scene }) => meshes(scene).some((mesh) => mesh instanceof THREE.InstancedMesh))!;
    const projection = draw.camera.matrixWorldInverse.clone();
    f.root.__camera = { ...cameraIdentity, rx: 25 }; f.frame();
    expect(f.root.subtreeRevision).toBe(revision); expect(f.batch.pass).toBe(pass);
    expect(sync).not.toHaveBeenCalled(); expect(update).not.toHaveBeenCalled(); expect(rebuild).not.toHaveBeenCalled();
    expect(draw.camera.matrixWorldInverse.elements).not.toEqual(projection.elements); f.cleanup();
  });
  it("updates a local position that a 3D transform moves entirely into z", () => {
    const f = fixture(); f.root.__camera = { ...cameraIdentity, rx: 30 };
    f.rect.setAttribute("transform", "matrix3d(1,0,0,0,0,0,1,0,0,-1,0,0,0,0,0,1)"); f.frame();
    const mesh = meshes(f.draws.find(({ scene }) => meshes(scene).some((mesh) => mesh instanceof THREE.InstancedMesh))!.scene)[0] as THREE.InstancedMesh;
    const before = new THREE.Matrix4(); mesh.getMatrixAt(0,before);
    f.rect.setAttribute("y",50); f.frame();
    const after = new THREE.Matrix4(); mesh.getMatrixAt(0,after);
    expect(f.batch.buffer.uploads).toBe(0); expect(after.elements[14]-before.elements[14]).toBe(20); f.cleanup();
  });
  it("uploads changed z even when all existing instance channels stay equal", () => {
    const f = fixture(); f.root.__camera = { ...cameraIdentity, rx: 30 }; f.frame();
    const mesh = meshes(f.draws.find(({ scene }) => meshes(scene).some((mesh) => mesh instanceof THREE.InstancedMesh))!.scene)[0] as THREE.InstancedMesh;
    const before = new THREE.Matrix4(); mesh.getMatrixAt(0, before);
    const data = (mesh.geometry.getAttribute("d3_fill") as THREE.InterleavedBufferAttribute).data, version = data.version;
    f.rect.setAttribute("z", 60); f.frame();
    expect(data.version).toBe(version); expect(f.batch.buffer.uploads).toBe(0); const after = new THREE.Matrix4(); mesh.getMatrixAt(0, after);
    expect(after.elements[14] - before.elements[14]).toBe(20);
    f.rect.setAttribute("transform", "translateZ(8)"); f.frame(); mesh.getMatrixAt(0, after);
    expect(after.elements[14] - before.elements[14]).toBe(28); expect(data.version).toBe(version);
    const state = f.resource() as unknown as { zMax: number };
    expect(state.zMax).toBe(93);
    const base = after.elements.slice();
    f.rect.setAttribute("depth", 30); f.frame(); mesh.getMatrixAt(0,after);
    expect(state.zMax).toBe(98); expect(after.elements).toEqual(base); f.cleanup();
  });
});

function boxFixture() {
  const f = fixture();
  for (const child of [...f.root.children].slice(1)) f.root.removeChild(child);
  for (const [name,value] of Object.entries({x:80,y:70,width:60,height:40,z:10,depth:30})) f.rect.setAttribute(name,value);
  return f;
}
function boxMeshes(f: ReturnType<typeof fixture>) {
  return f.draws.flatMap(({scene}) => meshes(scene)).filter((mesh): mesh is THREE.InstancedMesh => mesh instanceof THREE.InstancedMesh);
}
// Three drops model/instance w, then divides only by the camera clip w.
function gpuProject(vertex: THREE.Vector3, instance: THREE.Matrix4, mesh: THREE.Object3D, camera: THREE.Camera) {
  const p = new THREE.Vector4(vertex.x,vertex.y,vertex.z,1).applyMatrix4(instance); p.w=1;
  p.applyMatrix4(mesh.matrixWorld); p.w=1; p.applyMatrix4(camera.matrixWorldInverse).applyMatrix4(camera.projectionMatrix);
  return [p.x/p.w,p.y/p.w,p.z/p.w];
}
// Inspect the real TSL discard predicate, evaluating its final alpha at the three boundaries.
type Predicate = { node?: Predicate; op?: string; components?: string; value?: number; aNode?: Predicate; bNode?: Predicate; condNode?: Predicate; ifNode?: {snippet?:string}; setupOutput?: (builder: THREE.NodeBuilder) => {nodes: Predicate[]} };
function discarded(material: THREE.MeshBasicNodeMaterial, alpha: number): boolean {
  let fn=material.fragmentNode as unknown as Predicate;
  while(fn.node) fn=fn.node;
  expect(fn.setupOutput).toBeTypeOf("function");
  const builder=Reflect.construct(THREE.NodeBuilder,[null,null,null]) as THREE.NodeBuilder;
  const predicates=fn.setupOutput!(builder).nodes.filter((node)=>node.ifNode?.snippet==="discard");
  expect(predicates).toHaveLength(1);
  const evaluate=(node:Predicate):number|boolean=>{
    if(node.components==="w") return alpha;
    if(node.value!==undefined) return node.value;
    if(node.node) return evaluate(node.node);
    if(node.op==="==") return evaluate(node.aNode!)===evaluate(node.bNode!);
    if(node.op==="!=") return evaluate(node.aNode!)!==evaluate(node.bNode!);
    if(node.op==="||") return Boolean(evaluate(node.aNode!)||evaluate(node.bNode!));
    throw new Error(`Unexpected discard predicate ${node.op}`);
  };
  return Boolean(evaluate(predicates[0].condNode!));
}
describe("local z through mark transforms", () => {
  function rectWorld(f: ReturnType<typeof fixture>, z: number) {
    f.rect.setAttribute("z", z); f.rect.setAttribute("depth", 0); f.frame();
    const mesh = boxMeshes(f).find((mesh) => mesh.geometry instanceof THREE.PlaneGeometry)!;
    expect(mesh).toBeDefined(); expect(mesh.count).toBe(1);
    const matrix = new THREE.Matrix4(); mesh.getMatrixAt(0, matrix);
    return new THREE.Vector3().applyMatrix4(matrix).applyMatrix4(mesh.matrixWorld);
  }
  it("moves local z into x before the camera collapses world z at rest", () => {
    const f = boxFixture(); f.rect.setAttribute("transform", "rotateY(90deg)");
    const flat = rectWorld(f, 0), deep = rectWorld(f, 20);
    expect(deep.x - flat.x).toBeCloseTo(20, 12);
    expect(deep.y).toBe(flat.y); expect(deep.z).toBe(0); expect(flat.z).toBe(0);
    f.cleanup();
  });
  it("gives local z no screen offset under a 2D transform at rest", () => {
    const f = boxFixture(); f.rect.setAttribute("transform", "translate(5,0) rotate(30)");
    const flat = rectWorld(f, 0), deep = rectWorld(f, 20);
    expect(deep.toArray()).toEqual(flat.toArray()); expect(deep.z).toBe(0); f.cleanup();
  });
  it("scales world z linearly at open 0.5", () => {
    const f = boxFixture(), camera = { ...cameraIdentity, rx: 15 };
    f.root.__camera = camera;
    expect(cameraOpen(camera)).toBeCloseTo(0.5, 12);
    const world = rectWorld(f, 20);
    expect(world.z).toBeCloseTo(10, 12); f.cleanup();
  });
});

describe("opened rect boxes", () => {
  it("projects front and side corners from z to z+depth and uses two depth passes", () => {
    const f = boxFixture(), camera = {...cameraIdentity,rx:30,ry:20}; f.root.__camera=camera; f.frame();
    const root=f.draws[0].target;
    expect(root.depthBuffer).toBe(true);
    const draws=f.draws.filter((draw) => draw.target===root && !draw.clear);
    expect(draws).toHaveLength(2);
    let fronts=0,sides=0;
    for (const [pass,draw] of draws.entries()) {
      const drawn=meshes(draw.scene);
      expect(drawn).toHaveLength(2);
      expect(drawn.map((mesh)=>mesh.renderOrder)).toEqual([0,1]);
      for (const mesh of drawn as THREE.InstancedMesh[]) {
        const material=mesh.material as THREE.MeshBasicNodeMaterial;
        expect(material.depthTest).toBe(true); expect(material.depthWrite).toBe(pass===0);
        expect(material.fragmentNode).toBeDefined();
        expect([0,0.5,1].map((alpha)=>discarded(material,alpha))).toEqual(pass===0?[true,true,false]:[true,false,true]);
        if (pass===1) { expect(material.blending).toBe(THREE.CustomBlending); expect(material.blendSrc).toBe(THREE.OneFactor); expect(material.blendDst).toBe(THREE.OneMinusSrcAlphaFactor); }
        const front=mesh.geometry instanceof THREE.PlaneGeometry;
        if(front) fronts++; else sides++;
        const matrix=new THREE.Matrix4(); mesh.getMatrixAt(0,matrix);
        expect([3,7,11,15].map((i)=>matrix.elements[i])).toEqual([0,0,0,1]);
        for(const x of [-1,1]) for(const y of [-1,1]) for(const z of front?[0]:[0,1]) {
          const actual=gpuProject(new THREE.Vector3(x,y,z),matrix,mesh,draw.camera);
          const predicted=expected([110+x*30,90+y*20,front?40:10+30*z],camera,undefined,400,300,[10,40]);
          actual.forEach((value,i)=>expect(value).toBeCloseTo(predicted[i],9));
        }
      }
    }
    expect(fronts).toBe(2); expect(sides).toBe(2);
    const run=(f.resource() as unknown as {runs:{mesh:THREE.InstancedMesh}[]}).runs[0];
    const data=(run.mesh.geometry.getAttribute("d3_fill") as THREE.InterleavedBufferAttribute).data;
    for(const mesh of boxMeshes(f)) expect((mesh.geometry.getAttribute("d3_fill") as THREE.InterleavedBufferAttribute).data).toBe(data);
    f.cleanup();
  });
  it("returns to the identical rest draw list and never rewrites opened matrices on a camera move", () => {
    const f=boxFixture(); f.frame(); const rest=[...f.draws];
    f.root.__camera={...cameraIdentity,rx:20}; f.frame();
    const opened=boxMeshes(f); expect(opened).toHaveLength(4);
    const versions=opened.map((mesh)=>mesh.instanceMatrix.version), materials=opened.map((mesh)=>(mesh.material as THREE.Material).version);
    const sync=vi.spyOn(f.batch,"sync"),update=vi.spyOn(f.resource(),"update"),rebuild=vi.spyOn(f.resource() as unknown as {rebuild():void},"rebuild");
    f.root.__camera={...cameraIdentity,rx:25}; f.frame();
    expect(sync).not.toHaveBeenCalled(); expect(update).not.toHaveBeenCalled(); expect(rebuild).not.toHaveBeenCalled();
    expect(opened.map((mesh)=>mesh.instanceMatrix.version)).toEqual(versions); expect(opened.map((mesh)=>(mesh.material as THREE.Material).version)).toEqual(materials);
    f.root.__camera=cameraIdentity; f.frame();
    expect(f.draws.map(({scene,camera,target,clear})=>[scene.uuid,camera.uuid,target.texture.uuid,clear])).toEqual(rest.map(({scene,camera,target,clear})=>[scene.uuid,camera.uuid,target.texture.uuid,clear]));
    expect(boxMeshes(f)).toHaveLength(1); expect((boxMeshes(f)[0].material as THREE.Material).depthTest).toBe(false); f.cleanup();
  });
  it("updates opened matrices on depth-only edits and makes zero-depth sides rasterize no area", () => {
    const f=boxFixture(); f.root.__camera={...cameraIdentity,rx:30}; f.frame();
    const front=boxMeshes(f).find((mesh)=>mesh.geometry instanceof THREE.PlaneGeometry)!;
    const side=boxMeshes(f).find((mesh)=>!(mesh.geometry instanceof THREE.PlaneGeometry))!;
    expect(front).toBeDefined(); expect(side).toBeDefined();
    const matrix=new THREE.Matrix4(); front.getMatrixAt(0,matrix); expect(matrix.elements[14]).toBe(40);
    f.rect.setAttribute("depth",50); f.frame(); front.getMatrixAt(0,matrix); expect(matrix.elements[14]).toBe(60);
    expect(f.batch.buffer.uploads).toBe(0);
    f.rect.setAttribute("depth",0); f.frame(); side.getMatrixAt(0,matrix);
    const first=new THREE.Vector3(-1,-1,0).applyMatrix4(matrix),second=new THREE.Vector3(1,1,1).applyMatrix4(matrix);
    expect(second.toArray()).toEqual(first.toArray()); f.cleanup();
  });
  it("keeps mixed rect/circle runs on Z4a pending depth semantics", () => {
    const f=fixture(); f.root.__camera={...cameraIdentity,rx:30}; f.frame();
    expect(boxMeshes(f)).toHaveLength(1); expect(boxMeshes(f)[0].count).toBe(2);
    expect((boxMeshes(f)[0].material as THREE.Material).depthTest).toBe(false); f.cleanup();
  });
  it("keeps runs inside opacity groups on the nodepth Z4a path", () => {
    const f=boxFixture(),group=f.root.ownerDocument.createElement("g"); group.setAttribute("opacity",0.5); f.root.appendChild(group); group.appendChild(f.rect);
    f.root.__camera={...cameraIdentity,rx:30}; f.frame();
    expect(boxMeshes(f)).toHaveLength(1); expect((boxMeshes(f)[0].material as THREE.Material).depthTest).toBe(false);
    const draw=f.draws.find(({scene})=>meshes(scene).some((mesh)=>mesh instanceof THREE.InstancedMesh))!;
    expect(draw.target.depthBuffer).toBe(false); f.cleanup();
  });
});

function appendLine(f: ReturnType<typeof fixture>, cap="butt", zero=false) {
  const line=f.root.ownerDocument.createElement("line");
  for(const [name,value] of Object.entries({x1:40,y1:50,z1:-20,x2:zero?40:200,y2:zero?50:120,z2:60,stroke:"#404040","stroke-width":6,"stroke-linecap":cap})) line.setAttribute(name,value);
  f.root.appendChild(line); return line;
}
function lineGeometry(f: ReturnType<typeof fixture>) {
  return f.draws.flatMap(({scene})=>meshes(scene)).filter((mesh)=>(mesh.material as THREE.Material).blending===THREE.NoBlending).map((mesh)=>mesh.geometry);
}
function circleFixture() {
  const f=fixture(); for(const child of [...f.root.children]) f.root.removeChild(child);
  const circle=f.root.ownerDocument.createElement("circle");
  for(const [name,value] of Object.entries({cx:120,cy:80,z:40,r:15,fill:"#808080"})) circle.setAttribute(name,value);
  f.root.appendChild(circle); return {...f,circle};
}
// Evaluate the material's actual TSL position expression, with the renderer's inputs.
type VertexValue=number|boolean|number[]|THREE.Matrix4;
type VertexExpression={node?:VertexExpression;nodes?:VertexExpression[];nodeType?:string;value?:number|boolean|THREE.Matrix4|THREE.Vector4|{array:ArrayLike<number>};op?:string;aNode?:VertexExpression;bNode?:VertexExpression;components?:string;bufferOffset?:number;bufferStride?:number;_attributeName?:string;condNode?:VertexExpression;ifNode?:VertexExpression;elseNode?:VertexExpression;outputNode?:VertexExpression;};
function vertexClip(mesh:THREE.InstancedMesh,camera:THREE.Camera,corner:number[],instance=0):number[] {
  const material=mesh.material as THREE.MeshBasicNodeMaterial; expect(material.vertexNode).not.toBeNull();
  const bindings=new Map<unknown,VertexValue>([[cameraProjectionMatrix,camera.projectionMatrix],[modelViewMatrix,new THREE.Matrix4().multiplyMatrices(camera.matrixWorldInverse,mesh.matrixWorld)],[positionGeometry,corner]]);
  const vector=(v:VertexValue)=>{if(!Array.isArray(v))throw new Error("Expected a shader vector");return v;};
  const evaluate=(n:VertexExpression):VertexValue=>{
    if(bindings.has(n))return bindings.get(n)!;
    if(n.components){const v=vector(evaluate(n.node!)),out=[...n.components].map((c)=>v["xyzw".indexOf(c)]);return out.length===1?out[0]:out;}
    if(n.condNode)return evaluate(evaluate(n.condNode)?n.ifNode!:n.elseNode!);
    if(n.nodes){const v=n.nodes.flatMap((child)=>{const x=evaluate(child);return typeof x==="number"?[x]:vector(x);});return n.nodeType==="mat4"?new THREE.Matrix4().fromArray(v):v;}
    if(n.op){const a=evaluate(n.aNode!),b=evaluate(n.bNode!);if(n.op===">")return (a as number)>(b as number);if(n.op==="*"&&a instanceof THREE.Matrix4)return new THREE.Vector4(...vector(b) as [number,number,number,number]).applyMatrix4(a).toArray();if(n.op==="*"){if(typeof b==="number")return vector(a).map((x)=>x*b);if(typeof a==="number")return vector(b).map((x)=>x*a);}if(n.op==="+")return vector(a).map((x,i)=>x+vector(b)[i]);throw new Error(`Unexpected vertex operator ${n.op}`);}
    if(n._attributeName==="d3_rect")return mesh.geometry.getAttribute("d3_rect").getX(instance);
    if(n._attributeName==="position")return corner;
    if(n.node)return evaluate(n.node);
    if(n.value!==undefined){if(typeof n.value==="object"){if(n.value instanceof THREE.Matrix4)return n.value;if(n.value instanceof THREE.Vector4)return n.value.toArray();const start=instance*(n.bufferStride??16)+(n.bufferOffset??0);return Array.from(n.value.array).slice(start,start+4);}return n.value;}
    throw new Error("Unexpected vertex shader node");
  };
  return vector(evaluate(material.vertexNode as unknown as VertexExpression));
}
function matrixViews(node:VertexExpression):THREE.InstancedInterleavedBuffer[] {
  const seen=new Set<VertexExpression>(),views=new Set<THREE.InstancedInterleavedBuffer>();
  const visit=(n:VertexExpression)=>{if(seen.has(n))return;seen.add(n);if(n.value instanceof THREE.InstancedInterleavedBuffer)views.add(n.value);for(const child of [n.node,n.aNode,n.bNode,n.condNode,n.ifNode,n.elseNode,...(n.nodes??[])])if(child)visit(child);};
  visit(node);return [...views];
}
describe("opened lines and facing circles",()=>{
  it("uploads complete matrices for consumers hidden across separate edits",()=>{
    const f=circleFixture(),second=f.root.ownerDocument.createElement("circle");
    for(const [key,value] of Object.entries({cx:200,cy:80,r:15,z:40}))second.setAttribute(key,value);
    f.root.appendChild(second);f.frame();
    const run=(f.resource() as unknown as {runs:{mesh:THREE.InstancedMesh;facing:THREE.InstancedMesh;opened:{opaque:{front:THREE.InstancedMesh;sides:THREE.InstancedMesh};translucent:{front:THREE.InstancedMesh;sides:THREE.InstancedMesh}}}[]}).runs[0];
    const buffers=[run.mesh.instanceMatrix,run.opened.opaque.front.instanceMatrix,run.opened.opaque.sides.instanceMatrix];
    expect(run.opened.translucent.front.instanceMatrix).toBe(buffers[1]);expect(run.opened.translucent.sides.instanceMatrix).toBe(buffers[2]);
    const views=matrixViews((run.facing.material as THREE.MeshBasicNodeMaterial).vertexNode as unknown as VertexExpression);expect(views).toHaveLength(1);const view=views[0];
    Reflect.apply(run.facing.onBeforeRender,run.facing,[]);const initial=view.version;
    for(const [mark,x] of [[f.circle,140],[second,220]] as const){
      const versions=buffers.map((buffer)=>buffer.version);mark.setAttribute("cx",x);f.frame();
      buffers.forEach((buffer,i)=>{expect(buffer.version).toBeGreaterThan(versions[i]);expect(buffer.updateRanges).toEqual([]);});
    }
    expect(view.version).toBe(initial);expect(run.mesh.instanceMatrix.array[12]).toBe(-60);expect(run.mesh.instanceMatrix.array[28]).toBe(20);
    // Even stale view ranges must be cleared after multiple missed source versions.
    view.addUpdateRange(0,16);Reflect.apply(run.facing.onBeforeRender,run.facing,[]);
    expect(view.version).toBe(run.mesh.instanceMatrix.version);expect(view.version).toBeGreaterThan(initial+1);expect(view.updateRanges).toEqual([]);f.cleanup();
  });

  it.each(["butt","round","square"])("sets line stroke z once from the clamped local formula: %s",(cap)=>{
    const f=fixture();for(const child of [...f.root.children])f.root.removeChild(child);appendLine(f,cap);f.frame();
    const geometries=lineGeometry(f);expect(geometries.length).toBeGreaterThan(0);let count=0,before=0,after=0;
    for(const geometry of geometries){const p=geometry.getAttribute("position");expect(p.count).toBeGreaterThan(0);for(let i=0;i<p.count;i++){const t=((p.getX(i)-40)*160+(p.getY(i)-50)*70)/(160**2+70**2);const expectedZ=Math.fround(-20+Math.max(0,Math.min(1,t))*80);expect(p.getZ(i)).toBeCloseTo(expectedZ,9);if(t< -1e-7){before++;expect(p.getZ(i)).toBe(-20);}if(t>1+1e-7){after++;expect(p.getZ(i)).toBe(60);}count++;}}
    expect(count).toBeGreaterThan(0);if(cap!=="butt"){expect(before).toBeGreaterThan(0);expect(after).toBeGreaterThan(0);}
    const state=f.resource() as unknown as {zMin:number;zMax:number};expect(state.zMin).toBe(-20);expect(state.zMax).toBe(60);f.cleanup();
  });
  it("uses the original endpoints when a tiny nonzero line is coalesced during tessellation",()=>{
    const f=fixture();for(const child of [...f.root.children])f.root.removeChild(child);const line=appendLine(f,"round");line.setAttribute("x2",40+1e-9);line.setAttribute("y2",50);f.frame();
    const dx=Number(line.getAttribute("x2"))-40;let count=0;
    for(const geometry of lineGeometry(f)){const p=geometry.getAttribute("position");for(let i=0;i<p.count;i++){const t=(p.getX(i)-40)/dx;expect(p.getZ(i)).toBeCloseTo(Math.fround(-20+Math.max(0,Math.min(1,t))*80),9);count++;}}
    expect(count).toBeGreaterThan(0);f.cleanup();
  });
  it.each(["round","square"])("uses z1 for real zero-length %s stroke geometry",(cap)=>{
    const f=fixture();for(const child of [...f.root.children])f.root.removeChild(child);appendLine(f,cap,true);f.frame();let count=0;
    for(const geometry of lineGeometry(f)){const p=geometry.getAttribute("position");for(let i=0;i<p.count;i++){expect(p.getZ(i)).toBe(-20);count++;}}
    expect(count).toBeGreaterThan(0);f.cleanup();
  });
  it.each([{rx:30,ry:20},{rx:20,ry:20,rz:45,pivot:[100,50,20] as [number,number,number]}])("keeps a tilted circle square in screen pixels: %j",(angles)=>{
    const f=circleFixture(),camera={...cameraIdentity,...angles};f.root.__camera=camera;f.frame();
    const draw=f.draws.find(({scene})=>meshes(scene).some((m)=>m instanceof THREE.InstancedMesh))!,mesh=meshes(draw.scene)[0] as THREE.InstancedMesh;
    const run=(f.resource() as unknown as {runs:{mesh:THREE.InstancedMesh;facing:THREE.InstancedMesh}[]}).runs[0];expect(mesh===run.facing).toBe(true);expect(mesh.geometry.index).toBe(run.mesh.geometry.index);for(const name of Object.keys(run.mesh.geometry.attributes))expect(mesh.geometry.getAttribute(name)).toBe(run.mesh.geometry.getAttribute(name));expect(mesh.instanceMatrix).toBe(run.mesh.instanceMatrix);
    expect((mesh.material as THREE.Material).depthTest).toBe(false);expect((mesh.material as THREE.Material).depthWrite).toBe(false);
    const points=[[-1,-1,0],[1,-1,0],[1,1,0],[-1,1,0]].map((p)=>{const c=vertexClip(mesh,draw.camera,p);return [c[0]/c[3]*200,c[1]/c[3]*150];});
    const edges=points.map((p,i)=>[points[(i+1)%4][0]-p[0],points[(i+1)%4][1]-p[1]]);const size=Math.hypot(...edges[0]);
    for(let i=0;i<4;i++){expect(Math.hypot(...edges[i])).toBeCloseTo(size,9);expect(edges[i][0]*edges[(i+1)%4][0]+edges[i][1]*edges[(i+1)%4][1]).toBeCloseTo(0,9);}
    const centre=vertexClip(mesh,draw.camera,[0,0,0]),predicted=expected([120,80,40],camera,undefined,400,300,[40,40]);for(let i=0;i<3;i++)expect(centre[i]/centre[3]).toBeCloseTo(predicted[i],9);f.cleanup();
  });
  it("keeps rectangle vertices ordinary in a mixed run",()=>{
    const f=fixture();f.rect.setAttribute("transform","translate3d(8 4 12) rotateY(20)");f.root.__camera={...cameraIdentity,rx:30,ry:20};f.frame();
    const draw=f.draws.find(({scene})=>meshes(scene).some((m)=>m instanceof THREE.InstancedMesh))!,mesh=meshes(draw.scene)[0] as THREE.InstancedMesh,matrix=new THREE.Matrix4();mesh.getMatrixAt(0,matrix);
    const actual=vertexClip(mesh,draw.camera,[1,-1,0]),ordinary=gpuProject(new THREE.Vector3(1,-1,0),matrix,mesh,draw.camera);
    ordinary.forEach((value,i)=>expect(actual[i]/actual[3]).toBeCloseTo(value,9));f.cleanup();
  });
  it("uses the facing mesh inside an opacity group without depth",()=>{
    const f=circleFixture(),group=f.root.ownerDocument.createElement("g");group.setAttribute("opacity",0.5);f.root.appendChild(group);group.appendChild(f.circle);f.root.__camera={...cameraIdentity,rx:30,ry:20};f.frame();
    const draw=f.draws.find(({scene})=>meshes(scene).some((m)=>m instanceof THREE.InstancedMesh))!,mesh=meshes(draw.scene)[0] as THREE.InstancedMesh;
    expect((mesh.material as THREE.MeshBasicNodeMaterial).vertexNode).not.toBeNull();expect((mesh.material as THREE.Material).depthTest).toBe(false);expect(draw.target.depthBuffer).toBe(false);f.cleanup();
  });
  it("keeps the exact rest draw list and shares unchanged matrices across open camera moves",()=>{
    const f=circleFixture();appendLine(f);f.frame();const signature=()=>f.draws.map(({scene,camera})=>[scene.uuid,camera.uuid,...meshes(scene).map((m)=>[m.uuid,(m.material as THREE.Material).uuid])]);const rest=signature();
    const run=(f.resource() as unknown as {runs:{mesh:THREE.InstancedMesh;facing:THREE.InstancedMesh}[]}).runs[0];expect(run.facing).toBeDefined();
    const views=matrixViews((run.facing.material as THREE.MeshBasicNodeMaterial).vertexNode as unknown as VertexExpression);expect(views).toHaveLength(1);expect(views[0].array).toBe(run.mesh.instanceMatrix.array);
    Reflect.apply(run.facing.onBeforeRender,run.facing,[]);expect(views[0].version).toBe(run.mesh.instanceMatrix.version);const uploads=vi.spyOn(views[0],"clearUpdateRanges"),writes=vi.spyOn(run.facing,"setMatrixAt");
    const disposed=vi.fn(),materialDisposed=vi.fn(),geometryDisposed=vi.fn();run.facing.geometry.addEventListener("dispose",geometryDisposed);run.facing.addEventListener("dispose",disposed);(run.facing.material as THREE.Material).addEventListener("dispose",materialDisposed);
    f.root.__camera={...cameraIdentity,rx:20};f.frame();const version=run.mesh.instanceMatrix.version,materialVersion=(run.facing.material as THREE.Material).version,pass=f.batch.pass;
    const sync=vi.spyOn(f.batch,"sync"),update=vi.spyOn(f.resource(),"update"),rebuild=vi.spyOn(f.resource() as unknown as {rebuild():void},"rebuild");
    f.root.__camera={...cameraIdentity,rx:25};f.frame();Reflect.apply(run.facing.onBeforeRender,run.facing,[]);expect(uploads).not.toHaveBeenCalled();expect(writes).not.toHaveBeenCalled();expect(sync).not.toHaveBeenCalled();expect(update).not.toHaveBeenCalled();expect(rebuild).not.toHaveBeenCalled();expect(f.batch.pass).toBe(pass);expect(run.mesh.instanceMatrix.version).toBe(version);expect((run.facing.material as THREE.Material).version).toBe(materialVersion);
    f.root.__camera=cameraIdentity;f.frame();expect(signature()).toEqual(rest);f.cleanup();expect(disposed).toHaveBeenCalledOnce();expect(materialDisposed).toHaveBeenCalledOnce();expect(geometryDisposed).toHaveBeenCalledOnce();
  });
});

// Gesture signs measured through the real opened projection, in user-space pixels.
describe("orbit content follows fingers", () => {
  it.each(["up", "right", "clockwise"] as const)("projects %s in the finger direction", (direction) => {
    const f = fixture();
    // Roll at rest is skipped by the existing renderer; this checks the opened camera.
    if (direction === "clockwise") f.root.__camera = { ...cameraIdentity, rx: 20 };
    selectNode(f.root as unknown as Element).call(orbit());
    const send = (type: string, id: number, x: number, y: number) => f.root.dispatchEvent(Object.assign(new Event(type), { pointerType: "touch", pointerId: id, clientX: x, clientY: y }));
    send("pointerdown", 1, 0, 0); send("pointerdown", 2, 400, 0);
    if (direction === "clockwise") send("pointermove", 2, 400 * Math.cos(Math.PI / 18), 400 * Math.sin(Math.PI / 18));
    else { const dx = direction === "right" ? 20 : 0, dy = direction === "up" ? -20 : 0; send("pointermove", 1, dx, dy); send("pointermove", 2, 400 + dx, dy); }
    f.frame();
    const camera = (f.resource() as unknown as { viewCamera: THREE.Camera }).viewCamera;
    const project = (x: number, y: number) => new THREE.Vector3(x - 200, 150 - y, 0).applyMatrix4(camera.matrixWorldInverse).applyMatrix4(camera.projectionMatrix);
    if (direction === "up") expect(project(200, 0).z).toBeGreaterThan(project(200, 300).z);
    if (direction === "right") expect(project(400, 150).z).toBeGreaterThan(project(0, 150).z);
    if (direction === "clockwise") expect(project(400, 150).y).toBeLessThan(project(0, 150).y);
    f.cleanup();
  });
});
