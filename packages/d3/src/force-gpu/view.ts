import type { Node } from "three/webgpu";
import { vec3 } from "three/tsl";

type ViewElement = Node<"vec4">;

/**
 * The GPU graph view: element 0 is (scale, tx, ty, tz), element 1 a unit quaternion.
 * world = R * (scale * xy) + T. Nodes, edges and picking share this map so a pick
 * always agrees with the pixels.
 */
export function forceViewTransform(transform: ViewElement, orientation: ViewElement) {
  const rotate = (v: Node<"vec3">) => {
    const axis = orientation.xyz;
    return v.add(axis.cross(axis.cross(v).add(v.mul(orientation.w))).mul(2));
  };
  return {
    scale: transform.x,
    world: (xy: Node<"vec2">) => rotate(vec3(xy.mul(transform.x), 0)).add(transform.yzw),
  };
}
