import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Platform, Pressable, StyleSheet, Text as RNText, View } from "react-native";
import * as THREE from "three/webgpu";
import { useFrame, type ThreeEvent } from "@react-three/fiber";
import { Canvas } from "@react-native-three/fiber";
import { PerformanceHud, StatsProbe } from "./performance-hud";
import { NoiseProvider } from "@react-native-three/fiber/terrain";
import {
  AIR,
  DensityVoxelProvider,
  VoxelEditStore,
  VoxelWorld,
} from "@react-native-three/fiber/voxels";

// Voxel world you can CHANGE — the Galactic verb (docs/galactic-design.md):
// mining and terraforming are the same operation, a voxel edit over the
// seeded world. ⛏ tap a block to mine it, 🧱 tap a face to place against
// it, ⏸ parks the tour so you can work. A/D steer, W/S speed on web.

const CHUNK = 32;
const heightField = new NoiseProvider(18, 0.012, 4, true);
const provider = new DensityVoxelProvider(heightField);
const edits = new VoxelEditStore(CHUNK);

const FOCUS = { x: 0, z: 0, speed: 40, dist: 0 };
const MODE = { tool: "mine" as "mine" | "place", flying: true };

// ── Persistence: the world remembers across launches ───────────────────────
// Native: a JSON file in the app's documents dir. Web: localStorage. The
// serialized form is the store's diff map — the "seed + diffs" save model.
const SAVE_KEY = "voxel-world-edits-v1";

async function loadEdits(): Promise<void> {
  try {
    if (Platform.OS === "web") {
      const json = window.localStorage.getItem(SAVE_KEY);
      if (json) edits.deserialize(json);
      return;
    }
    const FileSystem = require("expo-file-system/legacy");
    const path = `${FileSystem.documentDirectory}${SAVE_KEY}.json`;
    const info = await FileSystem.getInfoAsync(path);
    if (info.exists) edits.deserialize(await FileSystem.readAsStringAsync(path));
  } catch (err) {
    console.warn("[voxel] load failed", err);
  }
}

let saveTimer: ReturnType<typeof setTimeout> | null = null;
function saveEditsSoon(): void {
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(async () => {
    try {
      const json = edits.serialize();
      if (Platform.OS === "web") {
        window.localStorage.setItem(SAVE_KEY, json);
        return;
      }
      const FileSystem = require("expo-file-system/legacy");
      await FileSystem.writeAsStringAsync(
        `${FileSystem.documentDirectory}${SAVE_KEY}.json`,
        json,
      );
    } catch (err) {
      console.warn("[voxel] save failed", err);
    }
  }, 800);
}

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
    const parked = !MODE.flying;
    const turn = steer.current !== 0 ? steer.current : parked ? 0 : Math.sin(t * 0.09) * 0.3;
    yaw.current += turn * 0.6 * dt;
    const targetSpeed = parked
      ? 0
      : THREE.MathUtils.clamp(FOCUS.speed + throttle.current * 30 * dt, 10, 120);
    FOCUS.speed = parked
      ? THREE.MathUtils.lerp(FOCUS.speed, 0, 1 - Math.exp(-4 * dt))
      : targetSpeed;

    const dirX = Math.sin(yaw.current);
    const dirZ = Math.cos(yaw.current);
    pos.current.x += dirX * FOCUS.speed * dt;
    pos.current.z += dirZ * FOCUS.speed * dt;
    FOCUS.dist += FOCUS.speed * dt;

    const ground = Math.max(
      heightField.heightAt(pos.current.x, pos.current.z),
      heightField.heightAt(pos.current.x + dirX * 30, pos.current.z + dirZ * 30),
      heightField.heightAt(pos.current.x + dirX * 60, pos.current.z + dirZ * 60),
    );
    const targetY = ground + 24;
    const rate = targetY > pos.current.y ? 6 : 1.5;
    pos.current.y = THREE.MathUtils.lerp(pos.current.y, targetY, 1 - Math.exp(-rate * dt));

    camera.position.copy(pos.current);
    const aheadX = pos.current.x + dirX * 60;
    const aheadZ = pos.current.z + dirZ * 60;
    lookAt.set(aheadX, heightField.heightAt(aheadX, aheadZ) + 4, aheadZ);
    camera.lookAt(lookAt);

    FOCUS.x = pos.current.x;
    FOCUS.z = pos.current.z;
  });

  return null;
}

/** Dev hook: mine/place at a screen fraction without going through DOM
 * events — `__voxelPick(0.5, 0.66)` from the console. Exercises the same
 * raycast + voxel math as the pointer path. */
function PickDebug({ onPick }: { onPick: (point: THREE.Vector3, normal: THREE.Vector3) => void }) {
  const raycaster = useMemo(() => new THREE.Raycaster(), []);
  useFrame(({ camera, scene, pointer: _p }) => {
    const g = globalThis as Record<string, unknown>;
    if (!g.__voxelPickQueue) g.__voxelPickQueue = [];
    if (!g.__voxelPick) {
      g.__voxelPick = (fx: number, fy: number) =>
        (g.__voxelPickQueue as Array<[number, number]>).push([fx, fy]);
    }
    const queue = g.__voxelPickQueue as Array<[number, number]>;
    while (queue.length) {
      const [fx, fy] = queue.shift()!;
      raycaster.setFromCamera(new THREE.Vector2(fx * 2 - 1, -(fy * 2 - 1)), camera);
      const hits = raycaster.intersectObjects(scene.children, false);
      const hit = hits.find((h) => (h.object as THREE.Mesh).isMesh && h.face);
      if (hit && hit.face) onPick(hit.point, hit.face.normal);
    }
  });
  return null;
}

function Hud() {
  const [stats, setStats] = useState({ dist: 0, speed: 0, fps: 0, blocks: 0 });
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
      setStats({ dist: FOCUS.dist, speed: FOCUS.speed, fps, blocks: edits.size });
    }, 500);
    return () => {
      clearInterval(timer);
      cancelAnimationFrame(raf);
    };
  }, []);
  return (
    <View style={styles.hud} pointerEvents="none">
      <RNText style={styles.hudText}>
        {`${(stats.dist / 1000).toFixed(2)} km   ${stats.speed.toFixed(0)} m/s   ${stats.fps} fps   ✎ ${stats.blocks}`}
      </RNText>
    </View>
  );
}

function Toolbar() {
  const [, bump] = useState(0);
  const refresh = () => bump((n) => n + 1);
  const button = (label: string, active: boolean, onPress: () => void) => (
    <Pressable
      onPress={() => {
        onPress();
        refresh();
      }}
      style={[styles.button, active && styles.buttonActive]}
    >
      <RNText style={styles.buttonText}>{label}</RNText>
    </Pressable>
  );
  return (
    <View style={styles.toolbar}>
      {button("⛏ Mine", MODE.tool === "mine", () => (MODE.tool = "mine"))}
      {button("🧱 Place", MODE.tool === "place", () => (MODE.tool = "place"))}
      {button(MODE.flying ? "⏸ Park" : "▶ Fly", false, () => (MODE.flying = !MODE.flying))}
    </View>
  );
}

export default function VoxelScene() {
  // Step half a voxel INTO the block to mine it, OUT of the face to place
  // against it, then snap to the voxel lattice.
  const applyEdit = useCallback((point: THREE.Vector3, normal: THREE.Vector3) => {
    const dir = MODE.tool === "mine" ? -0.5 : 0.5;
    const x = Math.floor(point.x + normal.x * dir);
    const y = Math.floor(point.y + normal.y * dir);
    const z = Math.floor(point.z + normal.z * dir);
    edits.set(x, y, z, MODE.tool === "mine" ? AIR : 3);
    saveEditsSoon();
  }, []);

  useEffect(() => {
    void loadEdits();
  }, []);

  const onVoxelPointerDown = useCallback(
    (e: ThreeEvent<PointerEvent>) => {
      e.stopPropagation();
      if (e.face) applyEdit(e.point, e.face.normal);
    },
    [applyEdit],
  );

  return (
    <PerformanceHud>
      <Canvas camera={{ position: [0, 40, 0], far: 800 }}>
        <StatsProbe />
        <color attach="background" args={["#a8cbe8"]} />
        <fog attach="fog" args={["#a8cbe8", 160, 400]} />
        <ambientLight intensity={0.6} />
        <directionalLight position={[80, 140, 40]} intensity={1.8} />
        <FlyRig />
        <PickDebug onPick={applyEdit} />
        <VoxelWorld
          provider={provider}
          getFocus={() => FOCUS}
          chunkSize={CHUNK}
          radius={6}
          edits={edits}
          onVoxelPointerDown={onVoxelPointerDown}
        />
      </Canvas>
      <Hud />
      <Toolbar />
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
  toolbar: {
    position: "absolute",
    bottom: 36,
    left: 0,
    right: 0,
    flexDirection: "row",
    justifyContent: "center",
    gap: 12,
  },
  button: {
    backgroundColor: "#00000088",
    paddingHorizontal: 18,
    paddingVertical: 12,
    borderRadius: 10,
    borderWidth: 2,
    borderColor: "transparent",
  },
  buttonActive: { borderColor: "#37ff7a", backgroundColor: "#0a3d1faa" },
  buttonText: { color: "#ffffff", fontSize: 16, fontWeight: "700" },
});
