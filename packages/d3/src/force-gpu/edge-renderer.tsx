import type { ForceState } from "./state";
import type { ForceInteraction } from "./interaction";
import { forceViewTransform } from "./view";
import * as React from "react";
import { useThree } from "@react-three/fiber";
import { BufferAttribute, Group, InstancedBufferGeometry, LineBasicNodeMaterial, LineSegments,
  type ColorRepresentation } from "three/webgpu";
import { instanceIndex, select, storage, uint, vec3, vertexIndex } from "three/tsl";

/** Private one-device-pixel, opaque graph links. State owns both storage buffers. */
export function createForceEdgeMesh(state: ForceState, color: ColorRepresentation = "#00ff00", interaction?: ForceInteraction) {
  if (state.disposed) throw new Error("GPU force state is disposed");
  if (interaction && (interaction.state !== state || interaction.disposed)) throw new Error("GPU edge interaction must be live on the same state");
  const geometry = new InstancedBufferGeometry();
  geometry.setAttribute("position", new BufferAttribute(new Float32Array(6), 3));
  geometry.instanceCount = state.linkCount;
  const positions = storage(state.buffers.nodes, "vec4", Math.max(1, state.count)).toReadOnly();
  const endpoints = storage(state.buffers.endpoints, "uvec2", Math.max(1, state.linkCount)).toReadOnly();
  const edge = endpoints.element(instanceIndex);
  const index = select(vertexIndex.equal(uint(0)), edge.x, edge.y);
  const material = new LineBasicNodeMaterial({ color, toneMapped: false, depthWrite: false, depthTest: false });
  const position = positions.element(index).xy;
  const depth = state.dimensions === 3 ? storage(state.buffers.depth!, "vec4", Math.max(1, state.count)).toReadOnly() : null;
  const point = depth ? vec3(position, depth.element(index).x) : vec3(position, 0);
  if (interaction) {
    const buffer = storage(interaction.resources.buffers.view, "vec4", 2).toReadOnly(), view = forceViewTransform(buffer.element(0), buffer.element(1));
    material.positionNode = depth ? view.world3(point) : view.world(position);
  } else material.positionNode = point;
  const mesh = new LineSegments(geometry, material);
  mesh.name = "GPU force links"; mesh.frustumCulled = false; mesh.renderOrder = -1;
  let disposed = false;
  return { mesh, positionAttribute: state.buffers.nodes, endpointAttribute: state.buffers.endpoints,
    dispose() { if (!disposed) { disposed = true; geometry.dispose(); material.dispose(); } },
  };
}

export function ForceEdges({ state, color = "#00ff00", interaction }: { state: ForceState; color?: ColorRepresentation; interaction?: ForceInteraction }) {
  const renderer = useThree((root) => root.gl), group = React.useRef<Group>(null);
  React.useLayoutEffect(() => {
    if ((renderer as unknown) !== state.renderer) throw new Error("GPU force links must use their owning Canvas");
    const view = createForceEdgeMesh(state, color, interaction), parent = group.current!;
    parent.add(view.mesh);
    return () => { parent.remove(view.mesh); view.dispose(); };
  }, [renderer, state, color, interaction]);
  return <group ref={group} />;
}
