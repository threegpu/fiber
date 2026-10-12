import { Canvas } from "@react-native-three/fiber";
import { D3 } from "@react-native-three/d3";
import { useWindowDimensions } from "react-native";
import { drawBarChart } from "../lib/d3-examples/bar-chart";
import { fixedSizeCanvas } from "../lib/fixed-size-canvas";

export default function BarChartScene() {
  const width = Math.min(useWindowDimensions().width, 928);
  return (
    <Canvas flat style={{ ...fixedSizeCanvas, width, height: width * 500 / 928, backgroundColor: "white" }}>
      <color attach="background" args={["white"]} />
      <D3 width={928} height={500} draw={(svg) => { drawBarChart(svg); }} />
    </Canvas>
  );
}
