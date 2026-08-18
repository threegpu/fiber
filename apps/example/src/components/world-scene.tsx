import React, { useEffect, useMemo, useRef, useState } from "react";
import { Platform, StyleSheet, Text as RNText, View } from "react-native";
import * as THREE from "three/webgpu";
import { useFrame } from "@react-three/fiber";
import { Canvas } from "@react-native-three/fiber";
import { PerformanceHud, StatsProbe } from "./performance-hud";
import {
  ChunkedTerrain,
  NoiseProvider,
  quantileHeight,
} from "@react-native-three/fiber/terrain";
import { Water } from "./water";

// Chunk streaming harness: an endless flight across a provider that never
// runs out. The rig auto-tours (gentle weaving) so the same route verifies
// hands-free on the sim; on web A/D steer and W/S change speed. No shadows —
// keeps the route sim-judgeable (catalog #29). Fog hides rim pop-in.

const provider = new NoiseProvider(14, 0.008, 5, true);
const WATER_LEVEL = quantileHeight(provider, 512, 0.35);

const FOCUS = { x: 0, z: 0, speed: 55, dist: 0 };

function FlyRig() {
  const yaw = useRef(0);
  const steer = useRef(0);
  const throttle = useRef(0);
  const pos = useRef(new THREE.Vector3(0, 40, 0));
  const lookAt = useMemo(() => new THREE.Vector3(), []);

  useEffect(() => {
    if (Platform.OS !== "web") return;
    const down = (e: KeyboardEvent) => {
      if (e.key === "a") steer.current = 1;
      if (e.key === "d") steer.current = -1;
      if (e.key === "w") throttle.current = 1;
      if (e.key === "s") throttle.current = -1;
    };
    const up = (e: KeyboardEvent) => {
      if (e.key === "a" || e.key === "d") steer.current = 0;
      if (e.key === "w" || e.key === "s") throttle.current = 0;
    };
    window.addEventListener("keydown", down);
    window.addEventListener("keyup", up);
    return () => {
      window.removeEventListener("keydown", down);
      window.removeEventListener("keyup", up);
    };
  }, []);

  useFrame(({ camera, clock }, dt) => {
    const t = clock.elapsedTime;
    // Auto-tour weave unless the pilot steers.
    const turn = steer.current !== 0 ? steer.current : Math.sin(t * 0.11) * 0.35;
    yaw.current += turn * 0.7 * dt;
    FOCUS.speed = THREE.MathUtils.clamp(FOCUS.speed + throttle.current * 40 * dt, 15, 140);

    const dirX = Math.sin(yaw.current);
    const dirZ = Math.cos(yaw.current);
    pos.current.x += dirX * FOCUS.speed * dt;
    pos.current.z += dirZ * FOCUS.speed * dt;
    FOCUS.dist += FOCUS.speed * dt;

    // Hug the terrain from a hover height, reading the ground AHEAD too so
    // rising ridges lift the camera before it plows into them. Rise fast,
    // settle slow.
    const ground = Math.max(
      provider.heightAt(pos.current.x, pos.current.z),
      provider.heightAt(pos.current.x + dirX * 30, pos.current.z + dirZ * 30),
      provider.heightAt(pos.current.x + dirX * 60, pos.current.z + dirZ * 60),
    );
    const targetY = Math.max(ground, WATER_LEVEL) + 22;
    const rate = targetY > pos.current.y ? 6 : 1.5;
    pos.current.y = THREE.MathUtils.lerp(pos.current.y, targetY, 1 - Math.exp(-rate * dt));

    camera.position.copy(pos.current);
    const aheadX = pos.current.x + dirX * 60;
    const aheadZ = pos.current.z + dirZ * 60;
    lookAt.set(aheadX, Math.max(provider.heightAt(aheadX, aheadZ), WATER_LEVEL) + 6, aheadZ);
    camera.lookAt(lookAt);

    FOCUS.x = pos.current.x;
    FOCUS.z = pos.current.z;
  });

  return null;
}

function Hud() {
  const [stats, setStats] = useState({ dist: 0, speed: 0, fps: 0 });
  useEffect(() => {
    let frames = 0;
    let last = performance.now();
    let raf = 0;
    const tick = () => {
      frames++;
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    const timer = setInterval(() => {
      const now = performance.now();
      const fps = Math.round((frames * 1000) / (now - last));
      frames = 0;
      last = now;
      setStats({ dist: FOCUS.dist, speed: FOCUS.speed, fps });
    }, 500);
    return () => {
      clearInterval(timer);
      cancelAnimationFrame(raf);
    };
  }, []);
  return (
    <View style={styles.hud} pointerEvents="none">
      <RNText style={styles.hudText}>
        {`${(stats.dist / 1000).toFixed(2)} km flown   ${stats.speed.toFixed(0)} m/s   ${stats.fps} fps`}
      </RNText>
    </View>
  );
}

export default function WorldScene() {
  return (
    <PerformanceHud>
      <Canvas camera={{ position: [0, 40, 0], far: 900 }}>
        <StatsProbe />
        <color attach="background" args={["#bcd6e8"]} />
        <fog attach="fog" args={["#bcd6e8", 180, 470]} />
        <ambientLight intensity={0.55} />
        <directionalLight position={[120, 180, 60]} intensity={2.2} />
        <FlyRig />
        <ChunkedTerrain
          provider={provider}
          getFocus={() => FOCUS}
          chunkSize={128}
          segments={64}
          radius={4}
          waterLevel={WATER_LEVEL}
        />
        {/* Fixed extent covers the tour range; a focus-following water plane
            is a later polish item (pattern would visibly slide if we move it). */}
        <Water level={WATER_LEVEL} size={2600} />
      </Canvas>
      <Hud />
    </PerformanceHud>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  hud: { position: "absolute", top: 40, left: 0, right: 0, alignItems: "center" },
  hudText: {
    color: "#ffffff",
    backgroundColor: "#00000088",
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 8,
    fontSize: 14,
    fontWeight: "600",
    fontVariant: ["tabular-nums"],
  },
});
