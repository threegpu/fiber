import { select } from "d3-selection";
import { arc, area, curveNatural, line } from "d3-shape";
import type { GpuElement } from "@react-native-three/d3";

export const PATH_FIXTURES = ["paths", "path-caps", "path-joins", "path-fill-rules", "path-opacity", "path-transforms"] as const;
export type PathFixture = typeof PATH_FIXTURES[number];

/** Identical public d3 calls populate browser SVG and the retained GPU document. */
export function drawPathFixture(name: PathFixture, root: Element | GpuElement): void {
  const svg = select(root as Element);
  if (name === "paths") {
    const points: [number, number][] = [[30, 55], [80, 25], [120, 85], [175, 45]];
    svg.append("path").attr("d", line().curve(curveNatural)(points)).attr("fill", "none").attr("stroke", "red").attr("stroke-width", 6);
    const data: [number, number][] = [[30, 190], [75, 130], [120, 165], [170, 125]];
    svg.append("path").attr("d", area<[number, number]>().x((d) => d[0]).y0(260).y1((d) => d[1]).curve(curveNatural)(data)).attr("fill", "steelblue").attr("stroke", "black").attr("stroke-width", 3);
    svg.append("path").attr("d", arc()({ innerRadius: 30, outerRadius: 62, startAngle: 0, endAngle: Math.PI * 2 })).attr("transform", "translate(285 90)").attr("fill", "#16a34a").attr("stroke", "black").attr("stroke-width", 3);
    svg.append("line").attr("x1", 220).attr("y1", 200).attr("x2", 360).attr("y2", 200).attr("stroke", "red").attr("stroke-width", 10).attr("stroke-linecap", "square");
    svg.append("polyline").attr("points", "230,265 290,225 350,270").attr("fill", "none").attr("stroke", "blue").attr("stroke-width", 10).attr("stroke-linejoin", "round").attr("stroke-linecap", "round");
    return;
  }
  if (name === "path-caps") {
    for (const [index, cap] of ["butt", "round", "square"].entries()) {
      const y = 60 + index * 90;
      svg.append("path").attr("d", `M50 ${y}H150`).attr("fill", "none").attr("stroke", "black").attr("stroke-width", 24).attr("stroke-linecap", cap);
      svg.append("line").attr("x1", 280).attr("y1", y).attr("x2", 280).attr("y2", y).attr("stroke", "red").attr("stroke-width", 24).attr("stroke-linecap", cap);
    }
    return;
  }
  if (name === "path-joins") {
    for (const [index, join] of ["miter", "bevel", "round"].entries()) {
      const x = 30 + index * 120;
      svg.append("polyline").attr("points", `${x},150 ${x + 40},60 ${x + 80},150`).attr("fill", "none").attr("stroke", "black").attr("stroke-width", 24).attr("stroke-linejoin", join);
      svg.append("path").attr("d", `M${x} 280L${x + 40} 190L${x + 80} 280`).attr("fill", "none").attr("stroke", "red").attr("stroke-width", 24).attr("stroke-linejoin", join).attr("stroke-miterlimit", 1);
    }
    return;
  }
  if (name === "path-fill-rules") {
    const outer = "M0 0H100V100H0Z", same = "M20 20H80V80H20Z", opposite = "M20 20V80H80V20Z";
    for (const [index, [inner, rule]] of [[opposite, "nonzero"], [same, "evenodd"], [same, "nonzero"]].entries()) {
      svg.append("path").attr("d", `${outer} ${inner}`).attr("transform", `translate(${20 + index * 125} 50)`).attr("fill", "black").attr("fill-rule", rule);
    }
    // Elliptical arc with rotation, relative commands and an open implicit fill.
    svg.append("path").attr("d", "m100 230 a65 25 25 0 1 130 0 l-35 35 h-60z").attr("fill", "blue");
    return;
  }
  if (name === "path-opacity") {
    svg.append("rect").attr("x", 30).attr("y", 30).attr("width", 200).attr("height", 190).attr("fill", "white");
    const group = svg.append("g").attr("opacity", 0.5);
    group.append("path").attr("d", "M50 50H200V200H50Z").attr("fill", "red").attr("fill-opacity", 0.5).attr("stroke", "blue").attr("stroke-width", 24).attr("stroke-opacity", 0.5).attr("opacity", 0.5);
    group.append("circle").attr("cx", 170).attr("cy", 170).attr("r", 25).attr("fill", "lime");
    group.append("path").attr("d", "M150 150H230V230H150Z").attr("fill", "black").attr("fill-opacity", 0.5);
    svg.append("path").attr("d", "M250 70L350 170L250 170L350 70").attr("fill", "none").attr("stroke", "black").attr("stroke-width", 20).attr("stroke-opacity", 0.5).attr("stroke-linejoin", "round").attr("stroke-linecap", "round");
    return;
  }
  svg.attr("transform", "translate(12 8)");
  const group = svg.append("g").attr("transform", "translate(140 115) rotate(23) scale(1.6 0.75)").attr("opacity", 0.5);
  group.append("path").attr("d", "M-55 -45H55V45H-55Z M-25 -20V20H25V-20Z").attr("fill", "blue").attr("stroke", "red").attr("stroke-width", 10);
  group.append("path").attr("d", "M-70 75Q0 -15 70 75T130 75").attr("fill", "none").attr("stroke", "black").attr("stroke-width", 8).attr("stroke-linecap", "round");
}
