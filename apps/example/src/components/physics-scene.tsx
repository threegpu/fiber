import { useMemo, useRef } from "react";
import * as THREE from "three/webgpu";
import * as CANNON from "cannon-es";
import { useFrame } from "@react-three/fiber";
import { Canvas, Environment } from "@react-native-three/fiber";
import { PerformanceHud, StatsProbe } from "./performance-hud";

// M3 (weight) step 1 — prove cannon-es (pure JS, Hermes-safe, no workers)
// simulates through our stack. Boxes drop onto a floor and bounce, the world
// stepped in useFrame with a fixed timestep, three meshes synced from the
// bodies each frame. Hover craft comes next; this is the "physics runs on
// native" proof.

const COLORS = ["#ff5252", "#ffb300", "#00e5ff", "#69f0ae", "#e040fb", "#ff4081"];
const COUNT = 12;

function FallingBoxes() {
  const meshes = useRef<THREE.Mesh[]>([]);

  const { world, bodies } = useMemo(() => {
    const world = new CANNON.World({ gravity: new CANNON.Vec3(0, -9.82, 0) });
    world.defaultContactMaterial.restitution = 0.45;

    const ground = new CANNON.Body({ type: CANNON.Body.STATIC, shape: new CANNON.Plane() });
    ground.quaternion.setFromEuler(-Math.PI / 2, 0, 0);
    world.addBody(ground);

    const bodies: CANNON.Body[] = [];
    for (let i = 0; i < COUNT; i++) {
      const body = new CANNON.Body({
        mass: 1,
        shape: new CANNON.Box(new CANNON.Vec3(0.5, 0.5, 0.5)),
        position: new CANNON.Vec3(
          (Math.random() - 0.5) * 3,
          4 + i * 1.1,
          (Math.random() - 0.5) * 3,
        ),
      });
      body.angularVelocity.set(
        (Math.random() - 0.5) * 4,
        (Math.random() - 0.5) * 4,
        (Math.random() - 0.5) * 4,
      );
      world.addBody(body);
      bodies.push(body);
    }
    return { world, bodies };
  }, []);

  useFrame((_state, delta) => {
    // Fixed 1/60 timestep, cannon accumulates against the real frame delta and
    // runs up to 3 substeps to stay stable when frames are late.
    world.step(1 / 60, delta, 3);
    for (let i = 0; i < bodies.length; i++) {
      const mesh = meshes.current[i];
      if (mesh) {
        mesh.position.copy(bodies[i].position as unknown as THREE.Vector3);
        mesh.quaternion.copy(bodies[i].quaternion as unknown as THREE.Quaternion);
      }
    }
  });

  return (
    <>
      {bodies.map((_, i) => (
        <mesh key={i} ref={(el) => (meshes.current[i] = el!)}>
          <boxGeometry args={[1, 1, 1]} />
          <meshStandardMaterial color={COLORS[i % COLORS.length]} metalness={0.3} roughness={0.35} />
        </mesh>
      ))}
    </>
  );
}

export default function PhysicsScene() {
  return (
    <PerformanceHud>
    <Canvas camera={{ position: [0, 5, 12], fov: 50 }}>
      <StatsProbe />
      <Environment files={require("../assets/venice_sunset_1k.hdr")} background />
      {/* Visible floor the boxes land on (matches the cannon ground plane). */}
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, 0, 0]}>
        <planeGeometry args={[40, 40]} />
        <meshStandardMaterial color="#334" metalness={0.1} roughness={0.8} />
      </mesh>
      <FallingBoxes />
    </Canvas>
    </PerformanceHud>
  );
}
