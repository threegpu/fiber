import { useRef, useState } from "react";
import type * as THREE from "three/webgpu";
import { useFrame } from "@react-three/fiber";
import { Canvas, useGLTF } from "@react-native-three/fiber";
import { PerformanceHud, StatsProbe } from "./performance-hud";

// "A Beautiful Game" © Ed Mackey / MaterialX Project, CC-BY 4.0 —
// KTX2(ETC1S) textures + Draco geometry in one GLB: both native decoders.
function ChessSet() {
  const { scene } = useGLTF("https://raw.githubusercontent.com/KhronosGroup/glTF-Sample-Assets/main/Models/ABeautifulGame/glTF-Binary/ABeautifulGame.glb");
  const ref = useRef<THREE.Group>(null!);
  useFrame((_state, delta) => (ref.current.rotation.y += delta * 0.3));
  return <primitive ref={ref} object={scene} scale={9} position={[0, 2.6, 0]} />;
}

const COLORS = [
  "red", "orange", "yellow", "green", "blue",
  "indigo", "violet", "pink", "cyan", "lime",
] as const;

interface Props {
  position: [number, number, number];
  colorIndex: number;
}

function Box({ position, colorIndex }: Props) {
  const ref = useRef<THREE.Mesh>(null!);
  const [index, setIndex] = useState(colorIndex);
  const [hovered, setHovered] = useState(false);
  useFrame((_state, delta) => (ref.current.rotation.x += delta));
  return (
    <mesh
      ref={ref}
      position={position}
      scale={hovered ? 1.2 : 1}
      onClick={(e) => {
        e.stopPropagation();
        setIndex((i) => (i + 1) % COLORS.length);
        console.log(`[events] click -> ${COLORS[(index + 1) % COLORS.length]}`);
      }}
      onPointerOver={() => setHovered(true)}
      onPointerOut={() => setHovered(false)}
    >
      <boxGeometry args={[1.2, 1.2, 1.2]} />
      <meshStandardMaterial color={COLORS[index]} />
    </mesh>
  );
}

const GRID: Array<[number, number, number]> = [];
for (let x = -2; x <= 2; x++) {
  for (let z = -2; z <= 2; z++) {
    GRID.push([x * 2, 0, z * 2]);
  }
}

export const Fiber = () => (
  <PerformanceHud>
  <Canvas
    camera={{ position: [0, 6, 9], fov: 55 }}
    onPointerMissed={() => console.log("[events] pointer missed")}
  >
    <StatsProbe />
    <ambientLight intensity={Math.PI / 2} />
    <spotLight position={[10, 10, 10]} angle={0.15} penumbra={1} decay={0} intensity={Math.PI} />
    <pointLight position={[-10, -10, -10]} decay={0} intensity={Math.PI} />
    {GRID.map((position, i) => (
      <Box key={i} position={position} colorIndex={i % COLORS.length} />
    ))}
    <ChessSet />
  </Canvas>
  </PerformanceHud>
);
export default Fiber;
