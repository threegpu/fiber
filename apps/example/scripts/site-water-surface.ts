import * as THREE from "three/webgpu";
import { RADIUS, type WorldState } from "../src/site/world-state";

// Match WorldScene's real water sphere and the water position shader. Keep
// only triangles around the pool; both crossings are inside this rectangle.
const geometry = new THREE.SphereGeometry(RADIUS, 128, 96);
const positions = geometry.getAttribute("position"), indices = geometry.index!;
const triangles: number[][][] = [];
for (let i = 0; i < indices.count; i += 3) {
  const triangle = [0, 1, 2].map(j => new THREE.Vector3().fromBufferAttribute(positions, indices.getX(i + j)).toArray());
  if (triangle.every(p => p[1] > 35) &&
      Math.min(...triangle.map(p => p[0])) < 1.5 && Math.max(...triangle.map(p => p[0])) > -0.1 &&
      Math.min(...triangle.map(p => p[2])) < -2.4 && Math.max(...triangle.map(p => p[2])) > -3.6) triangles.push(triangle);
}
geometry.dispose();

/** Actual displaced triangle height, rather than the ideal curved sphere. */
export function renderedWaterDepth(state: WorldState) {
  const [x, y, z] = state.camera;
  for (const triangle of triangles) {
    const [a, b, c] = triangle.map(p => {
      const wave = Math.sin(p[0] * 13 + state.motion * 0.06) * Math.sin(p[2] * 19 - state.motion * 0.08) * 0.006;
      const scale = (RADIUS + state.tide + wave) / Math.hypot(...p);
      return p.map(value => value * scale);
    });
    const determinant = (b[2] - c[2]) * (a[0] - c[0]) + (c[0] - b[0]) * (a[2] - c[2]);
    if (Math.abs(determinant) < 1e-12) continue;
    const u = ((b[2] - c[2]) * (x - c[0]) + (c[0] - b[0]) * (z - c[2])) / determinant;
    const v = ((c[2] - a[2]) * (x - c[0]) + (a[0] - c[0]) * (z - c[2])) / determinant;
    if (u >= 0 && v >= 0 && u + v <= 1) return u * a[1] + v * b[1] + (1 - u - v) * c[1] - y;
  }
  throw new Error("water crossing must reach a real local water triangle");
}
