import { useCallback, useRef, useState } from "react";
import { Button, Text, View } from "react-native";
import { Link } from "expo-router";
import { NativeDocument } from "./native-document";
import Scene from "./first-scene-canvas";
import type { SceneControl } from "./first-scene-model";
export default function FirstScenePage() {
  const control = useRef<SceneControl>({
    color: "#59d7f5",
    rotating: false,
    angle: 25,
  });
  const [ready, setReady] = useState(false);
  const onReady = useCallback(() => setReady(true), []);
  return (
    <NativeDocument title="Your first 3D scene">
      <Text style={{ color: "#a7bad4" }}>
        The same scene component as the web example.
      </Text>
      <View style={{ height: 350 }}>
        <Scene control={control.current} onReady={onReady} />
      </View>
      <Text style={{ color: "#a7bad4" }}>
        {ready ? "Scene running" : "Starting WebGPU…"}
      </Text>
      <Button
        title="Rotate / pause"
        onPress={() => {
          control.current.rotating = !control.current.rotating;
        }}
      />
      <Button
        title="Change material"
        onPress={() => {
          control.current.color =
            control.current.color === "#59d7f5" ? "#ff8a70" : "#59d7f5";
        }}
      />
      <Link href="/docs/first-scene" style={{ color: "#9ce7f3" }}>
        Read the guide →
      </Link>
    </NativeDocument>
  );
}
