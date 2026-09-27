import * as React from "react";
import * as THREE from "three/webgpu";
import { attribute, mix, select, uv, vec2 } from "three/tsl";
import { useFrame, useThree } from "@react-three/fiber";
import { GpuDocument, type GpuElement } from "./gpu-document";
import { ShapeBatch } from "./shape-batch";

export type D3Props = {
  width: number;
  height: number;
  /**
   * Runs after mount commits. Return cleanup for transitions, timers, and listeners.
   * React runs cleanup on unmount and before Strict Mode replays setup.
   * Changes to draw are ignored; change the component key to create a new document.
   */
  draw: (svg: GpuElement) => void | (() => void);
};

/** Renders d3's SVG-shaped DOM into the active R3F canvas. */
export function D3({ width, height, draw }: D3Props) {
  const [batch, setBatch] = React.useState<ShapeBatch | null>(null);
  React.useLayoutEffect(() => {
    const document = new GpuDocument();
    const cleanup = draw(document.documentElement);
    try {
      // One instanced draw preserves SVG paint order across all mark types.
      const nextBatch = new ShapeBatch(document.documentElement);
      nextBatch.sync([width / 2, height / 2]);
      setBatch(nextBatch);
    } catch (error) {
      cleanup?.();
      throw error;
    }
    return () => cleanup?.();
    // draw is intentionally mount-only. D3 transitions mutate this document in place.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const [version, setVersion] = React.useState(0);
  const remount = React.useCallback(() => setVersion((current) => current + 1), []);

  return (
    <>
      <D3Camera width={width} height={height} />
      {batch && (
        <D3MarkMesh
          key={version}
          batch={batch}
          width={width}
          height={height}
          onCapacityChange={remount}
        />
      )}
    </>
  );
}

function D3Camera({ width, height }: { width: number; height: number }) {
  const set = useThree((state) => state.set);
  const get = useThree((state) => state.get);
  const previousCamera = React.useRef<ReturnType<typeof get>["camera"] | undefined>(undefined);
  const camera = React.useMemo(() => {
    const next = new THREE.OrthographicCamera(-width / 2, width / 2, height / 2, -height / 2, 0.1, 100);
    next.position.z = 10;
    return next;
  }, [width, height]);
  React.useLayoutEffect(() => {
    previousCamera.current ??= get().camera;
    set({ camera });
    return () => set({ camera: previousCamera.current! });
  }, [camera, get, set]);
  return null;
}

function D3MarkMesh({ batch, width, height, onCapacityChange }: { batch: ShapeBatch; width: number; height: number; onCapacityChange: () => void }) {
  const resource = React.useMemo(() => createResource(batch, width, height), [batch, width, height]);
  React.useEffect(() => () => {
    resource.geometry.dispose();
    resource.material.dispose();
  }, [resource]);

  useFrame(() => {
    const result = batch.sync([width / 2, height / 2]);
    if (result.capacityChanged) {
      onCapacityChange();
      return;
    }
    resource.mesh.count = batch.count;
    if (result.ranges.length === 0) return;
    for (const range of result.ranges) {
      copyChannels(batch, resource.packed, resource.channelNames, range.start, range.count);
    }
    resource.instanceData.clearUpdateRanges();
    for (const range of result.ranges) resource.instanceData.addUpdateRange(range.start * resource.channelNames.length, range.count * resource.channelNames.length);
    resource.instanceData.needsUpdate = true;
    resource.mesh.instanceMatrix.clearUpdateRanges();
    for (const range of result.ranges) {
      for (let index = range.start; index < range.start + range.count; index++) writeMatrix(resource.mesh, batch, index, width, height);
      resource.mesh.instanceMatrix.addUpdateRange(range.start * 16, range.count * 16);
    }
    resource.mesh.instanceMatrix.needsUpdate = true;
  });

  return <primitive object={resource.mesh} />;
}

function createResource(batch: ShapeBatch, width: number, height: number) {
  const geometry = new THREE.PlaneGeometry(2, 2);
  const channelNames = Object.keys(batch.buffer.channels);
  const packed = new Float32Array(batch.buffer.capacity * channelNames.length);
  copyChannels(batch, packed, channelNames, 0, batch.count);
  const instanceData = new THREE.InstancedInterleavedBuffer(packed, channelNames.length, 1);
  instanceData.needsUpdate = true;
  const channel = (name: string) => channelNames.indexOf(name);
  geometry.setAttribute("d3_fill", new THREE.InterleavedBufferAttribute(instanceData, 4, channel("fillR")));
  geometry.setAttribute("d3_stroke", new THREE.InterleavedBufferAttribute(instanceData, 4, channel("strokeR")));
  geometry.setAttribute("d3_shape", new THREE.InterleavedBufferAttribute(instanceData, 2, channel("shapeX")));
  geometry.setAttribute("d3_corner", new THREE.InterleavedBufferAttribute(instanceData, 2, channel("cornerX")));
  geometry.setAttribute("d3_outerCorner", new THREE.InterleavedBufferAttribute(instanceData, 2, channel("outerCornerX")));
  geometry.setAttribute("d3_rect", new THREE.InterleavedBufferAttribute(instanceData, 1, channel("isRect")));
  const material = createMaterial();
  const mesh = new THREE.InstancedMesh(geometry, material, batch.buffer.capacity);
  mesh.count = batch.count;
  mesh.frustumCulled = false;
  for (let index = 0; index < batch.count; index++) writeMatrix(mesh, batch, index, width, height);
  mesh.instanceMatrix.needsUpdate = true;
  return { geometry, material, mesh, instanceData, packed, channelNames };
}

function copyChannels(batch: ShapeBatch, target: Float32Array, channelNames: string[], start: number, count: number): void {
  for (let index = start; index < start + count; index++) {
    const offset = index * channelNames.length;
    for (const [channelIndex, name] of channelNames.entries()) target[offset + channelIndex] = batch.buffer.channels[name as keyof typeof batch.buffer.channels][index];
  }
}

function writeMatrix(mesh: THREE.InstancedMesh, batch: ShapeBatch, index: number, width: number, height: number): void {
  const values = batch.buffer.channels;
  mesh.setMatrixAt(index, new THREE.Matrix4().set(
    values.a[index] * values.halfX[index], values.c[index] * values.halfY[index], 0, values.e[index] - width / 2,
    -values.b[index] * values.halfX[index], -values.d[index] * values.halfY[index], 0, height / 2 - values.f[index],
    0, 0, 1, 0,
    0, 0, 0, 1,
  ));
}

function createMaterial(): THREE.MeshBasicNodeMaterial {
  const fill = attribute<"vec4">("d3_fill", "vec4");
  const stroke = attribute<"vec4">("d3_stroke", "vec4");
  const fillAlpha = fill.a;
  const strokeAlpha = stroke.a;
  const point = uv().mul(2).sub(1);
  const shape = attribute<"vec2">("d3_shape", "vec2");
  const isRect = attribute<"float">("d3_rect", "float").greaterThan(0.5);
  const outerDistance = select(isRect,
    roundedRectDistance(point, vec2(1), attribute<"vec2">("d3_outerCorner", "vec2")),
    point.length().sub(1),
  );
  const innerDistance = select(isRect,
    roundedRectDistance(point, shape, attribute<"vec2">("d3_corner", "vec2")),
    point.div(shape.max(0.0001)).length().sub(1),
  );
  const fillCoverage = coverage(innerDistance);
  const strokeCoverage = coverage(outerDistance).sub(fillCoverage).max(0);
  const material = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, toneMapped: false });
  material.colorNode = mix(stroke.rgb, fill.rgb, fillCoverage);
  material.opacityNode = fillAlpha.mul(fillCoverage).add(strokeAlpha.mul(strokeCoverage)).clamp(0, 1);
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
