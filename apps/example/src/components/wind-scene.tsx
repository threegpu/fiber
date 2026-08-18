import { useMemo, useRef, useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import * as THREE from "three/webgpu";
import { useFrame } from "@react-three/fiber";
import { Canvas, Sky } from "@react-native-three/fiber";
import { Grass } from "@react-native-three/fiber/grass";
import { createWindBus, type WindConfig } from "@react-native-three/fiber/wind";
import { PerformanceHud, StatsProbe } from "./performance-hud";

const SUN: [number, number, number] = [40, 60, 25];

function WindGrassField({ config }: { config: WindConfig }) {
  const wind = useMemo(() => createWindBus(config), [config]);

  useFrame(({ camera }, delta) => {
    camera.position.set(0, 3.5, 9);
    camera.lookAt(0, 0.5, 0);
    wind.tick(delta);
  });

  return (
    <Grass
      color="#7c9a4e"
      height={1.2}
      density={0.5}
      wind={wind}
      areaSize={40}
      groundY={0}
    />
  );
}

export default function WindScene() {
  const [strength, setStrength] = useState(0);

  const config = useMemo<WindConfig>(
    () => ({ heading: 45, strength, gustiness: 0.7, speed: 1 }),
    [strength],
  );

  return (
    <PerformanceHud>
      <Canvas camera={{ position: [0, 3.5, 9], fov: 48, near: 0.1, far: 80 }}>
        <StatsProbe />
        <color attach="background" args={["#91aec2"]} />
        <fog attach="fog" args={["#91aec2", 30, 60]} />
        <Sky sunPosition={SUN} environment />
        <directionalLight position={SUN} intensity={3} />
        <hemisphereLight args={["#d8ecff", "#26351f", 1.2]} />
        <WindGrassField key={strength} config={config} />
        <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, -0.01, 0]}>
          <planeGeometry args={[80, 80]} />
          <meshStandardMaterial color="#26351f" roughness={1} />
        </mesh>
      </Canvas>
      <View style={styles.hud}>
        <Text style={styles.hudText}>
          {`Wind strength: ${strength.toFixed(1)}`}
        </Text>
        <View style={styles.buttons}>
          {[0, 0.1, 0.3, 0.6, 1.0].map((s) => (
            <Text
              key={s}
              style={[styles.btn, strength === s && styles.btnActive]}
              onPress={() => setStrength(s)}
            >
              {s === 0 ? "Calm" : s.toFixed(1)}
            </Text>
          ))}
        </View>
      </View>
    </PerformanceHud>
  );
}

const styles = StyleSheet.create({
  hud: {
    position: "absolute",
    bottom: 40,
    left: 0,
    right: 0,
    alignItems: "center",
    gap: 8,
  },
  hudText: {
    color: "#ffffff",
    backgroundColor: "#00000099",
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 8,
    fontSize: 14,
    fontWeight: "600",
  },
  buttons: { flexDirection: "row", gap: 8 },
  btn: {
    color: "#ffffff",
    backgroundColor: "#00000066",
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 6,
    fontSize: 14,
  },
  btnActive: { backgroundColor: "#2e7d32" },
});
