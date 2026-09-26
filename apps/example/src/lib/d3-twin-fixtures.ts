import { select } from "d3-selection";
import type { GpuElement } from "@react-native-three/d3";

export const TWIN_WIDTH = 400;
export const TWIN_HEIGHT = 300;

export type TwinFixtureName = "circles" | "circles-shifted";
type CircleDatum = { id: string; cx: number; cy: number; r: number; fill: string };
type TwinRoot = Element | GpuElement;

const CIRCLES: CircleDatum[] = [
  { id: "red", cx: 72, cy: 68, r: 31, fill: "#ef4444" },
  { id: "blue", cx: 194, cy: 151, r: 48, fill: "#2563eb" },
  { id: "green", cx: 326, cy: 214, r: 22, fill: "#16a34a" },
];

const CIRCLES_SHIFTED: CircleDatum[] = CIRCLES.map((circle) =>
  circle.id === "blue" ? { ...circle, cx: circle.cx + 1 } : circle,
);

export function twinFixture(name: string | undefined): TwinFixtureName {
  return name === "circles-shifted" ? name : "circles";
}

export function drawTwinFixture(name: TwinFixtureName, root: TwinRoot): void {
  const data = name === "circles-shifted" ? CIRCLES_SHIFTED : CIRCLES;
  select(root as unknown as Element)
    .selectAll<Element, CircleDatum>("circle")
    .data(data, (datum) => datum.id)
    .join("circle")
    .attr("id", (datum) => datum.id)
    .attr("cx", (datum) => datum.cx)
    .attr("cy", (datum) => datum.cy)
    .attr("r", (datum) => datum.r)
    .attr("fill", (datum) => datum.fill);
}
