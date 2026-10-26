import React, { useEffect, useRef, useState } from "react";
import { Platform, StyleSheet, Text, View } from "react-native";
import * as THREE from "three/webgpu";
import { Canvas, makeWebGPURenderer } from "@threegpu/fiber";
import { PerformanceHud, StatsProbe } from "./performance-hud";
import { NativeDrawObservation } from "./native-draw-observation";

// Repro harness for friction catalog #37: R3F's async configure() is
// re-entrant. A re-render of the Canvas owner while the async gl factory is
// pending re-enters the `if (!state.gl)` branch and invokes the factory a
// second time — two renderers share one canvas, and every frame fails GPU
// validation ("depth stencil attachment size does not match").
//
// The trigger is deterministic: the factory itself re-renders the owner
// right before `await init()`, guaranteeing a commit lands inside the init
// window (in the wild it's any sibling setState during init — catalog #40).
//
// PASS = "factory calls: 1" + green box on magenta. FAIL = 2 calls, and on
// unpatched R3F typically a background-only canvas + per-frame GPU errors.

let factoryCalls = 0;
let onFactoryStart: (() => void) | null = null;

function countInvocation() {
  factoryCalls += 1;
  console.log(`[reentrant] gl factory invocation #${factoryCalls}`);
  onFactoryStart?.();
}

// Web: R3F calls gl(defaultProps). Native: our Canvas calls gl(context, shim).
const glFactory =
  Platform.OS === "web"
    ? async (defaultProps: object) => {
        countInvocation();
        const renderer = new THREE.WebGPURenderer({
          antialias: true,
          ...defaultProps,
        });
        await renderer.init();
        return renderer;
      }
    : async (context: never, shim: never) => {
        countInvocation();
        return makeWebGPURenderer(context, shim);
      };

export default function ReentrantScene() {
  // Reset the module counter before the first configure of this mount.
  const armed = useRef(false);
  if (!armed.current) {
    armed.current = true;
    factoryCalls = 0;
  }

  // The bug trigger: re-render this owner while the factory is pending.
  const [, setBumped] = useState(false);
  useEffect(() => {
    onFactoryStart = () => setBumped(true);
    return () => {
      onFactoryStart = null;
    };
  }, []);

  const [calls, setCalls] = useState<number | null>(null);
  useEffect(() => {
    const timer = setTimeout(() => {
      setCalls(factoryCalls);
      console.log(
        `[reentrant] RESULT factoryCalls=${factoryCalls} ${factoryCalls === 1 ? "PASS" : "FAIL"}`,
      );
    }, 2500);
    return () => clearTimeout(timer);
  }, []);

  return (
    <PerformanceHud>
      <Canvas gl={glFactory as never} camera={{ position: [0, 0, 4] }}>
        <NativeDrawObservation label="reentrant" />
        <StatsProbe />
        <color attach="background" args={["#ff00aa"]} />
        <ambientLight intensity={0.6} />
        <directionalLight position={[3, 3, 3]} intensity={2} />
        <mesh>
          <boxGeometry args={[2, 2, 2]} />
          <meshStandardMaterial color="#00ff66" />
        </mesh>
      </Canvas>
      <View style={styles.hud} pointerEvents="none">
        <Text style={styles.hudText}>
          {calls == null
            ? "measuring…"
            : `factory calls: ${calls} — ${calls === 1 ? "PASS" : "FAIL"}`}
        </Text>
      </View>
    </PerformanceHud>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  hud: {
    position: "absolute",
    top: 60,
    left: 0,
    right: 0,
    alignItems: "center",
  },
  hudText: {
    color: "#ffffff",
    backgroundColor: "#000000aa",
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 8,
    fontSize: 16,
    fontWeight: "700",
  },
});
