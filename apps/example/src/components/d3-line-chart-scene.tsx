import { Canvas } from "@threegpu/fiber";
import { D3 } from "@threegpu/d3";
import { useWindowDimensions } from "react-native";
import { drawLineChart } from "../lib/d3-examples/line-chart";
import { fixedSizeCanvas } from "../lib/fixed-size-canvas";

export default function LineChartScene() {
  const width = Math.min(useWindowDimensions().width, 928);
  return (
    <Canvas flat style={{ ...fixedSizeCanvas, width, height: width * 500 / 928, backgroundColor: "white" }}>
      <color attach="background" args={["white"]} />
      <D3 width={928} height={500} draw={(svg) => { drawLineChart(svg); }} />
    </Canvas>
  );
}
