import { select } from "d3-selection";
import type { GpuElement } from "@react-native-three/d3";

export const TWIN_WIDTH = 400;
export const TWIN_HEIGHT = 300;

export type TwinFixtureName = "circles" | "circles-shifted" | "shapes" | "groups" | "paint-order" | "paint-order-reversed" | "root-untransformed";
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
  return name === "circles-shifted" || name === "shapes" || name === "groups" || name === "paint-order" || name === "paint-order-reversed" || name === "root-untransformed" ? name : "circles";
}

export function drawTwinFixture(name: TwinFixtureName, root: TwinRoot): void {
  if (name === "shapes") return drawShapes(root);
  if (name === "groups") return drawGroups(root);
  if (name === "paint-order" || name === "paint-order-reversed" || name === "root-untransformed") return drawPaintOrder(root, name);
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

function drawShapes(root: TwinRoot): void {
  const svg = select(root as unknown as Element);
  svg.append("circle").attr("cx", 56).attr("cy", 58).attr("r", 30).attr("fill", "steelblue");
  svg.append("ellipse").attr("cx", 170).attr("cy", 58).attr("rx", 48).attr("ry", 26).attr("fill", "#f97316");
  svg.append("rect").attr("x", 250).attr("y", 28).attr("width", 112).attr("height", 60).attr("rx", 16).attr("fill", "#16a34a");
  svg.append("circle").attr("cx", 70).attr("cy", 180).attr("r", 33).attr("fill", "none").attr("stroke", "#7c3aed").attr("stroke-width", 8);
  svg.append("rect").attr("x", 145).attr("y", 146).attr("width", 94).attr("height", 68).attr("rx", 12).attr("fill", "#eab308").attr("stroke", "#0f172a").attr("stroke-width", 6);
  svg.append("circle").attr("cx", 315).attr("cy", 180).attr("r", 44).attr("fill", "#2563eb");
  svg.append("circle").attr("cx", 336).attr("cy", 180).attr("r", 32).attr("fill", "#ef4444").attr("fill-opacity", 0.5);
}

function drawGroups(root: TwinRoot): void {
  const svg = select(root as unknown as Element);
  const outer = svg.append("g").attr("fill", "steelblue").attr("transform", "translate(200 150)");
  const rotated = outer.append("g").attr("transform", "rotate(30)");
  const scaled = rotated.append("g").attr("transform", "scale(1.5)");
  scaled.append("ellipse").attr("cx", -42).attr("cy", -20).attr("rx", 28).attr("ry", 16);
  scaled.append("rect").attr("x", 8).attr("y", -30).attr("width", 42).attr("height", 42).attr("rx", 8).style("fill", "#ef4444");
  scaled.append("circle").attr("cx", -4).attr("cy", 35).attr("r", 18).attr("fill", "none").attr("stroke", "#0f172a").attr("stroke-width", 4);
}

// Repeated mark types overlap across a nested group. Fixed type batches cannot
// reproduce this order. The root transform must precede every child transform.
function drawPaintOrder(root: TwinRoot, name: TwinFixtureName): void {
  const svg = select(root as unknown as Element);
  if (name !== "root-untransformed") svg.attr("transform", "  translate(18 12) rotate(8 180 130)");
  svg.append("rect").attr("x", 36).attr("y", 40).attr("width", 156).attr("height", 126).attr("fill", "#2563eb");
  svg.append("circle").attr("cx", 144).attr("cy", 112).attr("r", 58).attr("fill", "#ef4444");
  const group = svg.append("g").attr("transform", "translate(10 5)");
  group.append("ellipse").attr("cx", 176).attr("cy", 133).attr("rx", 82).attr("ry", 40).attr("fill", "#16a34a");
  svg.append("rect").attr("x", 172).attr("y", 118).attr("width", 126).attr("height", 86).attr("rx", 14).attr("fill", "#facc15");
  svg.append("circle").attr("cx", 253).attr("cy", 178).attr("r", 44).attr("fill", "#7c3aed");
  if (name === "paint-order-reversed") {
    const children = Array.from(svg.node()!.children);
    for (const child of children.reverse()) svg.node()!.appendChild(child);
  }
}
