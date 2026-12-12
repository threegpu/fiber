import * as THREE from "three/webgpu";
import { flockPose, noise, poolPoint, projectFlockShadow, RADIUS, smooth, surfacePoint, terrainHeight, worldLight, type V3, type WorldState } from "./world-state";

export const flockBodyGeometry = () => new THREE.SphereGeometry(1, 8, 8);
export function flockPartMatrices(flap: number) {
  return [new THREE.Matrix4().makeRotationZ(flap), new THREE.Matrix4().makeRotationZ(-flap).scale(new THREE.Vector3(-1, 1, 1)), new THREE.Matrix4().makeScale(0.04, 0.035, 0.15)];
}
/** These are the actual rendered parent and articulated part transforms, also sampled by the fixture. */
export function flockTransforms(seed: number, state: WorldState, index: number, origin = new THREE.Vector3()) {
  const pose = flockPose(seed, state.age, index, state);
  const heading = new THREE.Matrix4().makeRotationY(pose.heading);
  const bird = new THREE.Matrix4().makeTranslation(pose.x - origin.x, pose.y - origin.y, pose.z - origin.z).multiply(heading);
  const projected = projectFlockShadow(pose, worldLight(state), state.tide);
  let shadow: THREE.Matrix4 | null = null;
  if (projected) {
    const a = projected.matrix, q = projected.center, n = projected.normal;
    shadow = new THREE.Matrix4().set(a[0], a[1], a[2], q[0] + n[0] * 0.009 - origin.x,
      a[3], a[4], a[5], q[1] + n[1] * 0.009 - origin.y,
      a[6], a[7], a[8], q[2] + n[2] * 0.009 - origin.z, 0, 0, 0, 1).multiply(heading);
  }
  return { bird, shadow, parts: flockPartMatrices(pose.flap) };
}

/** Fixed topology. The cap and globe share the same boundary vertices and height function. */
export function worldGeometry(seed: number, origin: V3 = [0, 0, 0]) {
  const globe = new THREE.SphereGeometry(RADIUS, 192, 128, 0, Math.PI * 2, 0.38, Math.PI - 0.38);
  const cap = new THREE.BufferGeometry();
  const vertices: number[] = [], indices: number[] = [];
  const rings = 128, spokes = 192;
  for (let r = 0; r <= rings; r++) {
    // Nested rings concentrate precision at the pool. The outer ring still
    // meets the sphere exactly. No age-dependent topology or GPU buffer churn.
    const theta = 0.38 * (r / rings) ** 5;
    const radial = RADIUS * Math.sin(theta);
    const shift = 1 - (radial / (RADIUS * Math.sin(0.38))) ** 2;
    for (let s = 0; s <= spokes; s++) {
      const phi = s / spokes * Math.PI * 2;
      const x = -radial * Math.cos(phi) + 0.7 * shift;
      const z = radial * Math.sin(phi) - 3 * shift;
      const point = surfacePoint(seed, x, z);
      vertices.push(point[0] - origin[0], point[1] - origin[1], point[2] - origin[2]);
      if (r < rings && s < spokes) {
        const a = r * (spokes + 1) + s, b = a + spokes + 1;
        indices.push(a, b, a + 1, b, b + 1, a + 1);
      }
    }
  }
  cap.setAttribute("position", new THREE.Float32BufferAttribute(vertices, 3));
  cap.setIndex(indices);
  const position = globe.getAttribute("position");
  for (let i = 0; i < position.count; i++) {
    const x = position.getX(i), y = position.getY(i), z = position.getZ(i);
    if (y > 25) position.setY(i, y + terrainHeight(seed, x, z));
    else {
      const h = Math.max(-0.7, Math.sin(x * 0.13 + noise(seed, 4) * 8) * Math.cos(z * 0.11) * Math.sin(y * 0.12) * 1.5 - 0.6);
      const scale = (RADIUS + h) / RADIUS;
      position.setXYZ(i, x * scale, y * scale, z * scale);
    }
  }
  for (const geometry of [globe, cap]) {
    geometry.computeVertexNormals();
    const p = geometry.getAttribute("position"), normal = geometry.getAttribute("normal"), colors: number[] = [], vegetation: number[] = [];
    const n = new THREE.Vector3();
    const sand = new THREE.Color("#7d7165"), stone = new THREE.Color("#323443"), color = new THREE.Color();
    for (let i = 0; i < p.count; i++) {
      const x = p.getX(i) + (geometry === cap ? origin[0] : 0), z = p.getZ(i) + (geometry === cap ? origin[2] : 0);
      const y = p.getY(i) + (geometry === cap ? origin[1] : 0);
      if (y > 25) {
        const e = 0.002;
        n.set(-(surfacePoint(seed, x + e, z)[1] - surfacePoint(seed, x - e, z)[1]) / (2 * e), 1,
          -(surfacePoint(seed, x, z + e)[1] - surfacePoint(seed, x, z - e)[1]) / (2 * e)).normalize();
        normal.setXYZ(i, n.x, n.y, n.z);
      } else if (Math.hypot(normal.getX(i), normal.getY(i), normal.getZ(i)) < 0.1) {
        n.set(x, y, z).normalize();
        normal.setXYZ(i, n.x, n.y, n.z);
      }
      const h = y > 25 ? terrainHeight(seed, x, z) : Math.hypot(x, y, z) - RADIUS;
      color.copy(sand).lerp(stone, Math.min(1, Math.max(0, h) / 1.6));
      color.multiplyScalar(0.92 + Math.sin(x * 3 + z * 2 + noise(seed, 2) * 2) * 0.08).toArray(colors, colors.length);
      vegetation.push(Math.max(0, Math.min(1, h * 2)));
    }
    geometry.setAttribute("color", new THREE.Float32BufferAttribute(colors, 3));
    geometry.setAttribute("vegetation", new THREE.Float32BufferAttribute(vegetation, 1));
  }
  globe.translate(-origin[0], -origin[1], -origin[2]);
  return { globe, cap };
}

/** A tapered, swept wing, rather than a billboard. Left/right hinges animate independently. */
export function wingGeometry() {
  const shape = new THREE.Shape();
  shape.moveTo(0, 0); shape.quadraticCurveTo(0.18, -0.04, 0.34, -0.2);
  shape.lineTo(0.29, -0.23); shape.quadraticCurveTo(0.1, -0.14, 0, -0.06); shape.closePath();
  const geometry = new THREE.ShapeGeometry(shape, 12);
  geometry.rotateX(-Math.PI / 2);
  return geometry;
}

/** Ring mesh for a glass-like copepod. Body segments and tail are part of the surface. */
export function animalGeometry() {
  const positions: number[] = [], indices: number[] = [];
  for (let ring = 0; ring <= 32; ring++) {
    const t = ring / 32;
    const radius = Math.sin(Math.PI * t) * (0.6 + 0.04 * Math.cos(t * 70)) * (1 - t * 0.65);
    for (let side = 0; side <= 20; side++) {
      const angle = side / 20 * Math.PI * 2;
      positions.push(radius * Math.cos(angle), radius * Math.sin(angle) * 0.7, (t - 0.5) * 2.8);
      if (ring < 32 && side < 20) {
        const a = ring * 21 + side, b = a + 21;
        indices.push(a, a + 1, b, a + 1, b + 1, b);
      }
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  const normals = geometry.getAttribute("normal");
  for (let i = 0; i < normals.count; i++) {
    if (Math.hypot(normals.getX(i), normals.getY(i), normals.getZ(i)) < 0.1) normals.setXYZ(i, 0, 0, i < 21 ? -1 : 1);
  }
  return geometry;
}

/** A raised sediment layer retains the cap beneath the pool wall. Its circular edge blends into land. */
export function sandGeometry(seed: number) {
  const p = poolPoint(seed);
  const geometry = new THREE.PlaneGeometry(0.03, 0.03, 80, 80);
  geometry.rotateX(-Math.PI / 2);
  const pos = geometry.getAttribute("position");
  const colors: number[] = [], vegetation: number[] = [], bedNormals: number[] = [];
  const base = new THREE.Color("#7d7165"), stone = new THREE.Color("#323443"), color = new THREE.Color();
  const bedNormal = new THREE.Vector3();
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i), z = pos.getZ(i);
    const fade = 1 - smooth(0.011, 0.0145, Math.hypot(x, z));
    const detail = (1 + Math.sin(x * 42000 + Math.sin(z * 27000)) * Math.cos(z * 36000)) * 0.000007 * fade;
    // The fixed lift clears the cap's piecewise-linear triangles as well as
    // negative grit. It stays below the closest camera key.
    pos.setXYZ(i, x, surfacePoint(seed, p[0] + x, p[2] + z)[1] - p[1] + 0.00005 + detail, z);
    const wx = p[0] + x, wz = p[2] + z, h = terrainHeight(seed, wx, wz);
    color.copy(base).lerp(stone, Math.min(1, Math.max(0, h) / 1.6));
    color.multiplyScalar(0.92 + Math.sin(wx * 3 + wz * 2 + noise(seed, 2) * 2) * 0.08).toArray(colors, colors.length);
    vegetation.push(Math.max(0, Math.min(1, h * 2)));
    const e = 0.002;
    bedNormal.set(-(surfacePoint(seed, wx + e, wz)[1] - surfacePoint(seed, wx - e, wz)[1]) / (2 * e), 1,
      -(surfacePoint(seed, wx, wz + e)[1] - surfacePoint(seed, wx, wz - e)[1]) / (2 * e)).normalize().toArray(bedNormals, bedNormals.length);
  }
  geometry.setAttribute("color", new THREE.Float32BufferAttribute(colors, 3));
  geometry.setAttribute("vegetation", new THREE.Float32BufferAttribute(vegetation, 1));
  geometry.setAttribute("bedNormal", new THREE.Float32BufferAttribute(bedNormals, 3));
  geometry.computeVertexNormals();
  return geometry;
}
