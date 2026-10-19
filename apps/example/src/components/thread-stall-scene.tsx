import React, { useEffect, useRef, useState } from "react";
import { Platform, Pressable, Share, StyleSheet, Text, View } from "react-native";
import { useFrame, useThree } from "@react-three/fiber";
import type * as THREE from "three/webgpu";
import { Canvas } from "@threegpu/fiber";
import { PerformanceHud, StatsProbe } from "./performance-hud";
import { useTopClearance } from "../lib/phone-layout";
import { clear, createRecorder, recordPresent, report, setStall, stall, summarize, type Recorder, type Summary } from "./thread-stall";

// gpu-motion M1a: the red test for off-JS-thread rendering. "JS stall" holds
// the JS thread for STALL_MS every second. Our Canvas renders from the JS
// thread (r3f's frame loop), so today its cube freezes for each stall. When
// the library can present from another thread, this route goes green.
//
// Evidence comes from a RELEASE build on a named device. Chrome and dev builds
// are correctness only; the report says which build it came from (meta.dev).
const STALL_MS = 200;
const STALL_EVERY_MS = 1000;

/** Stamps each screen frame right after Canvas's present(). Canvas's output
 * owner replaces renderer.render and presents inside it, so wrapping the
 * owner's render from inside the scene times the present, not the command
 * submission. A measuring tool for this route only; restored on unmount. */
function PresentProbe({ rec }: { rec: Recorder }) {
  const gl = useThree((s) => s.gl) as unknown as THREE.WebGPURenderer;
  useEffect(() => {
    const owned = gl.render;
    const probe: typeof gl.render = function (scene, camera) {
      const toScreen = gl.getRenderTarget() === null;
      const result = owned.call(gl, scene, camera);
      if (toScreen) recordPresent(rec, performance.now());
      return result;
    };
    gl.render = probe;
    return () => {
      if (gl.render === probe) gl.render = owned;
    };
  }, [gl, rec]);
  return null;
}

function SpinningCube() {
  const mesh = useRef<THREE.Mesh>(null);
  useFrame((_, dt) => {
    if (!mesh.current) return;
    mesh.current.rotation.x += dt * 0.7;
    mesh.current.rotation.y += dt;
  });
  return (
    <mesh ref={mesh}>
      <boxGeometry args={[1.6, 1.6, 1.6]} />
      <meshStandardMaterial color="#4caf50" />
    </mesh>
  );
}

function BackendProbe({ backend }: { backend: React.RefObject<string> }) {
  const gl = useThree((s) => s.gl) as unknown as THREE.WebGPURenderer;
  useEffect(() => {
    backend.current = "isWebGPUBackend" in gl.backend ? "WebGPU" : "other";
  }, [gl, backend]);
  return null;
}

function fmt(s: Summary) {
  if (s.n === 0) return "no frames yet";
  return `p50 ${s.p50!.toFixed(1)}  p95 ${s.p95!.toFixed(1)}  max ${s.max!.toFixed(1)} ms  (n ${s.n})`;
}

/** Owns the toggle and readout state, so neither re-renders the Canvas owner. */
function Controls({ rec, backend }: { rec: Recorder; backend: React.RefObject<string> }) {
  const top = useTopClearance();
  const [on, setOn] = useState(false);
  const [, tick] = useState(0);

  useEffect(() => {
    const id = setInterval(() => {
      if (rec.mode === "on") stall(rec, STALL_MS);
    }, STALL_EVERY_MS);
    return () => clearInterval(id);
  }, [rec]);

  useEffect(() => {
    const id = setInterval(() => tick((n) => n + 1), 500);
    return () => clearInterval(id);
  }, []);

  const toggle = () => {
    setStall(rec, !on);
    setOn(!on);
  };
  const share = () => {
    const r = report(rec, { platform: Platform.OS, version: Platform.Version, dev: __DEV__, backend: backend.current });
    Share.share({ message: JSON.stringify(r) }).catch((e) => console.warn("[thread-stall] share failed", e));
  };
  const stalls = rec.stalls.length;

  return (
    <View style={[s.panel, { top }]}>
      <Text style={s.title}>Panel A: our Canvas (JS thread)</Text>
      <Text testID="thread-stall-off" style={s.line}>{`stall off  ${fmt(summarize(rec.intervals.off))}`}</Text>
      <Text testID="thread-stall-on" style={s.line}>{`stall on   ${fmt(summarize(rec.intervals.on))}`}</Text>
      <Text style={s.meta}>{`${stalls} stall(s) of ${STALL_MS} ms ran${__DEV__ ? "  ·  DEV BUILD, not evidence" : ""}`}</Text>
      <View style={s.row}>
        <Pressable testID="thread-stall-toggle" style={[s.button, on && s.buttonOn]} onPress={toggle}>
          <Text style={s.buttonText}>{on ? "JS stall: ON" : "JS stall: off"}</Text>
        </Pressable>
        <Pressable style={s.button} onPress={() => clear(rec)}>
          <Text style={s.buttonText}>Clear</Text>
        </Pressable>
        <Pressable style={s.button} onPress={share}>
          <Text style={s.buttonText}>Share samples</Text>
        </Pressable>
      </View>
    </View>
  );
}

export default function ThreadStallScene() {
  const [rec] = useState(createRecorder);
  const backend = useRef("unknown");

  return (
    <PerformanceHud>
      <Canvas camera={{ position: [0, 0, 4] }}>
        <StatsProbe />
        <PresentProbe rec={rec} />
        <BackendProbe backend={backend} />
        <color attach="background" args={["#101418"]} />
        <ambientLight intensity={0.6} />
        <directionalLight position={[3, 3, 3]} intensity={2} />
        <SpinningCube />
      </Canvas>
      <Controls rec={rec} backend={backend} />
    </PerformanceHud>
  );
}

const s = StyleSheet.create({
  panel: {
    position: "absolute",
    left: 8,
    right: 8,
    backgroundColor: "#000000bb",
    borderRadius: 8,
    padding: 10,
    gap: 4,
  },
  title: { color: "#fff", fontSize: 14, fontWeight: "700" },
  line: { color: "#ccc", fontSize: 12, fontVariant: ["tabular-nums"] },
  meta: { color: "#999", fontSize: 11 },
  row: { flexDirection: "row", gap: 8, marginTop: 6, flexWrap: "wrap" },
  button: { backgroundColor: "#333", borderRadius: 6, paddingHorizontal: 10, paddingVertical: 6 },
  buttonOn: { backgroundColor: "#b71c1c" },
  buttonText: { color: "#fff", fontSize: 13, fontWeight: "600" },
});
