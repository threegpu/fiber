import { select } from "d3-selection";
import { drawBarGrid } from "./d3-bar-grid";
import { axisDepth, type GpuElement } from "@threegpu/d3";
import { scaleLinear } from "d3-scale";
import { cameraIdentity } from "../../../../packages/d3/src/camera";
import { drawPathFixture, PATH_FIXTURES, type PathFixture } from "./d3-path-fixtures";
import { drawBarChart } from "./d3-examples/bar-chart";
import { drawLineChart } from "./d3-examples/line-chart";
import { drawScatterplot } from "./d3-examples/scatterplot";
import { isNotebookFixture, NOTEBOOK_WIDTH } from "./d3-notebook-fixture";

export const EXAMPLE_DRAWS = { "bar-chart": drawBarChart, "line-chart": drawLineChart, scatterplot: drawScatterplot };
export type ExampleFixture = keyof typeof EXAMPLE_DRAWS;
export function exampleSize(name: string): { width: number; height: number } {
  if (name === "bar-grid-at-rest") return { width: 928, height: 500 };
  if (isNotebookFixture(name)) return { width: NOTEBOOK_WIDTH, height: name.endsWith("scatterplot__2") ? 600 : 500 };
  return name in EXAMPLE_DRAWS ? { width: 928, height: name === "scatterplot" ? 600 : 500 } : { width: TWIN_WIDTH, height: TWIN_HEIGHT };
}

export const TWIN_WIDTH = 400;
export const TWIN_HEIGHT = 300;

export type TwinFixtureName = "opened-translucent-order" | "rolled-at-rest" | "bar-grid-at-rest" | `notebook:${string}` | ExampleFixture | PathFixture | "opened-depth-axis" | "depth-axis-at-rest" | "matrix-consumers" | "opened-lines" | "lines-at-rest" | "opened-boxes" | "boxes-at-rest" | "opened-projection" | "circles" | "circles-shifted" | "shapes" | "depth-at-rest" | "groups" | "paint-order" | "paint-order-reversed" | "root-untransformed" | "nested-opacity" | "element-group-opacity" | "transparent-color" | "translucent-stroke" | "text-translucent" | "text-translucent-reversed";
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
  if (name === "bar-grid-at-rest" || name === "rolled-at-rest" || name === "opened-translucent-order") return name;
  if (name === "opened-depth-axis" || name === "depth-axis-at-rest" || name === "matrix-consumers" || name === "opened-projection" || name === "opened-boxes" || name === "boxes-at-rest" || name === "opened-lines" || name === "lines-at-rest") return name;
  if (name && isNotebookFixture(name)) return name as TwinFixtureName;
  if (name && name in EXAMPLE_DRAWS) return name as ExampleFixture;
  if (PATH_FIXTURES.includes(name as PathFixture)) return name as PathFixture;
  if (name === "nested-opacity" || name === "element-group-opacity" || name === "transparent-color" || name === "translucent-stroke") return name;
  if (name === "text-translucent" || name === "text-translucent-reversed") return name;
  return name === "circles-shifted" || name === "shapes" || name === "depth-at-rest" || name === "groups" || name === "paint-order" || name === "paint-order-reversed" || name === "root-untransformed" ? name : "circles";
}

export function drawTwinFixture(name: TwinFixtureName, root: TwinRoot): void {
  if (name === "opened-translucent-order") {
    (root as GpuElement).__camera = { ...cameraIdentity, rx: 30, ry: 25 };
    const svg = select(root as unknown as Element);
    const rect = (cx: number, z: number, translucent: boolean) => svg.append("rect")
      .attr("x", cx - 35).attr("y", 115).attr("width", 70).attr("height", 60).attr("z", z)
      .attr("fill", translucent ? "white" : "#808080").attr("fill-opacity", translucent ? 0.5 : 1);
    // A path splits the first pair into separate runs. The other pairs share one run.
    rect(65, 20, true);
    svg.append("path").attr("d", "M30 250h4v4h-4Z").attr("fill", "#404040");
    rect(65, 0, false);
    rect(195, 20, true); rect(195, 0, false);
    rect(325, 20, false); rect(325, 0, true);
    return;
  }
  if (name === "rolled-at-rest") {
    (root as GpuElement).__camera = { ...cameraIdentity, rz: 90 };
    select(root as unknown as Element).append("rect")
      .attr("x", 240).attr("y", 100).attr("width", 40).attr("height", 20)
      .attr("z", 40).attr("depth", 25).attr("fill", "#404040");
    return;
  }
  if (name === "bar-grid-at-rest") {
    // The collapsed depth axis draws nothing at rest (depth-axis-at-rest proves it), and
    // its labels would have no SVG pair in the text gate.
    drawBarGrid(root, { ...exampleSize(name), depthAxis: false });
    return;
  }
  if (name === "opened-depth-axis" || name === "depth-axis-at-rest") {
    (root as GpuElement).__camera = { ...cameraIdentity, ...(name === "opened-depth-axis" ? {ry:30} : {}) };
    const svg=select(root as unknown as Element);
    svg.append("rect").attr("x",300).attr("y",230).attr("width",40).attr("height",30).attr("fill","#c0c0c0");
    // SVG reference omits the collapsed axis, whose 3D transform is GPU-only.
    if (!("subtreeRevision" in root)) return;
    const group=svg.append("g").attr("transform","translate(100,140)");
    group.call(axisDepth(scaleLinear([0,100],[0,200])).ticks(2).offset(0));
    group.select(".domain").attr("stroke","#a0a0a0");
    // Keep each marker about two screen pixels wide at its measured depth.
    group.selectAll(".tick line").attr("stroke",(_,i)=>["#404040","#505050","#606060"][i]).attr("stroke-width",(_,i)=>[8,4,1.25][i]);
    group.selectAll(".tick text").attr("fill","#808080");
    return;
  }

  if (name === "matrix-consumers") {
    const svg=select(root as unknown as Element), count=1102;
    for(const tag of ["circle","rect"] as const){
      if(tag==="rect")svg.append("path").attr("d","M-10000 -10000h1").attr("stroke","black");
      for(let i=0;i<count;i++){
        const mark=svg.append(tag).attr("id",`${tag}-${i}`).attr("fill",i===1?"#808080":"#404040");
        const x=i===0?70:i===1?150:-10000;
        if(tag==="circle")mark.attr("cx",x).attr("cy",70).attr("r",10).attr("z",20);
        else mark.attr("x",x).attr("y",180).attr("width",24).attr("height",24).attr("z",10).attr("depth",30);
      }
    }
    if(typeof window!=="undefined")(globalThis as unknown as {__d3MatrixConsumers?:GpuElement}).__d3MatrixConsumers=root as GpuElement;
    return;
  }

  if (name === "opened-lines" || name === "lines-at-rest") {
    (root as GpuElement).__camera = {...cameraIdentity,...(name === "opened-lines" ? {rx:30,ry:20} : {})};
    const svg=select(root as unknown as Element);
    svg.append("line").attr("x1",60).attr("y1",60).attr("z1",0).attr("x2",300).attr("y2",200).attr("z2",80).attr("stroke-width",3).attr("stroke-linecap","butt").attr("stroke","#404040");
    const circle=svg.append("circle").attr("cx",280).attr("cy",80).attr("z",60).attr("r",20).attr("fill","#808080");
    if (typeof window !== "undefined") (globalThis as unknown as {__d3FacingCircle?:GpuElement}).__d3FacingCircle=circle.node() as unknown as GpuElement;
    return;
  }

  if (name === "opened-boxes" || name === "boxes-at-rest") {
    (root as GpuElement).__camera = { ...cameraIdentity, ...(name === "opened-boxes" ? {rx:30,ry:25} : {}) };
    const svg = select(root as unknown as Element);
    svg.append("rect").attr("x",100).attr("y",90).attr("width",90).attr("height",80).attr("z",30).attr("depth",45).attr("fill","#808080");
    // The farther box paints later. Painter order must lose to depth when opened.
    svg.append("rect").attr("x",125).attr("y",110).attr("width",110).attr("height",85).attr("z",-20).attr("depth",30).attr("fill","#c0c0c0");
    svg.append("rect").attr("x",300).attr("y",210).attr("width",40).attr("height",30).attr("fill","#808080").attr("fill-opacity",0.5);
    return;
  }

  if (name === "opened-projection") {
    (root as GpuElement).__camera = { ...cameraIdentity, rx: 30 };
    const svg = select(root as unknown as Element);
    svg.append("rect").attr("x", 60).attr("y", 90).attr("width", 16).attr("height", 16).attr("z", 40).attr("fill", "#404040");
    svg.append("path").attr("d", "M180 130H196V146H180Z").attr("fill", "#808080");
    svg.append("text").attr("x", 310).attr("y", 180).attr("font-size", 32).attr("fill", "#b0b0b0").text("I");
    return;
  }
  if (isNotebookFixture(name)) throw new Error(`${name} runs asynchronously: use runNotebookFixture`);
  if (name in EXAMPLE_DRAWS) { EXAMPLE_DRAWS[name as ExampleFixture](root as GpuElement); return; }
  if (PATH_FIXTURES.includes(name as PathFixture)) return drawPathFixture(name as PathFixture, root);
  if (name === "nested-opacity" || name === "element-group-opacity" || name === "transparent-color" || name === "translucent-stroke") return drawOpacity(root, name);
  if (name === "text-translucent" || name === "text-translucent-reversed") return drawTextOverTranslucent(root, name);
  if (name === "shapes" || name === "depth-at-rest") {
    drawShapes(root);
    if (name === "depth-at-rest") {
      // Deliberately oppose painter order; depth must have no effect at rest.
      for (let index = 0; index < root.children.length; index++) {
        const mark = root.children[index];
        mark.setAttribute("z", String(120 - index * 40));
        if (mark.tagName === "rect") mark.setAttribute("depth", String(50 + index * 25));
      }
    }
    return;
  }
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


// Text over a translucent bar over a gridline, in document order. The label sits
// clear of the gridline so the bar/gridline order is compared outside the text mask.
function drawTextOverTranslucent(root: TwinRoot, name: TwinFixtureName): void {
  const svg = select(root as unknown as Element);
  svg.append("line").attr("x1", 20).attr("x2", 380).attr("y1", 190).attr("y2", 190).attr("stroke", "#ef4444").attr("stroke-width", 6);
  svg.append("rect").attr("x", 90).attr("y", 60).attr("width", 220).attr("height", 180).attr("fill", "#2563eb").attr("fill-opacity", 0.7);
  svg.append("text").attr("x", 200).attr("y", 120).attr("text-anchor", "middle").attr("font-size", 28).attr("fill", "#0f172a").text("Overlap");
  if (name === "text-translucent-reversed") {
    const children = Array.from(svg.node()!.children);
    for (const child of children.reverse()) svg.node()!.appendChild(child);
  }
}

function drawOpacity(root: TwinRoot, name: TwinFixtureName): void {
  const svg = select(root as unknown as Element);
  if (name === "transparent-color") {
    svg.append("rect").attr("x", 30).attr("y", 30).attr("width", 340).attr("height", 240).attr("fill", "#2563eb");
    svg.append("circle").attr("cx", 110).attr("cy", 130).attr("r", 70).style("fill", "transparent").attr("stroke", "transparent").attr("stroke-width", 20);
    svg.append("ellipse").attr("cx", 270).attr("cy", 130).attr("rx", 80).attr("ry", 70).attr("fill", "rgba(255,0,0,0)");
    svg.append("rect").attr("x", 60).attr("y", 170).attr("width", 270).attr("height", 70).attr("rx", 20).attr("fill", "hsla(120,50%,50%,0)");
    return;
  }
  if (name === "translucent-stroke") {
    // The inner stroke overlaps fill. An opaque stroke or a fill cutout must fail.
    svg.append("circle").attr("cx", 105).attr("cy", 105).attr("r", 55).attr("fill", "black").attr("stroke", "rgba(255,255,255,0.25)").attr("stroke-width", 24);
    svg.append("rect").attr("x", 205).attr("y", 45).attr("width", 130).attr("height", 115).attr("rx", 24).attr("fill", "black").attr("stroke", "white").attr("stroke-opacity", 0.25).attr("stroke-width", 24);
    svg.append("ellipse").attr("cx", 190).attr("cy", 235).attr("rx", 100).attr("ry", 34).attr("fill", "#ef4444").attr("stroke", "#2563eb").attr("stroke-opacity", 0.4).attr("stroke-width", 12).attr("opacity", 0.65);
    return;
  }
  // Black makes repeated child alpha distinguishable from one subtree composite.
  svg.append("rect").attr("x", 25).attr("y", 25).attr("width", 90).attr("height", 245).attr("fill", "#ef4444");
  const outer = svg.append("g").attr("opacity", 0.5).attr("transform", "translate(10 5)");
  outer.append("circle").attr("cx", 125).attr("cy", 112).attr("r", 72).attr("fill", "black");
  const inner = outer.append("g").style("opacity", name === "nested-opacity" ? 0.5 : 1);
  inner.append("rect").attr("x", 130).attr("y", 55).attr("width", 170).attr("height", 140).attr("rx", 20).attr("fill", "black");
  inner.append("ellipse").attr("cx", 210).attr("cy", 175).attr("rx", 95).attr("ry", 70).attr("fill", "black");
  outer.append("circle").attr("cx", 300).attr("cy", 185).attr("r", 55).attr("fill", "black").attr("opacity", name === "element-group-opacity" ? 0.35 : 1).attr("stroke", "white").attr("stroke-width", 20).attr("stroke-opacity", 0.3);
  svg.append("rect").attr("x", 245).attr("y", 195).attr("width", 115).attr("height", 65).attr("rx", 12).attr("fill", "#2563eb").attr("opacity", 0.7);
}
