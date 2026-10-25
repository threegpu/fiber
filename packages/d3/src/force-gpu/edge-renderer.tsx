import type { ForceState } from "./state";
import * as React from "react";
import { useThree } from "@react-three/fiber";
import { BufferAttribute, Group, InstancedBufferGeometry, LineBasicNodeMaterial, LineSegments,
  type ColorRepresentation } from "three/webgpu";
import { instanceIndex, select, storage, uint, vec3, vertexIndex } from "three/tsl";

/** Private one-device-pixel, opaque graph links. State owns both storage buffers. */
export function createForceEdgeMesh(state: ForceState, color: ColorRepresentation = "#00ff00") {
  if (state.disposed) throw new Error("GPU force state is disposed");
  const geometry = new InstancedBufferGeometry();
  geometry.setAttribute("position", new BufferAttribute(new Float32Array(6), 3));
  geometry.instanceCount = state.linkCount;
  const positions = storage(state.buffers.nodes, "vec4", Math.max(1, state.count)).toReadOnly();
  const endpoints = storage(state.buffers.endpoints, "uvec2", Math.max(1, state.linkCount)).toReadOnly();
  const edge = endpoints.element(instanceIndex);
  const index = select(vertexIndex.equal(uint(0)), edge.x, edge.y);
  const material = new LineBasicNodeMaterial({ color, toneMapped: false, depthWrite: false, depthTest: false });
  material.positionNode = vec3(positions.element(index).xy, 0);
  const mesh = new LineSegments(geometry, material);
  mesh.name = "GPU force links"; mesh.frustumCulled = false; mesh.renderOrder = -1;
  let disposed = false;
  return { mesh, positionAttribute: state.buffers.nodes, endpointAttribute: state.buffers.endpoints,
    dispose() { if (!disposed) { disposed = true; geometry.dispose(); material.dispose(); } },
  };
}

export function ForceEdges({ state, color = "#00ff00" }: { state: ForceState; color?: ColorRepresentation }) {
  const renderer = useThree((root) => root.gl), group = React.useRef<Group>(null);
  React.useLayoutEffect(() => {
    if ((renderer as unknown) !== state.renderer) throw new Error("GPU force links must use their owning Canvas");
    const view = createForceEdgeMesh(state, color), parent = group.current!;
    parent.add(view.mesh);
    return () => { parent.remove(view.mesh); view.dispose(); };
  }, [renderer, state, color]);
  return <group ref={group} />;
}
