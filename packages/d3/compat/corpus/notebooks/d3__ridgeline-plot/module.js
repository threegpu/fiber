function _1(md){return(
md`<div style="color: grey; font: 13px/25.5px var(--sans-serif); text-transform: uppercase;"><h1 style="display: none;">Ridgeline plot</h1><a href="https://d3js.org/">D3</a> › <a href="/@d3/gallery">Gallery</a></div>

# Ridgeline plot

Ridgeline plots are an alternative to [horizon charts](/@d3/horizon-chart/2) and small-multiple area charts that allow greater precision for a given vertical space at the expense of occlusion (overlapping areas).

This form is also known as a *joy plot* for its notable use on [the cover](/@mbostock/psr-b1919-21) of Joy Division’s [*Unknown Pleasures* album](https://en.wikipedia.org/wiki/Unknown_Pleasures). This name is controversial as it references the [sexual slavery practices](https://en.wikipedia.org/wiki/German_military_brothels_in_World_War_II) of the Nazis during World War II. However, Joy Division sought to [draw attention to](http://aviewfromtheannex.blogspot.com/2010/04/no-joy-division-was-not-into-fascism.html) the danger of fascism to society, not to celebrate it.

Data: [Christopher Möller](https://gist.github.com/chrtze/c74efb46cadb6a908bbbf5227934bfea).`
)}

function _chart(d3,traffic)
{

  // Prepare the series:
  const dates = Array.from(d3.group(traffic, d => +d.date).keys()).sort(d3.ascending);
  const series = d3.groups(traffic, d => d.name).map(([name, values]) => {
    const value = new Map(values.map(d => [+d.date, d.value]));
    return {name, values: dates.map(d => value.get(d))};
  });

  // Specify the chart’s dimensions.
  const overlap = 8;
  const width = 928;
  const height = series.length * 17;
  const marginTop = 40;
  const marginRight = 20;
  const marginBottom = 30;
  const marginLeft = 120;

  // Create the scales.
  const x = d3.scaleTime()
      .domain(d3.extent(dates))
      .range([marginLeft, width - marginRight]);

  const y = d3.scalePoint()
      .domain(series.map(d => d.name))
      .range([marginTop, height - marginBottom]);

  const z = d3.scaleLinear()
      .domain([0, d3.max(series, d => d3.max(d.values))]).nice()
      .range([0, -overlap * y.step()]);

  // Create the area generator and its top-line generator.
  const area = d3.area()
      .curve(d3.curveBasis)
      .defined(d => !isNaN(d))
      .x((d, i) => x(dates[i]))
      .y0(0)
      .y1(d => z(d));

  const line = area.lineY1();

  // Create the SVG container.
  const svg = d3.create("svg")
      .attr("width", width)
      .attr("height", height)
      .attr("viewBox", [0, 0, width, height])
      .attr("style", "max-width: 100%; height: auto;");

  // Append the axes.
  svg.append("g")
      .attr("transform", `translate(0,${height - marginBottom})`)
      .call(d3.axisBottom(x)
          .ticks(width / 80)
          .tickSizeOuter(0));

  svg.append("g")
      .attr("transform", `translate(${marginLeft},0)`)
      .call(d3.axisLeft(y).tickSize(0).tickPadding(4))
      .call(g => g.select(".domain").remove());

  // Append a layer for each series.
  const group = svg.append("g")
    .selectAll("g")
    .data(series)
    .join("g")
      .attr("transform", d => `translate(0,${y(d.name) + 1})`);

  group.append("path")
      .attr("fill", "#ddd")
      .attr("d", d => area(d.values));

  group.append("path")
      .attr("fill", "none")
      .attr("stroke", "black")
      .attr("d", d => line(d.values));

  return svg.node();
}


function _traffic(FileAttachment){return(
FileAttachment("traffic.csv").csv({typed: true})
)}

function _4(md){return(
md`Or, using [Observable Plot](/plot/) (see [this notebook](https://observablehq.com/@observablehq/plot-ridgeline)):`
)}

function _5(Plot,width,traffic){return(
Plot.plot({
  height: 686,
  width,
  marginBottom: 1,
  marginLeft: 120,
  x: {axis: "top"},
  y: {axis: null, range: [40.5, -36]},
  fy: {label: null, domain: traffic.map(d => d.name)}, // preserve input order
  marks: [
    Plot.areaY(traffic, {x: "date", y: "value", fy: "name", curve: "basis", sort: "date", fill: "#ccc"}),
    Plot.lineY(traffic, {x: "date", y: "value", fy: "name", curve: "basis", sort: "date", strokeWidth: 1})
  ]
})
)}

export default function define(runtime, observer) {
  const main = runtime.module();
  const fileAttachments = new Map([
    ["traffic_weekly.csv", {url: "https://static.observableusercontent.com/files/85e56dd7e03d1fd6e3f168571424ccfe8957fae03867d04d8ae56652fd3abad908783d2adb7c9bd3a139ee57e39a4f97a31b118a6c8fea49601ea22b1756d51e", mimeType: "text/csv"}],
    ["traffic.csv", {url: "https://static.observableusercontent.com/files/4ea24221b4db5e916702f2056cc385f5a14a80a44c7c304af89957c5cb6c5707cf64372ab0c4ecd9858375af251ce70e9eb397da832f22afc57faf2f54eec9f9", mimeType: "text/csv"}]
  ]);
  main.builtin("FileAttachment", runtime.fileAttachments(name => fileAttachments.get(name)));
  main.variable(observer()).define(["md"], _1);
  main.variable(observer("chart")).define("chart", ["d3","traffic"], _chart);
  main.variable(observer("traffic")).define("traffic", ["FileAttachment"], _traffic);
  main.variable(observer()).define(["md"], _4);
  main.variable(observer()).define(["Plot","width","traffic"], _5);
  return main;
}
