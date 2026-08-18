import { useRef } from "react";
import { StyleSheet, View } from "react-native";
import { useFrame } from "@react-three/fiber";
import * as THREE from "three/webgpu";
import { Canvas, Sky } from "@react-native-three/fiber";
import { Grass } from "@react-native-three/fiber/grass";
import { createWindBus } from "@react-native-three/fiber/wind";

const SUN: [number, number, number] = [40, 60, 25];
const WIND = createWindBus({ heading: 35, strength: 0.16, gustiness: 0.65, speed: 0.8 });

function OrbitRig() {
  const target = new THREE.Vector3(0, 0.5, 0);
  useFrame(({ camera, clock }, delta) => {
    const angle = clock.elapsedTime * 0.1;
    camera.position.set(Math.cos(angle) * 12, 4, Math.sin(angle) * 12);
    camera.lookAt(target);
    WIND.tick(delta);
  });
  return null;
}

export default function CpuGrassScene() {
  return (
    <View style={styles.root}>
      <Canvas camera={{ position: [12, 4, 0], fov: 48, near: 0.1, far: 100 }}>
        <color attach="background" args={["#91aec2"]} />
        <fog attach="fog" args={["#91aec2", 40, 75]} />
        <Sky sunPosition={SUN} environment />
        <directionalLight position={SUN} intensity={3} />
        <hemisphereLight args={["#d8ecff", "#26351f", 1.2]} />
        <OrbitRig />
        <Grass
          color="#7c9a4e"
          height={1}
          density={0.6}
          wind={WIND}
          areaSize={60}
          groundY={0}
        />
        <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, -0.01, 0]}>
          <planeGeometry args={[100, 100]} />
          <meshStandardMaterial color="#26351f" roughness={1} />
        </mesh>
      </Canvas>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
});
