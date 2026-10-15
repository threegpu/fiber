function _1(md){return(
md`<div style="color: grey; font: 13px/25.5px var(--sans-serif); text-transform: uppercase;"><h1 style="display: none;">Band chart</h1><a href="https://d3js.org/">D3</a> › <a href="/@d3/gallery">Gallery</a></div>

# Band chart

This [area chart](/@d3/area-chart/2) with an upper and lower bound shows San Francisco daily high and low temperatures. Data: [National Climatic Data Center](http://www.ncdc.noaa.gov/)`
)}

function _chart(d3,sftemp)
{

  // Specify the chart’s dimensions.
  const width = 928;
  const height = 600;
  const marginTop = 20;
  const marginRight = 30;
  const marginBottom = 30;
  const marginLeft = 40;

  // Create the positional scales.
  const x = d3.scaleUtc()
      .domain(d3.extent(sftemp, d => d.date))
      .range([marginLeft, width - marginRight]);

  const y = d3.scaleLinear()
      .domain([d3.min(sftemp, d => d.low), d3.max(sftemp, d => d.high)]).nice(10)
      .range([height - marginBottom, marginTop]);

  // Create the area generator.
  const area = d3.area()
      .curve(d3.curveStep)
      .x(d => x(d.date))
      .y0(d => y(d.low))
      .y1(d => y(d.high));

  // Create the SVG container.
  const svg = d3.create("svg")
      .attr("width", width)
      .attr("height", height)
      .attr("viewBox", [0, 0, width, height])
      .attr("style", "max-width: 100%; height: auto; height: intrinsic;");

  // Add the area path.
  svg.append("path")
      .datum(sftemp)
      .attr("fill", "steelblue")
      .attr("d", area);

  // Add the horizontal axis.
  svg.append("g")
      .attr("transform", `translate(0,${height - marginBottom})`)
      .call(d3.axisBottom(x).ticks(width / 80).tickSizeOuter(0))
      .call(g => g.select(".domain").remove());

  // Add the vertical axis, a grid and an axis label.
  svg.append("g")
      .attr("transform", `translate(${marginLeft},0)`)
      .call(d3.axisLeft(y))
      .call(g => g.select(".domain").remove())
      .call(g => g.selectAll(".tick line").clone()
          .attr("x2", width - marginLeft - marginRight)
          .attr("stroke-opacity", 0.1))
      .call(g => g.append("text")
          .attr("x", -marginLeft)
          .attr("y", 10)
          .attr("fill", "currentColor")
          .attr("text-anchor", "start")
          .text("↑ Temperature (°F)"));
  
  return svg.node();
}


function _sftemp(FileAttachment){return(
FileAttachment("temp.csv").csv({typed: true})
)}

function _4(md){return(
md`Or, using [Observable Plot](/plot/)’s concise API:`
)}

function _5(Plot,sftemp){return(
Plot.plot({
  y: {label: "Temperature (°F)", grid: true},
  marks: [Plot.areaY(sftemp, {x: "date", y1: "low", y2: "high", fill: "steelblue", curve: "step"})]
})
)}

export default function define(runtime, observer) {
  const main = runtime.module();
  const fileAttachments = new Map([
    ["temp.csv", {url: "https://static.observableusercontent.com/files/7455b6aec2d5892c8dd0ef31dec846e75a0cfaf209cb83cb38924da2b3db908a70506343b3261747c99f932e060f2bee8276610d63cec0ed69e7ac82195c05e2", mimeType: "text/csv"}]
  ]);
  main.builtin("FileAttachment", runtime.fileAttachments(name => fileAttachments.get(name)));
  main.variable(observer()).define(["md"], _1);
  main.variable(observer("chart")).define("chart", ["d3","sftemp"], _chart);
  main.variable(observer("sftemp")).define("sftemp", ["FileAttachment"], _sftemp);
  main.variable(observer()).define(["md"], _4);
  main.variable(observer()).define(["Plot","sftemp"], _5);
  return main;
}
