import { useMemo, useRef } from "react";
import { useFrame, useThree } from "@react-three/fiber";
import { MorphPoints } from "@threegpu/fiber";
import * as THREE from "three/webgpu";
import { WORLD_WIDTH } from "./chart";
import type { JourneyControl } from "./experience-scene";

/** A curved field of GPU points, behind the HTML and the interactive mark. */
export function Atmosphere({ control }: { control: JourneyControl }) {
  const group = useRef<THREE.Group>(null);
  const progress = useMemo(() => ({ value: 0 }), []);
  const { size } = useThree();
  const field = useMemo(() => {
    const from: number[] = [],
      to: number[] = [],
      colors: number[] = [];
    const color = new THREE.Color();
    for (let row = 0; row < 43; row++) {
      for (let column = 0; column < 85; column++) {
        const x = (column - 42) * 0.19;
        const y = (row - 21) * 0.24;
        const bend = Math.sin(x * 0.48 + y * 0.35);
        from.push(
          x,
          y + bend * 0.36,
          Math.cos(x * 0.4) * 1.8 + Math.sin(y * 0.5),
        );
        to.push(
          x,
          y + Math.cos(x * 0.35 - y * 0.3) * 0.65,
          Math.sin(x * 0.4 + y * 0.3) * 2,
        );
        color
          .set(row % 3 === 0 ? "#6c81bf" : "#529ba8")
          .toArray(colors, colors.length);
      }
    }
    return {
      from: new Float32Array(from),
      to: new Float32Array(to),
      colors: new Float32Array(colors),
    };
  }, []);
  const contours = useMemo(() => {
    const positions: number[] = [];
    const point = (x: number, row: number) => [
      x,
      -2 + row * 0.19 + Math.sin(x * 0.5 + row * 0.08) * 1.1,
      Math.cos(x * 0.4 + row * 0.12) * 2,
    ];
    for (let row = 0; row < 17; row++) {
      for (let step = 0; step < 110; step++) {
        const x = -10 + (step * 20) / 110;
        positions.push(...point(x, row), ...point(x + 20 / 110, row));
      }
    }
    return new Float32Array(positions);
  }, []);
  useFrame(({ clock }, dt) => {
    progress.value =
      0.5 + Math.sin(clock.elapsedTime * 0.18 + control.scroll * 2) * 0.5;
    if (!group.current) return;
    const blend = 1 - Math.exp(-Math.min(dt, 0.1) * 3);
    const aspect = Math.max(1, size.height / size.width);
    group.current.scale.set(1, aspect, 1);
    group.current.rotation.x = THREE.MathUtils.lerp(
      group.current.rotation.x,
      control.pointer.y * 0.08 + control.scroll * 0.38,
      blend,
    );
    group.current.rotation.y = THREE.MathUtils.lerp(
      group.current.rotation.y,
      control.pointer.x * 0.12 - control.scroll * 0.16,
      blend,
    );
    group.current.rotation.z = THREE.MathUtils.lerp(
      group.current.rotation.z,
      -0.22 +
        control.scroll * 0.16 +
        Math.sin(clock.elapsedTime * 0.12) * 0.018,
      blend,
    );
    group.current.position.y = THREE.MathUtils.lerp(
      group.current.position.y,
      control.scroll * 1.4,
      blend,
    );
  }, -2);
  return (
    <group ref={group} name="ScrollAtmosphere" position={[0, 0, -7]}>
      <lineSegments>
        <bufferGeometry>
          <bufferAttribute attach="attributes-position" args={[contours, 3]} />
        </bufferGeometry>
        <lineBasicMaterial
          color="#557ea5"
          transparent
          opacity={0.12}
          depthWrite={false}
        />
      </lineSegments>
      <MorphPoints
        {...field}
        progress={progress}
        opacity={0.23}
        size={(WORLD_WIDTH * 1.8) / size.width}
      />
    </group>
  );
}
