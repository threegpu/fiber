import { Canvas } from "@react-native-three/fiber";
import { D3 } from "@react-native-three/d3";
import { drawScatterplot } from "../lib/d3-examples/scatterplot";
import { scatterplotFont } from "../lib/d3-scatterplot-font";

export default function ScatterplotScene() {
  return (
    <Canvas flat style={{ width: 928, height: 600, backgroundColor: "white" }}>
      <color attach="background" args={["white"]} />
      <D3 width={928} height={600} font={scatterplotFont} draw={(svg) => { drawScatterplot(svg); }} />
    </Canvas>
  );
}
