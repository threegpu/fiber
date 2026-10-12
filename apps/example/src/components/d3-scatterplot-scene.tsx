import { Canvas } from "@react-native-three/fiber";
import { D3 } from "@react-native-three/d3";
import { useWindowDimensions } from "react-native";
import { drawScatterplot } from "../lib/d3-examples/scatterplot";
import { fixedSizeCanvas } from "../lib/fixed-size-canvas";
import { scatterplotFont } from "../lib/d3-scatterplot-font";

export default function ScatterplotScene() {
  const width = Math.min(useWindowDimensions().width, 928);
  return (
    <Canvas flat style={{ ...fixedSizeCanvas, width, height: width * 600 / 928, backgroundColor: "white" }}>
      <color attach="background" args={["white"]} />
      <D3 width={928} height={600} font={scatterplotFont} draw={(svg) => { drawScatterplot(svg); }} />
    </Canvas>
  );
}
