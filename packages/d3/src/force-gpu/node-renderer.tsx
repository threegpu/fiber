import * as React from "react";
import { useThree } from "@react-three/fiber";
import { CircleGeometry, DoubleSide, Group, InstancedBufferGeometry, Mesh, MeshBasicNodeMaterial,
  type ColorRepresentation } from "three/webgpu";
import { instanceIndex, positionLocal, storage, vec3 } from "three/tsl";
import type { ForceState } from "./state";

interface NodeOptions { radius?: number; color?: ColorRepresentation }

/** Private experimental scene primitive; it does not change SVG mark rendering. */
export function createForceNodeMesh(state: ForceState, { radius = 3, color = "#00ff00" }: NodeOptions = {}) {
  if (state.disposed) throw new Error("GPU force state is disposed");
  if (!Number.isFinite(radius) || radius <= 0 || radius > 10000) throw new RangeError("GPU force node radius must be in (0,10000]");
  const circle = new CircleGeometry(radius, 16);
  const geometry = new InstancedBufferGeometry();
  geometry.setIndex(circle.index);
  geometry.setAttribute("position", circle.getAttribute("position"));
  geometry.instanceCount = state.count;
  const positions = storage(state.buffers.nodes, "vec4", Math.max(1, state.count)).toReadOnly();
  // Chart cameras can flip the y axis. A flat node is visible from either side.
  const material = new MeshBasicNodeMaterial({ color, toneMapped: false, side: DoubleSide });
  material.positionNode = positionLocal.add(vec3(positions.element(instanceIndex).xy, 0));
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
export function ForceNodes({ state, radius = 3, color = "#00ff00" }: { state: ForceState } & NodeOptions) {
  const renderer = useThree((root) => root.gl);
  const group = React.useRef<Group>(null);
  React.useLayoutEffect(() => {
    if ((renderer as unknown) !== state.renderer) throw new Error("GPU force nodes must use their owning Canvas");
    const view = createForceNodeMesh(state, { radius, color });
    const parent = group.current!;
    parent.add(view.mesh);
    return () => { parent.remove(view.mesh); view.dispose(); };
  }, [renderer, state, radius, color]);
  return <group ref={group} />;
}
