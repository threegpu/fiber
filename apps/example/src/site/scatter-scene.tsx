import { drawDemoScatterplot } from "./scatter-chart";
import { useMemo } from "react";
import { useFrame, useThree } from "@react-three/fiber";
import { Canvas, silenceDeprecatedThreeWarnings } from "@threegpu/fiber";
import { D3, type GpuElement } from "@threegpu/d3";
import { scatterplotFont } from "../lib/d3-scatterplot-font";
import type { ScatterSettings } from "./scatter-data";

silenceDeprecatedThreeWarnings();
export type ScatterControl = {
  settings: ScatterSettings;
  revision: number;
  invalidate?: () => void;
};
type Props = { control: ScatterControl; onRendered: (count: number) => void };

function Chart({ control, onRendered }: Props) {
  const { size } = useThree();
  const chart = useMemo(
    () => ({ root: null as GpuElement | null, revision: -1, width: 0 }),
    [],
  );
  const draw = useMemo(
    () => (root: GpuElement) => {
      chart.root = root;
      return () => {
        chart.root = null;
      };
    },
    [chart],
  );
  useFrame(() => {
    if (
      !chart.root ||
      (chart.revision === control.revision && chart.width === size.width)
    )
      return;
    const count = drawDemoScatterplot(chart.root, control.settings, size.width);
    chart.revision = control.revision;
    chart.width = size.width;
    requestAnimationFrame(() => onRendered(count));
  }, -1);
  return <D3 width={928} height={600} font={scatterplotFont} draw={draw} />;
}

export default function ScatterScene(props: Props) {
  return (
    <Canvas
      flat
      frameloop="demand"
      onCreated={({ invalidate }) => {
        props.control.invalidate = invalidate;
      }}
      dpr={[1, 1.5]}
      style={{ width: "100%", height: "100%" }}
    >
      <color attach="background" args={["#0a111d"]} />
      <Chart {...props} />
    </Canvas>
  );
}
