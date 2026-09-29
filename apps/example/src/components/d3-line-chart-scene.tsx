import { Canvas } from "@react-native-three/fiber";
import { D3 } from "@react-native-three/d3";
import { drawLineChart } from "../lib/d3-examples/line-chart";

export default function LineChartScene() {
  return (
    <Canvas flat style={{ width: 928, height: 500, backgroundColor: "white" }}>
      <color attach="background" args={["white"]} />
      <D3 width={928} height={500} draw={drawLineChart} />
    </Canvas>
  );
}

