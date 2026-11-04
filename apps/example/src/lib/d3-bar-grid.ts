import * as d3 from "@threegpu/d3";

const regions = ["North", "East", "South", "West"];
const rows = [
  { month: "Jan", North: 20, East: 30, South: 15, West: 25 },
  { month: "Feb", North: 24, East: 26, South: 18, West: 22 },
  { month: "Mar", North: 28, East: 24, South: 20, West: 18 },
  { month: "Apr", North: 30, East: 22, South: 24, West: 20 },
  { month: "May", North: 32, East: 28, South: 22, West: 18 },
  { month: "Jun", North: 26, East: 32, South: 24, West: 20 },
  { month: "Jul", North: 22, East: 34, South: 28, West: 22 },
  { month: "Aug", North: 24, East: 30, South: 26, West: 24 },
  { month: "Sep", North: 28, East: 28, South: 24, West: 26 },
  { month: "Oct", North: 30, East: 32, South: 26, West: 24 },
  { month: "Nov", North: 34, East: 30, South: 28, West: 22 },
  { month: "Dec", North: 36, East: 34, South: 28, West: 22 },
];

export function drawBarGrid(root: Element | d3.GpuElement, { width, height, depthAxis = true }: { width: number; height: number; depthAxis?: boolean }) {
  const svg = d3.select(root as Element).attr("viewBox", `0 0 ${width} ${height}`)
    .append("g").attr("transform", "translate(40,40)");
  const w = width - 80, h = height - 80, zExtent = 240;
  const months = rows.map((d) => d.month);
  const max = d3.max(rows, (d) => d.North + d.East + d.South + d.West)!;
  const color = d3.scaleOrdinal(regions, ["#4269d0", "#efb118", "#ff725c", "#6cc5b0"]);
  const x = d3.scaleBand(months, [0, w]).padding(0.1);
  const y = d3.scaleLinear([0, max], [h, 0]);
  const z = d3.scaleBand(regions, [0, zExtent]).padding(0.2);
  const series = d3.stack<(typeof rows)[number]>().keys(regions)(rows);
  const rect = svg.append("g").selectAll("rect")
    .data(series.flatMap((s) => s.map((d) => ({ ...d, key: s.key })))).join("rect")
    .attr("x", (d) => x(d.data.month)!).attr("width", x.bandwidth())
    .attr("z", (d) => z(d.key)!).attr("depth", z.bandwidth())
    .attr("fill", (d) => color(d.key));
  const layout = (open: number) => rect
    .attr("y", (d) => y(d[1] - open * d[0]))
    .attr("height", (d) => y(d[0] - open * d[0]) - y(d[1] - open * d[0]));
  layout(0);
  svg.append("g").attr("transform", `translate(0,${h})`).call(d3.axisBottom(x));
  svg.append("g").call(d3.axisLeft(y));
  // SVG cannot apply axisDepth's 3D transform, so the at-rest twin draws without it.
  if (depthAxis) svg.append("g").attr("transform", `translate(${w},${h})`).call(d3.axisDepth(z));
  return { layout };
}
