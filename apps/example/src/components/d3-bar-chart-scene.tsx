import { Canvas } from "@react-native-three/fiber";
import { D3 } from "@react-native-three/d3";
import { drawBarChart } from "../lib/d3-examples/bar-chart";

export default function BarChartScene() {
  return (
    <Canvas flat style={{ width: 928, height: 500, backgroundColor: "white" }}>
      <color attach="background" args={["white"]} />
      <D3 width={928} height={500} draw={drawBarChart} />
    </Canvas>
  );
}

