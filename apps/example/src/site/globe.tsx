import { useMemo, useRef } from "react";
import { useFrame } from "@react-three/fiber";
import { MorphPoints } from "@threegpu/fiber";
import * as THREE from "three/webgpu";
import {
  DATA,
  PALETTE,
  chartPosition,
  WORLD_WIDTH,
  CHART_WIDTH,
} from "./chart";
import { geographicPosition, globePosition } from "./globe-layout";
// Natural Earth land arcs, decoded from world-atlas 2.0.2. See public/technology/NOTICE.txt.
import coastlines from "./coastlines.json";
import type { JourneyControl } from "./experience-scene";

function ramp(a: number, b: number, x: number) {
  const t = THREE.MathUtils.clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
}

export function Globe({ control }: { control: JourneyControl }) {
  const group = useRef<THREE.Group>(null);
  const angle = useRef(0);
  const surface = useRef<THREE.Mesh>(null);
  const lines = useRef<THREE.LineSegments>(null);
  const progress = useMemo(() => ({ value: 0 }), []);
  const opacity = useMemo(() => ({ value: 0 }), []);
  const samples = useMemo(() => {
    const from = new Float32Array(DATA.length * 3);
    const to = new Float32Array(from.length);
    const colors = new Float32Array(from.length);
    const color = new THREE.Color();
    DATA.forEach((datum, index) => {
      from.set(chartPosition(datum), index * 3);
      to.set(globePosition(index, DATA.length), index * 3);
      color.set(PALETTE[datum.group]).toArray(colors, index * 3);
    });
    return { from, to, colors };
  }, []);
  const contours = useMemo(() => {
    const positions: number[] = [];
    for (const arc of coastlines) {
      for (let i = 1; i < arc.length; i++) {
        positions.push(
          ...geographicPosition(arc[i - 1][0], arc[i - 1][1]),
          ...geographicPosition(arc[i][0], arc[i][1]),
        );
      }
    }
    // Parallels and meridians make the depth legible between the continents.
    for (let lat = -60; lat <= 60; lat += 30) {
      for (let lon = -180; lon < 180; lon += 3)
        positions.push(
          ...geographicPosition(lon, lat, 2.16),
          ...geographicPosition(lon + 3, lat, 2.16),
        );
    }
    for (let lon = -180; lon < 180; lon += 30) {
      for (let lat = -90; lat < 90; lat += 3)
        positions.push(
          ...geographicPosition(lon, lat, 2.16),
          ...geographicPosition(lon, lat + 3, 2.16),
        );
    }
    return new Float32Array(positions);
  }, []);
  useFrame((_, dt) => {
    const p = control.progress;
    progress.value = ramp(1, 2, p);
    opacity.value = ramp(1, 1.12, p);
    const reveal = ramp(1.55, 1.98, p);
    if (group.current) {
      group.current.visible = p > 1;
      if (p > 1.9) angle.current += Math.min(dt, 0.05) * 0.14 * ramp(1.9, 2, p);
      group.current.rotation.y = angle.current * ramp(1.05, 1.95, p);
    }
    if (surface.current) {
      const material = surface.current.material as THREE.MeshBasicMaterial;
      material.opacity = reveal * 0.94;
      material.depthWrite = reveal > 0.9;
      surface.current.visible = reveal > 0;
    }
    if (lines.current)
      (lines.current.material as THREE.LineBasicMaterial).opacity =
        reveal * 0.6;
  }, -1);
  return (
    <group ref={group} name="GeographicGlobe" visible={false}>
      <mesh ref={surface} renderOrder={-1}>
        <sphereGeometry args={[2.12, 48, 32]} />
        <meshBasicMaterial
          color="#07162b"
          transparent
          opacity={0}
          depthWrite={false}
        />
      </mesh>
      <lineSegments ref={lines}>
        <bufferGeometry>
          <bufferAttribute attach="attributes-position" args={[contours, 3]} />
        </bufferGeometry>
        <lineBasicMaterial
          color="#6ba7dc"
          transparent
          opacity={0}
          depthWrite={false}
        />
      </lineSegments>
      <MorphPoints
        {...samples}
        progress={progress}
        opacity={opacity}
        size={(WORLD_WIDTH * 5) / CHART_WIDTH}
      />
    </group>
  );
}
