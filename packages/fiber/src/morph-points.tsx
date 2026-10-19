import { useEffect, useMemo, useRef } from "react";
import { useFrame } from "@react-three/fiber";
import {
  InstancedBufferAttribute,
  InstancedBufferGeometry,
  PlaneGeometry,
  SpriteNodeMaterial,
  type Node,
} from "three/webgpu";
import { attribute, mix, smoothstep, uniform, uv, vec2 } from "three/tsl";

export interface MorphPointsProps {
  /** Corresponding XYZ positions. Keep arrays stable; changing one rebuilds the mesh. */
  from: Float32Array;
  to: Float32Array;
  /** Optional quadratic Bezier control positions, one XYZ per point. */
  via?: Float32Array;
  /** Linear RGB per point. White when omitted. */
  colors?: Float32Array;
  targetColors?: Float32Array;
  /** 0 is from, 1 is to. A stable value holder avoids React updates per frame. */
  progress?: number | { value: number };
  /** Billboard diameter in scene units. */
  size?: number;
  opacity?: number | { value: number };
}

type PointData = Pick<
  MorphPointsProps,
  "from" | "to" | "via" | "colors" | "targetColors"
>;

function validate(name: string, array: Float32Array, length: number) {
  if (
    !length ||
    length % 3 ||
    array.length !== length ||
    !array.every(Number.isFinite)
  ) {
    throw new Error(
      `MorphPoints ${name}: expected ${length} finite XYZ/RGB values in complete triples`,
    );
  }
}

/** Internal resource factory; exported here for CPU-side ownership checks. */
export function createMorphPoints({
  from,
  to,
  via,
  colors,
  targetColors,
}: PointData) {
  for (const [name, data] of Object.entries({
    from,
    to,
    via,
    colors,
    targetColors,
  })) {
    if (data) validate(name, data, from.length);
  }
  const geometry = new InstancedBufferGeometry();
  const plane = new PlaneGeometry(1, 1);
  geometry.setIndex(plane.index);
  geometry.setAttribute("position", plane.getAttribute("position"));
  geometry.setAttribute("uv", plane.getAttribute("uv"));
  plane.dispose();
  const put = (name: string, data: Float32Array) =>
    geometry.setAttribute(name, new InstancedBufferAttribute(data.slice(), 3));
  put("morphFrom", from);
  put("morphTo", to);
  put("morphVia", via ?? Float32Array.from(from, (v, i) => (v + to[i]) / 2));
  const white = colors ?? new Float32Array(from.length).fill(1);
  put("morphColor", white);
  put("morphTargetColor", targetColors ?? white);
  geometry.instanceCount = from.length / 3;
  const progress = uniform(0);
  const size = uniform(0.025);
  const opacity = uniform(1);
  const t = progress.clamp(0, 1);
  const start = attribute("morphFrom", "vec3") as Node<"vec3">;
  const end = attribute("morphTo", "vec3") as Node<"vec3">;
  const control = attribute("morphVia", "vec3") as Node<"vec3">;
  const material = new SpriteNodeMaterial({
    transparent: true,
    depthWrite: false,
  });
  material.positionNode = mix(mix(start, control, t), mix(control, end, t), t);
  material.scaleNode = vec2(size);
  material.colorNode = mix(
    attribute("morphColor", "vec3") as Node<"vec3">,
    attribute("morphTargetColor", "vec3") as Node<"vec3">,
    t,
  );
  material.opacityNode = opacity.mul(
    smoothstep(0.28, 0.5, uv().sub(0.5).length()).oneMinus(),
  );
  let disposed = false;
  return {
    geometry,
    material,
    progress,
    size,
    opacity,
    resume() {
      // Activity can retain these objects after disposing their GPU allocations.
      // Three re-uploads them on show; the next cleanup must release those too.
      disposed = false;
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      geometry.dispose();
      material.dispose();
    },
  };
}

const valueOf = (value: number | { value: number }) =>
  typeof value === "number" ? value : value.value;

/** Camera-facing points interpolated on the GPU, within the owning Canvas. */
export function MorphPoints({
  from,
  to,
  via,
  colors,
  targetColors,
  progress = 0,
  size = 0.025,
  opacity = 1,
}: MorphPointsProps) {
  const points = useMemo(
    () => createMorphPoints({ from, to, via, colors, targetColors }),
    [from, to, via, colors, targetColors],
  );
  const current = useRef(points);
  const mounted = useRef(false);
  current.current = points;
  useEffect(() => {
    points.resume();
    mounted.current = true;
    return () => {
      mounted.current = false;
      queueMicrotask(() => {
        if (!mounted.current || current.current !== points) points.dispose();
      });
    };
  }, [points]);
  useFrame(() => {
    points.progress.value = valueOf(progress);
    points.size.value = size;
    points.opacity.value = valueOf(opacity);
  });
  // A new data set gets a new mesh. WebGPU cannot safely replace live geometry.
  return (
    <mesh
      key={points.geometry.uuid}
      geometry={points.geometry}
      material={points.material}
      frustumCulled={false}
      dispose={null}
    />
  );
}
