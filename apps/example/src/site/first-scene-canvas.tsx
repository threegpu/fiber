import { memo, useRef } from "react";
import { useFrame } from "@react-three/fiber";
import { Canvas, silenceDeprecatedThreeWarnings } from "@threegpu/fiber";
import { FirstSceneModel, type SceneControl } from "./first-scene-model";

silenceDeprecatedThreeWarnings();
function Ready({ onReady }: { onReady: () => void }) {
  const frames = useRef(0);
  useFrame(() => {
    if (++frames.current === 3) requestAnimationFrame(onReady);
  });
  return null;
}
// Controls mutate a stable object. They do not re-render the Canvas during async initialization.
const FirstSceneCanvas = memo(function FirstSceneCanvas({
  control,
  onReady,
}: {
  control: SceneControl;
  onReady: () => void;
}) {
  return (
    <Canvas
      camera={{ position: [4, 3, 6], fov: 38 }}
      dpr={[1, 1.5]}
      style={{ width: "100%", height: "100%" }}
    >
      <FirstSceneModel control={control} />
      <Ready onReady={onReady} />
    </Canvas>
  );
});
export default FirstSceneCanvas;
