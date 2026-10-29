import type { Node } from "three/webgpu";
import { vec3, vec4 } from "three/tsl";

type ViewElement = Node<"vec4">;

/** Rotate v by the unit quaternion q. */
export const forceRotate = (q: ViewElement, v: Node<"vec3">) => v.add(q.xyz.cross(q.xyz.cross(v).add(v.mul(q.w))).mul(2));

/** The rotation a then b, as one quaternion. */
export const forceCompose = (b: ViewElement, a: ViewElement) =>
  vec4(a.xyz.mul(b.w).add(b.xyz.mul(a.w)).add(b.xyz.cross(a.xyz)), b.w.mul(a.w).sub(b.xyz.dot(a.xyz)));

/**
 * The GPU graph view: element 0 is (scale, tx, ty, tz), element 1 a unit quaternion.
 * world = R * (scale * xy) + T. Nodes, edges and picking share this map so a pick
 * always agrees with the pixels.
 */
export function forceViewTransform(transform: ViewElement, orientation: ViewElement) {
  return {
    scale: transform.x,
    world: (xy: Node<"vec2">) => forceRotate(orientation, vec3(xy.mul(transform.x), 0)).add(transform.yzw),
    /** The same map for a 3D node. */
    world3: (xyz: Node<"vec3">) => forceRotate(orientation, xyz.mul(transform.x)).add(transform.yzw),
  };
}
