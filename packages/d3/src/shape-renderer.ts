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

const _boundsPoint = new THREE.Vector3();

/** Renderer-private resources for the ordered SVG pass tree. */
export class ShapeRenderer {
  private revision = -1;
  private documentRevision = -1;
  private builtPass: ShapePass | null = null;
  private readonly origin: [number, number];
  private runs: ReturnType<typeof createRun>[] = [];
  private paths: PathResource[] = [];
  private texts: TextResource[] = [];
  private passes: { element: ShapePass["element"]; scene: THREE.Scene; target: THREE.RenderTarget; geometry: THREE.PlaneGeometry; material: THREE.MeshBasicNodeMaterial; opacity: ReturnType<typeof uniform<"float">> }[] = [];
  private paint: PaintOperation[] = [];
  private compiledPaint: CompiledOperation[] = [];
  private batchDirty = true;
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
    if (this.batchDirty) {
      this.compiledPaint = this.compileOperations(this.paint);
      this.batchDirty = false;
    }
    this.context.render(this.group, this.camera, this.rootTarget);
    this.paintInto(this.compiledPaint, this.rootTarget);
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
    const pivotX = px - this.width / 2, pivotY = this.height / 2 - py, pivotZ = pz;
    const r = parseTransform3D(`rotateX(${camera.rx}) rotateY(${camera.ry}) rotateZ(${camera.rz})`);
    // Conjugate CSS's y-down rotation into the renderer's y-up world.
    const rotation = new THREE.Matrix4().set(
      r.m11, -r.m21, r.m31, 0, -r.m12, r.m22, -r.m32, 0,
      r.m13, -r.m23, r.m33, 0, 0, 0, 0, 1,
    );
    const view = new THREE.Matrix4().makeTranslation(pivotX, pivotY, pivotZ)
      .multiply(rotation).multiply(new THREE.Matrix4().makeTranslation(-pivotX, -pivotY, -pivotZ));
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
    for (let i = 0; i < meshes.length; i++) parent.add(meshes[i]);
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

  private compileOperations(operations: PaintOperation[]): CompiledOperation[] {
    const out: CompiledOperation[] = [];
    let i = 0;
    while (i < operations.length) {
      const op = operations[i];
      if (op.kind === "run") {
        out.push(op);
        i++;
      } else if (op.kind === "opacity") {
        out.push({ kind: "opacity", scene: op.scene, target: op.target, children: this.compileOperations(op.children) });
        i++;
      } else {
        // Contiguous segment of path and text operations (no runs or opacity groups).
        // Group consecutive/commutable opaque stroke-only paths and disjoint same-style
        // texts so axis ticks and labels collapse into shared scratch passes.
        let j = i;
        while (j < operations.length && (operations[j].kind === "path" || operations[j].kind === "text")) j++;
        this.compilePathTextSegment(operations, i, j, out);
        i = j;
      }
    }
    return out;
  }

  private compilePathTextSegment(operations: PaintOperation[], start: number, end: number, out: CompiledOperation[]): void {
    const emitSinglePath = (path: PathResource) => {
      path.fillScene = this.geometryScene(path.fillMeshes);
      path.strokeScene = this.geometryScene(path.strokeMeshes);
      out.push({ kind: "path", path, scene: path.compositeScene });
    };
    // Fast path for a single path or text: emit directly without batch wrappers.
    if (end - start === 1) {
      const op = operations[start];
      if (op.kind === "path") emitSinglePath(op.path);
      else if (op.kind === "text") {
        op.text.scene = this.geometryScene([op.text.glyphs]);
        out.push(op);
      }
      return;
    }
    // Check if the segment can safely split into batched opaque strokes + batched texts
    // per opaque RGB color (the exact shape d3-axis produces: [domain, line, text, line, text, ...]).
    // Same opaque RGB commutes mathematically (even across AA edges and at open > 0).
    let idx = start;
    while (idx < end) {
      const first = operations[idx];
      const opaqueKey = opaqueRgbKey(first);
      if (opaqueKey !== null) {
        let groupEnd = idx + 1;
        while (groupEnd < end && opaqueRgbKey(operations[groupEnd]) === opaqueKey) groupEnd++;
        if (groupEnd - idx > 1) {
          const strokes: PathResource[] = [];
          const texts: TextResource[] = [];
          for (let k = idx; k < groupEnd; k++) {
            const member = operations[k];
            if (member.kind === "path") strokes.push(member.path);
            else if (member.kind === "text") texts.push(member.text);
          }
          if (strokes.length === 1) {
            emitSinglePath(strokes[0]);
          } else if (strokes.length > 1) {
            const meshes: THREE.Object3D[] = [];
            for (let s = 0; s < strokes.length; s++) {
              for (let m = 0; m < strokes[s].strokeMeshes.length; m++) meshes.push(strokes[s].strokeMeshes[m]);
            }
            out.push({
              kind: "strokeBatch",
              strokeScene: this.geometryScene(meshes),
              strokeTarget: strokes[0].strokeTarget!,
              compositeScene: strokes[0].compositeScene,
            });
          }
          this.emitTextBatches(texts, out);
          idx = groupEnd;
          continue;
        }
      }
      // Fallback: preserve exact order, still batching consecutive identical-style disjoint texts
      if (first.kind === "text") {
        let tEnd = idx + 1;
        const key = textStyleKey(first.text.mark);
        while (tEnd < end && operations[tEnd].kind === "text" && textStyleKey((operations[tEnd] as Extract<PaintOperation, { kind: "text" }>).text.mark) === key) tEnd++;
        const texts: TextResource[] = [];
        for (let k = idx; k < tEnd; k++) texts.push((operations[k] as Extract<PaintOperation, { kind: "text" }>).text);
        this.emitTextBatches(texts, out);
        idx = tEnd;
      } else if (first.kind === "path") {
        emitSinglePath(first.path);
        idx++;
      }
    }
  }

  private emitTextBatches(texts: TextResource[], out: CompiledOperation[]): void {
    if (texts.length === 0) return;
    if (texts.length === 1) {
      texts[0].scene = this.geometryScene([texts[0].glyphs]);
      out.push({ kind: "text", text: texts[0], scene: texts[0].compositeScene });
      return;
    }
    // Split into maximal runs of mutually disjoint bounding boxes so MaxEquation
    // coverage union is mathematically identical to sequential source-over.
    let run: TextResource[] = [texts[0]];
    const flush = () => {
      if (run.length === 1) {
        run[0].scene = this.geometryScene([run[0].glyphs]);
        out.push({ kind: "text", text: run[0], scene: run[0].compositeScene });
      } else {
        const meshes = run.map((t) => t.glyphs);
        out.push({
          kind: "textBatch",
          textScene: this.geometryScene(meshes),
          textTarget: run[0].target,
          compositeScene: run[0].compositeScene,
        });
      }
    };
    for (let i = 1; i < texts.length; i++) {
      const candidate = texts[i];
      let overlaps = false;
      for (let j = 0; j < run.length; j++) {
        if (boxesOverlap(run[j].bounds, candidate.bounds)) { overlaps = true; break; }
      }
      if (overlaps) {
        flush();
        run = [candidate];
      } else {
        run.push(candidate);
      }
    }
    flush();
  }

  private paintInto(operations: CompiledOperation[], target: THREE.RenderTarget): void {
    // Scratch coverage is consumed immediately before the next mark reuses it.
    // Fixed-function source-over loads the accumulator; it never samples itself.
    for (const operation of operations) {
      if (operation.kind === "run") {
        if (this.depthScale.z > 0 && target === this.rootTarget && operation.run.opened && operation.run.rectsOnly) {
          this.context.render(operation.run.opened.opaque.scene, this.viewCamera, target, { clear: false });
          this.context.render(operation.run.opened.translucent.scene, this.viewCamera, target, { clear: false });
          continue;
        }
        const scene = this.depthScale.z > 0 ? operation.run.facingScene : operation.scene;
        this.context.render(scene, this.geometryCamera, target, { clear: false });
      } else if (operation.kind === "strokeBatch") {
        this.context.render(operation.strokeScene, this.geometryCamera, operation.strokeTarget);
        this.context.render(operation.compositeScene, this.camera, target, { clear: false });
      } else if (operation.kind === "textBatch") {
        this.context.render(operation.textScene, this.geometryCamera, operation.textTarget);
        this.context.render(operation.compositeScene, this.camera, target, { clear: false });
      } else if (operation.kind === "path") {
        if (!operation.path.hasFill && !operation.path.hasStroke) continue;
        if (operation.path.hasFill) this.context.render(operation.path.fillScene, this.geometryCamera, operation.path.fillTarget!);
        if (operation.path.hasStroke) this.context.render(operation.path.strokeScene, this.geometryCamera, operation.path.strokeTarget!);
        this.context.render(operation.scene, this.camera, target, { clear: false });
      } else if (operation.kind === "text") {
        if (operation.text.mark.fill[3] === 0 || operation.text.mark.opacity === 0) continue;
        this.context.render(operation.text.scene, this.geometryCamera, operation.text.target);
        this.context.render(operation.scene, this.camera, target, { clear: false });
      } else {
        this.context.render(this.empty, this.camera, operation.target);
        this.paintInto(operation.children, operation.target);
        this.context.render(operation.scene, this.camera, target, { clear: false });
      }
    }
  }

  update(result: ShapeBatchSync): void {
    if (this.revision === -1 || result.capacityChanged || !this.builtPass || !sameElementLayout(this.builtPass, this.batch.pass)) {
      this.rebuild();
      return;
    }
    for (let r = 0; r < this.runs.length; r++) {
      const run = this.runs[r];
      run.rectsOnly = rectsOnly(this.batch, run.start, run.mesh.count);
      const intersect = (ranges: ShapeBatchSync["ranges"]) => {
        const clipped: { start: number; end: number }[] = [];
        const runEnd = run.start + run.mesh.count;
        for (let i = 0; i < ranges.length; i++) {
          const s = Math.max(run.start, ranges[i].start);
          const e = Math.min(runEnd, ranges[i].start + ranges[i].count);
          if (e > s) clipped.push({ start: s, end: e });
        }
        return clipped;
      };
      const ranges = intersect(result.ranges);
      if (ranges.length) {
        run.instanceData.clearUpdateRanges();
        for (let i = 0; i < ranges.length; i++) {
          const { start, end } = ranges[i];
          copyChannels(this.batch, run.packed, run.channelNames, start, end - start, run.start);
          run.instanceData.addUpdateRange((start - run.start) * run.channelNames.length, (end - start) * run.channelNames.length);
        }
        run.instanceData.needsUpdate = true;
      }
      const matrices = this.batch.matrixRanges.length
        ? mergeRanges(intersect(this.batch.matrixRanges), ranges)
        : ranges;
      if (matrices.length) {
        const buffers = run.opened
          ? [run.mesh.instanceMatrix, run.opened.opaque.front.instanceMatrix, run.opened.opaque.sides.instanceMatrix]
          : [run.mesh.instanceMatrix];
        for (let i = 0; i < matrices.length; i++) {
          const { start, end } = matrices[i];
          for (let index = start; index < end; index++) {
            writeMatrix(run.mesh, this.batch, index, this.width, this.height, run.start);
            if (run.opened) writeOpenedMatrices(run.mesh, run.opened, this.batch, index, run.start);
          }
        }
        // Hidden consumers can miss several writes, so each matrix upload must be complete.
        for (let i = 0; i < buffers.length; i++) { buffers[i].clearUpdateRanges(); buffers[i].needsUpdate = true; }
      }
    }
    if (this.revision !== this.batch.passRevision) {
      let pathIdx = 0, textIdx = 0, passIdx = 0;
      const textFont = this.builtFont;
      let anyBatchChanged = false;
      const syncPass = (pass: ShapePass) => {
        for (let i = 0; i < pass.operations.length; i++) {
          const operation = pass.operations[i];
          if (operation.kind === "opacity") {
            this.passes[passIdx++].opacity.value = operation.pass.opacity;
            syncPass(operation.pass);
          } else if (operation.kind === "path") {
            const resource = this.paths[pathIdx++];
            if (resource.mark !== operation.mark) {
              if (updatePathResource(
                resource, operation.mark, this.width, this.height,
                () => this.fillTarget ??= this.context.createTarget({ samples: 4 }),
                () => this.strokeTarget ??= this.context.createTarget({ samples: 4 }),
                (meshes) => this.geometryScene(meshes),
              )) {
                anyBatchChanged = true;
              }
            }
          } else if (operation.kind === "text" && textFont) {
            const resource = this.texts[textIdx++];
            if (resource.mark !== operation.mark) {
              if (updateTextResource(resource, operation.mark, textFont, this.width, this.height, (meshes) => this.geometryScene(meshes))) {
                anyBatchChanged = true;
              }
            }
          }
        }
      };
      syncPass(this.batch.pass);
      this.builtPass = this.batch.pass;
      this.revision = this.batch.passRevision;
      if (anyBatchChanged) this.batchDirty = true;
    } else {
      let passIdx = 0;
      const updateOpacity = (pass: ShapePass) => {
        for (let i = 0; i < pass.operations.length; i++) {
          const operation = pass.operations[i];
          if (operation.kind === "opacity") {
            this.passes[passIdx++].opacity.value = operation.pass.opacity;
            updateOpacity(operation.pass);
          }
        }
      };
      updateOpacity(this.batch.pass);
    }
    this.updateDepthBounds();
  }

  dispose(): void {
    this.clearDrawResources();
    this.opacityTargets.length = 0;
    this.fillTarget = this.strokeTarget = this.textTarget = undefined;
    this.rootTarget = undefined;
    this.inputNode = undefined;
    this.outputNode = undefined;
    this.builtPass = null;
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
    this.compiledPaint = [];
    this.batchDirty = true;
  }

  /** Bounds are content work, never camera work. Include rects' future front faces. */
  private updateDepthBounds(): void {
    let min = Infinity, max = -Infinity;
    for (let r = 0; r < this.runs.length; r++) {
      const run = this.runs[r];
      if (!run.geometry.boundingBox) run.geometry.computeBoundingBox();
      const arr = run.mesh.instanceMatrix.array;
      const count = run.mesh.count;
      const start = run.start;
      // PlaneGeometry(2, 2) spans [-1, 1] x [-1, 1] x [0, 0] in local space.
      for (let i = 0; i < count; i++) {
        const o = i * 16;
        const extXY = Math.abs(arr[o + 2]) + Math.abs(arr[o + 6]);
        const z0 = arr[o + 14];
        const depth = this.batch.markAt(start + i).depth.depth;
        const z1 = depth === 0 ? z0 : z0 + arr[o + 10] * depth;
        const lo = (z0 < z1 ? z0 : z1) - extXY;
        const hi = (z0 > z1 ? z0 : z1) + extXY;
        if (lo < min) min = lo;
        if (hi > max) max = hi;
      }
    }
    const includeBox = (box: THREE.Box3, transform: THREE.Matrix4) => {
      if (box.isEmpty()) return;
      for (const x of [box.min.x, box.max.x]) for (const y of [box.min.y, box.max.y]) for (const z of [box.min.z, box.max.z]) {
        const world = _boundsPoint.set(x, y, z).applyMatrix4(transform).z;
        if (world < min) min = world;
        if (world > max) max = world;
      }
    };
    for (let i = 0; i < this.paths.length; i++) {
      const path = this.paths[i];
      for (let m = 0; m < path.fillMeshes.length; m++) {
        const mesh = path.fillMeshes[m];
        if (!mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox();
        includeBox(mesh.geometry.boundingBox!, mesh.matrix);
      }
      for (let m = 0; m < path.strokeMeshes.length; m++) {
        const mesh = path.strokeMeshes[m];
        if (!mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox();
        includeBox(mesh.geometry.boundingBox!, mesh.matrix);
      }
    }
    for (let i = 0; i < this.texts.length; i++) {
      const mesh = this.texts[i].glyphs;
      if (!mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox();
      includeBox(mesh.geometry.boundingBox!, mesh.matrix);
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
      const result: PaintOperation[] = [];
      for (let i = 0; i < pass.operations.length; i++) {
        const operation = pass.operations[i];
        if (operation.kind === "run") {
          const run = createRun(this.batch, operation.start, operation.count, this.width, this.height, (meshes) => this.geometryScene(meshes), depth === 0);
          this.runs.push(run);
          result.push({ kind: "run", run, scene: this.geometryScene([run.mesh]) });
        } else if (operation.kind === "path") {
          // Resolve fractional coverage before paint. Single-sample masks drop
          // or fully cover subpixel SVG strokes, even with correct geometry.
          // Allocate fill/stroke MSAA targets lazily so unrendered targets are
          // never sampled by a WebGPU composite shader.
          const path = createPathResource(
            operation.mark, this.width, this.height,
            () => this.fillTarget ??= this.context.createTarget({ samples: 4 }),
            () => this.strokeTarget ??= this.context.createTarget({ samples: 4 }),
            (meshes) => this.geometryScene(meshes),
          );
          this.paths.push(path);
          result.push({ kind: "path", path, scene: path.compositeScene });
        } else if (operation.kind === "text") {
          // Text waits for its font; the rest of the document draws meanwhile.
          if (!textFont) { textPending = true; continue; }
          this.textTarget ??= this.context.createTarget();
          const text = createTextResource(operation.mark, textFont, this.width, this.height, this.textTarget, (meshes) => this.geometryScene(meshes));
          this.texts.push(text);
          result.push({ kind: "text", text, scene: text.compositeScene });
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
          result.push({ kind: "opacity", scene, target, children });
        }
      }
      return result;
    };
    this.paint = build(this.batch.pass, 0);
    // Structural edits that reduce isolation depth must free surplus storage,
    // rather than retaining the largest historical tree until unmount.
    while (this.opacityTargets.length > maxDepth) this.context.releaseTarget(this.opacityTargets.pop()!);
    this.updateDepthBounds();
    this.builtPass = this.batch.pass;
    this.revision = this.batch.passRevision;
    this.batchDirty = true;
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

type Bounds2D = { minX: number; minY: number; maxX: number; maxY: number };

type PathResource = {
  mark: PathMark;
  hasFill: boolean;
  hasStroke: boolean;
  fillScene: THREE.Scene;
  strokeScene: THREE.Scene;
  fillMeshes: THREE.Mesh[];
  strokeMeshes: THREE.Mesh[];
  fillTarget: THREE.RenderTarget | undefined;
  strokeTarget: THREE.RenderTarget | undefined;
  maskMaterial: THREE.MeshBasicNodeMaterial;
  material: THREE.MeshBasicNodeMaterial;
  uFill: ReturnType<typeof uniform<"vec4">>;
  uStroke: ReturnType<typeof uniform<"vec4">>;
  uOpacity: ReturnType<typeof uniform<"float">>;
  quad: THREE.PlaneGeometry;
  mesh: THREE.Mesh;
  compositeScene: THREE.Scene;
  geometries: THREE.BufferGeometry[];
};

type TextResource = {
  mark: TextMark;
  glyphs: THREE.Mesh;
  mesh: THREE.Mesh;
  compositeScene: THREE.Scene;
  geometry: THREE.BufferGeometry;
  material: THREE.MeshBasicNodeMaterial;
  uFill: ReturnType<typeof uniform<"vec4">>;
  uOpacity: ReturnType<typeof uniform<"float">>;
  maskMaterial: THREE.MeshBasicNodeMaterial;
  quad: THREE.PlaneGeometry;
  scene: THREE.Scene;
  target: THREE.RenderTarget;
  bounds: Bounds2D;
};

type PaintOperation =
  | { kind: "run"; scene: THREE.Scene; run: ReturnType<typeof createRun> }
  | { kind: "path"; scene: THREE.Scene; path: PathResource }
  | { kind: "text"; scene: THREE.Scene; text: TextResource }
  | { kind: "opacity"; scene: THREE.Scene; target: THREE.RenderTarget; children: PaintOperation[] };

type CompiledOperation =
  | { kind: "run"; scene: THREE.Scene; run: ReturnType<typeof createRun> }
  | { kind: "path"; scene: THREE.Scene; path: PathResource }
  | { kind: "text"; scene: THREE.Scene; text: TextResource }
  | { kind: "strokeBatch"; strokeScene: THREE.Scene; strokeTarget: THREE.RenderTarget; compositeScene: THREE.Scene }
  | { kind: "textBatch"; textScene: THREE.Scene; textTarget: THREE.RenderTarget; compositeScene: THREE.Scene }
  | { kind: "opacity"; scene: THREE.Scene; target: THREE.RenderTarget; children: CompiledOperation[] };

function sameElementLayout(first: ShapePass, second: ShapePass): boolean {
  if (first.element !== second.element || first.operations.length !== second.operations.length) return false;
  for (let i = 0; i < first.operations.length; i++) {
    const a = first.operations[i];
    const b = second.operations[i];
    if (a.kind !== b.kind) return false;
    if (a.kind === "run") {
      if (a.start !== (b as typeof a).start || a.count !== (b as typeof a).count) return false;
    } else if (a.kind === "path") {
      if (a.mark.element !== (b as typeof a).mark.element) return false;
    } else if (a.kind === "text") {
      if (a.mark.element !== (b as typeof a).mark.element) return false;
    } else {
      if (!sameElementLayout(a.pass, (b as typeof a).pass)) return false;
    }
  }
  return true;
}

function opaqueRgbKey(op: PaintOperation): string | null {
  if (op.kind === "path") {
    const p = op.path;
    if (p.hasFill || !p.hasStroke) return null;
    const m = p.mark;
    if (m.stroke[3] * m.opacity !== 1) return null;
    return `${m.stroke[0]},${m.stroke[1]},${m.stroke[2]}`;
  }
  if (op.kind === "text") {
    const m = op.text.mark;
    if (m.fill[3] * m.opacity !== 1) return null;
    return `${m.fill[0]},${m.fill[1]},${m.fill[2]}`;
  }
  return null;
}

function textStyleKey(mark: TextMark): string {
  return `${mark.fill[0]},${mark.fill[1]},${mark.fill[2]},${mark.fill[3]},${mark.opacity}`;
}

function computeTextBounds(geometry: THREE.BufferGeometry, matrix: THREE.Matrix4): Bounds2D {
  if (!geometry.boundingBox) geometry.computeBoundingBox();
  const box = geometry.boundingBox!;
  if (box.isEmpty()) return { minX: 0, minY: 0, maxX: -1, maxY: -1 };
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const x of [box.min.x, box.max.x]) for (const y of [box.min.y, box.max.y]) for (const z of [box.min.z, box.max.z]) {
    _boundsPoint.set(x, y, z).applyMatrix4(matrix);
    if (_boundsPoint.x < minX) minX = _boundsPoint.x;
    if (_boundsPoint.y < minY) minY = _boundsPoint.y;
    if (_boundsPoint.x > maxX) maxX = _boundsPoint.x;
    if (_boundsPoint.y > maxY) maxY = _boundsPoint.y;
  }
  return { minX: minX - 2, minY: minY - 2, maxX: maxX + 2, maxY: maxY + 2 };
}

function boxesOverlap(a: Bounds2D, b: Bounds2D): boolean {
  if (a.maxX < a.minX || b.maxX < b.minX) return false;
  return a.minX < b.maxX && a.maxX > b.minX && a.minY < b.maxY && a.maxY > b.minY;
}

function writeTextMatrix(matrix: THREE.Matrix4, mark: TextMark, width: number, height: number): void {
  const { a, b, c, d, e, f } = mark.transform;
  const t = mark.transform3d, z = mark.z;
  // Layout is y-up; SVG local coordinates and its transform are y-down.
  const x = a * mark.x + c * mark.y + e - width / 2, y = height / 2 - (b * mark.x + d * mark.y + f);
  matrix.set(a, -c, t.m31, t.m31 * z === 0 ? x : x + t.m31 * z,
    -b, d, t.m32 === 0 ? 0 : -t.m32, t.m32 * z === 0 ? y : y - t.m32 * z,
    t.m13, -t.m23, t.m33, t.m13 * mark.x + t.m23 * mark.y + t.m33 * z + t.m43,
    0, 0, 0, 1);
}

function writePathMatrix(matrix: THREE.Matrix4, mark: PathMark, width: number, height: number): void {
  const t = mark.transform3d;
  matrix.set(
    mark.transform.a, mark.transform.c, t.m31, mark.transform.e - width / 2,
    -mark.transform.b, -mark.transform.d, t.m32 === 0 ? 0 : -t.m32, height / 2 - mark.transform.f,
    t.m13, t.m23, t.m33, t.m43, 0, 0, 0, 1,
  );
}

function validateTextGlyphs(text: string, font: FontSource): void {
  for (const character of text) {
    const codePoint = character.codePointAt(0)!;
    if (!font.data.chars.some((glyph) => glyph.id === codePoint)) throw new Error(`D3 font lacks glyph ${JSON.stringify(character)} (U+${codePoint.toString(16).toUpperCase().padStart(4, "0")})`);
  }
}

function createTextResource(mark: TextMark, { font, atlas }: TextFont, width: number, height: number, target: THREE.RenderTarget, sceneFor: (meshes: THREE.Object3D[]) => THREE.Scene): TextResource {
  validateTextGlyphs(mark.text, font);
  // SVG font-size measures the em square. Text's size measures line height.
  const size = mark.fontSize * font.data.common.lineHeight / font.data.info.size;
  const geometry = createTextGeometry(mark.text, font.data, size, mark.anchor === "start" ? "left" : mark.anchor === "end" ? "right" : "center", "baseline");
  // Union glyph coverage before applying paint/opacity once to the text element.
  const maskMaterial = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, depthTest: false, toneMapped: false, side: THREE.DoubleSide,
    blending: THREE.CustomBlending, blendEquation: THREE.MaxEquation, blendEquationAlpha: THREE.MaxEquation,
    blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor, blendSrcAlpha: THREE.OneFactor, blendDstAlpha: THREE.OneFactor });
  maskMaterial.fragmentNode = vec4(textCoverage(atlas, font.negate ?? true).fill);
  const glyphs = new THREE.Mesh(geometry, maskMaterial);
  writeTextMatrix(glyphs.matrix, mark, width, height);
  glyphs.matrixAutoUpdate = false; glyphs.frustumCulled = false;
  const scene = sceneFor([glyphs]);
  const uFill = uniform(new THREE.Vector4(...mark.fill));
  const uOpacity = uniform(mark.opacity);
  const alpha = texture(target.texture, screenUV).r.mul(uFill.w).mul(uOpacity);
  const material = premultipliedMaterial(); material.fragmentNode = vec4(uFill.xyz.mul(alpha), alpha);
  const quad = new THREE.PlaneGeometry(width, height), mesh = new THREE.Mesh(quad, material); mesh.frustumCulled = false;
  const compositeScene = new THREE.Scene(); compositeScene.add(mesh);
  const bounds = computeTextBounds(geometry, glyphs.matrix);
  return { mark, glyphs, mesh, compositeScene, geometry, material, uFill, uOpacity, maskMaterial, quad, scene, target, bounds };
}

function updateTextResource(resource: TextResource, next: TextMark, { font }: TextFont, width: number, height: number, sceneFor: (meshes: THREE.Object3D[]) => THREE.Scene): boolean {
  const prev = resource.mark;
  const styleChanged = textStyleKey(prev) !== textStyleKey(next);
  const geomChanged = prev.text !== next.text || prev.fontSize !== next.fontSize || prev.anchor !== next.anchor;
  if (geomChanged) {
    validateTextGlyphs(next.text, font);
    const size = next.fontSize * font.data.common.lineHeight / font.data.info.size;
    const geometry = createTextGeometry(next.text, font.data, size, next.anchor === "start" ? "left" : next.anchor === "end" ? "right" : "center", "baseline");
    resource.geometry.dispose();
    resource.scene.clear();
    // Never swap geometry on a live WebGPU mesh (catalog #41): mount a fresh mesh.
    const glyphs = new THREE.Mesh(geometry, resource.maskMaterial);
    glyphs.matrixAutoUpdate = false; glyphs.frustumCulled = false;
    writeTextMatrix(glyphs.matrix, next, width, height);
    resource.geometry = geometry;
    resource.glyphs = glyphs;
    resource.scene = sceneFor([glyphs]);
  } else {
    writeTextMatrix(resource.glyphs.matrix, next, width, height);
  }
  resource.uFill.value.set(next.fill[0], next.fill[1], next.fill[2], next.fill[3]);
  resource.uOpacity.value = next.opacity;
  resource.mark = next;
  resource.bounds = computeTextBounds(resource.geometry, resource.glyphs.matrix);
  return geomChanged || styleChanged || prev.x !== next.x || prev.y !== next.y || prev.transform !== next.transform;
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
  const isRect = batch.buffer.channels.isRect;
  for (let i = start; i < start + count; i++) if (!isRect[i]) return false;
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
  sideGeometry.setIndex([...indices.slice(0, 24), ...indices.slice(30)]); sideGeometry.clearGroups();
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
  const o = (index - start) * 16;
  const depth = batch.markAt(index).depth.depth;
  const src = rest.instanceMatrix.array;
  const front = opened.opaque.front.instanceMatrix.array;
  const sides = opened.opaque.sides.instanceMatrix.array;
  // front = base * makeTranslation(0, 0, depth)
  for (let k = 0; k < 12; k++) front[o + k] = src[o + k];
  front[o + 12] = src[o + 12] + src[o + 8] * depth;
  front[o + 13] = src[o + 13] + src[o + 9] * depth;
  front[o + 14] = src[o + 14] + src[o + 10] * depth;
  front[o + 15] = src[o + 15] + src[o + 11] * depth;
  // At depth zero the back face must collapse too, or translucent rects darken.
  if (depth === 0) {
    for (let k = 0; k < 12; k++) sides[o + k] = 0;
  } else {
    for (let k = 0; k < 8; k++) sides[o + k] = src[o + k];
    sides[o + 8] = src[o + 8] * depth;
    sides[o + 9] = src[o + 9] * depth;
    sides[o + 10] = src[o + 10] * depth;
    sides[o + 11] = src[o + 11] * depth;
  }
  sides[o + 12] = src[o + 12];
  sides[o + 13] = src[o + 13];
  sides[o + 14] = src[o + 14];
  sides[o + 15] = src[o + 15];
}

function mergeRanges(a: { start: number; end: number }[], b: { start: number; end: number }[]): { start: number; end: number }[] {
  if (a.length === 0) return b;
  if (b.length === 0) return a;
  const combined = [...a, ...b].sort((x, y) => x.start - y.start);
  const out: { start: number; end: number }[] = [combined[0]];
  for (let i = 1; i < combined.length; i++) {
    const last = out[out.length - 1];
    const cur = combined[i];
    if (cur.start <= last.end) {
      if (cur.end > last.end) last.end = cur.end;
    } else {
      out.push(cur);
    }
  }
  return out;
}

function copyChannels(batch: ShapeBatch, target: Float32Array, channelNames: string[], start: number, count: number, runStart: number): void {
  const channels = batch.buffer.channels as Record<string, Float32Array>;
  const stride = channelNames.length;
  const srcs: Float32Array[] = new Array(stride);
  for (let c = 0; c < stride; c++) srcs[c] = channels[channelNames[c]];
  const end = start + count;
  for (let index = start; index < end; index++) {
    const base = (index - runStart) * stride;
    for (let c = 0; c < stride; c++) {
      target[base + c] = srcs[c][index];
    }
  }
}

function createPathMaskMaterial(): THREE.MeshBasicNodeMaterial {
  // Opaque coverage forms a union: overlapping join triangles cannot accumulate alpha.
  const maskMaterial = new THREE.MeshBasicNodeMaterial({ depthTest: false, depthWrite: false, toneMapped: false, blending: THREE.NoBlending, side: THREE.DoubleSide });
  maskMaterial.fragmentNode = vec4(1);
  return maskMaterial;
}

function buildPathCompositeMaterial(
  hasFill: boolean,
  hasStroke: boolean,
  fillTarget: THREE.RenderTarget | undefined,
  strokeTarget: THREE.RenderTarget | undefined,
  uFill: ReturnType<typeof uniform<"vec4">>,
  uStroke: ReturnType<typeof uniform<"vec4">>,
  uOpacity: ReturnType<typeof uniform<"float">>,
): THREE.MeshBasicNodeMaterial {
  const material = premultipliedMaterial();
  if (!hasFill && !hasStroke) {
    material.fragmentNode = vec4(0);
    return material;
  }
  let rgb, alpha;
  if (hasFill && hasStroke) {
    const fillAlpha = texture(fillTarget!.texture, screenUV).r.mul(uFill.w);
    const strokeAlpha = texture(strokeTarget!.texture, screenUV).r.mul(uStroke.w);
    alpha = strokeAlpha.add(fillAlpha.mul(strokeAlpha.oneMinus()));
    rgb = uStroke.xyz.mul(strokeAlpha).add(uFill.xyz.mul(fillAlpha).mul(strokeAlpha.oneMinus()));
  } else if (hasFill) {
    alpha = texture(fillTarget!.texture, screenUV).r.mul(uFill.w);
    rgb = uFill.xyz.mul(alpha);
  } else {
    alpha = texture(strokeTarget!.texture, screenUV).r.mul(uStroke.w);
    rgb = uStroke.xyz.mul(alpha);
  }
  material.fragmentNode = vec4(rgb, alpha).mul(uOpacity);
  return material;
}

function createPathResource(
  mark: PathMark,
  width: number,
  height: number,
  getFillTarget: () => THREE.RenderTarget,
  getStrokeTarget: () => THREE.RenderTarget,
  sceneFor: (meshes: THREE.Object3D[]) => THREE.Scene,
): PathResource {
  const geometry = createPathGeometry(mark);
  const maskMaterial = createPathMaskMaterial();
  const matrix = new THREE.Matrix4();
  writePathMatrix(matrix, mark, width, height);
  const buildMeshes = (geometries: THREE.BufferGeometry[]) => {
    const meshes: THREE.Mesh[] = [];
    for (let i = 0; i < geometries.length; i++) {
      const mesh = new THREE.Mesh(geometries[i], maskMaterial);
      mesh.matrix.copy(matrix);
      mesh.matrixAutoUpdate = false;
      mesh.frustumCulled = false;
      meshes.push(mesh);
    }
    return meshes;
  };
  const fillMeshes = buildMeshes(geometry.fill);
  const strokeMeshes = buildMeshes(geometry.stroke);
  const fillScene = sceneFor(fillMeshes), strokeScene = sceneFor(strokeMeshes);
  const hasFill = mark.fill[3] > 0 && fillMeshes.length > 0;
  const hasStroke = mark.stroke[3] > 0 && strokeMeshes.length > 0;
  const fillTarget = hasFill ? getFillTarget() : undefined;
  const strokeTarget = hasStroke ? getStrokeTarget() : undefined;
  const uFill = uniform(new THREE.Vector4(...mark.fill));
  const uStroke = uniform(new THREE.Vector4(...mark.stroke));
  const uOpacity = uniform(mark.opacity);
  const material = buildPathCompositeMaterial(hasFill, hasStroke, fillTarget, strokeTarget, uFill, uStroke, uOpacity);
  const quad = new THREE.PlaneGeometry(width, height);
  const mesh = new THREE.Mesh(quad, material);
  mesh.frustumCulled = false;
  const compositeScene = new THREE.Scene(); compositeScene.add(mesh);
  return {
    mark, hasFill, hasStroke, fillScene, strokeScene, fillMeshes, strokeMeshes,
    fillTarget, strokeTarget, maskMaterial, material, uFill, uStroke, uOpacity,
    quad, mesh, compositeScene, geometries: [...geometry.fill, ...geometry.stroke],
  };
}

function updatePathResource(
  resource: PathResource,
  next: PathMark,
  width: number,
  height: number,
  getFillTarget: () => THREE.RenderTarget,
  getStrokeTarget: () => THREE.RenderTarget,
  sceneFor: (meshes: THREE.Object3D[]) => THREE.Scene,
): boolean {
  const prev = resource.mark;
  const geomChanged = prev.data !== next.data || prev.z1 !== next.z1 || prev.z2 !== next.z2 ||
    prev.width !== next.width || prev.cap !== next.cap || prev.join !== next.join ||
    prev.miterLimit !== next.miterLimit || prev.fillRule !== next.fillRule ||
    (prev.fill[3] > 0) !== (next.fill[3] > 0) || (prev.stroke[3] > 0) !== (next.stroke[3] > 0);
  const matrix = new THREE.Matrix4();
  writePathMatrix(matrix, next, width, height);
  if (geomChanged) {
    const geometry = createPathGeometry(next);
    for (let i = 0; i < resource.geometries.length; i++) resource.geometries[i].dispose();
    resource.fillScene.clear();
    resource.strokeScene.clear();
    const maskMaterial = resource.maskMaterial;
    const buildMeshes = (geometries: THREE.BufferGeometry[]) => {
      const meshes: THREE.Mesh[] = [];
      for (let i = 0; i < geometries.length; i++) {
        const mesh = new THREE.Mesh(geometries[i], maskMaterial);
        mesh.matrix.copy(matrix);
        mesh.matrixAutoUpdate = false;
        mesh.frustumCulled = false;
        meshes.push(mesh);
      }
      return meshes;
    };
    resource.fillMeshes = buildMeshes(geometry.fill);
    resource.strokeMeshes = buildMeshes(geometry.stroke);
    resource.fillScene = sceneFor(resource.fillMeshes);
    resource.strokeScene = sceneFor(resource.strokeMeshes);
    resource.geometries = [...geometry.fill, ...geometry.stroke];
  } else {
    for (let i = 0; i < resource.fillMeshes.length; i++) resource.fillMeshes[i].matrix.copy(matrix);
    for (let i = 0; i < resource.strokeMeshes.length; i++) resource.strokeMeshes[i].matrix.copy(matrix);
  }
  const prevHasFill = resource.hasFill, prevHasStroke = resource.hasStroke;
  resource.hasFill = next.fill[3] > 0 && resource.fillMeshes.length > 0;
  resource.hasStroke = next.stroke[3] > 0 && resource.strokeMeshes.length > 0;
  if (resource.hasFill && !resource.fillTarget) resource.fillTarget = getFillTarget();
  if (resource.hasStroke && !resource.strokeTarget) resource.strokeTarget = getStrokeTarget();
  resource.uFill.value.set(next.fill[0], next.fill[1], next.fill[2], next.fill[3]);
  resource.uStroke.value.set(next.stroke[0], next.stroke[1], next.stroke[2], next.stroke[3]);
  resource.uOpacity.value = next.opacity;
  if (prevHasFill !== resource.hasFill || prevHasStroke !== resource.hasStroke) {
    resource.material.dispose();
    resource.material = buildPathCompositeMaterial(
      resource.hasFill, resource.hasStroke, resource.fillTarget, resource.strokeTarget,
      resource.uFill, resource.uStroke, resource.uOpacity,
    );
    resource.compositeScene.clear();
    resource.mesh = new THREE.Mesh(resource.quad, resource.material);
    resource.mesh.frustumCulled = false;
    resource.compositeScene.add(resource.mesh);
  }
  resource.mark = next;
  return geomChanged || prevHasFill !== resource.hasFill || prevHasStroke !== resource.hasStroke ||
    prev.stroke[0] !== next.stroke[0] || prev.stroke[1] !== next.stroke[1] || prev.stroke[2] !== next.stroke[2] ||
    prev.stroke[3] !== next.stroke[3] || prev.opacity !== next.opacity;
}

function writeMatrix(mesh: THREE.InstancedMesh, batch: ShapeBatch, index: number, width: number, height: number, runStart: number): void {
  const values = batch.buffer.channels;
  const mark = batch.markAt(index), t = mark.transform3d, z = mark.depth.z;
  const [cx, cy] = mark.center;
  const halfX = values.halfX[index], halfY = values.halfY[index];
  // Preserve the old float32-channel x/y arithmetic for flat transforms at z=0.
  const x = values.e[index] - width / 2, y = height / 2 - values.f[index];
  const o = (index - runStart) * 16;
  const arr = mesh.instanceMatrix.array;
  arr[o + 0] = values.a[index] * halfX;
  arr[o + 1] = -values.b[index] * halfX;
  arr[o + 2] = t.m13 * halfX;
  arr[o + 3] = 0;
  arr[o + 4] = values.c[index] * halfY;
  arr[o + 5] = -values.d[index] * halfY;
  arr[o + 6] = t.m23 * halfY;
  arr[o + 7] = 0;
  arr[o + 8] = t.m31;
  arr[o + 9] = t.m32 === 0 ? 0 : -t.m32;
  arr[o + 10] = t.m33;
  arr[o + 11] = 0;
  arr[o + 12] = t.m31 * z === 0 ? x : x + t.m31 * z;
  arr[o + 13] = t.m32 * z === 0 ? y : y - t.m32 * z;
  arr[o + 14] = t.m13 * cx + t.m23 * cy + t.m33 * z + t.m43;
  arr[o + 15] = 1;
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
