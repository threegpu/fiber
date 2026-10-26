import * as React from "react";
import { useThree } from "@react-three/fiber";
import { Camera, Frustum, Matrix4, Mesh, Scene, Vector2, WebGPURenderer } from "three/webgpu";

/** Bounded diagnostics only: observe the normal render without changing its state. */
export function NativeDrawObservation({ label }: { label: string }) {
  const gl = useThree((s) => s.gl) as unknown as WebGPURenderer;
  const get = useThree((s) => s.get);
  React.useEffect(() => {
    const original = gl.render;
    let calls = 0;
    const observe = (scene: Scene, camera: Camera) => {
      const frustum = new Frustum().setFromProjectionMatrix(
        new Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse), camera.coordinateSystem);
      const objects: object[] = [];
      scene.traverse((object) => {
        if (objects.length >= 12) return;
        const mesh = object as Mesh;
        const materials = mesh.material ? Array.isArray(mesh.material) ? mesh.material : [mesh.material] : [];
        objects.push({ type: object.type, name: object.name, visible: object.visible, parentVisible: object.parent?.visible,
          layers: object.layers.test(camera.layers), culled: object.frustumCulled,
          inFrustum: mesh.geometry ? frustum.intersectsObject(mesh) : null,
          position: object.position.toArray(), worldPosition: object.matrixWorld.elements.slice(12, 15),
          geometry: mesh.geometry ? { positions: mesh.geometry.getAttribute("position")?.count,
            indices: mesh.geometry.index?.count, instances: (mesh.geometry as unknown as { instanceCount?: number }).instanceCount } : null,
          materials: materials.map((m) => ({ type: m.type, visible: m.visible, opacity: m.opacity, transparent: m.transparent, side: m.side })) });
      });
      return { sceneVisible: scene.visible, objects,
        camera: { type: camera.type, position: camera.position.toArray(), worldZ: camera.matrixWorld.elements[14],
          inverseZ: camera.matrixWorldInverse.elements[14], coordinateSystem: camera.coordinateSystem,
          projection: camera.projectionMatrix.elements.slice(), inverse: camera.matrixWorldInverse.elements.slice() },
        opaque: gl.opaque, transparent: gl.transparent, target: gl.getRenderTarget()?.texture.name ?? null,
        output: gl.getOutputRenderTarget()?.texture.name ?? null,
        size: gl.getDrawingBufferSize(new Vector2()).toArray(), priority: get().internal.priority };
    };
    const render: typeof gl.render = function (scene, camera) {
      const before = calls < 2 ? observe(scene as Scene, camera) : null;
      const result = original.call(gl, scene, camera); calls++;
      if (before) console.log("NATIVE_DRAW_OBSERVATION " + JSON.stringify({ label, source: process.env.EXPO_PUBLIC_FORCE_SOURCE ?? "worktree",
        dev: __DEV__, calls, before, after: observe(scene as Scene, camera),
        draw: { calls: gl.info.render.drawCalls, triangles: gl.info.render.triangles } }));
      return result;
    };
    gl.render = render;
    const timer = setTimeout(() => {
      console.log("NATIVE_DRAW_OBSERVATION " + JSON.stringify({ label, source: process.env.EXPO_PUBLIC_FORCE_SOURCE ?? "worktree",
        dev: __DEV__, calls, settled: observe(get().scene as Scene, get().camera) }));
      if (gl.render === render) gl.render = original;
    }, 2000);
    return () => { clearTimeout(timer); if (gl.render === render) gl.render = original; };
  }, [gl, get, label]);
  return null;
}
