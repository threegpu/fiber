/** Document camera angles in degrees; null pivot means the root user-space centre. */
export type Camera = {
  rx: number;
  ry: number;
  rz: number;
  fov: number;
  pivot: [number, number, number] | null;
};

export const cameraIdentity: Camera = { rx: 0, ry: 0, rz: 0, fov: 50, pivot: null };

type CameraNode = { __camera?: Camera; parentNode: CameraNode | null };

/** Same nearest-ancestor lookup as d3.zoomTransform. */
export function cameraTransform(node: CameraNode): Camera {
  while (!node.__camera) {
    if (!node.parentNode) return cameraIdentity;
    node = node.parentNode;
  }
  return node.__camera;
}

/** The angle of the view direction from head-on; roll leaves that direction unchanged. */
export function cameraOpen(camera: Camera): number {
  const radians = Math.PI / 180;
  const cosine = Math.cos(camera.rx * radians) * Math.cos(camera.ry * radians);
  const angle = Math.acos(Math.max(-1, Math.min(1, cosine))) / radians;
  return Math.min(30, angle) / 30;
}

/** Rest camera parameters, after viewBox has selected the CSS viewport dimensions.
 * The viewBox mapping itself remains in ShapeBatch, as in the original renderer. */
export function restProjection(width: number, height: number, placement?: { x: number; y: number; scale: number }) {
  if (placement && (!Number.isFinite(placement.x) || !Number.isFinite(placement.y) || !Number.isFinite(placement.scale) || placement.scale <= 0))
    throw new Error("D3 placement x/y must be finite and scale must be finite and positive");
  return {
    left: -width / 2, right: width / 2, top: height / 2, bottom: -height / 2,
    near: 0.1, far: 100, zoom: placement?.scale ?? 1,
    x: placement ? width * (1 / placement.scale - 1) / 2 - placement.x / placement.scale : 0,
    y: placement ? height * (1 - 1 / placement.scale) / 2 + placement.y / placement.scale : 0,
    z: 10,
  };
}

/** Linear camera interpolation in degrees, without angle wrapping. */
export function interpolateCamera(a: Camera, b: Camera): (t: number) => Camera {
  const lerp = (x: number, y: number, t: number) => x * (1 - t) + y * t;
  return (t) => {
    if (t === 0) return { ...a };
    if (t === 1) return { ...b };
    return { rx: lerp(a.rx, b.rx, t), ry: lerp(a.ry, b.ry, t), rz: lerp(a.rz, b.rz, t), fov: lerp(a.fov, b.fov, t),
      pivot: a.pivot && b.pivot ? a.pivot.map((x, i) => lerp(x, b.pivot![i], t)) as [number, number, number] : b.pivot };
  };
}
