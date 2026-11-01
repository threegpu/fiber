import { useRef } from "react";
import { useFrame } from "@react-three/fiber";
import type { Mesh, MeshStandardMaterial } from "three";

export type SceneControl = { color: string; rotating: boolean; angle: number };

/** The same scene component runs inside the web and native Canvas. */
export function FirstSceneModel({ control }: { control: SceneControl }) {
  const mesh = useRef<Mesh>(null);
  const material = useRef<MeshStandardMaterial>(null);
  const rotation = useRef(0);
  useFrame((_, delta) => {
    if (!mesh.current || !material.current) return;
    if (control.rotating) rotation.current += Math.min(delta, 0.05) * 0.45;
    mesh.current.rotation.set(
      0.3,
      rotation.current + (control.angle * Math.PI) / 180,
      0.15,
    );
    material.current.color.set(control.color);
  });
  return (
    <>
      <color attach="background" args={["#0a111d"]} />
      <ambientLight intensity={0.7} />
      <directionalLight position={[3, 5, 4]} intensity={3} color="#c6ecff" />
      <directionalLight position={[-4, 1, -3]} intensity={2} color="#a490ff" />
      <mesh ref={mesh} position={[0, 0.3, 0]}>
        <boxGeometry args={[1.65, 1.65, 1.65]} />
        <meshStandardMaterial
          ref={material}
          color={control.color}
          roughness={0.3}
          metalness={0.25}
        />
      </mesh>
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, -1.05, 0]}>
        <circleGeometry args={[2.15, 96]} />
        <meshStandardMaterial
          color="#192a40"
          roughness={0.65}
          metalness={0.3}
        />
      </mesh>
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, -1.04, 0]}>
        <ringGeometry args={[2.12, 2.15, 96]} />
        <meshBasicMaterial color="#4b8bba" />
      </mesh>
    </>
  );
}
