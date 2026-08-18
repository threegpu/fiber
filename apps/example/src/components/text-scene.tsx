import React, { Suspense, useRef } from "react";
import * as THREE from "three/webgpu";
import { useFrame } from "@react-three/fiber";
import { Canvas, Text, type FontSource } from "@react-native-three/fiber";
import { PerformanceHud, StatsProbe } from "./performance-hud";

// Harness for the library <Text> (catalog #39: the WebGPU text path).
// Exercises layout (multi-line, kerning pairs, anchors), color/size props,
// and true-3D placement (the spinner). Font: A-Frame's Roboto MSDF build
// (Apache-2.0), baseline-relative yoffsets + inverted polarity — the
// component detects/handles both.

const roboto: FontSource = {
  data: require("../assets/Roboto-msdf.json"),
  atlas: require("../assets/Roboto-msdf.png"),
};

function Spinner() {
  const ref = useRef<THREE.Group>(null!);
  useFrame((_s, dt) => (ref.current.rotation.y += dt * 0.8));
  return (
    <group ref={ref} position={[0, -1.35, 0]}>
      <Text font={roboto} fontSize={0.42} color="#ffd54f">
        SPIN ME
      </Text>
    </group>
  );
}

export default function TextScene() {
  return (
    <PerformanceHud>
      <Suspense fallback={null}>
        <Canvas camera={{ position: [0, 0, 4] }}>
          <StatsProbe />
          <color attach="background" args={["#101018"]} />
        <Text font={roboto} fontSize={0.5} color="#00ff88" position={[0, 1.4, 0]}>
          {"The Vibe Coding\nGame Engine"}
        </Text>
        <Text font={roboto} fontSize={0.3} color="#ffffff" position={[0, 0.45, 0]}>
          {"AVATAR Type Wavy 3.. 2.. 1.. GO!"}
        </Text>
        <Text
          font={roboto}
          fontSize={0.16}
          color="#8ab4ff"
          position={[0, 0.05, 0]}
          letterSpacing={0.05}
        >
          {"kerning + letterSpacing + opacity"}
        </Text>
        <Text
          font={roboto}
          fontSize={0.16}
          color="#ff6b9d"
          opacity={0.55}
          position={[0, -0.25, 0]}
        >
          {"semi-transparent small text stays crisp"}
        </Text>
        <Text
          font={roboto}
          fontSize={0.2}
          color="#aefb2a"
          anchorX="left"
          position={[-3.1, -0.7, 0]}
        >
          {"anchorX=left"}
        </Text>
        <Text
          font={roboto}
          fontSize={0.2}
          color="#fb2aef"
          anchorX="right"
          position={[3.1, -0.7, 0]}
        >
          {"anchorX=right"}
        </Text>
        <Spinner />
        </Canvas>
      </Suspense>
    </PerformanceHud>
  );
}
