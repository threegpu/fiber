import * as THREE from "three/webgpu";
import { attribute, screenUV, select, texture, uniform, uv, vec2, vec4 } from "three/tsl";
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
    this.camera = new THREE.OrthographicCamera(-width / 2, width / 2, height / 2, -height / 2, 0.1, 100);
    this.camera.position.z = 10;
    this.markCamera = this.camera.clone();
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
      this.camera.left = -width / 2; this.camera.right = width / 2;
      this.camera.top = height / 2; this.camera.bottom = -height / 2;
      this.camera.updateProjectionMatrix();
      this.background.scale.set(width / this.fallbackSize[0], height / this.fallbackSize[1], 1);
      this.origin[0] = width / 2; this.origin[1] = height / 2;
      this.revision = -1;
    }
    this.rootTarget ??= this.context.createTarget();
    // A font arriving (or changing) rebuilds the passes; the overlay stays registered.
    if (this.text.current !== this.builtFont) this.revision = -1;
    if (this.revision === -1 || this.documentRevision !== this.batch.root.subtreeRevision) {
      this.update(this.batch.sync(this.origin));
      this.documentRevision = this.batch.root.subtreeRevision;
    }
    this.applyPlacement();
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

  private applyPlacement(): void {
    if (!this.placement) return;
    const { x, y, scale } = this.placement.current;
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(scale) || scale <= 0)
      throw new Error("D3 placement x/y must be finite and scale must be finite and positive");
    // Coverage geometry moves; screenUV copy quads and the completed scene stay fixed.
    this.markCamera.left = this.camera.left; this.markCamera.right = this.camera.right;
    this.markCamera.top = this.camera.top; this.markCamera.bottom = this.camera.bottom;
    this.markCamera.zoom = scale;
    this.markCamera.position.x = this.width * (1 / scale - 1) / 2 - x / scale;
    this.markCamera.position.y = this.height * (1 - 1 / scale) / 2 + y / scale;
    this.markCamera.updateProjectionMatrix();
  }

  private paintInto(operations: PaintOperation[], target: THREE.RenderTarget): void {
    // Scratch coverage is consumed immediately before the next mark reuses it.
    // Fixed-function source-over loads the accumulator; it never samples itself.
    for (const operation of operations) {
      if (operation.kind === "path") {
        this.context.render(operation.path.fillScene, this.placement ? this.markCamera : this.camera, operation.path.fillTarget);
        this.context.render(operation.path.strokeScene, this.placement ? this.markCamera : this.camera, operation.path.strokeTarget);
      } else if (operation.kind === "text") {
        this.context.render(operation.text.scene, this.placement ? this.markCamera : this.camera, operation.text.target);
      } else if (operation.kind === "opacity") {
        this.context.render(this.empty, this.camera, operation.target);
        this.paintInto(operation.children, operation.target);
      }
      this.context.render(operation.scene, operation.kind === "run" && this.placement ? this.markCamera : this.camera, target, { clear: false });
    }
  }

  update(result: ShapeBatchSync): void {
    if (this.revision !== this.batch.passRevision || result.capacityChanged) {
      this.rebuild();
      return;
    }
    for (const run of this.runs) {
      const ranges = result.ranges.map((range) => ({ start: Math.max(run.start, range.start), end: Math.min(run.start + run.mesh.count, range.start + range.count) })).filter((range) => range.end > range.start);
      if (ranges.length === 0) continue;
      run.instanceData.clearUpdateRanges();
      run.mesh.instanceMatrix.clearUpdateRanges();
      for (const { start, end } of ranges) {
        copyChannels(this.batch, run.packed, run.channelNames, start, end - start, run.start);
        run.instanceData.addUpdateRange((start - run.start) * run.channelNames.length, (end - start) * run.channelNames.length);
        for (let index = start; index < end; index++) writeMatrix(run.mesh, this.batch, index, this.width, this.height, run.start);
        run.mesh.instanceMatrix.addUpdateRange((start - run.start) * 16, (end - start) * 16);
      }
      run.instanceData.needsUpdate = true;
      run.mesh.instanceMatrix.needsUpdate = true;
    }
    const updateOpacity = (pass: ShapePass) => {
      for (const operation of pass.operations) if (operation.kind === "opacity") {
        this.passes.find((resource) => resource.element === operation.pass.element)!.opacity.value = operation.pass.opacity;
        updateOpacity(operation.pass);
      }
    };
    updateOpacity(this.batch.pass);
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
          const run = createRun(this.batch, operation.start, operation.count, this.width, this.height);
          this.runs.push(run);
          return { kind: "run", scene: sceneFor(run.mesh) };
        } else if (operation.kind === "path") {
          // Resolve fractional coverage before paint. Single-sample masks drop
          // or fully cover subpixel SVG strokes, even with correct geometry.
          this.fillTarget ??= this.context.createTarget({ samples: 4 });
          this.strokeTarget ??= this.context.createTarget({ samples: 4 });
          const path = createPathResource(operation.mark, this.width, this.height, this.fillTarget, this.strokeTarget);
          this.paths.push(path);
          return { kind: "path", path, scene: sceneFor(path.mesh) };
        } else if (operation.kind === "text") {
          // Text waits for its font; the rest of the document draws meanwhile.
          if (!textFont) { textPending = true; return []; }
          this.textTarget ??= this.context.createTarget();
          const text = createTextResource(operation.mark, textFont, this.width, this.height, this.textTarget);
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
  | { kind: "run"; scene: THREE.Scene }
  | { kind: "path"; scene: THREE.Scene; path: ReturnType<typeof createPathResource> }
  | { kind: "text"; scene: THREE.Scene; text: ReturnType<typeof createTextResource> }
  | { kind: "opacity"; scene: THREE.Scene; target: THREE.RenderTarget; children: PaintOperation[] };

function createTextResource(mark: TextMark, { font, atlas }: { font: FontSource; atlas: THREE.Texture }, width: number, height: number, target: THREE.RenderTarget) {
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
  // Layout is y-up; SVG local coordinates and its transform are y-down.
  glyphs.matrix.set(a, -c, 0, a * mark.x + c * mark.y + e - width / 2,
    -b, d, 0, height / 2 - (b * mark.x + d * mark.y + f), 0, 0, 1, 0, 0, 0, 0, 1);
  glyphs.matrixAutoUpdate = false; glyphs.frustumCulled = false;
  const scene = new THREE.Scene(); scene.add(glyphs);
  const fill = vec4(...mark.fill), alpha = texture(target.texture, screenUV).r.mul(fill.a).mul(mark.opacity);
  const material = premultipliedMaterial(); material.fragmentNode = vec4(fill.rgb.mul(alpha), alpha);
  const quad = new THREE.PlaneGeometry(width, height), mesh = new THREE.Mesh(quad, material); mesh.frustumCulled = false;
  return { mesh, geometry, material, maskMaterial, quad, scene, target };
}

function createRun(batch: ShapeBatch, start: number, count: number, width: number, height: number) {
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
  return { start, geometry, material, mesh, instanceData, packed, channelNames };
}

function copyChannels(batch: ShapeBatch, target: Float32Array, channelNames: string[], start: number, count: number, runStart: number): void {
  for (let index = start; index < start + count; index++) {
    const offset = (index - runStart) * channelNames.length;
    for (const [channelIndex, name] of channelNames.entries()) target[offset + channelIndex] = batch.buffer.channels[name as keyof typeof batch.buffer.channels][index];
  }
}

function createPathResource(mark: PathMark, width: number, height: number, fillTarget: THREE.RenderTarget, strokeTarget: THREE.RenderTarget) {
  const geometry = createPathGeometry(mark);
  // Opaque coverage forms a union: overlapping join triangles cannot accumulate alpha.
  const maskMaterial = new THREE.MeshBasicNodeMaterial({ depthTest: false, depthWrite: false, toneMapped: false, blending: THREE.NoBlending, side: THREE.DoubleSide });
  maskMaterial.fragmentNode = vec4(1);
  const matrix = new THREE.Matrix4().set(
    mark.transform.a, mark.transform.c, 0, mark.transform.e - width / 2,
    -mark.transform.b, -mark.transform.d, 0, height / 2 - mark.transform.f,
    0, 0, 1, 0, 0, 0, 0, 1,
  );
  const scene = (geometries: THREE.BufferGeometry[]) => {
    const result = new THREE.Scene();
    for (const geometry of geometries) {
      const mesh = new THREE.Mesh(geometry, maskMaterial);
      mesh.matrix.copy(matrix);
      mesh.matrixAutoUpdate = false;
      mesh.frustumCulled = false;
      result.add(mesh);
    }
    return result;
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
  mesh.setMatrixAt(index - runStart, new THREE.Matrix4().set(
    values.a[index] * values.halfX[index], values.c[index] * values.halfY[index], 0, values.e[index] - width / 2,
    -values.b[index] * values.halfX[index], -values.d[index] * values.halfY[index], 0, height / 2 - values.f[index],
    0, 0, 1, 0,
    0, 0, 0, 1,
  ));
}

function createMaterial(): THREE.MeshBasicNodeMaterial {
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
  material.fragmentNode = vec4(premultiplied, alpha).mul(attribute<"float">("d3_opacity", "float"));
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
