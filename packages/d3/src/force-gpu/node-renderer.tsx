import * as React from "react";
import { useThree } from "@react-three/fiber";
import { CircleGeometry, DoubleSide, Group, InstancedBufferGeometry, Mesh, MeshBasicNodeMaterial,
  type ColorRepresentation } from "three/webgpu";
import { color as colorNode, float, instanceIndex, positionGeometry, positionLocal, select, storage, vec3 } from "three/tsl";
import type { ForceState } from "./state";
import type { ForceInteraction } from "./interaction";
import { forceViewTransform } from "./view";

interface NodeOptions { radius?: number; color?: ColorRepresentation; interaction?: ForceInteraction }

/** Private experimental scene primitive; it does not change SVG mark rendering. */
export function createForceNodeMesh(state: ForceState, { radius = 3, color = "#00ff00", interaction }: NodeOptions = {}) {
  if (state.disposed) throw new Error("GPU force state is disposed");
  if (interaction && (interaction.state !== state || interaction.disposed)) throw new Error("GPU node interaction must be live on the same state");
  if (!Number.isFinite(radius) || radius <= 0 || radius > 10000) throw new RangeError("GPU force node radius must be in (0,10000]");
  const circle = new CircleGeometry(radius, 16);
  const geometry = new InstancedBufferGeometry();
  geometry.setIndex(circle.index);
  geometry.setAttribute("position", circle.getAttribute("position"));
  geometry.instanceCount = state.count;
  const positions = storage(state.buffers.nodes, "vec4", Math.max(1, state.count)).toReadOnly();
  // Chart cameras can flip the y axis. A flat node is visible from either side.
  const material = new MeshBasicNodeMaterial({ color, toneMapped: false, side: DoubleSide });
  const position = positions.element(instanceIndex).xy;
  const depth = state.dimensions === 3 ? storage(state.buffers.depth!, "vec4", Math.max(1, state.count)).toReadOnly() : null;
  const point = depth ? vec3(position, depth.element(instanceIndex).x) : vec3(position, 0);
  // 3D discs are shaded as spheres lit from the camera, full colour at the centre.
  const shade = depth ? float(0.35).add(float(0.65).mul(float(1).sub(positionGeometry.xy.div(radius).dot(positionGeometry.xy.div(radius))).max(0).sqrt())) : null;
  if (interaction) {
    const buffer = storage(interaction.resources.buffers.view, "vec4", 2).toReadOnly();
    const view = forceViewTransform(buffer.element(0), buffer.element(1));
    const selected = storage(interaction.resources.buffers.selection, "uvec4", 1).toReadOnly().element(0).x;
    // The disc stays in the screen plane, so a turned graph never hides its nodes.
    material.positionNode = positionLocal.mul(view.scale).add(depth ? view.world3(point) : view.world(position));
    const base = select(selected.equal(instanceIndex), colorNode("#ffbf00"), colorNode(material.color));
    material.colorNode = shade ? base.mul(shade) : base;
  } else {
    material.positionNode = positionLocal.add(point);
    if (shade) material.colorNode = colorNode(material.color).mul(shade);
  }
  const mesh = new Mesh(geometry, material);
  mesh.name = "GPU force nodes";
  // CPU geometry bounds contain only the prototype circle. Positions live on GPU.
  mesh.frustumCulled = false;
  let disposed = false;
  return { mesh, positionAttribute: state.buffers.nodes,
    dispose() { if (!disposed) { disposed = true; geometry.dispose(); material.dispose(); } },
  };
}

/** Attach to the current Canvas; each effect lifetime gets new draw resources. */
export function ForceNodes({ state, radius = 3, color = "#00ff00", interaction }: { state: ForceState } & NodeOptions) {
  const renderer = useThree((root) => root.gl);
  const group = React.useRef<Group>(null);
  React.useLayoutEffect(() => {
    if ((renderer as unknown) !== state.renderer) throw new Error("GPU force nodes must use their owning Canvas");
    const view = createForceNodeMesh(state, { radius, color, interaction });
    const parent = group.current!;
    parent.add(view.mesh);
    return () => { parent.remove(view.mesh); view.dispose(); };
  }, [renderer, state, radius, color, interaction]);
  return <group ref={group} />;
}
