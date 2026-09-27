import * as THREE from "three/webgpu";
import { attribute, select, texture, uniform, uv, vec2 } from "three/tsl";
import { ShapeBatch, type ShapePass, type ShapeBatchSync } from "./shape-batch";

/** Renderer-private resources for the ordered SVG pass tree. */
export class ShapeRenderer {
  private revision = -1;
  private runs: ReturnType<typeof createRun>[] = [];
  private passes: { element: ShapePass["element"]; scene: THREE.Scene; target: THREE.RenderTarget; geometry: THREE.PlaneGeometry; material: THREE.MeshBasicNodeMaterial; opacity: ReturnType<typeof uniform<"float">> }[] = [];
  private readonly camera: THREE.OrthographicCamera;

  constructor(private readonly batch: ShapeBatch, private readonly width: number, private readonly height: number, readonly group: THREE.Group) {
    this.camera = new THREE.OrthographicCamera(-width / 2, width / 2, height / 2, -height / 2, 0.1, 100);
    this.camera.position.z = 10;
    this.rebuild();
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

  renderOpacityPasses(renderer: THREE.WebGPURenderer): void {
    if (this.passes.length === 0) return;
    const previousTarget = renderer.getRenderTarget();
    const previousCubeFace = renderer.getActiveCubeFace();
    const previousMipmapLevel = renderer.getActiveMipmapLevel();
    const previousColor = renderer.getClearColor(new THREE.Color());
    const previousAlpha = renderer.getClearAlpha();
    const previousAutoClear = renderer.autoClear;
    const previousAutoClearColor = renderer.autoClearColor;
    const size = renderer.getDrawingBufferSize(new THREE.Vector2());
    try {
      renderer.autoClear = true;
      renderer.autoClearColor = true;
      renderer.setClearColor(0, 0);
      // Resources are postordered: each nested target is ready before its parent.
      for (const pass of this.passes) {
        pass.target.setSize(size.x, size.y);
        renderer.setRenderTarget(pass.target);
        renderer.render(pass.scene, this.camera);
      }
    } finally {
      renderer.setRenderTarget(previousTarget, previousCubeFace, previousMipmapLevel);
      renderer.setClearColor(previousColor, previousAlpha);
      renderer.autoClear = previousAutoClear;
      renderer.autoClearColor = previousAutoClearColor;
    }
  }

  dispose(): void {
    this.group.clear();
    for (const run of this.runs) {
      run.geometry.dispose();
      run.material.dispose();
      run.mesh.dispose();
    }
    for (const pass of this.passes) {
      pass.target.dispose();
      pass.geometry.dispose();
      pass.material.dispose();
      pass.scene.clear();
    }
    this.runs = [];
    this.passes = [];
  }

  private rebuild(): void {
    this.dispose();
    const build = (pass: ShapePass, parent: THREE.Group | THREE.Scene) => {
      pass.operations.forEach((operation, order) => {
        if (operation.kind === "run") {
          const run = createRun(this.batch, operation.start, operation.count, this.width, this.height);
          run.mesh.renderOrder = order;
          this.runs.push(run);
          parent.add(run.mesh);
        } else {
          const scene = new THREE.Scene();
          build(operation.pass, scene);
          const target = new THREE.RenderTarget(this.width, this.height, { type: THREE.HalfFloatType, depthBuffer: false, stencilBuffer: false });
          const opacity = uniform(operation.pass.opacity);
          const sampled = texture(target.texture);
          const material = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, depthTest: false, toneMapped: false });
          // Source-over stores premultiplied RGB in transparent targets. Convert
          // back to straight RGB before Three's normal blending applies alpha.
          material.colorNode = sampled.rgb.div(sampled.a.max(0.000001));
          material.opacityNode = sampled.a.mul(opacity);
          const geometry = new THREE.PlaneGeometry(this.width, this.height);
          const mesh = new THREE.Mesh(geometry, material);
          mesh.frustumCulled = false;
          mesh.renderOrder = order;
          parent.add(mesh);
          this.passes.push({ element: operation.pass.element, scene, target, geometry, material, opacity });
        }
      });
    };
    build(this.batch.pass, this.group);
    this.revision = this.batch.passRevision;
  }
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
  const premultiplied = stroke.rgb.mul(strokeAlpha).add(fill.rgb.mul(fillAlpha).mul(strokeAlpha.oneMinus()));
  const material = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, depthTest: false, toneMapped: false });
  material.colorNode = premultiplied.div(alpha.max(0.000001));
  material.opacityNode = alpha.mul(attribute<"float">("d3_opacity", "float"));
  material.side = THREE.DoubleSide;
  return material;
}

function roundedRectDistance(point: THREE.Node<"vec2">, shape: THREE.Node<"vec2">, corner: THREE.Node<"vec2">) {
  const radius = corner.max(0.0001);
  const q = point.abs().sub(shape.sub(radius));
  return q.max(0).div(radius).length().sub(1).max(q.x.max(q.y).min(0));
}

function coverage(distance: THREE.Node<"float">) {
  return select(distance.lessThanEqual(0), 1, 0);
}
