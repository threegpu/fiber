import { useEffect, useRef, type CSSProperties } from "react";
import { useLocalSearchParams } from "expo-router";
import { Platform, Text } from "react-native";
import { useFrame } from "@react-three/fiber";
import { Canvas } from "@react-native-three/fiber";
import { D3 } from "@react-native-three/d3";
import { scatterplotFont } from "../lib/d3-scatterplot-font";
import { gpuTextBounds, svgTextBounds, isolateTwinLayer, type TwinLayer, type TwinTextBounds } from "../lib/d3-twin-text";
import {
  drawTwinFixture,
  exampleSize,
  TWIN_HEIGHT,
  TWIN_WIDTH,
  twinFixture,
  type TwinFixtureName,
} from "../lib/d3-twin-fixtures";

type TwinTarget = "svg" | "gpu";

function readTarget(value: string | string[] | undefined): TwinTarget {
  return value === "svg" ? "svg" : "gpu";
}

function SvgTwin({ fixture, layer }: { fixture: TwinFixtureName; layer: TwinLayer }) {
  const host = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const container = host.current;
    if (!container) return;
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("width", String(TWIN_WIDTH));
    svg.setAttribute("height", String(TWIN_HEIGHT));
    svg.setAttribute("viewBox", `0 0 ${TWIN_WIDTH} ${TWIN_HEIGHT}`);
    svg.style.display = "block";
    svg.style.background = "white";
    container.replaceChildren(svg);
    drawTwinFixture(fixture, svg);
    // Draws may set root dimensions or height:auto. Both surfaces use the capture viewport.
    svg.setAttribute("width", String(TWIN_WIDTH));
    svg.setAttribute("height", String(TWIN_HEIGHT));
    svg.style.width = `${TWIN_WIDTH}px`;
    svg.style.height = `${TWIN_HEIGHT}px`;
    window.__d3TwinTextBounds = svgTextBounds(svg, container);
    isolateTwinLayer(svg, layer);
    window.__d3TwinReady = true;
    return () => {
      window.__d3TwinReady = false;
      container.replaceChildren();
    };
  }, [fixture, layer]);

  return <div ref={host} style={captureStyle} />;
}

function ReadySignal() {
  const frames = useRef(0);

  useFrame(() => {
    frames.current++;
    if (frames.current > 2) window.__d3TwinReady = true;
  });
  return null;
}

function GpuTwin({ fixture, layer }: { fixture: TwinFixtureName; layer: TwinLayer }) {
  const size = exampleSize(fixture);
  useEffect(() => {
    window.__d3TwinReady = false;
  }, [fixture]);

  return (
    <Canvas
      flat
      dpr={[1, 1]}
      style={canvasStyle}
    >
      <color attach="background" args={["white"]} />
      <D3 width={size.width} height={size.height} font={fixture === "scatterplot" ? scatterplotFont : undefined} draw={(svg) => {
        drawTwinFixture(fixture, svg);
        window.__d3TwinTextBounds = gpuTextBounds(svg, fixture, TWIN_WIDTH, TWIN_HEIGHT);
        isolateTwinLayer(svg, layer);
      }} />
      <ReadySignal />
    </Canvas>
  );
}

const captureStyle: CSSProperties = { width: TWIN_WIDTH, height: TWIN_HEIGHT, minWidth: TWIN_WIDTH, minHeight: TWIN_HEIGHT, display: "block", background: "white" };
const canvasStyle = { width: TWIN_WIDTH, height: TWIN_HEIGHT, backgroundColor: "white" } as const;

declare global {
  interface Window {
    __d3TwinReady?: boolean;
    __d3TwinTextBounds?: TwinTextBounds[];
  }
}

export default function D3TwinRoute() {
  const { fixture: fixtureParameter, target: targetParameter, layer: layerParameter } = useLocalSearchParams<{
    fixture?: string | string[];
    target?: string | string[];
    layer?: string;
  }>();
  const fixture = twinFixture(Array.isArray(fixtureParameter) ? fixtureParameter[0] : fixtureParameter);
  const target = readTarget(targetParameter);
  const layer: TwinLayer = layerParameter === "text" || layerParameter === "geometry" ? layerParameter : "all";

  if (Platform.OS !== "web") return <Text>D3 twin rendering is web-only.</Text>;

  return (
    <div id="d3-twin-capture" style={captureStyle}>
      {target === "svg" ? <SvgTwin fixture={fixture} layer={layer} /> : <GpuTwin fixture={fixture} layer={layer} />}
    </div>
  );
}
