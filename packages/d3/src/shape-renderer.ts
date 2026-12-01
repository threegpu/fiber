import * as THREE from "three/webgpu";
import { Fn, attribute, cameraProjectionMatrix, instancedBufferAttribute, modelViewMatrix, positionGeometry, screenUV, select, texture, uniform, uv, vec2, vec4 } from "three/tsl";
import { cameraOpen, cameraTransform, restProjection } from "./camera";
import { parseTransform3D } from "./transform";
import type { D3Props } from "./D3";
import type { CanvasOverlayContext, CanvasOverlayImage } from "@threegpu/fiber";
import { ShapeBatch, type ShapePass, type ShapeBatchSync } from "./shape-batch";
import { createPathGeometry } from "./path-geometry";
import type { PathMark } from "./path-mark";
import type { TextMark } from "./text-mark";
import { createTextGeometry, textCoverage, type FontSource } from "@threegpu/fiber/internal/text";

/** Renderer-private resources for the ordered SVG pass tree. */
export class ShapeRenderer {
  private revision = -1;
  private documentRevision = -1;
  private readonly origin: [number, number];
  private runs: ReturnType<typeof createRun>[] = [];
  private paths: ReturnType<typeof createPathResource>[] = [];
  private texts: ReturnType<typeof createTextResource>[] = [];
  private passes: { element: ShapePass["element"]; scene: THREE.Scene; target: THREE.RenderTarget; geometry: THREE.PlaneGeometry; material: THREE.MeshBasicNodeMaterial; opacity: ReturnType<typeof uniform<"float">> }[] = [];
  private paint: PaintOperation[] = [];
  private readonly camera: THREE.OrthographicCamera;
  private readonly markCamera: THREE.OrthographicCamera;
  private readonly viewCamera = new THREE.Camera();
  private viewActive = false;
  // Every coverage scene shares this vector: a camera move writes one number.
  private readonly depthScale = new THREE.Vector3(1, 1, 0);
  private zMin = 0;
  private zMax = 0;
  readonly group = new THREE.Scene();
  private fillTarget?: THREE.RenderTarget;
  private strokeTarget?: THREE.RenderTarget;
  private textTarget?: THREE.RenderTarget;
  private readonly opacityTargets: THREE.RenderTarget[] = [];
  private readonly empty = new THREE.Scene();
  private rootTarget?: THREE.RenderTarget;
  private inputNode?: THREE.Node;
  private outputNode?: THREE.Node;
  private readonly backgroundGeometry: THREE.PlaneGeometry;
  private readonly backgroundMaterial = new THREE.NodeMaterial();
  private readonly background: THREE.Mesh;
  private readonly fallbackSize: readonly [number, number];

  /** The font the current text resources were built with. */
  private builtFont?: TextFont;

  constructor(private readonly batch: ShapeBatch, private width: number, private height: number, private readonly context: CanvasOverlayContext, private readonly text: TextFontSlot = {}, public placement?: D3Props["placement"]) {
    this.fallbackSize = [width, height];
    this.origin = [width / 2, height / 2];
    const rest = restProjection(width, height);
    this.camera = new THREE.OrthographicCamera(rest.left, rest.right, rest.top, rest.bottom, rest.near, rest.far);
    this.camera.position.set(rest.x, rest.y, rest.z);
    this.markCamera = this.camera.clone();
    this.viewCamera.coordinateSystem = THREE.WebGPUCoordinateSystem;
    this.viewCamera.matrixAutoUpdate = false;
    this.backgroundGeometry = new THREE.PlaneGeometry(width, height);
    this.backgroundMaterial.depthTest = false;
    this.backgroundMaterial.depthWrite = false;
    this.background = new THREE.Mesh(this.backgroundGeometry, this.backgroundMaterial);
    this.background.frustumCulled = false;
  }

  compose(input: CanvasOverlayImage): THREE.Node {
    // A root viewBox maps user units into the actual Canvas viewport. DPR only
    // changes target resolution; it must not change SVG layout in CSS pixels.
    const hasViewBox = this.batch.root.getAttribute("viewBox") !== null;
    const width = hasViewBox ? input.width / input.dpr : this.fallbackSize[0];
    const height = hasViewBox ? input.height / input.dpr : this.fallbackSize[1];
    if (width !== this.width || height !== this.height) {
      this.width = width; this.height = height;
      this.background.scale.set(width / this.fallbackSize[0], height / this.fallbackSize[1], 1);
      this.origin[0] = width / 2; this.origin[1] = height / 2;
      this.revision = -1;
    }
    this.rootTarget ??= this.context.createTarget({ depthBuffer: true });
    // A font arriving (or changing) rebuilds the passes; the overlay stays registered.
    if (this.text.current !== this.builtFont) this.revision = -1;
    if (this.revision === -1 || this.documentRevision !== this.batch.root.subtreeRevision) {
      this.update(this.batch.sync(this.origin));
      this.documentRevision = this.batch.root.subtreeRevision;
    }
    this.applyCamera();
    if (this.inputNode !== input.node) {
      // A raw fragment copy preserves premultiplied alpha too. Scene's
      // backgroundNode passes through opaque color material and forces alpha 1.
      this.backgroundMaterial.fragmentNode = input.node;
      this.backgroundMaterial.needsUpdate = true;
      const sampled = texture(this.rootTarget.texture, screenUV);
      // SVG source-over works on display-encoded, premultiplied values. The
      // completed Canvas image uses that same convention, including its alpha.
      this.outputNode = sampled;
      this.inputNode = input.node;
    }
    this.context.render(this.group, this.camera, this.rootTarget);
    this.paintInto(this.paint, this.rootTarget);
    return this.outputNode!;
  }

  private applyCamera(): void {
    const camera = cameraTransform(this.batch.root);
    const open = cameraOpen(camera);
    this.depthScale.z = open;
    this.applyRestProjection();
    this.viewActive = open !== 0 || camera.rz !== 0;
    if (!this.viewActive) return;
    const [px, py, pz] = camera.pivot ?? [this.width / 2, this.height / 2, 0];
    const pivot = new THREE.Vector3(px - this.width / 2, this.height / 2 - py, pz);
    const r = parseTransform3D(`rotateX(${camera.rx}) rotateY(${camera.ry}) rotateZ(${camera.rz})`);
    // Conjugate CSS's y-down rotation into the renderer's y-up world.
    const rotation = new THREE.Matrix4().set(
      r.m11, -r.m21, r.m31, 0, -r.m12, r.m22, -r.m32, 0,
      r.m13, -r.m23, r.m33, 0, 0, 0, 0, 1,
    );
    const view = new THREE.Matrix4().makeTranslation(pivot.x, pivot.y, pivot.z)
      .multiply(rotation).multiply(new THREE.Matrix4().makeTranslation(-pivot.x, -pivot.y, -pivot.z));
    this.viewCamera.matrix.copy(view).invert();
    this.viewCamera.updateMatrixWorld(true);
    const d = this.height / (2 * Math.tan(camera.fov * Math.PI / 360));
    const radius = Math.hypot(Math.max(Math.abs(px), Math.abs(this.width - px)),
      Math.max(Math.abs(py), Math.abs(this.height - py)),
      Math.max(Math.abs(this.zMin - pz), Math.abs(this.zMax - pz)));
    const near = Math.min(pz + radius + 1, 0.99 * d / open), far = pz - radius - 1;
    const alpha = (1 - open * far / d) / (far - near), beta = -alpha * near;
    const rest = this.placement ? this.markCamera : this.camera;
    const sx = 2 * rest.zoom / (rest.right - rest.left), sy = 2 * rest.zoom / (rest.top - rest.bottom);
    this.viewCamera.projectionMatrix.set(
      sx, 0, 0, -sx * rest.position.x,
      0, sy, 0, -sy * rest.position.y,
      0, 0, alpha, beta,
      0, 0, -open / d, 1,
    );
    this.viewCamera.projectionMatrixInverse.copy(this.viewCamera.projectionMatrix).invert();
  }

  private get geometryCamera(): THREE.Camera {
    return this.viewActive ? this.viewCamera : this.placement ? this.markCamera : this.camera;
  }

  private geometryScene(meshes: THREE.Object3D[]): THREE.Scene {
    const scene = new THREE.Scene(), parent = new THREE.Object3D();
    Object.defineProperty(parent, "scale", { value: this.depthScale });
    for (const mesh of meshes) parent.add(mesh);
    scene.add(parent); return scene;
  }

  private applyRestProjection(): void {
    const apply = (camera: THREE.OrthographicCamera, placement?: { x: number; y: number; scale: number }) => {
      const { x, y, z, ...projection } = restProjection(this.width, this.height, placement);
      Object.assign(camera, projection);
      camera.position.set(x, y, z);
      camera.updateProjectionMatrix();
    };
    apply(this.camera);
    // Coverage geometry moves; screenUV copy quads and the completed scene stay fixed.
    if (this.placement) apply(this.markCamera, this.placement.current);
  }

  private paintInto(operations: PaintOperation[], target: THREE.RenderTarget): void {
    // Scratch coverage is consumed immediately before the next mark reuses it.
    // Fixed-function source-over loads the accumulator; it never samples itself.
    for (const operation of operations) {
      if (operation.kind === "run" && this.depthScale.z > 0 && target === this.rootTarget && operation.run.opened && operation.run.rectsOnly) {
        this.context.render(operation.run.opened.opaque.scene, this.viewCamera, target, { clear: false });
        this.context.render(operation.run.opened.translucent.scene, this.viewCamera, target, { clear: false });
        continue;
      }
      // D3Z depth semantics undecided: paths, text, mixed runs and opacity groups keep painter order.
      if (operation.kind === "path") {
        this.context.render(operation.path.fillScene, this.geometryCamera, operation.path.fillTarget);
        this.context.render(operation.path.strokeScene, this.geometryCamera, operation.path.strokeTarget);
      } else if (operation.kind === "text") {
        this.context.render(operation.text.scene, this.geometryCamera, operation.text.target);
      } else if (operation.kind === "opacity") {
        this.context.render(this.empty, this.camera, operation.target);
        this.paintInto(operation.children, operation.target);
      }
      const scene = operation.kind === "run" && this.depthScale.z > 0 ? operation.run.facingScene : operation.scene;
      this.context.render(scene, operation.kind === "run" ? this.geometryCamera : this.camera, target, { clear: false });
    }
  }

  update(result: ShapeBatchSync): void {
    if (this.revision !== this.batch.passRevision || result.capacityChanged) {
      this.rebuild();
      return;
    }
    for (const run of this.runs) {
      run.rectsOnly = rectsOnly(this.batch, run.start, run.mesh.count);
      const intersect = (ranges: ShapeBatchSync["ranges"]) => ranges.map((range) => ({ start: Math.max(run.start, range.start), end: Math.min(run.start + run.mesh.count, range.start + range.count) })).filter((range) => range.end > range.start);
      const ranges = intersect(result.ranges);
      if (ranges.length) {
        run.instanceData.clearUpdateRanges();
        for (const { start, end } of ranges) {
          copyChannels(this.batch, run.packed, run.channelNames, start, end - start, run.start);
          run.instanceData.addUpdateRange((start - run.start) * run.channelNames.length, (end - start) * run.channelNames.length);
        }
        run.instanceData.needsUpdate = true;
      }
      const matrices = intersect([...result.ranges, ...this.batch.matrixRanges]);
      if (matrices.length) {
        const buffers = [run.mesh.instanceMatrix, ...(run.opened ? [run.opened.opaque.front.instanceMatrix, run.opened.opaque.sides.instanceMatrix] : [])];
        for (const { start, end } of matrices) {
          for (let index = start; index < end; index++) {
            writeMatrix(run.mesh, this.batch, index, this.width, this.height, run.start);
            if (run.opened) writeOpenedMatrices(run.mesh, run.opened, this.batch, index, run.start);
          }
        }
        // Hidden consumers can miss several writes, so each matrix upload must be complete.
        for (const buffer of buffers) { buffer.clearUpdateRanges(); buffer.needsUpdate = true; }
      }
    }
    const updateOpacity = (pass: ShapePass) => {
      for (const operation of pass.operations) if (operation.kind === "opacity") {
        this.passes.find((resource) => resource.element === operation.pass.element)!.opacity.value = operation.pass.opacity;
        updateOpacity(operation.pass);
      }
    };
    updateOpacity(this.batch.pass);
    this.updateDepthBounds();
  }

  dispose(): void {
    this.clearDrawResources();
    this.opacityTargets.length = 0;
    this.fillTarget = this.strokeTarget = this.textTarget = undefined;
    this.rootTarget = undefined;
    this.inputNode = undefined;
    this.outputNode = undefined;
    this.backgroundGeometry.dispose();
    this.backgroundMaterial.dispose();
  }

  private clearDrawResources(): void {
    this.group.clear();
    for (const text of this.texts) { text.geometry.dispose(); text.maskMaterial.dispose(); text.quad.dispose(); text.material.dispose(); text.scene.clear(); }
    for (const run of this.runs) {
      run.geometry.dispose();
      run.material.dispose();
      run.mesh.dispose();
      run.facing.geometry.dispose(); run.facing.material.dispose(); run.facing.dispose(); run.facingScene.clear();
      if (run.opened) {
        run.opened.sideGeometry.dispose();
        for (const pass of [run.opened.opaque, run.opened.translucent]) {
          pass.front.material.dispose(); pass.sides.material.dispose();
          pass.front.dispose(); pass.sides.dispose(); pass.scene.clear();
        }
      }
    }
    for (const pass of this.passes) {
      pass.geometry.dispose();
      pass.material.dispose();
      pass.scene.clear();
    }
    for (const path of this.paths) {
      for (const geometry of path.geometries) geometry.dispose();
      path.maskMaterial.dispose();
      path.material.dispose();
      path.quad.dispose();
      path.fillScene.clear();
      path.strokeScene.clear();
    }
    this.runs = [];
    this.paths = [];
    this.texts = [];
    this.passes = [];
    this.paint = [];
  }

  /** Bounds are content work, never camera work. Include rects' future front faces. */
  private updateDepthBounds(): void {
    let min = Infinity, max = -Infinity;
    const point = new THREE.Vector3(), matrix = new THREE.Matrix4();
    const boundsFor = (geometry: THREE.BufferGeometry) => {
      if (!geometry.boundingBox) geometry.computeBoundingBox();
      return geometry.boundingBox!;
    };
    const include = (box: THREE.Box3, transform: THREE.Matrix4, depth = 0) => {
      if (box.isEmpty()) return;
      for (const x of [box.min.x, box.max.x]) for (const y of [box.min.y, box.max.y]) for (const z of [box.min.z, box.max.z + depth]) {
        const world = point.set(x, y, z).applyMatrix4(transform).z;
        min = Math.min(min, world); max = Math.max(max, world);
      }
    };
    for (const run of this.runs) {
      const box = boundsFor(run.geometry);
      for (let i = 0; i < run.mesh.count; i++) {
        run.mesh.getMatrixAt(i, matrix);
        const mark = this.batch.markAt(run.start + i);
        include(box, matrix, mark.depth.depth);
      }
    }
    for (const scene of [...this.paths.flatMap((path) => [path.fillScene, path.strokeScene]), ...this.texts.map((text) => text.scene)]) {
      scene.traverse((object) => { if (object instanceof THREE.Mesh) include(boundsFor(object.geometry), object.matrix); });
    }
    this.zMin = min === Infinity ? 0 : min; this.zMax = max === -Infinity ? 0 : max;
  }

  private rebuild(): void {
    this.clearDrawResources();
    // Opaque background draws before every transparent SVG operation.
    this.group.add(this.background);
    const sceneFor = (mesh: THREE.Object3D) => { const scene = new THREE.Scene(); scene.add(mesh); return scene; };
    let maxDepth = 0;
    const textFont = this.builtFont = this.text.current;
    let textPending = false;
    const build = (pass: ShapePass, depth: number): PaintOperation[] => {
      return pass.operations.flatMap((operation): PaintOperation | [] => {
        if (operation.kind === "run") {
          const run = createRun(this.batch, operation.start, operation.count, this.width, this.height, (meshes) => this.geometryScene(meshes), depth === 0);
          this.runs.push(run);
          return { kind: "run", run, scene: this.geometryScene([run.mesh]) };
        } else if (operation.kind === "path") {
          // Resolve fractional coverage before paint. Single-sample masks drop
          // or fully cover subpixel SVG strokes, even with correct geometry.
          this.fillTarget ??= this.context.createTarget({ samples: 4 });
          this.strokeTarget ??= this.context.createTarget({ samples: 4 });
          const path = createPathResource(operation.mark, this.width, this.height, this.fillTarget, this.strokeTarget, (meshes) => this.geometryScene(meshes));
          this.paths.push(path);
          return { kind: "path", path, scene: sceneFor(path.mesh) };
        } else if (operation.kind === "text") {
          // Text waits for its font; the rest of the document draws meanwhile.
          if (!textFont) { textPending = true; return []; }
          this.textTarget ??= this.context.createTarget();
          const text = createTextResource(operation.mark, textFont, this.width, this.height, this.textTarget, (meshes) => this.geometryScene(meshes));
          this.texts.push(text);
          return { kind: "text", text, scene: sceneFor(text.mesh) };
        } else {
          // Siblings reuse this accumulator after their result has been painted
          // into the parent. Only simultaneous isolated group depth costs space.
          const target = this.opacityTargets[depth] ??= this.context.createTarget();
          maxDepth = Math.max(maxDepth, depth + 1);
          const children = build(operation.pass, depth + 1);
          const opacity = uniform(operation.pass.opacity);
          // Every subtree spans the same viewport. Screen coordinates avoid
          // the vertical flip from sampling a WebGPU target with plane UVs.
          const sampled = texture(target.texture, screenUV);
          const material = premultipliedMaterial();
          material.fragmentNode = sampled.mul(opacity);
          const geometry = new THREE.PlaneGeometry(this.width, this.height);
          const mesh = new THREE.Mesh(geometry, material);
          mesh.frustumCulled = false;
          const scene = sceneFor(mesh);
          this.passes.push({ element: operation.pass.element, scene, target, geometry, material, opacity });
          return { kind: "opacity", scene, target, children };
        }
      });
    };
    this.paint = build(this.batch.pass, 0);
    // Structural edits that reduce isolation depth must free surplus storage,
    // rather than retaining the largest historical tree until unmount.
    while (this.opacityTargets.length > maxDepth) this.context.releaseTarget(this.opacityTargets.pop()!);
    this.updateDepthBounds();
    this.revision = this.batch.passRevision;
    if (textPending) this.text.pending?.();
  }
}

export type TextFont = { font: FontSource; atlas: THREE.Texture };

/** Where the renderer finds its text font. `current` is read on every compose,
 * so a font that arrives later is picked up without a new renderer. Until then,
 * text marks are skipped and `pending` runs after each rebuild that skipped one. */
export interface TextFontSlot {
  current?: TextFont;
  pending?(): void;
}

type PaintOperation =
  | { kind: "run"; scene: THREE.Scene; run: ReturnType<typeof createRun> }
  | { kind: "path"; scene: THREE.Scene; path: ReturnType<typeof createPathResource> }
  | { kind: "text"; scene: THREE.Scene; text: ReturnType<typeof createTextResource> }
  | { kind: "opacity"; scene: THREE.Scene; target: THREE.RenderTarget; children: PaintOperation[] };

function createTextResource(mark: TextMark, { font, atlas }: { font: FontSource; atlas: THREE.Texture }, width: number, height: number, target: THREE.RenderTarget, sceneFor: (meshes: THREE.Object3D[]) => THREE.Scene) {
  for (const character of mark.text) {
    const codePoint = character.codePointAt(0)!;
    if (!font.data.chars.some((glyph) => glyph.id === codePoint)) throw new Error(`D3 font lacks glyph ${JSON.stringify(character)} (U+${codePoint.toString(16).toUpperCase().padStart(4, "0")})`);
  }
  // SVG font-size measures the em square. Text's size measures line height.
  const size = mark.fontSize * font.data.common.lineHeight / font.data.info.size;
  const geometry = createTextGeometry(mark.text, font.data, size, mark.anchor === "start" ? "left" : mark.anchor === "end" ? "right" : "center", "baseline");
  // Union glyph coverage before applying paint/opacity once to the text element.
  const maskMaterial = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, depthTest: false, toneMapped: false, side: THREE.DoubleSide,
    blending: THREE.CustomBlending, blendEquation: THREE.MaxEquation, blendEquationAlpha: THREE.MaxEquation,
    blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor, blendSrcAlpha: THREE.OneFactor, blendDstAlpha: THREE.OneFactor });
  maskMaterial.fragmentNode = vec4(textCoverage(atlas, font.negate ?? true).fill);
  const glyphs = new THREE.Mesh(geometry, maskMaterial);
  const { a, b, c, d, e, f } = mark.transform;
  const t = mark.transform3d, z = mark.z;
  // Layout is y-up; SVG local coordinates and its transform are y-down.
  const x = a * mark.x + c * mark.y + e - width / 2, y = height / 2 - (b * mark.x + d * mark.y + f);
  glyphs.matrix.set(a, -c, t.m31, t.m31 * z === 0 ? x : x + t.m31 * z,
    -b, d, t.m32 === 0 ? 0 : -t.m32, t.m32 * z === 0 ? y : y - t.m32 * z,
    t.m13, -t.m23, t.m33, t.m13 * mark.x + t.m23 * mark.y + t.m33 * z + t.m43,
    0, 0, 0, 1);
  glyphs.matrixAutoUpdate = false; glyphs.frustumCulled = false;
  const scene = sceneFor([glyphs]);
  const fill = vec4(...mark.fill), alpha = texture(target.texture, screenUV).r.mul(fill.a).mul(mark.opacity);
  const material = premultipliedMaterial(); material.fragmentNode = vec4(fill.rgb.mul(alpha), alpha);
  const quad = new THREE.PlaneGeometry(width, height), mesh = new THREE.Mesh(quad, material); mesh.frustumCulled = false;
  return { mesh, geometry, material, maskMaterial, quad, scene, target };
}

function createRun(batch: ShapeBatch, start: number, count: number, width: number, height: number, sceneFor: (meshes: THREE.Object3D[]) => THREE.Scene, openedBoxes: boolean) {
  const geometry = new THREE.PlaneGeometry(2, 2);
  const channelNames = Object.keys(batch.buffer.channels);
  const packed = new Float32Array(count * channelNames.length);
  copyChannels(batch, packed, channelNames, start, count, start);
  const instanceData = new THREE.InstancedInterleavedBuffer(packed, channelNames.length, 1);
  instanceData.needsUpdate = true;
  const channel = (name: string) => channelNames.indexOf(name);
  for (const [name, size, offset] of [
    ["d3_fill", 4, "fillR"], ["d3_stroke", 4, "strokeR"], ["d3_shape", 2, "shapeX"],
    ["d3_corner", 2, "cornerX"], ["d3_outerCorner", 2, "outerCornerX"], ["d3_rect", 1, "isRect"],
    ["d3_fillShape", 2, "fillX"], ["d3_fillCorner", 2, "fillCornerX"], ["d3_opacity", 1, "opacity"],
  ] as const) geometry.setAttribute(name, new THREE.InterleavedBufferAttribute(instanceData, size, channel(offset)));
  const material = createMaterial();
  const mesh = new THREE.InstancedMesh(geometry, material, count);
  mesh.count = count;
  mesh.frustumCulled = false;
  for (let index = start; index < start + count; index++) writeMatrix(mesh, batch, index, width, height, start);
  mesh.instanceMatrix.needsUpdate = true;
  // Three tracks geometry disposal through its first render object. A separate
  // wrapper owns the facing matrix view, while every quad/index attribute is shared.
  const facingGeometry = new THREE.BufferGeometry().setIndex(geometry.index);
  for (const [name, data] of Object.entries(geometry.attributes)) facingGeometry.setAttribute(name, data);
  const facingResource = createFacingMaterial(mesh);
  const facing = new THREE.InstancedMesh(facingGeometry, facingResource.material, count);
  facing.instanceMatrix = mesh.instanceMatrix; facing.frustumCulled = false;
  facing.onBeforeRender = facingResource.syncMatrixView;
  const facingScene = sceneFor([facing]);
  const opened = openedBoxes ? createOpenedRun(geometry, count, sceneFor) : undefined;
  if (opened) {
    for (let index = start; index < start + count; index++) writeOpenedMatrices(mesh, opened, batch, index, start);
    opened.opaque.front.instanceMatrix.needsUpdate = true;
    opened.opaque.sides.instanceMatrix.needsUpdate = true;
  }
  return { start, geometry, material, mesh, instanceData, packed, channelNames, opened, facing, facingScene, rectsOnly: rectsOnly(batch, start, count) };
}

function createFacingMaterial(mesh: THREE.InstancedMesh) {
  const material = createMaterial();
  // A buffer view shares the existing matrix array; only upload metadata is mirrored.
  const matrixView = new THREE.InstancedInterleavedBuffer(mesh.instanceMatrix.array, 16, 1);
  const matrix = instancedBufferAttribute(matrixView, "mat4", 16) as THREE.Node<"mat4">;
  const syncMatrixView = () => {
    const source = mesh.instanceMatrix;
    if (matrixView.version !== source.version) {
      matrixView.clearUpdateRanges();
      matrixView.version = source.version;
    }
  };
  const centre = modelViewMatrix.mul(matrix.mul(vec4(0, 0, 0, 1)));
  const offset = matrix.mul(vec4(positionGeometry.xy, 0, 0)).xy;
  const facing = centre.add(vec4(offset, 0, 0));
  const ordinary = modelViewMatrix.mul(matrix.mul(vec4(positionGeometry, 1)));
  // This vertex stage applies instancing itself; skip the unused standard matrix inputs.
  material.setupPosition = () => positionGeometry;
  material.vertexNode = cameraProjectionMatrix.mul(select(attribute<"float">("d3_rect", "float").greaterThan(0.5), ordinary, facing));
  return { material, syncMatrixView };
}

function rectsOnly(batch: ShapeBatch, start: number, count: number): boolean {
  for (let i = start; i < start + count; i++) if (!batch.buffer.channels.isRect[i]) return false;
  return true;
}

type DepthPass = "opaque" | "translucent";
function depthFragment(fragment: THREE.Node<"vec4">, pass: DepthPass) {
  return Fn(() => {
    if (pass === "opaque") fragment.a.notEqual(1).discard();
    else fragment.a.equal(0).or(fragment.a.equal(1)).discard();
    return fragment;
  })();
}
function createSideMaterial(pass: DepthPass): THREE.MeshBasicNodeMaterial {
  const fill = attribute<"vec4">("d3_fill", "vec4");
  const alpha = fill.a.mul(attribute<"float">("d3_opacity", "float"));
  const material = premultipliedMaterial();
  material.fragmentNode = depthFragment(vec4(fill.rgb.mul(0.75).mul(alpha), alpha), pass);
  material.depthTest = true; material.depthWrite = pass === "opaque";
  material.transparent = pass === "translucent"; material.side = THREE.DoubleSide;
  return material;
}
function createOpenedRun(geometry: THREE.PlaneGeometry, count: number, sceneFor: (meshes: THREE.Object3D[]) => THREE.Scene) {
  const sideGeometry = new THREE.BoxGeometry(2, 2, 1).translate(0, 0, 0.5);
  // BoxGeometry orders the four sides, front (+z), then back (-z).
  const indices = Array.from(sideGeometry.index!.array);
  sideGeometry.setIndex([...indices.slice(0,24), ...indices.slice(30)]); sideGeometry.clearGroups();
  for (const name of Object.keys(geometry.attributes)) if (name.startsWith("d3_")) sideGeometry.setAttribute(name, geometry.getAttribute(name));
  const create = (pass: DepthPass) => {
    const sides = new THREE.InstancedMesh(sideGeometry, createSideMaterial(pass), count);
    const front = new THREE.InstancedMesh(geometry, createMaterial(pass), count);
    sides.frustumCulled = front.frustumCulled = false;
    sides.renderOrder = 0; front.renderOrder = 1;
    return { sides, front, scene: sceneFor([sides, front]) };
  };
  const opaque = create("opaque"), translucent = create("translucent");
  translucent.front.instanceMatrix = opaque.front.instanceMatrix;
  translucent.sides.instanceMatrix = opaque.sides.instanceMatrix;
  return { sideGeometry, opaque, translucent };
}
function writeOpenedMatrices(rest: THREE.InstancedMesh, opened: ReturnType<typeof createOpenedRun>, batch: ShapeBatch, index: number, start: number): void {
  const local = index - start, depth = batch.markAt(index).depth.depth;
  const base = new THREE.Matrix4(); rest.getMatrixAt(local, base);
  opened.opaque.front.setMatrixAt(local, base.clone().multiply(new THREE.Matrix4().makeTranslation(0,0,depth)));
  // At depth zero the back face must collapse too, or translucent rects darken.
  const sides = depth === 0 ? base.clone().scale(new THREE.Vector3(0,0,0)) : base.clone().scale(new THREE.Vector3(1,1,depth));
  opened.opaque.sides.setMatrixAt(local, sides);
}

function copyChannels(batch: ShapeBatch, target: Float32Array, channelNames: string[], start: number, count: number, runStart: number): void {
  for (let index = start; index < start + count; index++) {
    const offset = (index - runStart) * channelNames.length;
    for (const [channelIndex, name] of channelNames.entries()) target[offset + channelIndex] = batch.buffer.channels[name as keyof typeof batch.buffer.channels][index];
  }
}

function createPathResource(mark: PathMark, width: number, height: number, fillTarget: THREE.RenderTarget, strokeTarget: THREE.RenderTarget, sceneFor: (meshes: THREE.Object3D[]) => THREE.Scene) {
  const geometry = createPathGeometry(mark);
  // Opaque coverage forms a union: overlapping join triangles cannot accumulate alpha.
  const maskMaterial = new THREE.MeshBasicNodeMaterial({ depthTest: false, depthWrite: false, toneMapped: false, blending: THREE.NoBlending, side: THREE.DoubleSide });
  maskMaterial.fragmentNode = vec4(1);
  const t = mark.transform3d;
  const matrix = new THREE.Matrix4().set(
    mark.transform.a, mark.transform.c, t.m31, mark.transform.e - width / 2,
    -mark.transform.b, -mark.transform.d, t.m32 === 0 ? 0 : -t.m32, height / 2 - mark.transform.f,
    t.m13, t.m23, t.m33, t.m43, 0, 0, 0, 1,
  );
  const scene = (geometries: THREE.BufferGeometry[]) => {
    const meshes: THREE.Mesh[] = [];
    for (const geometry of geometries) {
      const mesh = new THREE.Mesh(geometry, maskMaterial);
      mesh.matrix.copy(matrix);
      mesh.matrixAutoUpdate = false;
      mesh.frustumCulled = false;
      meshes.push(mesh);
    }
    return sceneFor(meshes);
  };
  const fillScene = scene(geometry.fill), strokeScene = scene(geometry.stroke);
  const fill = vec4(...mark.fill), stroke = vec4(...mark.stroke);
  const fillAlpha = texture(fillTarget.texture, screenUV).r.mul(fill.a);
  const strokeAlpha = texture(strokeTarget.texture, screenUV).r.mul(stroke.a);
  const alpha = strokeAlpha.add(fillAlpha.mul(strokeAlpha.oneMinus()));
  const rgb = stroke.rgb.mul(strokeAlpha).add(fill.rgb.mul(fillAlpha).mul(strokeAlpha.oneMinus()));
  const material = premultipliedMaterial();
  material.fragmentNode = vec4(rgb, alpha).mul(mark.opacity);
  const quad = new THREE.PlaneGeometry(width, height);
  const mesh = new THREE.Mesh(quad, material);
  mesh.frustumCulled = false;
  return { fillScene, strokeScene, fillTarget, strokeTarget, maskMaterial, material, quad, mesh, geometries: [...geometry.fill, ...geometry.stroke] };
}

function writeMatrix(mesh: THREE.InstancedMesh, batch: ShapeBatch, index: number, width: number, height: number, runStart: number): void {
  const values = batch.buffer.channels;
  const mark = batch.markAt(index), t = mark.transform3d, z = mark.depth.z;
  const [cx, cy] = mark.center;
  // Preserve the old float32-channel x/y arithmetic for flat transforms at z=0.
  const x = values.e[index] - width / 2, y = height / 2 - values.f[index];
  mesh.setMatrixAt(index - runStart, new THREE.Matrix4().set(
    values.a[index] * values.halfX[index], values.c[index] * values.halfY[index], t.m31, t.m31 * z === 0 ? x : x + t.m31 * z,
    -values.b[index] * values.halfX[index], -values.d[index] * values.halfY[index], t.m32 === 0 ? 0 : -t.m32, t.m32 * z === 0 ? y : y - t.m32 * z,
    t.m13 * values.halfX[index], t.m23 * values.halfY[index], t.m33, t.m13 * cx + t.m23 * cy + t.m33 * z + t.m43,
    0, 0, 0, 1,
  ));
}

function createMaterial(pass?: DepthPass): THREE.MeshBasicNodeMaterial {
  const fill = attribute<"vec4">("d3_fill", "vec4");
  const stroke = attribute<"vec4">("d3_stroke", "vec4");
  const point = uv().mul(2).sub(1);
  const shape = attribute<"vec2">("d3_shape", "vec2");
  const fillShape = attribute<"vec2">("d3_fillShape", "vec2");
  const isRect = attribute<"float">("d3_rect", "float").greaterThan(0.5);
  const outerDistance = select(isRect,
    roundedRectDistance(point, vec2(1), attribute<"vec2">("d3_outerCorner", "vec2")),
    point.length().sub(1),
  );
  const innerDistance = select(isRect,
    roundedRectDistance(point, shape, attribute<"vec2">("d3_corner", "vec2")),
    point.div(shape.max(0.0001)).length().sub(1),
  );
  const fillDistance = select(isRect,
    roundedRectDistance(point, fillShape, attribute<"vec2">("d3_fillCorner", "vec2")),
    point.div(fillShape.max(0.0001)).length().sub(1),
  );
  const fillAlpha = fill.a.mul(coverage(fillDistance));
  const strokeAlpha = stroke.a.mul(coverage(outerDistance).sub(coverage(innerDistance)).max(0));
  const alpha = strokeAlpha.add(fillAlpha.mul(strokeAlpha.oneMinus()));
  // Paint channels are display-encoded sRGB. Blending them in linear light
  // would make 50% black over white 188 instead of 128.
  const premultiplied = stroke.rgb.mul(strokeAlpha).add(fill.rgb.mul(fillAlpha).mul(strokeAlpha.oneMinus()));
  const material = premultipliedMaterial();
  // Apply element opacity after its fill and stroke have been combined.
  const fragment = vec4(premultiplied, alpha).mul(attribute<"float">("d3_opacity", "float"));
  material.fragmentNode = pass ? depthFragment(fragment, pass) : fragment;
  if (pass) {
    material.depthTest = true; material.depthWrite = pass === "opaque";
    material.transparent = pass === "translucent";
  }
  material.side = THREE.DoubleSide;
  return material;
}

function premultipliedMaterial(): THREE.MeshBasicNodeMaterial {
  return new THREE.MeshBasicNodeMaterial({
    transparent: true, depthWrite: false, depthTest: false, toneMapped: false,
    blending: THREE.CustomBlending,
    blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor,
    blendSrcAlpha: THREE.OneFactor, blendDstAlpha: THREE.OneMinusSrcAlphaFactor,
  });
}

function roundedRectDistance(point: THREE.Node<"vec2">, shape: THREE.Node<"vec2">, corner: THREE.Node<"vec2">) {
  const radius = corner.max(0.0001);
  const q = point.abs().sub(shape.sub(radius));
  return q.max(0).div(radius).length().sub(1).max(q.x.max(q.y).min(0));
}

function coverage(distance: THREE.Node<"float">) {
  return select(distance.lessThanEqual(0), 1, 0);
}
